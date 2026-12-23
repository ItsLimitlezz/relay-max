#!/usr/bin/env node
// CTD Live Server Pro (Relay Max) end to end: the whole product, black box, over HTTP only.
//
//   FFmpeg camera ──SRT + passphrase──▶ Relay (MediaMTX) extra feed
//        ──loopback SRT (pull link)──▶ CTD OBS (server mode) composites landscape + vertical
//        ──loopback SRT + passphrase──▶ the profile's own Landscape / Vertical inputs
//        ──Relay restream──▶ local RTMP sinks (test targets, never a platform) ── ffprobe
//   + the Live-app OBS socket reaches the local OBS (GetSceneList)
//   + /obs/ loads signed in and is refused without
//   + killing the OBS child doesn't stop the restream, and the child comes back
//   + the built image's own pages in a browser: the set-up guide, an overlay in the picture, the Studio
//
// Steps the product doesn't have yet are PENDING (with the reason), not failed, unless E2E_STRICT=1.
// See e2e/README.md for the settings. Exit code: 0 pass, 1 fail.

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { obsSession } from './lib/obsws.mjs';
import { RelayClient, setupCodeFrom, startRelay, writeSecret } from './lib/relay.mjs';
import { RtmpSink } from './lib/sink.mjs';
import { Pages } from './lib/pages.mjs';
import * as studio from './lib/studio.mjs';
import { CAMERA, README, readme } from './lib/readme.mjs';
import { avSummary, exited, ffprobe, freeTcpPort, freeUdpPort, Procs, redact, scrubArtifacts, sleep, Steps, until } from './lib/util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const env = process.env;

const MODE = env.E2E_MODE || (env.E2E_IMAGE ? 'image' : 'source');
const STRICT = env.E2E_STRICT === '1';
const RELAY_DIR = path.resolve(env.E2E_RELAY_DIR || path.join(ROOT, 'relay-pro', 'relay'));
const TOOLS = path.resolve(env.E2E_TOOLS_DIR || path.join(RELAY_DIR, 'tools'));
const FFMPEG = env.FFMPEG_BIN || path.join(TOOLS, 'ffmpeg');
const FFPROBE = env.FFPROBE_BIN || path.join(path.dirname(FFMPEG), 'ffprobe');
const MEDIAMTX = env.MEDIAMTX_BIN || path.join(TOOLS, 'mediamtx');
const ARTIFACTS = path.resolve(env.E2E_ARTIFACTS || path.join(HERE, 'artifacts', MODE));
const HOLD_SEC = Number(env.E2E_HOLD_SEC || 8);
const SIZE = env.E2E_SIZE === '1080p' ? '1080p' : '720p';
const DIMS = SIZE === '1080p' ? { land: [1920, 1080], vert: [1080, 1920] } : { land: [1280, 720], vert: [720, 1280] };
const OVERALL_TIMEOUT_MS = Number(env.E2E_TIMEOUT_SEC || 600) * 1000;
const PROFILE = 'default';
const CAMERA_NAME = 'Main camera';

/** Which CTD OBS stand-in: e2e (ours, default), r5 (relay-pro's relay/tools/ctd-obs-stub once merged), or a path. */
function obsStubEntry() {
  const want = env.E2E_OBS_STUB || 'e2e';
  const ours = path.join(HERE, 'stub', 'ctd-obs-stub.mjs');
  if (want === 'e2e') return ours;
  if (want === 'r5' || want === 'auto') {
    const dir = path.join(RELAY_DIR, 'tools', 'ctd-obs-stub');
    for (const f of ['ctd-obs-stub.mjs', 'main.mjs', 'index.mjs', 'main.js', 'index.js']) if (fs.existsSync(path.join(dir, f))) return path.join(dir, f);
    if (want === 'r5') throw new Error(`E2E_OBS_STUB=r5 but no stub entry in ${dir}`);
    return ours;
  }
  return path.resolve(want);
}

// ------------------------------------------------------------------------------------------------
fs.rmSync(ARTIFACTS, { recursive: true, force: true });
fs.mkdirSync(path.join(ARTIFACTS, 'logs'), { recursive: true });
const secrets = []; // every secret the run learns: masked in logs, reports and errors
const procs = new Procs(path.join(ARTIFACTS, 'logs'), secrets);
const steps = new Steps({ strict: STRICT });
const report = { mode: MODE, strict: STRICT, size: SIZE, startedAt: new Date().toISOString(), relay: {}, obs: {}, samples: [], sinks: {}, steps: steps.results, timings: {} };
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-e2e-'));
let relay = null;
let harnessObs = null; // the stub when the harness supervises it (Relay doesn't yet)
let pages = null; // the browser, once step 3g opened it

const mark = (k, t0) => (report.timings[k] = Date.now() - t0);

async function main() {
  const t0 = Date.now();
  for (const [what, bin] of [['ffmpeg', FFMPEG], ['ffprobe', FFPROBE]]) {
    if (!fs.existsSync(bin)) throw new Error(`${what} not found at ${bin}: run \`npm run setup-tools\` in relay-pro/relay or set ${what.toUpperCase()}_BIN`);
  }
  if (MODE === 'source' && !fs.existsSync(path.join(RELAY_DIR, 'server', 'src', 'index.ts'))) throw new Error(`Relay source not found in ${RELAY_DIR} (git submodule update --init relay-pro)`);
  if (MODE === 'image' && !env.E2E_IMAGE) throw new Error('E2E_MODE=image needs E2E_IMAGE');

  // ---- ports, sinks ----------------------------------------------------------------------------
  const [webPort, rtmpPort, apiPort, hlsPort, overlayPort, obsWebPort, obsWsPort, sinkLandPort, sinkVertPort, internalPort] = await Promise.all(Array.from({ length: 10 }, freeTcpPort));
  const srtPort = await freeUdpPort();
  const base = `http://127.0.0.1:${webPort}`;
  report.ports = { webPort, rtmpPort, srtPort, obsWebPort, obsWsPort };
  const sinkDir = path.join(ARTIFACTS, 'sinks');
  const sinks = {
    landscape: new RtmpSink({ procs, ffmpeg: FFMPEG, name: 'landscape', port: sinkLandPort, dir: sinkDir }).start(),
    vertical: new RtmpSink({ procs, ffmpeg: FFMPEG, name: 'vertical', port: sinkVertPort, dir: sinkDir }).start(),
  };

  // ---- CTD OBS: what Relay is told, and where the stub's files go ------------------------------------
  const obsDataDir = path.join(dataDir, 'obs');
  const obsCmd = obsStubEntry();
  const obsEnv = {
    CTD_OBS_WEB_PORT: String(obsWebPort),
    CTD_OBS_WS_PORT: String(obsWsPort),
    CTD_OBS_WEB_BASE_PATH: '/obs',
    CTD_OBS_STUB_SIZE: SIZE,
  };
  report.obs.entry = path.relative(ROOT, obsCmd);

  // ---- Relay Pro ---------------------------------------------------------------------------------
  const relayEnv = {
    TLS_MODE: 'off', WEB_PORT: String(webPort), HTTP_PORT: '0',
    RTMP_PORT: String(rtmpPort), SRT_PORT: String(srtPort), SRTLA_PORT: '0',
    MEDIAMTX_API_PORT: String(apiPort), MEDIAMTX_HLS_PORT: String(hlsPort),
    OVERLAY_PORT: String(overlayPort), RELAY_INTERNAL_PORT: String(internalPort),
    MEDIAMTX_BIN: MEDIAMTX, FFMPEG_BIN: FFMPEG,
    WEB_DIR: path.join(dataDir, 'no-web'), // the API is what's tested; the SPA would answer unknown paths
    LOG_LEVEL: 'info',
    // This Relay is Relay Max (the image sets it itself; from source it is said here). Without it Relay is Relay Pro
    // and has no CTD OBS at all.
    RELAY_EDITION: 'max',
    // Server mode (contract): Relay supervises CTD OBS when it knows how. Harmless for a Relay that doesn't.
    RELAY_PRO_OBS: '1',
    CTD_OBS_COMMAND: `${process.execPath} ${obsCmd}`,
    ...obsEnv,
  };
  // Relay Pro's supervisor (relay-pro `max`, R1) reads RELAY_PRO_OBS_CMD (one program: no shell, no arguments) and
  // RELAY_PRO_OBS_WEB_PORT / RELAY_PRO_OBS_WS_PORT; its own CTD_OBS_* values win over the ones above.
  relayEnv.RELAY_PRO_OBS_WEB_PORT = String(obsWebPort);
  relayEnv.RELAY_PRO_OBS_WS_PORT = String(obsWsPort);
  if (MODE !== 'image') {
    const sq = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
    const launcher = path.join(dataDir, 'ctd-obs-stub-launcher.sh');
    fs.writeFileSync(launcher, `#!/bin/sh\nFFMPEG_BIN=${sq(FFMPEG)}; FFMPEG_PATH=${sq(FFMPEG)}; export FFMPEG_BIN FFMPEG_PATH\nexec ${sq(process.execPath)} ${sq(obsCmd)} "$@"\n`, { mode: 0o755 });
    relayEnv.RELAY_PRO_OBS_CMD = launcher;
  }
  if (MODE === 'image') {
    // CTD OBS's fresh-profile settings (canvas sizes, fps, bitrates, x264 preset; ctd-obs-plugin #85), passed through
    // when set: the E2E workflow uses a light profile on its 2-core runner. Relay passes CTD_OBS_* on to the child.
    for (const [k, v] of Object.entries(process.env)) if (k.startsWith('CTD_OBS_FRESH_') && v) relayEnv[k] = v;
    delete relayEnv.CTD_OBS_COMMAND; // the image's own CTD OBS
    delete relayEnv.CTD_OBS_STUB_SIZE;
  }
  const relayLines = [];
  const password = crypto.randomBytes(18).toString('base64url');
  secrets.push(password);

  const admin = new RelayClient(base);
  await steps.run('0', `Relay Pro starts (${MODE === 'image' ? env.E2E_IMAGE : 'from source'}) and first-run setup signs the admin in`, async () => {
    relay = startRelay({ mode: MODE, procs, relayDir: RELAY_DIR, image: env.E2E_IMAGE, env: relayEnv, dataDir, onLine: (l) => relayLines.length < 5000 && relayLines.push(l) });
    const t = Date.now();
    await until(async () => {
      if (relay.exitCode !== null) throw Object.assign(new Error(`Relay exited (${relay.exitCode}): ${relay.tail.slice(-5).join(' | ')}`), { fatal: true });
      const r = await fetch(`${base}/api/setup/status`);
      return r.ok;
    }, 120_000, 'Relay to answer').catch((e) => {
      throw new Error(relay.exitCode !== null ? `Relay exited (${relay.exitCode}): ${relay.tail.slice(-5).join(' | ')}` : e.message);
    });
    mark('relayBootMs', t);
    const code = await setupCodeFrom(relayLines, 30_000);
    secrets.push(code);
    const me = await admin.setup(code, 'admin', password);
    secrets.push(admin.cookie, admin.csrf);
    const health = await (await fetch(`${base}/healthz`)).json();
    report.relay.health = health;
    // No session starts by itself when the feeds come up: the run decides when (test mode first).
    await admin.put(`/api/session/auto?profile=${PROFILE}`, { autoGoLive: false });
    return { summary: `Relay ${health.version ?? '?'} up in ${(report.timings.relayBootMs / 1000).toFixed(1)} s, admin ${me.user?.username}, studio ${health.studio ?? 'n/a'}` };
  });

  // SRT addresses Relay hands out (all carry the passphrase).
  const passphrase = (await admin.get('/api/srt/encryption')).passphrase;
  if (!passphrase) throw new Error('SRT encryption is off: the test needs it on (the default)');
  secrets.push(passphrase, encodeURIComponent(passphrase));
  const ingest = await admin.get(`/api/ingest?profile=${PROFILE}`);
  const feedSrt = Object.fromEntries(ingest.feeds.map((f) => [f.feed, f.srtUrl]));
  for (const f of ingest.feeds) secrets.push(f.streamKey, f.streamKey?.split('key=')[1]);

  // ---- 1. the camera --------------------------------------------------------------------------------
  const H264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-bf', '0', '-g', '60', '-pix_fmt', 'yuv420p', '-b:v', '2500k'];
  const H265 = ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:keyint=30:bframes=0', '-pix_fmt', 'yuv420p', '-b:v', '800k'];
  /** FFmpeg as a camera that sends to `url`: a test pattern with a tone, or what else there is to see. */
  const cameraArgs = (url, { picture = ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30'], filter = [], video = H264 } = {}) => [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-re', ...picture, '-f', 'lavfi', '-i', 'sine=frequency=700:sample_rate=48000', ...filter,
    ...video, '-c:a', 'aac', '-b:a', '128k', '-pkt_size', '1316', '-f', 'mpegts', url,
  ];
  /** The address of a feed as the set-up guide gives it to a camera's app: without latency=, which an app counts in milliseconds. */
  const forApp = (ingest) => {
    secrets.push(ingest.streamKey, ingest.streamKey?.split('key=')[1]);
    if (!ingest.srtUrl?.includes('passphrase=')) throw new Error('the camera SRT address has no passphrase');
    return ingest.srtUrl.replace(/&latency=\d+/, '');
  };
  let slot = null;
  let address = null;
  await steps.run('1', 'camera: an FFmpeg stand-in publishes SRT with the passphrase to a feed (and is refused without it)', async () => {
    const t = Date.now();
    const made = await admin.post(`/api/profiles/${PROFILE}/guest-feeds`, { name: CAMERA_NAME });
    slot = made.guestFeed?.slot ?? made.slot;
    address = forApp(made.ingest ?? (await admin.get(`/api/profiles/${PROFILE}/guest-feeds/${slot}/ingest`)));
    const args = (url) => cameraArgs(url, README ? { picture: CAMERA.input, filter: CAMERA.filter } : {});
    // Without the passphrase: MediaMTX refuses it (FFmpeg gives up).
    const bare = address.replace(/&passphrase=[^&]*/, '');
    const refused = procs.start('camera-no-passphrase', FFMPEG, ['-t', '6', ...args(bare)]);
    const code = await exited(refused, 20_000);
    if (code === 0) throw new Error('a camera without the passphrase was accepted');
    const camera = procs.start('camera', FFMPEG, args(address));
    report.camera = { pid: camera.pid };
    const g = await until(async () => {
      if (camera.exitCode !== null) throw new Error(`camera exited: ${camera.tail.slice(-3).join(' | ')}`);
      const list = await admin.get(`/api/profiles/${PROFILE}/guest-feeds`);
      const it = (list.guestFeeds ?? list).find((x) => x.slot === slot);
      return it && (it.online || it.state?.online) && (it.video || it.state?.video) ? it : null;
    }, 30_000, 'the camera feed online');
    mark('cameraOnlineMs', t);
    const v = g.video ?? g.state?.video;
    return { summary: `extra feed online: ${v?.codec} ${v?.width}x${v?.height}, refused without the passphrase (exit ${code})` };
  });

  // ---- 2. CTD OBS reads it and composites -----------------------------------------------------------
  let supervisedByRelay = false;
  const obsHealth = async () => {
    const r = await fetch(`http://127.0.0.1:${obsWebPort}/healthz`, { signal: AbortSignal.timeout(2000) });
    return r.ok ? r.json() : null;
  };
  const relayObsStatus = async () => {
    const h = await (await fetch(`${base}/healthz`)).json().catch(() => ({}));
    if (h && 'obs' in h) return h.obs;
    const r = await admin.raw('GET', '/api/system/obs');
    return r.ok ? r.json() : null;
  };
  await steps.run('2', 'CTD OBS (server mode) reads the camera over loopback and composites landscape + vertical', async () => {
    const t = Date.now();
    const pull = await admin.put(`/api/profiles/${PROFILE}/guest-feeds/${slot}/pull`, { enabled: true });
    if (!pull.srtUrl) throw new Error('no SRT pull link for the camera feed');
    secrets.push(...[...pull.srtUrl.matchAll(/key=([^&:]+)/g)].map((m) => m[1]));
    const loopback = (u) => u.replace(/^srt:\/\/[^:/?]+/, 'srt://127.0.0.1');
    // What the CTD Relay Feed source gets from Relay in the real thing; the stub reads it from its data dir.
    // The two outputs here are the profile's own addresses: a stand-in that Relay runs with the built-in
    // connection asks Relay for its own instead (an input marked as fed by CTD OBS (server) takes that
    // key only), and uses these only for an input Relay gives it no address for.
    writeSecret(path.join(obsDataDir, 'stub-media.json'), JSON.stringify({ input: loopback(pull.srtUrl), landscape: loopback(feedSrt.landscape), vertical: loopback(feedSrt.vertical) }));
    fs.chmodSync(obsDataDir, 0o700);

    const status = await relayObsStatus();
    supervisedByRelay = !!status && status.state !== 'disabled';
    report.obs.supervisedByRelay = supervisedByRelay;
    report.obs.relayStatus = status;
    if (!supervisedByRelay) {
      // Relay Pro has no CTD OBS supervisor yet (relay-pro `max`): the harness runs the child the way the
      // contract says Relay will (same env, loopback ports, restart with backoff).
      const wsPassword = crypto.randomBytes(24).toString('base64url');
      secrets.push(wsPassword);
      const pwFile = path.join(dataDir, 'obs-config', 'ws-password');
      writeSecret(pwFile, wsPassword);
      harnessObs = { password: wsPassword, restarts: 0, child: null, stopped: false };
      const childEnv = {
        ...process.env, ...obsEnv, FFMPEG_BIN: FFMPEG,
        CTD_OBS_SUPERVISED: '1', CTD_OBS_DATA_DIR: obsDataDir, CTD_OBS_WS_PASSWORD_FILE: pwFile,
        CTD_OBS_IDENTITY_FILE: path.join(dataDir, 'overlay-config', 'relay-identity.key'),
      };
      const spawnObs = () => {
        if (harnessObs.stopped) return;
        harnessObs.child = procs.start('ctd-obs', process.execPath, [obsCmd], { env: childEnv });
        harnessObs.child.on('exit', () => {
          if (harnessObs.stopped) return;
          harnessObs.restarts++;
          setTimeout(spawnObs, 1000);
        });
      };
      spawnObs();
    }
    const h = await until(async () => {
      const x = await obsHealth();
      return x?.obs === 'running' && x.outputs?.landscape && x.outputs?.vertical ? x : null;
    }, 60_000, 'CTD OBS /healthz: running with both outputs');
    mark('obsRunningMs', t);
    report.obs.healthAtStart = h;
    return { summary: `${supervisedByRelay ? 'supervised by Relay' : 'supervised by the harness (Relay has no CTD OBS supervisor yet)'}; healthz obs=${h.obs} fps=${h.fps} cpu=${h.cpu}% skipped=${h.skippedFrames}` };
  });
  if (!supervisedByRelay) {
    await steps.run('2b', 'Relay Pro supervises CTD OBS (RELAY_PRO_OBS=1) and shows its health', async (pending) => pending('relay-pro has no CTD OBS supervisor yet (no `obs` on /healthz, no /api/system/obs)'));
  }

  // Sample OBS health for the report (fps, cpu, skipped frames) every 2 s for the rest of the run.
  const sampler = setInterval(async () => {
    const h = await obsHealth().catch(() => null);
    report.samples.push({ t: Date.now() - t0, obs: h?.obs ?? 'unreachable', fps: h?.fps ?? 0, cpu: h?.cpu ?? 0, skippedFrames: h?.skippedFrames ?? 0 });
  }, 2000);

  // ---- 3. the outputs are the profile's inputs ------------------------------------------------------
  const session = () => admin.get(`/api/session?profile=${PROFILE}`);
  await steps.run('3', "CTD OBS's outputs go back into the profile's own Landscape and Vertical inputs", async () => {
    const t = Date.now();
    // The real CTD OBS composites in software on a 2-core runner: it gets longer than the stand-in.
    const wait = MODE === 'image' ? 120_000 : 45_000;
    let s;
    try {
      s = await until(async () => {
        const x = await session();
        const f = Object.fromEntries(x.feeds.map((y) => [y.feed, y]));
        return f.landscape?.online && f.landscape.video && f.vertical?.online && f.vertical.video ? x : null;
      }, wait, 'both profile feeds online');
    } catch (err) {
      // Say why, from both sides: what CTD OBS reports for its outputs, and what Relay sees of them.
      const h = await obsHealth().catch(() => null);
      const local = await admin.raw('GET', `/api/obs-local/${PROFILE}`).then(async (r) => (r.ok ? (await r.json()).inputs : { status: r.status })).catch(() => null);
      const x = await session().catch(() => null);
      const seen = { ctdObsHealth: h ? { ok: h.ok, obs: h.obs, outputs: h.outputs, outputReasons: h.outputReasons, fps: h.fps, cpu: h.cpu, skippedFrames: h.skippedFrames } : null, relayObsLocal: local, relayFeeds: x?.feeds?.map((y) => ({ feed: y.feed, online: y.online, video: y.video ?? null })) ?? null };
      report.obs.atFeedsTimeout = seen;
      throw new Error(`${err.message}; CTD OBS /healthz: ${JSON.stringify(seen.ctdObsHealth)}; Relay /api/obs-local: ${JSON.stringify(seen.relayObsLocal)}; Relay feeds: ${JSON.stringify(seen.relayFeeds)}`);
    }
    mark('feedsOnlineMs', t);
    const f = Object.fromEntries(s.feeds.map((y) => [y.feed, y]));
    const got = (x) => `${x.video.codec} ${x.video.width}x${x.video.height}`;
    if (MODE === 'image') {
      // The real CTD OBS sends its own canvas sizes (nothing here sets them): landscape must be wider
      // than tall and vertical taller than wide; the sizes are recorded and used for the later checks.
      if (!(f.landscape.video.width > f.landscape.video.height)) throw new Error(`landscape input is ${got(f.landscape)}: not landscape`);
      if (!(f.vertical.video.height > f.vertical.video.width)) throw new Error(`vertical input is ${got(f.vertical)}: not vertical`);
      // Where the vertical comes from. Without a graphics card (software rendering) CTD OBS's vertical canvas is off
      // by default and Relay makes the vertical input from landscape (Relay-Pro #15): CTD OBS doesn't publish it, and
      // Relay's verticalFromLandscape runs. With the canvas on, both come from CTD OBS as before.
      const h = await obsHealth().catch(() => null);
      const verticalByRelay = h?.verticalCanvas === false;
      report.obs.vertical = { renderer: h?.renderer ?? null, verticalCanvas: h?.verticalCanvas ?? null, from: verticalByRelay ? 'relay' : 'ctd-obs' };
      if (verticalByRelay) {
        const sys = await admin.raw('GET', '/api/system/obs').then((r) => (r.ok ? r.json() : null)).catch(() => null);
        if (sys?.verticalFromLandscape?.state !== 'running') throw new Error(`CTD OBS's vertical canvas is off, but Relay's verticalFromLandscape is ${JSON.stringify(sys?.verticalFromLandscape ?? null)}, not running`);
        const local = await admin.raw('GET', `/api/obs-local/${PROFILE}`).then(async (r) => (r.ok ? (await r.json()).inputs : null)).catch(() => null);
        if (local?.vertical?.publishing === true) throw new Error('CTD OBS publishes the vertical input although its vertical canvas is off');
      }
      // Sizes asked for with CTD_OBS_FRESH_* (a fresh data dir) must be the sizes that arrive (the vertical only when
      // CTD OBS makes it).
      for (const [feed, key] of [['landscape', 'CTD_OBS_FRESH_LANDSCAPE'], ...(verticalByRelay ? [] : [['vertical', 'CTD_OBS_FRESH_VERTICAL']])]) {
        const want = /^(\d+)x(\d+)$/.exec(process.env[key] ?? '');
        if (want && (f[feed].video.width !== Number(want[1]) || f[feed].video.height !== Number(want[2]))) {
          throw new Error(`${feed} input is ${got(f[feed])}, expected ${want[0]} (${key})`);
        }
      }
      DIMS.land = [f.landscape.video.width, f.landscape.video.height];
      DIMS.vert = [f.vertical.video.width, f.vertical.video.height];
    } else {
      if (f.landscape.video.width !== DIMS.land[0] || f.landscape.video.height !== DIMS.land[1]) throw new Error(`landscape input is ${got(f.landscape)}, expected ${DIMS.land.join('x')}`);
      if (f.vertical.video.width !== DIMS.vert[0] || f.vertical.video.height !== DIMS.vert[1]) throw new Error(`vertical input is ${got(f.vertical)}, expected ${DIMS.vert.join('x')}`);
    }
    report.feeds = s.feeds;
    const from = report.obs.vertical?.from === 'relay' ? ' (made by Relay from landscape: no vertical canvas in CTD OBS)' : '';
    return { summary: `landscape ${got(f.landscape)}, vertical ${got(f.vertical)}${from}` };
  });

  // ---- 3s. the vertical canvas switched off live ------------------------------------------------------------------
  // Only when CTD OBS makes the vertical (a GPU, or CTD_OBS_FRESH_VERTICAL_CANVAS=on): turning its vertical canvas off
  // over obs-websocket (vendor aitum-vertical-canvas, set_enabled) must show in its /healthz within 5 s, and Relay must
  // take the vertical input over (verticalFromLandscape running, and the vertical feed online from a publisher that
  // came after the switch: Relay may report "running" while CTD OBS's old vertical is still on the input).
  // E2E_VERTICAL_SWITCH_AFTER_MS (default 0): switch only once both inputs have been online that long. 0 switches in
  // CTD OBS's first seconds; ~10000 is a switch later in a show, which takes another path in Relay.
  await steps.run('3s', "the vertical canvas switched off live: CTD OBS reports it and Relay makes the vertical", async (pending) => {
    if (MODE !== 'image' || report.obs.vertical?.from !== 'ctd-obs') pending('CTD OBS has no vertical canvas on here (software rendering): nothing to switch off');
    const password = fs.readFileSync(path.join(dataDir, 'obs-config', 'ws-password'), 'utf8').trim();
    const after = Number(env.E2E_VERTICAL_SWITCH_AFTER_MS ?? 0);
    if (after > 0) {
      let up = null;
      await until(async () => {
        const x = await session();
        const both = ['landscape', 'vertical'].every((f) => x.feeds.find((y) => y.feed === f)?.online);
        up = both ? (up ?? Date.now()) : null;
        return both && Date.now() - up >= after;
      }, after + 60_000, `both inputs online for ${after} ms before the switch`);
    }
    const t = Date.now();
    const r = await obsSession(`ws://127.0.0.1:${obsWsPort}`, {
      password,
      requests: [{ requestType: 'CallVendorRequest', requestData: { vendorName: 'aitum-vertical-canvas', requestType: 'set_enabled', requestData: { enabled: false } } }],
    });
    const st = r.responses[0]?.requestStatus;
    if (!st?.result) throw new Error(`set_enabled {enabled:false} failed: ${JSON.stringify(st)}`);
    // The landscape must not drop while the vertical switches off (ctd-obs #110: one SRT output closing no longer shuts
    // libsrt down for the other). Every sample until Relay's vertical is online: Relay's landscape input online, and
    // CTD OBS's landscape output not reconnecting.
    const landscapeDrops = [];
    const sampleLandscape = async (x) => {
      const sess = await session().catch(() => null);
      const feed = sess?.feeds?.find((y) => y.feed === 'landscape');
      if (x?.outputs?.landscape === 'reconnecting' || (sess && !feed?.online)) {
        landscapeDrops.push({ atMs: Date.now() - t, output: x?.outputs?.landscape ?? null, input: feed ? feed.online : null });
      }
    };
    let lastHealth = null;
    await until(async () => {
      const x = await obsHealth().catch(() => null);
      lastHealth = x;
      await sampleLandscape(x);
      return x?.verticalCanvas === false && x.outputs?.vertical === 'off' ? x : null;
    }, Number(env.E2E_VERTICAL_SWITCH_MS ?? 5_000), "CTD OBS's /healthz: verticalCanvas false and the vertical output off").catch((err) => {
      throw new Error(`${err.message}; last /healthz: ${JSON.stringify(lastHealth && { verticalCanvas: lastHealth.verticalCanvas, outputs: lastHealth.outputs, renderer: lastHealth.renderer })}; vendor answer: ${JSON.stringify(r.responses[0]?.responseData ?? null)}`);
    });
    const healthMs = Date.now() - t;
    const v = await until(async () => {
      const sys = await admin.raw('GET', '/api/system/obs').then((y) => (y.ok ? y.json() : null)).catch(() => null);
      if (sys?.verticalFromLandscape?.state !== 'running') return null;
      await sampleLandscape(await obsHealth().catch(() => null));
      const x = await session();
      const v = x.feeds.find((y) => y.feed === 'vertical');
      // the publisher on the input must be one that came after the switch (Relay's), not CTD OBS's old vertical
      return v?.online && v.video && Date.parse(v.since) > t ? v : null;
    }, 30_000, "Relay's verticalFromLandscape running and the vertical input online from a publisher newer than the switch");
    if (landscapeDrops.length) throw new Error(`the landscape dropped while the vertical switched off: ${JSON.stringify(landscapeDrops.slice(0, 5))}`);
    DIMS.vert = [v.video.width, v.video.height]; // the later steps expect Relay's vertical now
    report.obs.vertical = { ...report.obs.vertical, switchedOffLive: true, from: 'relay' };
    return { summary: `${after > 0 ? `switched ${(after / 1000).toFixed(0)} s after both inputs were online; ` : ''}/healthz verticalCanvas false in ${(healthMs / 1000).toFixed(1)} s; Relay makes the vertical (${v.video.width}x${v.video.height}), online ${((Date.now() - t) / 1000).toFixed(1)} s after the switch; the landscape stayed up throughout` };
  });

  // ---- 3g, 3o, 3h, 3v, 3p. the pages, an overlay in the picture, and a camera with H.265 -----------------------------
  // As a person does it, in a browser, with the real CTD OBS (lib/pages.mjs, lib/studio.mjs). The Studio is then left
  // open: it is looked at again while the show is live (4p) and after CTD OBS was killed (7c).
  const show = {
    admin, base, profile: PROFILE, slot, address, camera: CAMERA_NAME,
    sendH265: (ingest) => procs.start('camera-h265', FFMPEG, cameraArgs(forApp(ingest), { picture: ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15'], video: H265 })),
    pages: null,
    sources: null, // the camera's and the overlays' names in CTD OBS, once 3g put them there
    film: null, // of Program, from the kill in 7 on
    engine: new studio.Engine({
      port: obsWsPort,
      password: () => {
        const p = fs.readFileSync(path.join(dataDir, 'obs-config', 'ws-password'), 'utf8').trim();
        if (!secrets.includes(p)) secrets.push(p);
        return p;
      },
    }),
  };
  /** A step in the browser. When it fails the show is tested all the same, and the run fails at its end. `alone`: it can do without 3g. */
  const inBrowser = async (id, name, fn, { alone = false } = {}) => {
    if (MODE !== 'image' && id !== '3g') return null; // said once
    return steps.run(id, name, async (pending) => {
      if (MODE !== 'image') pending('only the built image has the pages and the real CTD OBS (mode 2); 3o, 3h, 3v, 3p, 4p, 7c and 8 neither');
      if (!alone && !show.sources) pending('step 3g did not get as far as the Studio');
      try {
        show.pages ??= pages = await Pages.open({ base, cookie: admin.cookie, dir: path.join(ARTIFACTS, 'pages'), secrets });
        return await fn(show);
      } catch (err) {
        await pages?.failed(id);
        throw err;
      }
    }, { goOn: true });
  };
  await inBrowser('3g', 'the set-up guide opens by itself on a new server; at its end the camera and an overlay are in the first scene', studio.guide, { alone: true });
  await inBrowser('3o', "the overlay is in the picture: CTD OBS's own Overlay source draws it, and the Studio hides it, shows it and makes another", studio.overlays);
  await inBrowser('3h', 'a camera that sends H.265: its picture moves in CTD OBS, and Relay says that only a browser cannot play it', studio.h265, { alone: true });
  if (report.obs.vertical?.from === 'relay') await inBrowser('3v', "the vertical canvas turned on in Settings: the camera is in CTD OBS's own vertical picture; turned off, Relay makes it again", studio.vertical, { alone: true });
  await inBrowser('3p', 'every page of the menu, the Library and Settings opens (a picture of each is in the artifacts)', studio.tour, { alone: true });

  // ---- 4. the restream ---------------------------------------------------------------------------------
  const dests = {};
  for (const feed of ['landscape', 'vertical']) {
    const d = await admin.post('/api/destinations', { platform: 'custom', name: feed === 'landscape' ? 'Main stream' : 'Vertical stream', feed, ingestUrl: `rtmp://127.0.0.1:${sinks[feed].port}/sink`, streamKey: sinks[feed].key, profileId: PROFILE, enabled: true });
    dests[feed] = d.id ?? d.destination?.id;
  }
  const destState = (s, feed) => s.destinations.find((d) => d.destinationId === dests[feed]);
  const waitStatus = (want, ms) => until(async () => ((await session()).status === want ? true : null), ms, `session ${want}`);

  await steps.run('4a', 'test mode: Relay sends nothing to a target without a private mode (the loopback sinks get no bytes)', async () => {
    await admin.put(`/api/session/test-mode?profile=${PROFILE}`, { testMode: true });
    await admin.post(`/api/session/start?profile=${PROFILE}`);
    const s = await until(async () => {
      const x = await session();
      const ds = ['landscape', 'vertical'].map((f) => destState(x, f));
      return x.testMode && ds.every((d) => d?.phase === 'disabled') ? x : null;
    }, 30_000, 'both sink destinations skipped by test mode');
    await sleep(3000);
    const bytes = sinks.landscape.bytes() + sinks.vertical.bytes();
    if (bytes > 0) throw new Error(`a sink got ${bytes} bytes in test mode`);
    const msg = destState(s, 'landscape').message;
    await admin.post(`/api/session/stop?profile=${PROFILE}`);
    await waitStatus('offline', 30_000);
    await admin.put(`/api/session/test-mode?profile=${PROFILE}`, { testMode: false });
    return { summary: `skipped: "${msg}"` };
  });

  await steps.run('4', 'restream: Relay pushes landscape + vertical to the test sinks (local RTMP, never a platform); ffprobe on the sinks', async () => {
    const t = Date.now();
    await admin.post(`/api/session/start?profile=${PROFILE}`);
    await until(async () => {
      const x = await session();
      return x.status === 'live' && ['landscape', 'vertical'].every((f) => destState(x, f)?.phase === 'live') ? x : null;
    }, 60_000, 'both sink destinations live');
    await until(() => sinks.landscape.bytes() > 50_000 && sinks.vertical.bytes() > 50_000, 30_000, 'bytes at both sinks');
    mark('restreamLiveMs', t);
    await sleep(HOLD_SEC * 1000);
    const out = {};
    for (const feed of ['landscape', 'vertical']) {
      const p = avSummary(await ffprobe(FFPROBE, sinks[feed].file(sinks[feed].n)));
      out[feed] = p;
      const [w, h] = feed === 'landscape' ? DIMS.land : DIMS.vert;
      if (p.video?.codec !== 'h264' || p.video.width !== w || p.video.height !== h) throw new Error(`${feed} sink: ${JSON.stringify(p.video)}, expected h264 ${w}x${h}`);
      if (p.audio?.codec !== 'aac') throw new Error(`${feed} sink: audio ${JSON.stringify(p.audio)}, expected aac`);
      // How much picture arrived per second of wall clock. The stand-in (FFmpeg) keeps real time on any
      // runner, so there it is a pass criterion. The real CTD OBS composites two canvases in software:
      // on a 2-core runner without a GPU it reaches a few frames a second, so in image mode the speed is
      // MEASURED AND REPORTED, not required. Whether it holds 30 fps is the dev machine's benchmark, not this test.
      p.speed = Math.round(((p.durationSec ?? 0) / HOLD_SEC) * 100) / 100;
      if (MODE === 'image') {
        if (!(p.durationSec > 0.5)) throw new Error(`${feed} sink: only ${p.durationSec} s recorded`);
      } else if (!(p.durationSec >= HOLD_SEC * 0.6)) throw new Error(`${feed} sink: only ${p.durationSec} s recorded`);
    }
    if (MODE === 'image') {
      const slowest = Math.min(out.landscape.speed, out.vertical.speed);
      report.obs.restreamSpeed = { landscape: out.landscape.speed, vertical: out.vertical.speed, cpus: os.cpus().length };
      if (slowest < 0.9) report.obs.tooSlowHere = `The real CTD OBS delivered ${slowest}x real time on this ${os.cpus().length}-CPU runner without a GPU: the chain works, the speed does not. Not judged here.`;
    }
    report.sinks.firstPass = out;
    fs.writeFileSync(path.join(ARTIFACTS, 'ffprobe-sinks.json'), JSON.stringify(out, null, 2));
    return { summary: `landscape ${out.landscape.video.width}x${out.landscape.video.height} ${out.landscape.durationSec?.toFixed(1)} s, vertical ${out.vertical.video.width}x${out.vertical.video.height} ${out.vertical.durationSec?.toFixed(1)} s (h264 + aac)` };
  });

  await inBrowser('4p', 'the Studio that is open says the show is live', studio.live);
  if (README) await inBrowser('4r', "the README's pictures", readme);

  // ---- 5. the Live-app OBS socket ------------------------------------------------------------------------
  const tok = await admin.post('/api/tokens', { name: 'E2E Live app', scopes: ['obs:control', 'obs:write', 'apps:read', 'apps:write', 'status:read'], profileId: null });
  const bearer = tok.secret;
  secrets.push(bearer);
  const appId = 'e2e-live';
  await admin.withBearer(bearer).put(`/api/v1/apps/${appId}`, { name: 'E2E Live', kind: 'ctd-live', version: '0.0.0' });
  const wsBase = base.replace(/^http/, 'ws');
  const sceneCheck = (r) => {
    const resp = r.responses.find((x) => x.requestType === 'GetSceneList');
    if (!resp?.requestStatus?.result) throw new Error(`GetSceneList failed: ${JSON.stringify(resp?.requestStatus)}`);
    const names = (resp.responseData?.scenes ?? []).map((s) => s.sceneName);
    if (!names.length) throw new Error('GetSceneList returned no scenes');
    return { names, program: resp.responseData.currentProgramSceneName, obsVersion: r.responses.find((x) => x.requestType === 'GetVersion')?.responseData?.obsVersion };
  };
  const requests = [{ requestType: 'GetVersion' }, { requestType: 'GetSceneList' }];

  await steps.run('5', `Live-app path /api/v1/apps/{appId}/obs/socket reaches the local CTD OBS (GetSceneList)`, async (pending) => {
    try {
      // {appId} is the OBS the phone picks (API 1.23): `ctd-obs-server`, the CTD OBS inside Relay Pro (relay-pro obs-local.ts)
      const r = await obsSession(`${wsBase}/api/v1/apps/ctd-obs-server/obs/socket`, { bearer, requests });
      const s = sceneCheck(r);
      return { summary: `scenes [${s.names.join(', ')}], program ${s.program}, ${s.obsVersion}` };
    } catch (err) {
      if (err.status === 404) pending('relay-pro has no /api/v1/apps/{appId}/obs/socket yet (404); today the Live apps use /api/v1/obs/socket (step 5-today)');
      throw err;
    }
  });

  await steps.run('5-today', "today's Live-app socket /api/v1/obs/socket, pointed at the local CTD OBS on loopback, gets GetSceneList through Relay", async () => {
    if (harnessObs) await admin.put('/api/obs-relay', { host: '127.0.0.1', port: obsWsPort, password: harnessObs.password });
    // With Relay supervising OBS, server mode should resolve the local OBS by itself (no settings).
    const r = await obsSession(`${wsBase}/api/v1/obs/socket`, { bearer, requests });
    const s = sceneCheck(r);
    if (r.hello?.authentication) throw new Error("Relay passed OBS's auth challenge to the app (it answers it itself)");
    report.obs.scenes = s;
    return { summary: `scenes [${s.names.join(', ')}], program ${s.program}, ${s.obsVersion}; the app never saw OBS's password` };
  });

  // ---- 6. /obs/ behind Relay's sign-in -------------------------------------------------------------------------
  await steps.run('6', '/obs/ (CTD OBS Web) loads signed in, and is refused without sign-in (and with a forged identity header)', async (pending) => {
    const html = { accept: 'text/html', 'sec-fetch-dest': 'document' };
    const signed = await admin.raw('GET', '/obs/', { headers: html });
    const body = await signed.text();
    // A built image serves its web UI for unknown paths: that page is not CTD OBS Web.
    const spa = await (await admin.raw('GET', '/e2e-no-such-page/', { headers: html })).text();
    if (signed.status !== 200 || !/CTD OBS/i.test(body) || body === spa) pending(`relay-pro does not serve /obs/ yet (signed in: ${signed.status}${signed.status === 200 && body === spa ? ', the web UI fallback' : ''})`);
    const anon = admin.anonymous();
    const a = await anon.raw('GET', '/obs/', { headers: html });
    const ab = await a.text();
    const refused = (r, b) => (r.status === 302 && /\/login/.test(r.headers.get('location') ?? '')) || r.status === 401 || r.status === 403 || (r.status === 200 && !/CTD OBS/i.test(b));
    if (!refused(a, ab)) throw new Error(`/obs/ without sign-in answered ${a.status}`);
    const forged = await anon.raw('GET', '/obs/', { headers: { ...html, 'x-relaypro-identity': 'v1.eyJ2IjoxfQ.AAAA' } });
    const fb = await forged.text();
    if (!refused(forged, fb)) throw new Error(`/obs/ with a forged identity header answered ${forged.status}`);
    const api = await anon.raw('GET', '/obs/', { headers: { accept: 'application/json' } });
    if (api.status === 200) throw new Error('/obs/ answered 200 to an unsigned API request');
    return { summary: `signed in: 200; without: ${a.status}${a.headers.get('location') ? ` → ${a.headers.get('location')}` : ''}; forged header: ${forged.status}; API without: ${api.status}` };
  });

  // ---- 7. kill the OBS child --------------------------------------------------------------------------------------
  await steps.run('7', "killing the CTD OBS child doesn't stop the restream; when it is back, the sinks get its picture again", async () => {
    const before = await session();
    if (before.status !== 'live') throw new Error(`session is ${before.status} before the kill`);
    const sessionId = before.sessionId;
    const h0 = await obsHealth();
    // The child's pid is in GET /api/system/obs (Relay's /healthz carries the state only; the real CTD OBS's /healthz has no pid)
    const st = supervisedByRelay ? await admin.raw('GET', '/api/system/obs').then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
    const pid = supervisedByRelay ? st?.pid ?? h0?.pid : harnessObs.child.pid;
    if (!pid) throw new Error('no pid for the CTD OBS child');
    if (show.sources) {
      await studio.lastChanges(show);
      await sleep(8000); // CTD OBS writes a change down a few seconds after it: that long it may take, not longer
      show.film = show.engine.film();
      await sleep(1000); // it runs before the kill
    }
    const filesBefore = { landscape: sinks.landscape.n, vertical: sinks.vertical.n };
    const missing = { landscape: sinks.landscape.missing(), vertical: sinks.vertical.missing() };
    const t = Date.now();
    if (MODE === 'image' && supervisedByRelay) execFileSync('docker', ['exec', relay.containerName, 'sh', '-c', `kill -9 ${Number(pid)}`]); // the shell's kill: the slim image has no /bin/kill
    else process.kill(pid, 'SIGKILL');
    const seen = new Set();
    let atSinks = null; // when both inputs had a new sender: what comes on top of it is the new picture
    let back = null;
    while (Date.now() - t < 90_000) {
      const s = await session();
      seen.add(s.status);
      if (s.status !== 'live' || s.sessionId !== sessionId) throw new Error(`the session went ${s.status} (session ${s.sessionId === sessionId ? 'same' : 'changed'}) after the OBS kill`);
      for (const f of ['landscape', 'vertical']) {
        const d = destState(s, f);
        if (!d || ['idle', 'disabled', 'ending', 'error'].includes(d.phase)) throw new Error(`${f} destination went ${d?.phase} after the OBS kill: ${d?.message ?? ''}`);
      }
      const h = await obsHealth().catch(() => null);
      // A new child: its pid from Relay's /api/system/obs (the real CTD OBS's /healthz has no pid, so h.pid alone
      // would read "new" before the kill even took effect).
      const nowPid = supervisedByRelay ? await admin.raw('GET', '/api/system/obs').then((r) => (r.ok ? r.json() : null)).then((x) => x?.pid ?? null).catch(() => null) : h?.pid;
      // Until then both inputs may read "online" and both destinations "live", and Relay's pushes send the rest they have.
      if (s.feeds.every((f) => f.online && Date.parse(f.since) > t)) atSinks ??= { landscape: sinks.landscape.bytes(), vertical: sinks.vertical.bytes() };
      const live = ['landscape', 'vertical'].every((f) => destState(s, f)?.phase === 'live');
      const arrives = atSinks && ['landscape', 'vertical'].every((f) => sinks[f].bytes() > atSinks[f] + 200_000);
      if (h?.obs === 'running' && nowPid && nowPid !== pid && live && arrives) {
        back = { ms: Date.now() - t, h };
        break;
      }
      await sleep(500);
    }
    const missingMs = { landscape: missing.landscape(), vertical: missing.vertical() };
    if (!back) throw new Error('CTD OBS did not come back (or the sinks got nothing new) within 90 s');
    report.timings.obsRecoveryMs = back.ms;
    report.sinks.missingMs = missingMs;
    await sleep(4000);
    const probes = {};
    for (const f of ['landscape', 'vertical']) {
      // the newest sink file that exists (a connection is counted when it opens, its file a moment later)
      let n = sinks[f].n;
      while (n > 1 && !fs.existsSync(sinks[f].file(n))) n--;
      const p = avSummary(await ffprobe(FFPROBE, sinks[f].file(n)));
      const [w, h] = f === 'landscape' ? DIMS.land : DIMS.vert;
      if (p.video?.width !== w || p.video?.height !== h) throw new Error(`${f} sink after the restart: ${JSON.stringify(p.video)}`);
      probes[f] = { ...p, newConnection: sinks[f].n > filesBefore[f] };
    }
    report.sinks.afterRestart = probes;
    // The killed child's processes must be gone: exactly one CTD OBS runs after the restart (image mode, real CTD OBS;
    // its children die with the launcher, ctd-obs #101). Two would fight over 4455/4860 and the inputs.
    let obsProcs = null;
    if (MODE === 'image' && supervisedByRelay) {
      const count = () => Number(execFileSync('docker', ['exec', relay.containerName, 'sh', '-c',
        'n=0; for p in /proc/[0-9]*; do [ "$(readlink "$p/exe" 2>/dev/null)" = /opt/ctd-obs/bin/obs ] && n=$((n+1)); done; echo $n'], { encoding: 'utf8' }).trim());
      obsProcs = await until(async () => (count() === 1 ? 1 : null), 15_000, 'exactly one CTD OBS process after the restart').catch(() => count());
      if (obsProcs !== 1) throw new Error(`${obsProcs} CTD OBS processes after the restart (expected 1: the killed one's children must die with it)`);
    }
    return { summary: `session ${sessionId?.slice(0, 8)}… stayed live; no new picture at the sinks for ${(missingMs.landscape / 1000).toFixed(1)} s (landscape) and ${(missingMs.vertical / 1000).toFixed(1)} s (vertical), and Relay says live on both again after ${(back.ms / 1000).toFixed(1)} s; push ${probes.landscape.newConnection ? 'reconnected' : 'kept its connection'}${obsProcs === null ? '' : '; one CTD OBS process after the restart'}` };
  });
  await steps.run('7b', 'the CTD OBS child is restarted by Relay Pro itself (supervisor backoff)', async (pending) => {
    if (!supervisedByRelay) pending('restarted by the harness, not Relay: relay-pro has no CTD OBS supervisor yet');
    // the restart count is in GET /api/system/obs (Relay's /healthz carries the state only)
    const r = await admin.raw('GET', '/api/system/obs');
    const st = r.ok ? await r.json() : null;
    if (!(st?.restarts >= 1)) throw new Error(`Relay's OBS status shows no restart: ${JSON.stringify(st)}`);
    return { summary: `restarts ${st.restarts}` };
  });
  await inBrowser('7c', 'after the kill the last changes are still there, the overlays draw again, and the Studio that was open is back by itself', studio.afterCrash);
  await inBrowser('8', 'on the whole way no page threw an error or showed a secret of this run', studio.noFaults, { alone: true });

  clearInterval(sampler);
  await admin.post(`/api/session/stop?profile=${PROFILE}`).catch(() => {});
  report.timings.totalMs = Date.now() - t0;
  const failed = steps.results.filter((s) => s.status === 'failed');
  if (failed.length) throw new Error(failed.map((s) => `[${s.id}] ${s.detail.error}`).join('; '));
}

// ------------------------------------------------------------------------------------------------
function writeReport(error) {
  report.finishedAt = new Date().toISOString();
  report.result = error ? 'fail' : 'pass';
  if (error) report.error = redact(error.message ?? String(error), secrets);
  const fps = report.samples.filter((s) => s.obs === 'running').map((s) => s.fps);
  const cpu = report.samples.filter((s) => s.obs === 'running').map((s) => s.cpu);
  const avg = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
  report.obsPerf = { samples: fps.length, avgFps: avg(fps), minFps: fps.length ? Math.min(...fps) : null, avgCpuPctOneCore: avg(cpu), maxSkippedFrames: Math.max(0, ...report.samples.map((s) => s.skippedFrames)) };
  if (pages) report.pages = pages.report();
  const json = redact(JSON.stringify(report, null, 2), secrets);
  fs.writeFileSync(path.join(ARTIFACTS, 'report.json'), json);
  const icon = { passed: '✅', failed: '❌', pending: '⏳' };
  const lines = [
    `## E2E (${MODE}${MODE === 'image' ? `: \`${env.E2E_IMAGE}\`` : ''}): ${error ? '❌ FAIL' : '✅ PASS'}${STRICT ? ' (strict)' : ''}`,
    '',
    '| | Step | Time | Detail |',
    '| --- | --- | --- | --- |',
    ...report.steps.map((s) => `| ${icon[s.status]} ${s.id} | ${s.name} | ${(s.ms / 1000).toFixed(1)} s | ${redact(s.detail?.summary ?? s.detail?.reason ?? s.detail?.error ?? '', secrets).replace(/\|/g, '\\|')} |`),
    '',
    `**Timings:** ${Object.entries(report.timings).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)} s`).join(' · ')}`,
    '',
    `**CTD OBS (${MODE === 'image' ? 'the real CTD OBS in the image' : (report.obs.entry ?? '?')}; ${report.obs.supervisedByRelay ? 'Relay-supervised' : 'harness-supervised'}):** avg ${report.obsPerf.avgFps ?? '–'} fps (min ${report.obsPerf.minFps ?? '–'}), ${MODE === 'image' ? 'CTD OBS' : 'compositor'} CPU ${report.obsPerf.avgCpuPctOneCore ?? '–'}% of one core, ${report.obsPerf.samples} samples, ${os.cpus().length} CPUs on this runner. ${MODE === 'image' ? 'The real CTD OBS on a CI runner without a GPU: a number to read, not the benchmark.' : 'Stub numbers (FFmpeg), not CTD OBS: L4 owns the benchmark.'}`,
    ...(report.obs.tooSlowHere ? ['', `**⚠ Speed:** ${report.obs.tooSlowHere} Restream speed: landscape ${report.obs.restreamSpeed.landscape}x, vertical ${report.obs.restreamSpeed.vertical}x.`] : []),
    ...(error ? ['', `**Error:** ${report.error}`] : []),
  ];
  fs.writeFileSync(path.join(ARTIFACTS, 'summary.md'), `${redact(lines.join('\n'), secrets)}\n`);
  console.log(`\n${lines.join('\n')}\n\nArtifacts: ${ARTIFACTS}`);
}

/** CTD OBS's own log files: they are in the data dir, which goes. (scrubArtifacts() reads .txt files too.) */
function keepObsLogs() {
  const dir = path.join(dataDir, 'obs', 'ctd-obs', 'logs');
  try {
    for (const name of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, name), path.join(ARTIFACTS, 'logs', `ctd-obs-${name.replace(/[^\w.-]+/g, '_')}`));
  } catch {
    // none: the stand-in writes none there
  }
}

async function cleanup() {
  if (harnessObs) harnessObs.stopped = true;
  await pages?.close().catch(() => {});
  if (relay?.containerName) {
    try {
      execFileSync('docker', ['stop', '-t', '15', relay.containerName], { stdio: 'ignore' });
    } catch {
      /* gone */
    }
  }
  await procs.stopAll();
  keepObsLogs();
  // Remove the sink recordings unless asked to keep them (they are large); ffprobe results stay.
  if (env.E2E_KEEP_MEDIA !== '1') fs.rmSync(path.join(ARTIFACTS, 'sinks'), { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  // Logs were written as the run went; some secrets were learnt later. Scrub, then make sure none is left.
  const leaks = scrubArtifacts(ARTIFACTS, secrets.filter(Boolean));
  if (leaks.length) {
    console.error(`\nFAIL: a secret is still in ${leaks.map((f) => path.relative(ARTIFACTS, f)).join(', ')}`);
    fs.appendFileSync(path.join(ARTIFACTS, 'summary.md'), `\n**❌ A secret was found in the artifacts:** ${leaks.map((f) => path.relative(ARTIFACTS, f)).join(', ')}\n`);
    return false;
  }
  return true;
}

const timer = setTimeout(async () => {
  console.error(`\nFAIL: the run exceeded ${OVERALL_TIMEOUT_MS / 1000} s`);
  writeReport(new Error('overall timeout'));
  await cleanup();
  process.exit(1);
}, OVERALL_TIMEOUT_MS);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    writeReport(new Error(`interrupted (${sig})`));
    await cleanup();
    process.exit(1);
  });
}

main().then(
  async () => {
    clearTimeout(timer);
    writeReport(null);
    process.exit((await cleanup()) ? 0 : 1);
  },
  async (err) => {
    clearTimeout(timer);
    console.error(`\nFAIL: ${redact(err?.stack ?? err, secrets)}`);
    writeReport(err);
    await cleanup();
    process.exit(1);
  },
);
