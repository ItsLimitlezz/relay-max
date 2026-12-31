// What some checks need from inside the server's container, because CTD OBS takes orders, and keeps its log, only there.
// run-sim.sh runs this with docker exec each time sim.mjs asks; it does one thing and prints one line of JSON.
//   node --input-type=module - show <extra feed> [size] < camera.mjs
//       Shows that Relay feed in every camera source of CTD OBS's scenes. Prints the cameras of the current scene, once one of
//       them is to be seen (with a size: once it has that size) or after 30 s, and "log", how long CTD OBS's log is by then. The
//       camera of a new CTD OBS is hidden until it has a feed, and is shown a moment after it was given one.
//   node --input-type=module - log <from> < camera.mjs
//       Prints what the camera sources wrote in CTD OBS's log after that point, and "over", how they read the camera now:
//       a source writes that only when it changes, so it is often said before that point.
//   node --input-type=module - outputs <names> <steady ms> <within ms> < camera.mjs
//       Waits until each of these outputs of CTD OBS (landscape,vertical) was live for so long without a break, or until the time
//       is up. Prints "ok", "after" (ms), "breaks" (how often one that was live stopped being it), "last", what CTD OBS said last,
//       and "memory", what it uses by then (MB).
//   node --input-type=module - canvas on|off < camera.mjs
//       Switches CTD OBS's own vertical canvas on or off (off: Relay makes the vertical from the landscape).
//   node --input-type=module - failover picture < camera.mjs
//       Saves what the camera on program shows as its failure picture, as soon as that is mostly blue. Prints "pictures", all it has.
//   node --input-type=module - failover on <backup>... < camera.mjs
//       Makes a backup scene for each and switches camera failover on with them, in this order, and with the way back. A backup is
//       "green" (nothing but that colour) or an extra feed's camera and what failover should come to say of it (<feed>=down).
//       Prints "was" (was it on before), "program" (the scene on program), what failover says of the camera there ("shown"; or
//       "not on program", when failover has already put a backup on), and "backups" ("scene" and "health" of each), once the shown
//       one was "live" and the others as they should be for 3 s without a break, or after 30 s.
//   node --input-type=module - failover wait <within ms> <scene> < camera.mjs
//       Waits until that scene is on program. Prints "ok", "program", "at" (when it was, ms since 1970) and "said", all that
//       failover wrote in CTD OBS's log.
//   node --input-type=module - failover only <scene> < camera.mjs
//       Leaves failover that one backup scene, and prints "ok" once it has looked at its cameras again.
//   node --input-type=module - failover off <scene> < camera.mjs
//       Puts that scene on program and takes failover, the backup scenes and all failure pictures away again.
// The password is the one Relay wrote for its own use; it is read here and never printed.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const CAMERA_KIND = 'ctd_relay_feed_source';
const [order, ...args] = process.argv.slice(2);
const stop = (why) => {
  console.log(why);
  process.exit(1);
};
setTimeout(() => stop('CTD OBS did not answer within 45 s'), 45000);
process.on('uncaughtException', (e) => stop(`error: ${e.message}`));

// The newest log: CTD OBS starts a new one each time it starts. Every line begins with the time, in UTC.
const logs = execFileSync('find', ['/data', '-path', '*/ctd-obs/logs/*', '-type', 'f']).toString().split('\n').filter(Boolean);
const log = logs.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
if (!log) stop('CTD OBS has no log');
const logLength = () => fs.statSync(log).size;
if (order === 'log') {
  const whole = fs.readFileSync(log);
  const ofCameras = (part) => part.toString().split('\n').filter((l) => l.includes('relay-feed: '));
  const over = ofCameras(whole).findLast((l) => l.includes('playing over '))?.match(/playing over ([^\s(]+)/)[1] ?? 'nothing';
  console.log(JSON.stringify({ over, lines: ofCameras(whole.subarray(Number(args[0]))) }));
  process.exit(0);
}
if (order === 'outputs') {
  const [names, steady, within] = [args[0].split(','), Number(args[1]), Number(args[2])];
  const t0 = Date.now();
  let since = null; // live without a break since then
  let breaks = 0;
  let last = {};
  let memory = 0;
  while (true) {
    const health = await fetch('http://127.0.0.1:4860/healthz', { signal: AbortSignal.timeout(2000) }).then((r) => r.json(), () => ({}));
    last = health.outputs ?? {};
    memory = health.memoryMb ?? 0;
    const now = Date.now();
    const live = names.every((n) => last[n] === 'live');
    if (since !== null && !live) breaks++;
    since = live ? (since ?? now) : null;
    const ok = since !== null && now - since >= steady;
    if (ok || now - t0 >= within) {
      console.log(JSON.stringify({ ok, after: now - t0, breaks, last, memory }));
      process.exit(0);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
if (!['show', 'canvas', 'failover'].includes(order)) stop(`camera.mjs doesn't know "${order}"`);
const [slot, size] = args;

const file = execFileSync('find', ['/data', '-name', 'ws-password', '-type', 'f']).toString().split('\n')[0];
if (!file) stop('no control password: is CTD OBS on?');
const password = fs.readFileSync(file, 'utf8').trim();
const sha = (s) => createHash('sha256').update(s).digest('base64');

const ws = new WebSocket('ws://127.0.0.1:4455', 'obswebsocket.json');
const waiting = new Map();
let id = 0;
const ask = (requestType, requestData = {}) =>
  new Promise((resolve, reject) => {
    const requestId = String(++id);
    waiting.set(requestId, (d) => (d.requestStatus.result ? resolve(d.responseData) : reject(new Error(`${requestType} refused (${d.requestStatus.code})`))));
    ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
  });
await new Promise((resolve, reject) => {
  ws.onerror = () => reject(new Error("cannot connect to CTD OBS's control port"));
  ws.onmessage = (e) => {
    const { op, d } = JSON.parse(e.data);
    if (op === 0) {
      const a = d.authentication;
      ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0, ...(a ? { authentication: sha(sha(password + a.salt) + a.challenge) } : {}) } }));
    } else if (op === 2) resolve();
    else if (op === 7) waiting.get(d.requestId)?.(d);
  };
});

if (order === 'canvas') {
  const { responseData: r } = await ask('CallVendorRequest', { vendorName: 'aitum-vertical-canvas', requestType: 'set_enabled', requestData: { enabled: args[0] === 'on' } });
  console.log(JSON.stringify({ ok: r?.success === true, error: r?.error ?? '' }));
  process.exit(0);
}

if (order === 'failover') {
  const BACKUP = 'Sim backup';
  const failover = async (what, requestData = {}) => {
    const { responseData: r } = await ask('CallVendorRequest', { vendorName: 'ctd', requestType: what, requestData });
    if (!r?.ok) stop(`${what}: ${r?.error ?? 'no answer'}`);
    return r;
  };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const programScene = async () => (await ask('GetCurrentProgramScene')).currentProgramSceneName;
  const camerasOf = (now, scene) => {
    const its = now.allScenes.find((s) => s.name === scene)?.cameras.map((c) => c.name) ?? [];
    return now.cameras.filter((c) => its.includes(c.source));
  };
  const [what, ...rest] = args;
  if (what === 'picture') {
    const { source } = camerasOf(await failover('GetFailover'), await programScene())[0] ?? stop('there is no camera on program');
    const set = async (change) => (await failover('SetFailover', { cameras: [{ source, picture: change }] })).cameras.find((c) => c.source === source).pictures;
    let pictures = [];
    for (let i = 0; i < 20 && !pictures.length; i++) {
      pictures = await set('save');
      const rgb = Buffer.from((await failover('GetFailoverPicture', { source, id: pictures.at(-1).id })).rgb, 'base64');
      const mean = [0, 1, 2].map((k) => rgb.filter((_, n) => n % 3 === k).reduce((sum, v) => sum + v, 0) / (rgb.length / 3));
      if (mean[2] - Math.max(mean[0], mean[1]) > 60) break;
      pictures = await set('clear'); // it still shows the camera
      await pause(500);
    }
    console.log(JSON.stringify({ source, pictures }));
  } else if (what === 'on') {
    const { enabled: was } = await failover('GetFailover');
    const program = await programScene();
    const { baseWidth, baseHeight } = await ask('GetVideoSettings');
    const backups = rest.map((r, n) => ({ scene: `${BACKUP} ${n + 1}`, feed: r.split('=')[0], health: r.split('=')[1] ?? '' }));
    for (const { scene: sceneName, feed } of backups) {
      const [inputKind, inputSettings] = feed === 'green' ? ['color_source_v3', { color: 0xff00ff00, width: 1920, height: 1080 }] : [CAMERA_KIND, { profile: 'default', feed: `guest/${feed}` }];
      await ask('CreateScene', { sceneName });
      const { sceneItemId } = await ask('CreateInput', { sceneName, inputName: `${sceneName}: picture`, inputKind, inputSettings });
      // "Fit to screen", as a person does it: at its own size a camera fills only a part of a bigger canvas, and shows() sees no backup.
      await ask('SetSceneItemTransform', { sceneName, sceneItemId, sceneItemTransform: { positionX: 0, positionY: 0, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: baseWidth, boundsHeight: baseHeight } });
    }
    let now = await failover('SetFailover', { enabled: true, returnWhenBack: true, scenes: backups.map((b) => ({ name: b.scene })) });
    const health = (scene) => [...new Set(camerasOf(now, scene).map((c) => c.health))].join(', ');
    // A camera that was just given another feed is "live" from the one before for a moment, and then lost until the new one is there.
    let shown = '';
    for (let i = 0, steady = 0; i < 60 && steady < 6; i++) {
      await pause(500);
      now = await failover('GetFailover');
      shown = (await programScene()) === program ? health(program) : 'not on program';
      steady = shown === 'live' && backups.every((b) => health(b.scene) === b.health) ? steady + 1 : 0;
    }
    console.log(JSON.stringify({ was, program, shown, backups: backups.map((b) => ({ scene: b.scene, health: health(b.scene) })) }));
  } else if (what === 'wait') {
    const [within, ...name] = rest;
    const scene = name.join(' ');
    const end = Date.now() + Number(within);
    const { lastAtMs: before } = await failover('GetFailover');
    let program = await programScene();
    while (program !== scene && Date.now() < end) {
      await pause(100);
      program = await programScene();
    }
    const at = Date.now();
    for (let i = 0; i < 15 && program === scene && (await failover('GetFailover')).lastAtMs === before; i++) await pause(200); // it says so just after
    const said = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('[CTD] failover: ')).map((l) => l.split('failover: ')[1]);
    console.log(JSON.stringify({ ok: program === scene, program, at, said }));
  } else if (what === 'only') {
    await failover('SetFailover', { scenes: [{ name: rest.join(' ') }] });
    await pause(1500); // it looks twice a second
    console.log(JSON.stringify({ ok: true }));
  } else if (what === 'off') {
    const { cameras } = await failover('GetFailover');
    await failover('SetFailover', { enabled: false, returnWhenBack: false, scenes: [], cameras: cameras.filter((c) => c.picture).map((c) => ({ source: c.source, picture: 'clear' })) });
    await ask('SetCurrentProgramScene', { sceneName: rest.join(' ') });
    await pause(1000);
    for (const { sceneName } of (await ask('GetSceneList')).scenes.filter((s) => s.sceneName.startsWith(BACKUP))) {
      await ask('RemoveInput', { inputName: `${sceneName}: picture` }).catch(() => {});
      await ask('RemoveScene', { sceneName }).catch(() => {});
    }
    console.log(JSON.stringify({ ok: true }));
  } else stop(`camera.mjs doesn't know "failover ${what}"`);
  process.exit(0);
}

const cameras = (await ask('GetInputList')).inputs.filter((i) => i.unversionedInputKind === CAMERA_KIND);
if (!cameras.length) stop('CTD OBS has no camera source to use');
for (const c of cameras) await ask('SetInputSettings', { inputUuid: c.inputUuid, inputSettings: { profile: 'default', feed: `guest/${slot}` } });

// Until its first picture arrives the source shows a placeholder of another size, so wait for the camera's own size.
const look = async () => {
  const { currentProgramSceneName: sceneName } = await ask('GetCurrentProgramScene');
  const { sceneItems } = await ask('GetSceneItemList', { sceneName });
  return sceneItems
    .filter((i) => i.inputKind === CAMERA_KIND)
    .map(({ sceneItemEnabled: visible, sceneItemTransform: t }) => ({
      source: `${Math.round(t.sourceWidth)}x${Math.round(t.sourceHeight)}`,
      drawn: `${Math.round(t.boundsWidth || t.width)}x${Math.round(t.boundsHeight || t.height)}`,
      visible,
    }));
};
let shown = await look();
for (let i = 0; i < 30 && !shown.some((s) => s.visible && (!size || s.source === size)); i++) {
  await new Promise((r) => setTimeout(r, 1000));
  shown = await look();
}
console.log(JSON.stringify({ cameras: cameras.length, shown, log: logLength() }));
process.exit(0);
