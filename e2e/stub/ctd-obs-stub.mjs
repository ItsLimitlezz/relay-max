#!/usr/bin/env node
// CTD OBS stub: a stand-in for headless CTD OBS in supervised mode (docs/PLAN.md, "Build contract"),
// for the end-to-end test only. It is NOT OBS: FFmpeg does the compositing. It speaks the contract
// the real CTD OBS Server speaks to Relay Pro, so the test exercises Relay's side of every joint:
//
//   - environment: CTD_OBS_SUPERVISED, CTD_OBS_DATA_DIR, CTD_OBS_WEB_PORT (default 4860),
//     CTD_OBS_WEB_BASE_PATH (default /obs), CTD_OBS_WS_PORT (default 4455), CTD_OBS_WS_PASSWORD_FILE,
//     CTD_OBS_IDENTITY_FILE. Both ports listen on 127.0.0.1 only.
//   - GET /healthz on the web port: {ok, obs, outputs:{landscape,vertical}, fps, cpu, skippedFrames}.
//   - CTD OBS Web under the base path: answers only requests carrying a good signed identity header
//     (x-relaypro-identity, the scheme of relay/server/src/studio/identity.ts), else 401.
//   - obs-websocket 5.x on the WS port, password from the file: Hello/Identify with the standard
//     auth, then GetVersion, GetSceneList, GetCurrentProgramScene, SetCurrentProgramScene, GetStats,
//     GetStreamStatus, GetOutputList, CallVendorRequest (ctd: GetHealth).
//   - media: one FFmpeg reads the camera feed (SRT, loopback, with the passphrase) and composites
//     landscape + vertical, sent back over SRT into the profile's two inputs. Where from and to: the
//     JSON file $CTD_OBS_DATA_DIR/stub-media.json ({input, landscape, vertical}), re-read at every
//     (re)start of FFmpeg, or CTD_OBS_STUB_INPUT / _LANDSCAPE / _VERTICAL. The real CTD OBS gets these
//     through its CTD Relay Feed source; the stub takes them from whoever supervises it.
//
// Sizes: CTD_OBS_STUB_SIZE=720p (default, 1280x720 + 720x1280) or 1080p (1920x1080 + 1080x1920).
// No npm packages but `ws`. Never logs a URL (they hold the passphrase).

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';

const env = process.env;
const WEB_PORT = Number(env.CTD_OBS_WEB_PORT || 4860);
const WS_PORT = Number(env.CTD_OBS_WS_PORT || 4455);
const BASE = (env.CTD_OBS_WEB_BASE_PATH || '/obs').replace(/\/+$/, '');
const DATA_DIR = env.CTD_OBS_DATA_DIR || path.join(os.tmpdir(), 'ctd-obs-stub');
const FFMPEG = env.FFMPEG_BIN || 'ffmpeg';
const SIZE = env.CTD_OBS_STUB_SIZE === '1080p' ? { lw: 1920, lh: 1080, vw: 1080, vh: 1920, kbps: 4500 } : { lw: 1280, lh: 720, vw: 720, vh: 1280, kbps: 2500 };
const IDENTITY_HEADER = 'x-relaypro-identity';
const SETPRIV = ['/usr/bin/setpriv', '/bin/setpriv'].find((p) => fs.existsSync(p)) ?? null;

const log = (level, msg, extra = {}) => process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), level, mod: 'ctd-obs-stub', msg, ...extra })}\n`);

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
try {
  fs.chmodSync(DATA_DIR, 0o700);
} catch {
  /* best effort */
}

// ---- secrets -------------------------------------------------------------------------------------
function readSecret(file) {
  if (!file) return null;
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
}
const wsPassword = () => readSecret(env.CTD_OBS_WS_PASSWORD_FILE);
function identitySecret() {
  const hex = readSecret(env.CTD_OBS_IDENTITY_FILE);
  return hex && /^[0-9a-f]{64}$/.test(hex) ? Buffer.from(hex, 'hex') : null;
}

// ---- the signed identity (Relay's scheme, identity.ts) ---------------------------------------------
const seenJti = new Map();
function verifyIdentity(header, method, reqPath) {
  const secret = identitySecret();
  if (!secret || typeof header !== 'string') return null;
  const parts = header.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const body = `${parts[0]}.${parts[1]}`;
  const mac = crypto.createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== mac.length || !crypto.timingSafeEqual(given, mac)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const now = Date.now();
  if (claims.v !== 1 || typeof claims.exp !== 'number' || claims.exp < now || claims.iat > now + 5000) return null;
  if (claims.m !== method || claims.p !== reqPath) return null;
  if (seenJti.has(claims.jti)) return null;
  seenJti.set(claims.jti, claims.exp);
  for (const [k, exp] of seenJti) if (exp < now) seenJti.delete(k);
  return claims;
}

// ---- media: FFmpeg as the compositor ---------------------------------------------------------------
const media = { state: 'starting', child: null, restarts: 0, fps: 0, frames: 0, drops: 0, lastProgress: 0, cpu: 0, outputs: { landscape: false, vertical: false } };
let stopping = false;

function mediaConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'stub-media.json'), 'utf8'));
    if (j.input && j.landscape && j.vertical) return j;
  } catch {
    /* fall through to env */
  }
  if (env.CTD_OBS_STUB_INPUT && env.CTD_OBS_STUB_LANDSCAPE && env.CTD_OBS_STUB_VERTICAL) {
    return { input: env.CTD_OBS_STUB_INPUT, landscape: env.CTD_OBS_STUB_LANDSCAPE, vertical: env.CTD_OBS_STUB_VERTICAL };
  }
  return null;
}

function compositorArgs(cfg) {
  const { lw, lh, vw, vh, kbps } = SIZE;
  // Landscape: the camera scaled to the canvas, a "lower third" bar on top (the overlay stand-in).
  // Vertical: the camera fitted to the width, centred on a 9:16 canvas, its own bar.
  const filter = [
    '[0:v]fps=30,split=2[cl][cv]',
    `[cl]scale=${lw}:${lh}:force_original_aspect_ratio=decrease,pad=${lw}:${lh}:(ow-iw)/2:(oh-ih)/2,drawbox=x=0:y=ih*0.78:w=iw*0.6:h=ih*0.12:color=0xE11D48@0.85:t=fill[land]`,
    `[cv]scale=${vw}:-2,pad=${vw}:${vh}:0:(oh-ih)/2,drawbox=x=0:y=ih*0.80:w=iw:h=ih*0.08:color=0xE11D48@0.85:t=fill[vert]`,
    '[0:a]asplit=2[al][av]',
  ].join(';');
  const enc = (map, a) => [
    '-map', map, '-map', a,
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-bf', '0', '-g', '60', '-pix_fmt', 'yuv420p',
    '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`,
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
  ];
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1',
    '-fflags', '+genpts', '-i', cfg.input,
    '-filter_complex', filter,
    ...enc('[land]', '[al]'), '-pkt_size', '1316', '-f', 'mpegts', cfg.landscape,
    ...enc('[vert]', '[av]'), '-pkt_size', '1316', '-f', 'mpegts', cfg.vertical,
  ];
}

function cpuTicks(pid) {
  try {
    const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    return Number(f[11]) + Number(f[12]);
  } catch {
    return null;
  }
}

/**
 * Where a CTD OBS that Relay Pro runs publishes its two canvases: the loopback SRT addresses Relay
 * gives its built-in connection (GET /profiles/{profile}/ingest → feeds[].srtUrl, with the token in
 * CTD_OBS_RELAY_TOKEN_FILE, on CTD_OBS_RELAY_URL). An input Relay marked as fed by CTD OBS (server)
 * takes that key only: the profile's own key is refused there. Null per input when Relay gives none
 * (not marked, SRT off, no built-in connection): the address from stub-media.json is used then.
 */
async function relayOutputs() {
  const base = env.CTD_OBS_RELAY_URL;
  const token = readSecret(env.CTD_OBS_RELAY_TOKEN_FILE);
  const out = { landscape: null, vertical: null };
  if (!base || !token || !/^http:\/\/(127\.0\.0\.1|\[::1\]|localhost)[:/]/.test(base)) return out;
  try {
    const res = await fetch(`${base.replace(/\/+$/, '')}/profiles/${encodeURIComponent(env.CTD_OBS_RELAY_PROFILE || 'default')}/ingest`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return out;
    for (const f of (await res.json()).feeds ?? []) if ((f.feed === 'landscape' || f.feed === 'vertical') && typeof f.srtUrl === 'string' && f.srtUrl) out[f.feed] = f.srtUrl;
  } catch {
    /* Relay not answering yet: the next start asks again */
  }
  return out;
}

let delay = 1000;
async function startMedia() {
  if (stopping) return;
  let cfg = mediaConfig();
  if (!cfg) {
    media.state = 'starting';
    setTimeout(startMedia, 1000);
    return;
  }
  const own = await relayOutputs();
  if (stopping) return;
  cfg = { ...cfg, landscape: own.landscape ?? cfg.landscape, vertical: own.vertical ?? cfg.vertical };
  media.publishesWith = { landscape: own.landscape ? 'own key' : 'stub-media.json', vertical: own.vertical ? 'own key' : 'stub-media.json' };
  // The compositor dies with the stub (as OBS's canvases die with OBS): setpriv --pdeathsig where there is one.
  const [cmd, args] = SETPRIV ? [SETPRIV, ['--pdeathsig', 'KILL', '--', FFMPEG, ...compositorArgs(cfg)]] : [FFMPEG, compositorArgs(cfg)];
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  media.child = child;
  media.state = 'starting';
  const started = Date.now();
  let lastCpu = null;
  let lastCpuAt = Date.now();
  const cpuTimer = setInterval(() => {
    const t = cpuTicks(child.pid);
    const at = Date.now();
    if (t !== null && lastCpu !== null) media.cpu = Math.round(((t - lastCpu) / 100 / ((at - lastCpuAt) / 1000)) * 1000) / 10; // % of one core
    lastCpu = t;
    lastCpuAt = at;
  }, 2000);
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      const [k, v] = line.split('=');
      if (k === 'frame') media.frames = Number(v) || 0;
      else if (k === 'drop_frames') media.drops = Number(v) || 0;
      else if (k === 'progress') {
        // fps over the last progress interval (FFmpeg's own is an average since the start, burst included).
        const now = Date.now();
        if (media.lastProgress && media.lastFrames !== undefined && now > media.lastProgress) media.fps = Math.round(((media.frames - media.lastFrames) * 1000 / (now - media.lastProgress)) * 10) / 10;
        media.lastFrames = media.frames;
        media.lastProgress = now;
        if (media.frames > 0) {
          media.state = 'running';
          media.outputs = { landscape: true, vertical: true };
        }
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => {
    // FFmpeg's errors can quote the URL: keep only the text after the last ': ' and drop anything URL-shaped.
    for (const l of d.split(/\r?\n/)) if (l.trim()) log('warn', 'compositor', { line: l.replace(/[a-z]+:\/\/\S+/gi, '<url>').slice(0, 200) });
  });
  child.on('exit', (code, signal) => {
    clearInterval(cpuTimer);
    media.child = null;
    media.lastFrames = undefined;
    media.lastProgress = 0;
    media.outputs = { landscape: false, vertical: false };
    media.fps = 0;
    if (stopping) return;
    media.state = 'starting';
    media.restarts++;
    if (Date.now() - started > 30_000) delay = 1000;
    log('warn', 'compositor exited, restarting', { code, signal, inMs: delay });
    setTimeout(startMedia, delay);
    delay = Math.min(delay * 2, 8000);
  });
}

// ---- scenes (what obs-websocket reports) ------------------------------------------------------------
const scenes = [
  { sceneIndex: 0, sceneName: 'Vertical', sceneUuid: crypto.randomUUID() },
  { sceneIndex: 1, sceneName: 'Landscape', sceneUuid: crypto.randomUUID() },
];
let programScene = 'Landscape';

function health() {
  const stale = media.lastProgress && Date.now() - media.lastProgress > 5000;
  const obs = media.state === 'running' && !stale ? 'running' : media.restarts > 0 && !media.child ? 'crashed' : 'starting';
  return {
    ok: true,
    obs,
    outputs: { landscape: obs === 'running' && media.outputs.landscape, vertical: obs === 'running' && media.outputs.vertical },
    fps: media.fps,
    cpu: media.cpu,
    skippedFrames: media.drops,
    pid: process.pid,
    stub: true,
  };
}

// ---- the web port: /healthz and CTD OBS Web ----------------------------------------------------------
const web = http.createServer((req, res) => {
  const url = req.url || '/';
  if (url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(health()));
    return;
  }
  // Relay Pro's /obs/ proxy strips the prefix (it says so in X-Forwarded-Prefix) and signs the method
  // and path as the child receives them, so CTD OBS Web is served at the root here. A request that
  // still carries the prefix (a harness that runs the child itself) is taken too.
  const prefixed = url === BASE || url.startsWith(`${BASE}/`) || url.startsWith(`${BASE}?`);
  const page = prefixed ? url.slice(BASE.length) || '/' : url;
  if (prefixed || page === '/' || page.startsWith('/?') || page.startsWith('/api/health')) {
    const who = verifyIdentity(req.headers[IDENTITY_HEADER], req.method, url);
    if (!who) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized', message: 'CTD OBS Web takes only signed requests from Relay Pro (supervised mode).' }));
      return;
    }
    if (page.startsWith('/api/health')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...health(), user: who.name, role: who.role }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>CTD OBS Web</title></head><body>` +
      `<h1 id="ctd-obs-web">CTD OBS Web</h1><p>Signed in as <b id="user">${escapeHtml(who.name)}</b> (${escapeHtml(who.role)}).</p>` +
      `<p>Program: <b id="program">${escapeHtml(programScene)}</b>. OBS: <b id="obs">${health().obs}</b>.</p>` +
      `<p><small>Stub for the end-to-end test, not CTD OBS.</small></p></body></html>`);
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---- obs-websocket 5.x -----------------------------------------------------------------------------------
const sha256b64 = (s) => crypto.createHash('sha256').update(s).digest('base64');
const OP = { Hello: 0, Identify: 1, Identified: 2, Reidentify: 3, Event: 5, Request: 6, RequestResponse: 7, RequestBatch: 8, RequestBatchResponse: 9 };

function handleRequest(type, data) {
  const ok = (responseData) => ({ requestStatus: { result: true, code: 100 }, ...(responseData ? { responseData } : {}) });
  const fail = (code, comment) => ({ requestStatus: { result: false, code, comment } });
  switch (type) {
    case 'GetVersion':
      return ok({
        obsVersion: '33.0.0-ctd-stub', obsWebSocketVersion: '5.5.2', rpcVersion: 1, platform: 'linux', platformDescription: 'CTD OBS stub (headless)',
        availableRequests: ['GetVersion', 'GetSceneList', 'GetCurrentProgramScene', 'SetCurrentProgramScene', 'GetStats', 'GetStreamStatus', 'GetOutputList', 'CallVendorRequest'],
        supportedImageFormats: [],
      });
    case 'GetSceneList':
      return ok({ currentProgramSceneName: programScene, currentProgramSceneUuid: scenes.find((s) => s.sceneName === programScene).sceneUuid, currentPreviewSceneName: null, currentPreviewSceneUuid: null, scenes });
    case 'GetCurrentProgramScene': {
      const s = scenes.find((x) => x.sceneName === programScene);
      return ok({ sceneName: s.sceneName, sceneUuid: s.sceneUuid, currentProgramSceneName: s.sceneName, currentProgramSceneUuid: s.sceneUuid });
    }
    case 'SetCurrentProgramScene': {
      const s = scenes.find((x) => x.sceneName === data?.sceneName || x.sceneUuid === data?.sceneUuid);
      if (!s) return fail(600, 'No source was found by the name or UUID.');
      programScene = s.sceneName;
      return ok();
    }
    case 'GetStats':
      return ok({ cpuUsage: media.cpu, memoryUsage: process.memoryUsage().rss / 1048576, activeFps: media.fps, renderSkippedFrames: media.drops, renderTotalFrames: media.frames, outputSkippedFrames: 0, outputTotalFrames: media.frames, webSocketSessionIncomingMessages: 0, webSocketSessionOutgoingMessages: 0, availableDiskSpace: 0, averageFrameRenderTime: 0 });
    case 'GetStreamStatus':
      // OBS never streams to platforms in server mode: Relay does (its outputs are the canvases).
      return ok({ outputActive: false, outputReconnecting: false, outputTimecode: '00:00:00.000', outputDuration: 0, outputCongestion: 0, outputBytes: 0, outputSkippedFrames: 0, outputTotalFrames: 0 });
    case 'GetOutputList':
      return ok({ outputs: ['landscape', 'vertical'].map((n) => ({ outputName: `ctd_relay_${n}`, outputKind: 'ffmpeg_muxer', outputActive: health().outputs[n], outputWidth: n === 'landscape' ? SIZE.lw : SIZE.vw, outputHeight: n === 'landscape' ? SIZE.lh : SIZE.vh, outputFlags: {} })) });
    case 'CallVendorRequest':
      if (data?.vendorName === 'ctd' && data?.requestType === 'GetHealth') return ok({ vendorName: 'ctd', requestType: 'GetHealth', responseData: health() });
      return fail(604, 'No vendor was found by that name.');
    default:
      return fail(204, `Unknown request type: ${type}`);
  }
}

const wss = new WebSocketServer({ host: '127.0.0.1', port: WS_PORT, handleProtocols: (protocols) => (protocols.has('obswebsocket.json') ? 'obswebsocket.json' : false) });
wss.on('connection', (sock) => {
  const password = wsPassword();
  const challenge = crypto.randomBytes(32).toString('base64');
  const salt = crypto.randomBytes(32).toString('base64');
  let identified = false;
  const send = (op, d) => sock.send(JSON.stringify({ op, d }));
  send(OP.Hello, { obsWebSocketVersion: '5.5.2', rpcVersion: 1, ...(password ? { authentication: { challenge, salt } } : {}) });
  const timer = setTimeout(() => !identified && sock.close(4007, 'Not identified in time.'), 10_000);
  sock.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      sock.close(4002, 'Message decode error.');
      return;
    }
    if (!identified) {
      if (msg.op !== OP.Identify) return sock.close(4007, 'Not identified.');
      if (password) {
        const expected = sha256b64(sha256b64(password + salt) + challenge);
        if (msg.d?.authentication !== expected) return sock.close(4009, 'Authentication failed.');
      }
      identified = true;
      clearTimeout(timer);
      send(OP.Identified, { negotiatedRpcVersion: 1 });
      return;
    }
    if (msg.op === OP.Request) {
      send(OP.RequestResponse, { requestType: msg.d?.requestType, requestId: msg.d?.requestId, ...handleRequest(msg.d?.requestType, msg.d?.requestData) });
    } else if (msg.op === OP.RequestBatch) {
      const results = (msg.d?.requests ?? []).map((r) => ({ requestType: r.requestType, requestId: r.requestId, ...handleRequest(r.requestType, r.requestData) }));
      send(OP.RequestBatchResponse, { requestId: msg.d?.requestId, results });
    } else if (msg.op === OP.Reidentify) {
      send(OP.Identified, { negotiatedRpcVersion: 1 });
    }
  });
  sock.on('close', () => clearTimeout(timer));
});

web.listen(WEB_PORT, '127.0.0.1', () => {
  log('info', 'CTD OBS stub up', { webPort: WEB_PORT, wsPort: WS_PORT, base: BASE, supervised: env.CTD_OBS_SUPERVISED === '1', size: `${SIZE.lw}x${SIZE.lh}+${SIZE.vw}x${SIZE.vh}` });
  startMedia();
});

function shutdown(sig) {
  stopping = true;
  log('info', 'stopping', { signal: sig });
  media.child?.kill('SIGTERM');
  wss.close();
  web.close();
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
