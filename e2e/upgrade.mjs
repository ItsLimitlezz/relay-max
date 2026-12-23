// A trial: an install of an earlier version gets the new image, on the data it has. What was there has to be there after
// it: sign-in, cameras and their addresses, destinations, API keys, settings, the overlays, and everything in CTD OBS.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { obsSession } from './lib/obsws.mjs';
import { Pages } from './lib/pages.mjs';
import { RelayClient, setupCodeFrom, startRelay } from './lib/relay.mjs';
import { Engine } from './lib/studio.mjs';
import { freeTcpPort, freeUdpPort, Procs, redact, scrubArtifacts, sleep, until } from './lib/util.mjs';

const FROM = process.env.UPGRADE_FROM ?? 'ghcr.io/itslimitlezz/relay-max:sha-c5c1ca8';
const TO = process.env.E2E_IMAGE;
/** `pro`: the server before is a Relay Pro one, with no CTD OBS in it, and goes live by itself when a picture arrives. */
const PRO = process.env.UPGRADE_KIND === 'pro';
const FFMPEG = path.resolve(process.env.FFMPEG_BIN ?? '../relay-pro/relay/tools/ffmpeg');
const out = path.resolve(PRO ? 'artifacts/upgrade-from-pro' : 'artifacts/upgrade');
fs.mkdirSync(path.join(out, 'logs'), { recursive: true });
const secrets = [];
const know = (...s) => secrets.push(...s.filter((x) => typeof x === 'string' && x.length >= 4 && !secrets.includes(x)));
const procs = new Procs(path.join(out, 'logs'), secrets);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-upgrade-'));
const [webPort, rtmpPort, apiPort, hlsPort, overlayPort, obsWebPort, obsWsPort, internalPort] = await Promise.all(Array.from({ length: 8 }, freeTcpPort));
const srtPort = await freeUdpPort();
const env = {
  TLS_MODE: 'off', WEB_PORT: String(webPort), HTTP_PORT: '0', RTMP_PORT: String(rtmpPort), SRT_PORT: String(srtPort), SRTLA_PORT: '0',
  MEDIAMTX_API_PORT: String(apiPort), MEDIAMTX_HLS_PORT: String(hlsPort), OVERLAY_PORT: String(overlayPort), RELAY_INTERNAL_PORT: String(internalPort),
  LOG_LEVEL: 'info', RELAY_EDITION: 'max', RELAY_PRO_OBS: '1',
  CTD_OBS_WEB_PORT: String(obsWebPort), CTD_OBS_WS_PORT: String(obsWsPort), CTD_OBS_WEB_BASE_PATH: '/obs',
  RELAY_PRO_OBS_WEB_PORT: String(obsWebPort), RELAY_PRO_OBS_WS_PORT: String(obsWsPort),
};
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('CTD_OBS_FRESH_') && v) env[k] = v;
const envBefore = PRO ? { ...env, RELAY_EDITION: 'pro', RELAY_PRO_OBS: '0' } : env;

const base = `http://127.0.0.1:${webPort}`;
const admin = new RelayClient(base);
const password = crypto.randomBytes(18).toString('base64url');
know(password);
const engine = new Engine({ port: obsWsPort, password: () => {
  const p = fs.readFileSync(path.join(dataDir, 'obs-config', 'ws-password'), 'utf8').trim();
  know(p);
  return p;
} });

let relay = null;
let lines = [];
const start = async (image, environment) => {
  lines = [];
  const t = Date.now();
  relay = startRelay({ mode: 'image', procs, image, env: environment, dataDir, onLine: (l) => lines.length < 20000 && lines.push(l) });
  await until(async () => (await fetch(`${base}/api/setup/status`)).ok, 120_000, 'Relay to answer');
  return Date.now() - t;
};
const obsRuns = () => until(async () => (await (await fetch(`http://127.0.0.1:${obsWebPort}/healthz`)).json()).obs === 'running' && (await engine.ask('GetVersion')), 120_000, 'CTD OBS to run');
const camera = (url) => procs.start('camera', FFMPEG, [
  '-hide_banner', '-nostdin', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=700:sample_rate=48000',
  '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-bf', '0', '-g', '60', '-pix_fmt', 'yuv420p', '-b:v', '2500k', '-c:a', 'aac', '-b:a', '128k', '-pkt_size', '1316', '-f', 'mpegts', url]);
const cameraOnline = (slot) => until(async () => {
  const list = await admin.get('/api/profiles/default/guest-feeds');
  const it = (list.guestFeeds ?? list).find((x) => x.slot === slot);
  return it && (it.online || it.state?.online);
}, 45_000, 'the camera to be online');
const bothFeeds = () => until(async () => (await admin.get('/api/session?profile=default')).feeds.filter((f) => f.online).length >= 2, 90_000, "CTD OBS's picture in both inputs");

/** Overlay's own API, through Relay, as its pages use it. */
const overlayApi = async (method, url, body) => {
  const { csrf } = await admin.get('/studio/api/v1/auth/session');
  const res = await admin.raw(method, `/studio/api/v1${url}`, { body, headers: { 'x-skp-csrf': csrf ?? '' } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} /studio/api/v1${url} → ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
};

/** Is the show live, and would it go live by itself? */
const session = async () => {
  const { status, autoGoLive } = await admin.get('/api/session?profile=default');
  return { status, autoGoLive };
};

const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
/** Everything that has to be the same before and after. */
const everything = async (bearer, withObs) => ({ ...(withObs ? { obs: await inObs() } : {}), ...(await inRelay(bearer, withObs)) });

async function inObs() {
  const { currentProgramSceneName } = await engine.ask('GetSceneList');
  const obs = { program: currentProgramSceneName, collection: (await engine.ask('GetSceneCollectionList')).currentSceneCollectionName, profile: (await engine.ask('GetProfileList')).currentProfileName, scenes: {}, inputs: {} };
  const { baseWidth, baseHeight, outputWidth, outputHeight, fpsNumerator, fpsDenominator } = await engine.ask('GetVideoSettings');
  obs.video = { baseWidth, baseHeight, outputWidth, outputHeight, fpsNumerator, fpsDenominator };
  // Every canvas: the landscape one, the vertical one
  for (const { canvasName, canvasUuid } of (await engine.ask('GetCanvasList')).canvases) {
    for (const { sceneName, sceneUuid } of (await engine.ask('GetSceneList', { canvasUuid })).scenes) {
      const { sceneItems } = await engine.ask('GetSceneItemList', { sceneUuid });
      obs.scenes[`${canvasName} / ${sceneName}`] = sceneItems.map((i) => ({ source: i.sourceName, kind: i.inputKind, shown: i.sceneItemEnabled, locked: i.sceneItemLocked, place: Object.fromEntries(['positionX', 'positionY', 'scaleX', 'scaleY', 'rotation', 'boundsType', 'boundsWidth', 'boundsHeight', 'cropLeft', 'cropTop'].map((k) => [k, round(i.sceneItemTransform[k])])) }));
    }
  }
  for (const { inputName, inputKind } of (await engine.ask('GetInputList')).inputs) {
    const one = { kind: inputKind, settings: (await engine.ask('GetInputSettings', { inputName })).inputSettings };
    try {
      one.db = Math.round((await engine.ask('GetInputVolume', { inputName })).inputVolumeDb);
      one.muted = (await engine.ask('GetInputMute', { inputName })).inputMuted;
    } catch { /* it has no sound */ }
    one.filters = (await engine.ask('GetSourceFilterList', { sourceName: inputName })).filters.map((f) => ({ name: f.filterName, kind: f.filterKind, on: f.filterEnabled, settings: f.filterSettings }));
    obs.inputs[inputName] = one;
  }
  return obs;
}

async function inRelay(bearer, withObs) {
  const feeds = await admin.get('/api/profiles/default/guest-feeds');
  const ingest = await admin.get('/api/ingest?profile=default');
  know(...[...JSON.stringify(ingest).matchAll(/[?&](?:k|key|token|passphrase)=([^"&\\]+)/g)].map((m) => m[1]));
  const relayHas = {
    settings: (await admin.get('/api/settings')).settings,
    profiles: (await admin.get('/api/profiles')).profiles.map((p) => ({ id: p.id, name: p.name, slug: p.slug })),
    cameras: (feeds.guestFeeds ?? feeds).map((f) => ({ slot: f.slot, name: f.name })),
    cameraAddress: (await admin.get(`/api/profiles/default/guest-feeds/${(feeds.guestFeeds ?? feeds)[0].slot}/ingest`)).srtUrl,
    destinations: ((d) => (d.destinations ?? d).map((x) => ({ id: x.id, name: x.name, feed: x.feed, platform: x.platform, ingestUrl: x.ingestUrl, enabled: x.enabled, hasKey: x.hasStreamKey ?? x.streamKeySet ?? x.hasKey ?? null })))(await admin.get('/api/destinations')),
    keys: ((k) => (k.tokens ?? k).map((x) => ({ name: x.name, scopes: [...(x.scopes ?? [])].sort() })))(await admin.get('/api/tokens')),
    inputs: Object.fromEntries((ingest.feeds ?? []).map((f) => [f.feed ?? f.id, { fullUrl: f.fullUrl, streamKey: f.streamKey, srtUrl: f.srtUrl }])),
    keyWorks: !withObs ? 'nothing to reach' : await obsSession(`${base.replace(/^http/, 'ws')}/api/v1/obs/socket`, { bearer, requests: [{ requestType: 'GetSceneList' }] }).then((r) => r.responses[0].requestStatus.result, (err) => err.message),
  };
  const overlays = (await overlayApi('GET', '/overlays?limit=200')).items.map((o) => ({ id: o.id, slug: o.slug, template: o.template, status: o.status }));
  const overlayUrls = {};
  for (const o of overlays) overlayUrls[o.slug] = await overlayApi('GET', `/overlays/${o.id}/url`);
  return { relay: relayHas, overlays, overlayUrls };
}

const flat = (v, at = '', into = {}) => {
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (!keys.length) into[at] = Array.isArray(v) ? '[]' : '{}';
    for (const k of keys) flat(v[k], at ? `${at}.${k}` : k, into);
  } else into[at] = v;
  return into;
};
const compare = (a, b) => {
  const [x, y] = [flat(a), flat(b)];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => x[k] !== y[k]).map((k) => `${k}: ${JSON.stringify(x[k])} -> ${JSON.stringify(y[k])}`);
};
const loud = () => lines.map((l) => {
  try {
    const o = JSON.parse(l.slice(l.indexOf('{')));
    return o.level >= 40 || /^(warn|error|fatal)$/.test(o.level) ? `${o.level} [${o.mod ?? ''}] ${o.msg}${o.err?.message ? `: ${o.err.message}` : o.error ? `: ${String(o.error).slice(0, 160)}` : ''}` : null;
  } catch {
    return null;
  }
}).filter(Boolean);
const count = (list) => [...list.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map())].map(([l, n]) => (n > 1 ? `${n}× ${l}` : l));

const said = [];
const say = (text) => (said.push(redact(text, secrets)), console.log(redact(text, secrets)));
let pages = null;
let failed = null;
let cam = null;
try {
  // ---- the version before, used for a while ---------------------------------------------------------------------------
  say(`from ${FROM}${PRO ? ' as Relay Pro (RELAY_EDITION=pro, RELAY_PRO_OBS=0)' : ''}\nto   ${TO}\n`);
  say(`old version up in ${((await start(FROM, envBefore)) / 1000).toFixed(1)} s`);
  const code = await setupCodeFrom(lines, 30_000);
  know(code);
  await admin.setup(code, 'admin', password);
  know(admin.cookie, admin.csrf, (await admin.get('/api/srt/encryption')).passphrase);
  if (!PRO) await obsRuns();
  await admin.put('/api/settings', { disconnectGraceSec: 40 });
  await admin.post('/api/profiles', { name: 'Second show' });
  const made = await admin.post('/api/profiles/default/guest-feeds', { name: 'Main camera' });
  const slot = made.guestFeed?.slot ?? made.slot;
  const ingest = made.ingest ?? (await admin.get(`/api/profiles/default/guest-feeds/${slot}/ingest`));
  know(ingest.streamKey, ingest.streamKey?.split('key=')[1]);
  cam = camera(ingest.srtUrl);
  await cameraOnline(slot);
  const key = await admin.post('/api/tokens', { name: 'My phone', scopes: ['obs:control', 'obs:write', 'apps:read', 'apps:write', 'status:read'], profileId: null });
  know(key.secret);
  const streamKey = `sk-${crypto.randomBytes(8).toString('hex')}`;
  know(streamKey);
  await admin.post('/api/destinations', { platform: 'custom', name: 'My channel', feed: 'landscape', ingestUrl: 'rtmp://127.0.0.1:9/live', streamKey, profileId: 'default', enabled: true });

  const templates = (await overlayApi('GET', '/templates?limit=200')).items;
  const clock = templates.find((t) => /clock/i.test(t.id)) ?? templates[0];
  const overlay = await overlayApi('POST', '/overlays', { slug: 'my-clock', template: { id: clock.id, version: clock.latest }, settings: { mode: 'time', line1: 'The overlay from before' } });
  const urls = await overlayApi('GET', `/overlays/${overlay.id}/url`);
  const address = JSON.stringify(urls).match(/https?:\/\/[^"\\]+/)?.[0];
  know(...[...JSON.stringify(urls).matchAll(/[?&](?:k|key|token)=([^"&\\]+)/g)].map((m) => m[1]));
  say(`an overlay from "${clock.id}", its address: ${address ? `${new URL(address).origin}${new URL(address).pathname}` : 'NONE FOUND'}`);

  let oldPicture = null;
  if (!PRO) {
    await until(async () => (await engine.ask('GetInputList')).inputs.length > 0, 30_000, 'the first scene');
    await sleep(4000); // the first camera goes into Camera 1 by itself
    const first = (await engine.program()).name;
    await engine.ask('CreateScene', { sceneName: 'Break' });
    await engine.ask('CreateInput', { sceneName: first, inputName: 'My clock', inputKind: 'browser_source', inputSettings: { url: address, width: 1920, height: 1080 }, sceneItemEnabled: true });
    await engine.ask('CreateInput', { sceneName: 'Break', inputName: 'Back soon', inputKind: 'text_ft2_source_v2', inputSettings: { text: 'Back soon' }, sceneItemEnabled: true });
    const background = await engine.ask('CreateInput', { sceneName: 'Break', inputName: 'Background', inputKind: 'color_source_v3', inputSettings: { color: 0xff553311, width: 1280, height: 720 }, sceneItemEnabled: true });
    await engine.ask('SetSceneItemIndex', { sceneName: 'Break', sceneItemId: background.sceneItemId, sceneItemIndex: 0 });
    const mine = await engine.item('My clock');
    await engine.ask('SetSceneItemTransform', { sceneName: first, sceneItemId: mine.sceneItemId, sceneItemTransform: { positionX: 40, positionY: 30, scaleX: 0.5, scaleY: 0.5 } });
    await engine.ask('SetSceneItemLocked', { sceneName: first, sceneItemId: mine.sceneItemId, sceneItemLocked: true });
    await engine.ask('CreateSourceFilter', { sourceName: 'Background', filterName: 'Darker', filterKind: 'color_filter_v2', filterSettings: { brightness: -0.2 } });
    const cameraSource = (await engine.items()).find((i) => i.inputKind === 'ctd_relay_feed_source')?.sourceName;
    await engine.ask('SetInputVolume', { inputName: cameraSource, inputVolumeDb: -9 });
    await bothFeeds();
    await sleep(4000); // the overlay's page draws
    oldPicture = await engine.programPicture();
  }
  const before = await everything(key.secret, !PRO);
  const sessionBefore = await session();
  const oldLoud = count(loud());
  if (!PRO) say(`old version has: scenes ${Object.keys(before.obs.scenes).join(', ')}; sources ${Object.keys(before.obs.inputs).join(', ')}; the API key works: ${before.relay.keyWorks}`);
  say(`the show: ${sessionBefore.status}, auto go-live ${sessionBefore.autoGoLive ? 'on' : 'off'}`);

  const change = async (image, environment, withObs) => {
    const stopping = Date.now();
    execFileSync('docker', ['stop', '-t', '60', relay.containerName], { stdio: 'ignore' });
    const stopMs = Date.now() - stopping;
    cam.kill('SIGKILL');
    const up = await start(image, environment);
    await admin.login('admin', password);
    know(admin.cookie, admin.csrf);
    if (withObs) await obsRuns();
    say(`\n---- ${image}: the one before stopped in ${(stopMs / 1000).toFixed(1)} s, this one answers after ${(up / 1000).toFixed(1)} s${withObs ? ` and its OBS runs after ${((Date.now() - stopping - stopMs) / 1000).toFixed(1)} s` : ''}`);
    cam = camera(ingest.srtUrl); // the address the camera has had all the time
    await cameraOnline(slot);
    if (withObs) await bothFeeds();
  };
  const different = (was, is) => {
    const list = compare(was, is);
    return `${list.length}:\n${list.map((d) => `  ${d}`).join('\n') || '  nothing'}`;
  };

  // ---- the new image on the same data --------------------------------------------------------------------------------
  await change(TO, env, true);
  // Both pictures of CTD OBS are in Relay's inputs now. Nobody pressed anything: the show must not start.
  const states = new Set();
  for (const end = Date.now() + 15_000; Date.now() < end; await sleep(500)) states.add((await session()).status);
  const sessionAfter = await session();
  say(`the show in the 15 s after both of CTD OBS's pictures arrived: ${[...states].join(', ')}; auto go-live ${sessionAfter.autoGoLive ? 'on' : 'off'}`);
  if (states.size !== 1 || !states.has('offline')) throw new Error('THE SHOW WENT LIVE BY ITSELF after the update');
  const after = await everything(key.secret, true);
  const { obs: obsAfter, ...afterWithoutObs } = after;
  say(`\nDIFFERENT AFTER THE UPDATE, ${different(before, PRO ? afterWithoutObs : after)}`);
  if (PRO) say(`\nCTD OBS starts with: ${Object.entries(obsAfter.scenes).map(([name, items]) => `${name} [${items.map((i) => `${i.source} (${i.kind})`).join(', ')}]`).join('; ')}`);
  say(`\nthe guide opens by itself: ${(await admin.get('/api/system/first-start')).show} (has to be false)`);
  say(`overlays as Relay's Studio sees them: ${JSON.stringify((await admin.get('/api/system/video/overlays')).overlays)}`);

  pages = await Pages.open({ base, cookie: admin.cookie, dir: path.join(out, 'pages'), secrets });
  if (oldPicture) pages.keep('program-before', oldPicture);
  pages.keep('program-after', await engine.programPicture());
  await pages.studio();
  await pages.fullObs((await engine.items()).map((i) => i.sourceName));
  await pages.at('studio');
  await pages.openDock();
  await sleep(1500);
  await pages.at('studio-dock');
  await pages.newOverlay('Diagnostic');
  const added = await until(async () => (await engine.items()).find((i) => i.inputKind === 'ctd_overlay_source'), 15_000, 'a new overlay in the old scene');
  await until(async () => (await engine.ctd('GetOverlayState', { sourceName: added.sourceName })).state === 'drawing', 30_000, 'the new overlay to draw');
  await sleep(1500);
  await pages.at('studio-new-overlay-added');
  // The overlay from before: put in by hand in the older version (max), or nowhere yet (pro). Show, in the Studio.
  const show = pages.button('Show my-clock');
  const hide = pages.button('Hide my-clock');
  const byHand = (await engine.items()).find((i) => i.sourceName === 'My clock');
  await show.scrollIntoViewIfNeeded();
  await pages.at('studio-old-overlay-before-show');
  await show.click();
  await hide.waitFor();
  await sleep(2500);
  if (byHand) {
    const now = await engine.items();
    const was = now.find((i) => i.sourceName === 'My clock');
    const own = now.find((i) => i.sourceName === 'my-clock');
    const place = (i) => Object.fromEntries(['positionX', 'positionY', 'alignment', 'rotation', 'scaleX', 'scaleY', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'boundsType', 'width', 'height'].map((k) => [k, round(i.sceneItemTransform[k])]));
    const wrong = [
      ...(own ? compare(place(byHand), place(own)) : ['it is not in the scene']),
      ...(own?.sceneItemEnabled ? [] : ['it is not visible']),
      ...(own?.sceneItemLocked === byHand.sceneItemLocked ? [] : [`locked: ${byHand.sceneItemLocked} -> ${own?.sceneItemLocked}`]),
      ...(own?.sceneItemIndex === was.sceneItemIndex + 1 ? [] : [`it is ${own?.sceneItemIndex} from the bottom, the one by hand ${was.sceneItemIndex}`]),
      ...(was.sceneItemEnabled ? ['the one by hand is still visible'] : []),
    ];
    say(`"Show" of the overlay put in by hand: ${wrong.length ? `NOT IN ITS PLACE: ${wrong.join('; ')}` : `in its place: ${JSON.stringify(place(own))}, locked ${own.sceneItemLocked}, right above it`}`);
    if (wrong.length) failed = new Error('"Show" did not keep the place');
  }
  await pages.at('studio-old-overlay-shown-again');
  pages.keep('program-old-overlay-shown-again', await engine.programPicture());
  say(`the scene after "Show" of my-clock in the Studio: ${(await engine.items()).map((i) => `${i.sourceName} (${i.inputKind}) ${i.sceneItemEnabled ? 'visible' : 'hidden'} at ${Math.round(i.sceneItemTransform.positionX)},${Math.round(i.sceneItemTransform.positionY)} size ${i.sceneItemTransform.scaleX.toFixed(2)}`).join('; ')}`);
  for (const [name, href] of [['status', '/status'], ['library', '/library'], ['settings', '/settings'], ['settings-video', '/settings?tab=video'], ['shows', '/shows']]) {
    await pages.visit(href);
    await pages.at(name);
  }
  say(`\npages: ${pages.faults().join('; ') || 'no errors'}; 500s: ${pages.notes.answers.join(' | ') || 'none'}; console: ${pages.notes.console.join(' | ') || 'nothing'}`);
  say(`\nwarnings and errors in the log, old version:\n${oldLoud.map((l) => `  ${l}`).join('\n') || '  none'}`);
  say(`\nwarnings and errors in the log, new version:\n${count(loud()).map((l) => `  ${l}`).join('\n') || '  none'}`);

  // ---- and back, should somebody have to -----------------------------------------------------------------------------
  const last = await everything(key.secret, true);
  await change(FROM, envBefore, !PRO);
  const back = await everything(key.secret, !PRO);
  const { obs: _, ...lastWithoutObs } = last;
  say(`DIFFERENT AFTER GOING BACK, ${different(PRO ? lastWithoutObs : last, back)}`);
  const sessionBack = await session();
  say(`the show: ${sessionBack.status}, auto go-live ${sessionBack.autoGoLive ? 'on' : 'off'} (before the update: ${sessionBefore.autoGoLive ? 'on' : 'off'})`);
  if (!PRO) pages.keep('program-back-on-the-old-version', await engine.programPicture());
  say(`\nwarnings and errors in the log, back on the old version:\n${count(loud()).map((l) => `  ${l}`).join('\n') || '  none'}`);
  for (const [name, value] of Object.entries({ before, after, last, back })) fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(value, null, 2));
} catch (err) {
  failed = err;
  say(`\nFAILED: ${err.stack ?? err}`);
  say(`\nlast lines of the log:\n${lines.slice(-25).join('\n')}`);
  await pages?.failed('upgrade');
} finally {
  await pages?.close().catch(() => {});
  try {
    execFileSync('docker', ['stop', '-t', '20', relay.containerName], { stdio: 'ignore' });
  } catch { /* gone */ }
  await procs.stopAll();
  try {
    const dir = path.join(dataDir, 'obs', 'ctd-obs', 'logs');
    for (const name of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, name), path.join(out, 'logs', `ctd-obs-${name.replace(/[^\w.-]+/g, '_')}`));
  } catch { /* none */ }
  fs.writeFileSync(path.join(out, 'report.txt'), `${said.join('\n')}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${PRO ? 'A Relay Pro server becomes a Relay Max server' : 'An earlier install gets the new image'}\n\n\`\`\`\n${redact(said.join('\n'), secrets)}\n\`\`\`\n`);
  fs.rmSync(dataDir, { recursive: true, force: true });
  const leaks = scrubArtifacts(out, secrets.filter(Boolean));
  if (leaks.length) {
    console.error(`a secret is still in ${leaks.join(', ')}: the artifacts are thrown away`);
    fs.rmSync(out, { recursive: true, force: true });
    failed ??= new Error('secrets in the artifacts');
  }
}
process.exit(failed ? 1 : 0);
