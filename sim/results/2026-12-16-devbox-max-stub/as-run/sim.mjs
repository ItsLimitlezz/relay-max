#!/usr/bin/env node
// Sealed simulation for CTD Relay / Relay Pro images. Plain Node 24, no dependencies.
//
// Runs inside a container made from the image under test, next to the server, on a Docker network
// with no route outside. Simulated OBS = ffmpeg test patterns. Simulated platforms = a local
// MediaMTX that accepts any RTMP publish ("the sink"). The server is driven through the same web
// API the dashboard uses. Nothing external is contacted and no secret is ever printed.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import httpMod from 'node:http';
import httpsMod from 'node:https';
import net from 'node:net';

const BASE = (process.env.SIM_BASE ?? 'https://relay:8443').replace(/\/+$/, '');
const RELAY_HOST = new URL(BASE).hostname;
const SELF = process.env.SIM_SELF ?? 'sim';
const PHASE = process.env.SIM_PHASE ?? 'main';
const SECONDS = Math.max(10, Number(process.env.SIM_SECONDS ?? 60));
const OUT = process.env.SIM_OUT ?? '/out';
const TOOLS = process.env.SIM_TOOLS ?? '/opt/ctd/tools';
const USER = process.env.SIM_USER ?? '';
const PASS = process.env.SIM_PASS ?? '';
const SETUP_CODE = process.env.SIM_SETUP_CODE ?? '';
const ONLY = (process.env.SIM_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const OBS_ON = /^(1|on|true|yes)$/i.test(process.env.SIM_OBS ?? '');
const SINK_PORT = 1935;
const SINK_URL = `rtmp://${SELF}:${SINK_PORT}/sink`;
const FEEDS = {
  landscape: { size: '1280x720', w: 1280, h: 720, fps: 30, kbps: 3000 },
  vertical: { size: '720x1280', w: 720, h: 1280, fps: 30, kbps: 2500 },
  guest: { size: '960x540', w: 960, h: 540, fps: 30, kbps: 1500 },
};

// ---------------------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
/** Never let a key, passphrase, token, setup code or address reach the report. */
const clean = (s) =>
  String(s)
    .replace(/(streamid|key|passphrase|token|password|secret)=[^&\s"',)]+/gi, '$1=<hidden>')
    .replace(/ctd_pat_[A-Za-z0-9_-]+/g, '<token>')
    .replace(/\b[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/g, '<setup-code>')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '<ip>');
class Skip extends Error {}
/** A failure that waiting longer cannot fix. */
class Fatal extends Error {}
const skip = (why) => {
  throw new Skip(why);
};
function need(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function until(fn, timeoutMs, everyMs = 1000, what = 'condition') {
  const end = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = undefined;
      if (err instanceof Fatal || Date.now() >= end) throw err;
    }
    if (Date.now() >= end) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`);
    await sleep(everyMs);
  }
}

// ---------------------------------------------------------------- web API client (cookie + CSRF)
const jar = new Map();
let csrf = '';
async function http(method, path, body, { auth = true, headers = {}, timeout = 20000 } = {}) {
  const h = { ...headers };
  if (auth && jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  if (auth && csrf && method !== 'GET') h['x-csrf-token'] = csrf;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout),
  });
  if (auth) {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || /max-age=0|expires=thu, 01 jan 1970/i.test(c)) jar.delete(name);
      else jar.set(name, value);
    }
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, json, text, headers: res.headers };
}
async function ok(method, path, body, opts) {
  const r = await http(method, path, body, opts);
  if (r.status < 200 || r.status >= 300) throw new Error(`${method} ${path.split('?')[0]} -> HTTP ${r.status} ${clean(r.text.slice(0, 180))}`);
  return r.json;
}
async function raw(method, path, { auth = true } = {}) {
  const h = {};
  if (auth && jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const res = await fetch(BASE + path, { method, headers: h, redirect: 'manual', signal: AbortSignal.timeout(20000) });
  return { status: res.status, headers: res.headers, buf: Buffer.from(await res.arrayBuffer()) };
}
const session = () => ok('GET', '/api/session');
const obsStatus = () => ok('GET', '/api/system/obs');
const obsLocal = () => ok('GET', '/api/obs-local/default');
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
const tcpOpen = (host, port) =>
  new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 3000 });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('timeout', () => (s.destroy(), resolve(false)));
    s.once('error', () => resolve(false));
  });
/** Ask for a WebSocket by hand, so the test controls the Origin and Cookie headers. Returns the HTTP status (101 = accepted). */
function wsUpgrade(path, { cookie = true, origin = BASE } = {}) {
  return new Promise((resolve) => {
    const u = new URL(BASE + path);
    const mod = u.protocol === 'https:' ? httpsMod : httpMod;
    const headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64') };
    if (origin) headers.Origin = origin;
    if (cookie && jar.size) headers.Cookie = cookieHeader();
    const req = mod.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'GET', headers, rejectUnauthorized: false, timeout: 8000 });
    req.on('upgrade', (_res, socket) => (socket.destroy(), resolve(101)));
    req.on('response', (res) => (res.resume(), resolve(res.statusCode)));
    req.on('error', () => resolve(0));
    req.on('timeout', () => (req.destroy(), resolve(0)));
    req.end();
  });
}
const destOf = (state, id) => (state.destinations ?? []).find((d) => d.destinationId === id);

// ---------------------------------------------------------------- child processes
const procs = new Set();
function run(name, cmd, args) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  child.simName = name;
  child.tail = [];
  child.stderr.on('data', (d) => {
    for (const l of String(d).split('\n')) {
      if (!l.trim()) continue;
      child.tail.push(clean(l).slice(0, 200));
      if (child.tail.length > 12) child.tail.shift();
    }
  });
  procs.add(child);
  child.on('close', () => procs.delete(child));
  return child;
}
const alive = (c) => !!c && c.exitCode === null && c.signalCode === null;
function kill(child) {
  return new Promise((resolve) => {
    if (!alive(child)) return resolve();
    child.once('close', () => resolve());
    child.kill('SIGTERM');
    setTimeout(() => alive(child) && child.kill('SIGKILL'), 3000);
  });
}
async function killAll() {
  await Promise.all([...procs].map(kill));
}

const FFMPEG = `${TOOLS}/ffmpeg`;
function pattern({ size, fps, kbps }) {
  // Same picture the repo's own dev simulator sends: a moving test pattern and a 440 Hz tone, 2 s keyframes.
  return [
    '-hide_banner', '-loglevel', 'error', '-re',
    '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${fps}`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps}k`,
    '-g', String(fps * 2), '-keyint_min', String(fps * 2), '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
  ];
}
/** The server builds its addresses from the name it was asked under; force the container name anyway. */
const toRelay = (url) => String(url).replace(/^(\w+:\/\/)[^/:?]+/, `$1${RELAY_HOST}`);
const sendRtmp = (feed, url) => run(`obs-${feed}`, FFMPEG, [...pattern(FEEDS[feed]), '-f', 'flv', toRelay(url)]);
const sendSrt = (feed, url) => run(`obs-srt-${feed}`, FFMPEG, [...pattern(FEEDS[feed]), '-f', 'mpegts', toRelay(url)]);

// The simulated platform: MediaMTX from the image, any publisher accepted, control API on loopback only.
const SINK_CFG = [
  'logLevel: warn',
  'api: yes',
  'apiAddress: 127.0.0.1:9997',
  'rtmp: yes',
  `rtmpAddress: :${SINK_PORT}`,
  'rtsp: no',
  'hls: no',
  'webrtc: no',
  'srt: no',
  'paths:',
  '  all_others:',
  '',
].join('\n');
function startSink() {
  fs.writeFileSync('/tmp/sink.yml', SINK_CFG);
  return run('sink', `${TOOLS}/mediamtx`, ['/tmp/sink.yml']);
}
async function sinkPaths() {
  const r = await fetch('http://127.0.0.1:9997/v3/paths/list', { signal: AbortSignal.timeout(5000) });
  const j = await r.json();
  return j.items ?? [];
}
const sinkPath = async (name) => (await sinkPaths()).find((p) => p.name === name);
function probe(url, timeoutMs = 25000) {
  return new Promise((resolve) => {
    const c = spawn(`${TOOLS}/ffprobe`, ['-v', 'error', '-rw_timeout', '15000000', '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels', '-of', 'json', url], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    const t = setTimeout(() => c.kill('SIGKILL'), timeoutMs);
    c.on('close', () => {
      clearTimeout(t);
      try {
        resolve(JSON.parse(out).streams ?? []);
      } catch {
        resolve([]);
      }
    });
  });
}
const fpsOf = (s) => {
  const [a, b] = String(s?.avg_frame_rate ?? '0/1').split('/').map(Number);
  return b ? a / b : 0;
};
const describe = (streams) =>
  streams.map((s) => (s.codec_type === 'video' ? `${s.codec_name} ${s.width}x${s.height}@${Math.round(fpsOf(s))}` : `${s.codec_name} ${s.sample_rate}Hz ${s.channels}ch`)).join(' + ') || 'no streams';

// ---------------------------------------------------------------- test runner
const results = [];
const ctx = { senders: {}, dest: {}, extra: {} };
const tests = [];
const test = (id, name, fn, phase = 'main') => tests.push({ id, name, fn, phase });

async function runAll() {
  const started = new Date().toISOString();
  for (const t of tests.filter((x) => x.phase === PHASE)) {
    if (ONLY.length && !ONLY.includes(t.id) && !t.always) continue;
    const t0 = Date.now();
    let status = 'pass';
    let detail = '';
    try {
      detail = (await t.fn()) ?? '';
    } catch (err) {
      status = err instanceof Skip ? 'skip' : 'fail';
      detail = err?.message ?? String(err);
    }
    const row = { id: t.id, name: t.name, status, detail: clean(detail).slice(0, 520), at: new Date(t0).toISOString().slice(11, 19), seconds: Math.round((Date.now() - t0) / 100) / 10 };
    results.push(row);
    console.log(`${status.toUpperCase().padEnd(4)} ${t.id.padEnd(18)} ${row.name}${row.detail ? ` :: ${row.detail}` : ''}`);
  }
  await killAll();
  const count = (s) => results.filter((r) => r.status === s).length;
  const summary = { phase: PHASE, started, finished: new Date().toISOString(), pass: count('pass'), fail: count('fail'), skip: count('skip') };
  try {
    fs.writeFileSync(`${OUT}/report-${PHASE}.json`, JSON.stringify({ summary, results }, null, 2));
    const lines = results.map((r) => `${r.status.toUpperCase().padEnd(4)}  ${r.id.padEnd(18)}  ${r.name}${r.detail ? `\n      ${r.detail}` : ''}`);
    fs.appendFileSync(`${OUT}/report.txt`, `== ${PHASE}: ${summary.pass} passed, ${summary.fail} failed, ${summary.skip} skipped\n${lines.join('\n')}\n\n`);
  } catch (err) {
    console.log(`could not write the report: ${clean(err.message)}`);
  }
  console.log(`-- ${PHASE}: ${summary.pass} passed, ${summary.fail} failed, ${summary.skip} skipped`);
  process.exit(summary.fail ? 1 : 0);
}
process.on('SIGTERM', () => void killAll().then(() => process.exit(143)));
process.on('SIGINT', () => void killAll().then(() => process.exit(130)));

// ================================================================ MAIN PHASE
test('sealed', 'Nothing outside is reachable from the test network', async () => {
  const tryConnect = (host, port) =>
    new Promise((resolve) => {
      const s = net.connect({ host, port, timeout: 3000 });
      s.once('connect', () => (s.destroy(), resolve(true)));
      s.once('timeout', () => (s.destroy(), resolve(false)));
      s.once('error', () => resolve(false));
    });
  const reached = [await tryConnect('1.1.1.1', 443), await tryConnect('8.8.8.8', 53)];
  let resolved = false;
  try {
    await Promise.race([dns.resolve4('example.com'), sleep(4000).then(() => Promise.reject(new Error('timeout')))]);
    resolved = true;
  } catch {
    // expected
  }
  need(!reached.includes(true) && !resolved, 'the test network can reach the internet: stop, this run is not sealed');
  ctx.sealed = true;
  return 'two outside connections and one outside name lookup all failed, as they must';
});

test('health', 'Server answers its health check', async () => {
  const r = await http('GET', '/healthz', undefined, { auth: false });
  need(r.status === 200 && r.json?.ok === true, `healthz HTTP ${r.status}`);
  ctx.health = r.json;
  const extra = Object.entries(r.json).filter(([k]) => !['ok', 'version'].includes(k)).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return `version ${r.json.version}${extra.length ? `, ${extra.join(', ')}` : ''}`;
});

test('setup', 'First-run setup creates the admin with the one-time code', async () => {
  need(ctx.sealed, 'not run: the network is not sealed');
  const before = await ok('GET', '/api/setup/status', undefined, { auth: false });
  need(before.needsSetup === true, 'this instance is already set up; the simulation needs a fresh data folder');
  need(SETUP_CODE && USER && PASS, 'the run script did not pass a setup code and test admin');
  const wrong = await http('POST', '/api/setup', { setupCode: 'AAAA-AAAA-AAAA', username: USER, password: PASS }, { auth: false });
  need(wrong.status === 403, `a wrong setup code was answered with HTTP ${wrong.status}, expected 403`);
  const me = await ok('POST', '/api/setup', { setupCode: SETUP_CODE, username: USER, password: PASS });
  need(me?.csrfToken && me?.user?.role === 'admin', 'setup did not return an admin session');
  csrf = me.csrfToken;
  const after = await ok('GET', '/api/setup/status', undefined, { auth: false });
  need(after.needsSetup === false, 'needsSetup is still true after setup');
  const again = await http('POST', '/api/setup', { setupCode: SETUP_CODE, username: 'second.admin', password: PASS }, { auth: false });
  need(again.status === 409, `a second setup was answered with HTTP ${again.status}, expected 409`);
  return 'wrong code refused (403), right code made the admin, second setup refused (409)';
});

test('auth', 'Sign-out, sign-in and the signed-out wall', async () => {
  await ok('POST', '/api/auth/logout');
  jar.clear();
  csrf = '';
  const walled = await http('GET', '/api/session', undefined, { auth: false });
  need(walled.status === 401, `signed-out request got HTTP ${walled.status}, expected 401`);
  const me = await ok('POST', '/api/auth/login', { username: USER, password: PASS });
  need(me?.csrfToken, 'sign-in returned no session');
  csrf = me.csrfToken;
  const noCsrf = await http('PUT', '/api/session/auto', { autoGoLive: false }, { headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, auth: false });
  need(noCsrf.status === 403, `a change without the CSRF token got HTTP ${noCsrf.status}, expected 403`);
  const who = await ok('GET', '/api/auth/me');
  return `signed in as an ${who?.user?.role ?? 'unknown'}; signed-out read 401; change without CSRF token 403`;
});

test('ingest', 'OBS setup lists RTMP, SRT and SRTLA addresses for both feeds', async () => {
  const info = await ok('GET', '/api/ingest');
  ctx.ingest = info;
  const feeds = Object.fromEntries((info.feeds ?? []).map((f) => [f.feed, f]));
  need(feeds.landscape?.fullUrl && feeds.vertical?.fullUrl, 'landscape or vertical RTMP address missing');
  ctx.feedInfo = feeds;
  const srt = info.srt?.enabled ? `SRT on (port ${info.srt.port})` : 'SRT OFF';
  const srtla = info.srtlaStatus?.enabled ? `SRTLA on (port ${info.srtlaStatus.port})` : 'SRTLA OFF';
  need(info.srt?.enabled && feeds.landscape.srtUrl, 'SRT is off or has no address');
  need(info.srtlaStatus?.enabled && feeds.landscape.srtla, 'SRTLA is off or has no address');
  return `RTMP on ${new URL(info.serverUrl.replace(/^rtmp/, 'http')).port || '1935'}, ${srt}, ${srtla}`;
});

test('sink', 'Simulated platform starts (local MediaMTX, any publisher)', async () => {
  ctx.sink = startSink();
  await until(async () => Array.isArray(await sinkPaths()), 15000, 500, 'the simulated platform');
  return `listening for RTMP on port ${SINK_PORT} inside the test network only`;
});

test('destinations', 'Two Custom RTMP destinations point at the simulated platform', async () => {
  const existing = await ok('GET', '/api/destinations');
  need(Array.isArray(existing) && existing.length === 0, `a fresh instance should have no destinations, found ${existing?.length}`);
  for (const feed of ['landscape', 'vertical']) {
    const d = await ok('POST', '/api/destinations', { platform: 'custom', name: `Sim sink ${feed}`, feed, ingestUrl: SINK_URL, streamKey: feed });
    need(d?.id, `no id for the ${feed} destination`);
    ctx.dest[feed] = d.id;
  }
  const all = await ok('GET', '/api/destinations');
  // Guard: this simulation may only ever go live to its own sink.
  const foreign = all.filter((d) => d.platform !== 'custom' || !String(d.ingestUrl ?? SINK_URL).startsWith(`rtmp://${SELF}:`));
  need(foreign.length === 0, 'found a destination that is not the simulated platform: refusing to go on');
  ctx.guarded = true;
  return `${all.length} destinations, both Custom RTMP to the simulated platform`;
});

test('defaults', 'Fresh-instance defaults; auto go-live is off before OBS starts sending', async () => {
  const s = await session();
  need(s.status === 'offline', `a fresh instance has session status ${s.status}`);
  ctx.defaults = { autoGoLive: !!s.autoGoLive, testMode: !!s.testMode };
  // Live safety: with CTD OBS inside the server, a fresh instance must not go live by itself.
  ctx.obsInServer = OBS_ON && 'obs' in (ctx.health ?? {});
  const text = `session offline; auto go-live default is ${s.autoGoLive ? 'ON' : 'off'}; test mode default is ${s.testMode ? 'on' : 'off'}`;
  if (ctx.obsInServer && !s.autoGoLive) return `${text}; left untouched, because off is the required default when CTD OBS is on`;
  const off = await ok('PUT', '/api/session/auto', { autoGoLive: false });
  need(off.autoGoLive === false, 'auto go-live did not turn off');
  need(!ctx.obsInServer, 'CTD OBS is on in this server and a fresh instance has auto go-live ON: it would go live as soon as OBS sends (switched off here so the other checks can run)');
  return `${text}; switched off for the controlled checks`;
});

// ================================================================ CTD OBS INSIDE THE SERVER (SIM_OBS=1)
// These run first, with CTD OBS as the feed source. They end by unlinking the inputs, so that the
// checks below can run with the simulated outside OBS on the same instance.
if (OBS_ON) {
  const obsFeedsBoth = async () => {
    const [st, s, m] = [await obsStatus(), await session(), await obsLocal()];
    const fed = ['landscape', 'vertical'].every((f) => m.inputs?.[f]?.fedBy === 'ctd-obs-server' && m.inputs[f].publishing === true);
    const online = (s.feeds ?? []).filter((f) => f.online && f.video).length >= 2;
    return st.state === 'running' && st.health?.outputs?.landscape === 'live' && st.health?.outputs?.vertical === 'live' && fed && online ? { st, s, m } : null;
  };

  test('obs-state', 'CTD OBS runs inside the server under the supervisor', async () => {
    need(ctx.obsInServer, 'the health check has no "obs" field: this is not a Max image, or CTD OBS is not switched on');
    const st = await until(async () => {
      const x = await obsStatus();
      if (x.state === 'stopped' || x.state === 'disabled') throw new Fatal(`CTD OBS is ${x.state}: ${x.problem ?? 'no reason given'}`);
      return x.state === 'running' && x.health?.ok ? x : null;
    }, 180000, 2000, 'CTD OBS to report running and healthy');
    const h = (await http('GET', '/healthz', undefined, { auth: false })).json ?? {};
    need(h.obs === 'running', `the health check says obs="${h.obs}"`);
    need(st.enabled === true && st.forced === true, `switch state is enabled=${st.enabled} forced=${st.forced}, expected both true with RELAY_PRO_OBS=1`);
    need(!(await tcpOpen(RELAY_HOST, st.webPort ?? 4860)) && !(await tcpOpen(RELAY_HOST, st.wsPort ?? 4455)), "CTD OBS's own ports can be reached from another machine; they must be loopback only");
    ctx.obs = { profile: st.profileId };
    return `state running, switched on by the container setting, feeds profile "${st.profileId}", restarts ${st.restarts ?? 0}; inside: obs ${st.health.obs}, ${st.health.fps} fps, cpu ${st.health.cpu}; its own two ports are closed to other machines`;
  });

  test('obs-feeds', 'CTD OBS feeds both inputs by itself over the loopback', async () => {
    need(ctx.obs, 'not run: CTD OBS is not running');
    const { s, m } = await until(obsFeedsBoth, 120000, 2000, 'both CTD OBS outputs to arrive on the inputs');
    const parts = [];
    for (const feed of ['landscape', 'vertical']) {
      const f = s.feeds.find((x) => x.feed === feed);
      const want = FEEDS[feed];
      need(/264/i.test(f?.video?.codec ?? ''), `${feed}: video codec is ${f?.video?.codec}`);
      if (f.video.width) need(f.video.width === want.w && f.video.height === want.h, `${feed}: ${f.video.width}x${f.video.height}, expected ${want.size}`);
      parts.push(`${feed} ${f.video.codec} ${f.video.width ?? '?'}x${f.video.height ?? '?'} + ${f.audio?.codec ?? 'no audio'}, fed by ${m.inputs[feed].fedBy}`);
    }
    need(s.status === 'offline', `the session is "${s.status}" although nobody pressed Go live`);
    ctx.obsFeeds = true;
    return parts.join('; ');
  });

  test('obs-proxy', 'CTD OBS Web opens only through Relay and only when signed in', async () => {
    need(ctx.obs, 'not run: CTD OBS is not running');
    const page = await http('GET', '/obs/', undefined, { headers: { accept: 'text/html' } });
    need(page.status === 200, `/obs/ signed in got HTTP ${page.status}`);
    const who = await http('GET', '/obs/whoami');
    need(who.status === 200 && who.json?.identity?.verified === true, `CTD OBS did not accept the identity Relay sent (HTTP ${who.status}, reason ${who.json?.identity?.reason ?? 'none'})`);
    const role = who.json.identity.claims?.role;
    need(role === 'admin', `CTD OBS sees the role "${role}", expected admin`);
    const anonPage = await http('GET', '/obs/', undefined, { auth: false, headers: { accept: 'text/html' } });
    need(anonPage.status === 302 && /\/login/.test(anonPage.headers.get('location') ?? ''), `/obs/ signed out got HTTP ${anonPage.status}, expected a redirect to the sign-in page`);
    const anonApi = await http('GET', '/obs/whoami', undefined, { auth: false, headers: { accept: 'application/json' } });
    need(anonApi.status === 401, `/obs/whoami signed out got HTTP ${anonApi.status}, expected 401`);
    const control = await http('GET', '/obs/__stub/state');
    need(control.status >= 400, `the stand-in's control API answered HTTP ${control.status} through Relay`);
    const ws = {
      ok: await wsUpgrade('/obs/ws'),
      noOrigin: await wsUpgrade('/obs/ws', { origin: null }),
      foreign: await wsUpgrade('/obs/ws', { origin: 'https://other.example' }),
      anon: await wsUpgrade('/obs/ws', { cookie: false }),
    };
    need(ws.ok === 101, `the WebSocket from Relay's own page got HTTP ${ws.ok}, expected 101`);
    need(ws.noOrigin === 403 && ws.foreign === 403, `a WebSocket without or with a foreign Origin got HTTP ${ws.noOrigin}/${ws.foreign}, expected 403`);
    need(ws.anon === 401, `a signed-out WebSocket got HTTP ${ws.anon}, expected 401`);
    return `signed in: page 200, identity accepted, role ${role}; signed out: page redirects to sign-in, API 401; WebSocket: own page 101, no Origin 403, foreign Origin 403, signed out 401; stand-in control API HTTP ${control.status}`;
  });

  test('obs-no-auto-live', 'CTD OBS sending does not go live until someone presses Go live', async () => {
    need(ctx.obsFeeds && ctx.guarded, 'not run: CTD OBS is not feeding the inputs, or the destinations were not verified');
    need((await session()).autoGoLive === false, 'auto go-live is ON for the profile CTD OBS feeds');
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      const s = await session();
      need(s.status === 'offline', `the session became "${s.status}" by itself, with nobody pressing Go live`);
      await sleep(2500);
    }
    need(await obsFeedsBoth(), 'CTD OBS stopped feeding the inputs during the check');
    const got = (await sinkPaths()).filter((p) => p.ready).length;
    need(got === 0, `the simulated platform received ${got} stream(s) before Go live`);
    const refuse = await http('PUT', '/api/session/auto', { autoGoLive: true });
    need(refuse.status === 409 && refuse.json?.code === 'confirm_required', `turning auto go-live on without the confirm got HTTP ${refuse.status} ${refuse.json?.code ?? ''}, expected 409 confirm_required`);
    need((await session()).autoGoLive === false, 'auto go-live turned on without the confirm');
    return 'CTD OBS fed both inputs for 15 s, the session stayed offline and the simulated platform received nothing; turning auto go-live on without the confirm is refused (409)';
  });

  test('obs-go-live', 'Go live with CTD OBS as the source: both destinations reach "live"', goLive);

  test('obs-platform-gets', 'Simulated platform receives the CTD OBS picture and sound', platformGets);

  test('obs-soak', `CTD OBS as the source stays live for ${SECONDS} s with no reconnects`, () => soakRun(SECONDS, true));

  test('obs-restart', 'CTD OBS restarts while live: feeds return and destinations recover', async () => {
    need(ctx.live, 'not run: the session is not live');
    const before = await obsStatus();
    const t0 = Date.now();
    await ok('POST', '/api/system/obs/restart', undefined, { timeout: 60000 });
    let dropped = false;
    const after = await until(async () => {
      const x = await obsFeedsBoth();
      const s = x?.s ?? (await session());
      if (!bothLive(s)) dropped = true;
      const fresh = x && (x.st.pid !== before.pid || x.st.since !== before.since);
      return fresh && s.status === 'live' && bothLive(s) ? x : null;
    }, 150000, 1000, 'CTD OBS to run again and both destinations to be live');
    const secs = Math.round((Date.now() - t0) / 1000);
    const b0 = Object.fromEntries((await sinkPaths()).map((p) => [p.name, p.bytesReceived ?? 0]));
    await sleep(8000);
    const grew = (await sinkPaths()).filter((p) => (p.bytesReceived ?? 0) > (b0[p.name] ?? 0)).length;
    need(grew === 2, `only ${grew} of 2 streams reach the simulated platform after the restart`);
    need(after.st.state === 'running', `CTD OBS is ${after.st.state} after the restart`);
    return `a new CTD OBS process was feeding both inputs and both destinations were live ${secs} s after the restart; destinations ${dropped ? 'dropped and reconnected' : 'were live at every check'}; the platform keeps receiving`;
  });

  test('obs-stop', 'Stop ends the session while CTD OBS keeps running', async () => {
    const text = await stopSession();
    need((await obsStatus()).state === 'running', 'CTD OBS stopped with the session');
    return `${text}; CTD OBS still running`;
  });

  test('obs-auto-go-live', 'With the explicit confirm, auto go-live starts the session when CTD OBS sends', async () => {
    need(ctx.obsFeeds && ctx.guarded, 'not run: CTD OBS is not feeding the inputs');
    need((await session()).status === 'offline', 'the session is not offline');
    const on = await http('PUT', '/api/session/auto', { autoGoLive: true, confirm: true });
    need(on.status === 200 && on.json?.autoGoLive === true, `turning auto go-live on with the confirm got HTTP ${on.status}`);
    try {
      const live = () => until(async () => { const s = await session(); return s.status === 'live' && bothLive(s) ? s : null; }, 12000, 1000, 'the session to go live');
      let how = 'right after the switch, because CTD OBS was already sending';
      const t0 = Date.now();
      if (!(await live().catch(() => null))) {
        how = 'when CTD OBS started sending again after a restart';
        await ok('POST', '/api/system/obs/restart', undefined, { timeout: 60000 });
        await until(async () => { const s = await session(); return s.status === 'live' && bothLive(s) ? s : null; }, 150000, 1000, 'the session to go live by itself');
      }
      return `went live by itself ${how} (${Math.round((Date.now() - t0) / 1000)} s)`;
    } finally {
      await http('PUT', '/api/session/auto', { autoGoLive: false });
      await http('POST', '/api/session/stop');
      await until(async () => (await session()).status === 'offline', 45000, 1000, 'the session to stop').catch(() => {});
      ctx.live = false;
    }
  });

  test('obs-takeover', 'An outside OBS with the stream key on an input CTD OBS feeds', async () => {
    need(ctx.obsFeeds, 'not run: CTD OBS is not feeding the inputs');
    await until(obsFeedsBoth, 60000, 2000, 'CTD OBS to feed both inputs again');
    const ext = sendRtmp('landscape', ctx.feedInfo.landscape.fullUrl);
    const t0 = Date.now();
    let tookAt = null;
    let lostAt = null;
    while (Date.now() - t0 < 30000) {
      await sleep(1000);
      if (tookAt === null && (await obsLocal()).inputs?.landscape?.publishing === false) tookAt = Date.now() - t0;
      if (!alive(ext)) { lostAt = Date.now() - t0; break; }
    }
    await kill(ext);
    const t1 = Date.now();
    await until(obsFeedsBoth, 90000, 1000, 'CTD OBS to feed the landscape input again');
    const back = Math.round((Date.now() - t1) / 1000);
    need(tookAt !== null || lostAt !== null, 'the outside OBS neither took the input nor was disconnected in 30 s');
    const sec = (ms) => Math.round(ms / 1000);
    if (tookAt !== null && lostAt === null) return `the outside OBS took the input after ${sec(tookAt)} s and held it for the 30 s of the check; CTD OBS fed it again ${back} s after the outside OBS stopped`;
    if (tookAt !== null) return `the outside OBS took the input after ${sec(tookAt)} s, then CTD OBS took it back and the outside OBS was disconnected at ${sec(lostAt)} s: the newest sender wins, so the two fight until the input is unlinked`;
    return `the outside OBS was disconnected after ${sec(lostAt)} s without holding the input; CTD OBS kept feeding it`;
  });

  test('obs-unlink', 'Unlinking both inputs frees them for an outside OBS', async () => {
    need(ctx.obs, 'not run: CTD OBS is not running');
    need((await session()).status === 'offline', 'the session is not offline');
    await ok('PUT', '/api/obs-local/default', { landscape: false, vertical: false });
    await until(async () => ((await session()).feeds ?? []).every((f) => !f.online), 60000, 1000, 'both inputs to go offline after unlinking');
    const m = await obsLocal();
    need(['landscape', 'vertical'].every((f) => !m.inputs?.[f]?.fedBy), 'an input is still marked as fed by CTD OBS');
    await sleep(8000);
    need(((await session()).feeds ?? []).every((f) => !f.online), 'CTD OBS came back onto an unlinked input');
    need((await obsStatus()).state === 'running', 'CTD OBS stopped when the inputs were unlinked');
    ctx.unlinked = true;
    return 'both inputs offline and unmarked, and they stayed free; CTD OBS keeps running';
  });
}

test('bad-key', 'A wrong stream key is refused', async () => {
  const good = ctx.feedInfo.landscape.fullUrl;
  const bad = good.replace(/key=[^&]+/, 'key=wrong-key-from-the-simulation');
  need(bad !== good, 'could not build a wrong-key address');
  const c = sendRtmp('landscape', bad);
  const refused = await until(async () => !alive(c), 20000, 500, 'the wrong-key sender to be refused').catch(() => false);
  const online = ((await session()).feeds ?? []).some((f) => f.online);
  await kill(c);
  need(refused, 'the server kept a sender with a wrong key connected for 20 s');
  need(!online, 'a feed came online with a wrong key');
  return 'the sender was disconnected and no feed came online';
});

test('feeds-rtmp', 'Simulated OBS sends landscape and vertical over RTMP', async () => {
  for (const feed of ['landscape', 'vertical']) ctx.senders[feed] = sendRtmp(feed, ctx.feedInfo[feed].fullUrl);
  let state = await until(
    async () => {
      const s = await session();
      for (const feed of ['landscape', 'vertical']) if (!alive(ctx.senders[feed])) throw new Fatal(`the ${feed} sender stopped: ${ctx.senders[feed].tail.slice(-2).join(' | ')}`);
      return (s.feeds ?? []).filter((f) => f.online && f.video).length >= 2 ? s : null;
    },
    45000, 1000, 'both feeds to come online',
  );
  const measured = await until(async () => {
    const s = await session();
    return (s.feeds ?? []).every((f) => f.bitrateKbps) ? s : null;
  }, 15000, 1000, 'bitrate readings').catch(() => state);
  state.feeds = measured.feeds;
  const parts = [];
  for (const f of state.feeds) {
    const want = FEEDS[f.feed];
    need(/264/i.test(f.video?.codec ?? ''), `${f.feed}: video codec is ${f.video?.codec}`);
    if (f.video.width) need(f.video.width === want.w && f.video.height === want.h, `${f.feed}: ${f.video.width}x${f.video.height}, expected ${want.size}`);
    parts.push(`${f.feed} ${f.video.codec} ${f.video.width ?? '?'}x${f.video.height ?? '?'}@${f.video.fps ?? '?'} + ${f.audio?.codec ?? 'no audio'} ${f.bitrateKbps ?? '?'} kbps`);
  }
  return parts.join('; ');
});

test('no-auto-live', 'Feeds arriving do not start the session while auto go-live is off', async () => {
  need(ctx.guarded, 'not run: destinations were not verified');
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const s = await session();
    need(s.status === 'offline', `the session became "${s.status}" by itself, with nobody pressing Go live`);
    await sleep(2500);
  }
  const online = ((await session()).feeds ?? []).filter((f) => f.online).length;
  need(online === 2, `only ${online} of 2 feeds were online during the check`);
  const got = (await sinkPaths()).filter((p) => p.ready).length;
  need(got === 0, `the simulated platform received ${got} stream(s) before Go live`);
  const why = ctx.obsInServer ? 'auto go-live off by default with CTD OBS on' : 'auto go-live switched off';
  return `both feeds online for 15 s, the session stayed offline and the simulated platform received nothing (${why})`;
});

test('test-mode', 'Test mode sends nothing to Custom RTMP destinations', async () => {
  need(ctx.guarded, 'not run: destinations were not verified');
  need((await session()).status === 'offline', 'the session is already running, so test mode cannot be changed');
  const on = await ok('PUT', '/api/session/test-mode', { testMode: true });
  need(on.testMode === true, 'test mode did not turn on');
  const start = await http('POST', '/api/session/start');
  await sleep(8000);
  const state = await session();
  const phases = (state.destinations ?? []).map((d) => d.phase);
  const ready = (await sinkPaths()).filter((p) => p.ready).length;
  if (state.status !== 'offline') await ok('POST', '/api/session/stop');
  await until(async () => (await session()).status === 'offline', 30000, 1000, 'the session to stop');
  const off = await ok('PUT', '/api/session/test-mode', { testMode: false });
  need(off.testMode === false, 'test mode did not turn off again');
  need(ready === 0, `the simulated platform received ${ready} stream(s) while test mode was on`);
  need(!phases.includes('live') && !phases.includes('connecting'), `a destination reached ${phases.join('/')} in test mode`);
  return `start answered HTTP ${start.status}; destination phases ${phases.join('/') || 'none'}; simulated platform received nothing`;
});

const bothLive = (s) => [ctx.dest.landscape, ctx.dest.vertical].every((id) => destOf(s, id)?.phase === 'live');
async function goLive() {
  need(ctx.guarded, 'not run: destinations were not verified');
  const t0 = Date.now();
  await ok('POST', '/api/session/start');
  const state = await until(
    async () => {
      const s = await session();
      const bad = [destOf(s, ctx.dest.landscape), destOf(s, ctx.dest.vertical)].find((x) => x?.phase === 'error');
      if (bad) throw new Fatal(`destination error: ${bad.message}`);
      return s.status === 'live' && bothLive(s) ? s : null;
    },
    60000, 1000, 'both destinations to be live',
  );
  ctx.live = true;
  return `live after ${Math.round((Date.now() - t0) / 100) / 10} s; session status ${state.status}`;
}
async function platformGets() {
  need(ctx.live, 'not run: the session is not live');
  const parts = [];
  for (const feed of ['landscape', 'vertical']) {
    const p = await until(async () => {
      const x = await sinkPath(`sink/${feed}`);
      return x?.ready ? x : null;
    }, 20000, 1000, `the ${feed} stream at the simulated platform`);
    const streams = await probe(`rtmp://127.0.0.1:${SINK_PORT}/sink/${feed}`);
    const v = streams.find((s) => s.codec_type === 'video');
    const a = streams.find((s) => s.codec_type === 'audio');
    const want = FEEDS[feed];
    need(v && a, `${feed}: the platform sees ${describe(streams)} (tracks ${JSON.stringify(p.tracks ?? [])})`);
    need(v.codec_name === 'h264' && v.width === want.w && v.height === want.h, `${feed}: video is ${describe([v])}, expected h264 ${want.size}`);
    need(Math.abs(fpsOf(v) - want.fps) < 1.5, `${feed}: ${fpsOf(v).toFixed(1)} fps, expected ${want.fps}`);
    need(a.codec_name === 'aac', `${feed}: audio is ${a.codec_name}`);
    parts.push(`${feed}: ${describe(streams)}`);
  }
  return parts.join('; ');
}
/** Stay live and watch: destinations, the fake platform and, with CTD OBS as the source, the OBS process itself. */
async function soakRun(seconds, withObs) {
  need(ctx.live, 'not run: the session is not live');
  const ids = [ctx.dest.landscape, ctx.dest.vertical];
  const seen = { fps: [], speed: [], kbps: [], notLive: 0, retries: 0, recoveries: 0 };
  const obs = { fps: [], cpu: [], bad: 0, restarts: 0, skipped: [] };
  const obs0 = withObs ? await obsStatus() : null;
  const bytes0 = Object.fromEntries((await sinkPaths()).map((p) => [p.name, p.bytesReceived ?? 0]));
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    await sleep(5000);
    const s = await session();
    for (const id of ids) {
      const d = destOf(s, id);
      if (d?.phase !== 'live') seen.notLive++;
      seen.retries = Math.max(seen.retries, d?.retries ?? 0);
      seen.recoveries = Math.max(seen.recoveries, d?.recoveries ?? 0);
      if (d?.stats && d.stats.uptimeSec > 8) {
        seen.fps.push(d.stats.fps);
        seen.speed.push(d.stats.speed);
        seen.kbps.push(d.stats.bitrateKbps);
      }
    }
    if (withObs) {
      const st = await obsStatus();
      const h = st.health ?? {};
      if (st.state !== 'running' || h.ok !== true || h.outputs?.landscape !== 'live' || h.outputs?.vertical !== 'live') obs.bad++;
      obs.restarts = Math.max(obs.restarts, (st.restarts ?? 0) - (obs0.restarts ?? 0));
      if (typeof h.fps === 'number') obs.fps.push(h.fps);
      if (typeof h.cpu === 'number') obs.cpu.push(h.cpu);
      if (typeof h.skippedFrames === 'number') obs.skipped.push(h.skippedFrames);
    }
  }
  const grew = (await sinkPaths()).filter((p) => (p.bytesReceived ?? 0) > (bytes0[p.name] ?? 0)).length;
  const min = (a) => (a.length ? Math.min(...a) : NaN);
  const max = (a) => (a.length ? Math.max(...a) : NaN);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  need(seen.notLive === 0, `a destination was not live in ${seen.notLive} sample(s)`);
  need(seen.retries === 0 && seen.recoveries === 0, `reconnects happened: retries ${seen.retries}, recoveries ${seen.recoveries}`);
  need(grew === 2, `only ${grew} of 2 streams kept growing at the simulated platform`);
  need(seen.fps.length > 0, 'the server reported no push statistics');
  need(min(seen.fps) >= 27 && min(seen.speed) >= 0.95, `lowest frame rate ${min(seen.fps)}, lowest speed ${min(seen.speed)}`);
  let text = `${seen.fps.length} samples: lowest ${min(seen.fps).toFixed(1)} fps, lowest speed ${min(seen.speed).toFixed(2)}x, average ${Math.round(avg(seen.kbps))} kbps per destination, 0 reconnects`;
  if (withObs) {
    need(obs.bad === 0, `CTD OBS was not running and healthy in ${obs.bad} sample(s)`);
    need(obs.restarts === 0, `CTD OBS restarted ${obs.restarts} time(s) during the soak`);
    const skipped = obs.skipped.length ? max(obs.skipped) - obs.skipped[0] : NaN;
    text += `; CTD OBS reported ${min(obs.fps)} to ${max(obs.fps)} fps, cpu up to ${max(obs.cpu)}, ${skipped} skipped frames, 0 restarts`;
  }
  return text;
}
async function stopSession() {
  need(ctx.live, 'not run: the session is not live');
  await ok('POST', '/api/session/stop');
  await until(async () => (await session()).status === 'offline', 45000, 1000, 'the session to be offline');
  await until(async () => (await sinkPaths()).filter((p) => p.ready).length === 0, 30000, 1000, 'the simulated platform to stop receiving');
  ctx.live = false;
  const phases = ((await session()).destinations ?? []).map((d) => d.phase);
  return `session offline; destination phases ${[...new Set(phases)].join('/')}; simulated platform receives nothing`;
}
/** With CTD OBS on, the long soak runs with CTD OBS as the source; this one is then a short repeat with the outside OBS. */
const OUTSIDE_SOAK = OBS_ON ? Math.min(SECONDS, 60) : SECONDS;

test('go-live', 'Session goes live and both destinations reach "live"', goLive);

test('platform-gets', 'Simulated platform receives the right picture and sound', platformGets);

test('soak', `Stays live for ${OUTSIDE_SOAK} s with steady frame rate and no reconnects`, () => soakRun(OUTSIDE_SOAK, false));

test('obs-drops', 'OBS feed drops and returns: destination waits, then recovers', async () => {
  need(ctx.live, 'not run: the session is not live');
  await kill(ctx.senders.landscape);
  const waiting = await until(async () => {
    const d = destOf(await session(), ctx.dest.landscape);
    return d && d.phase !== 'live' ? d : null;
  }, 45000, 1000, 'the landscape destination to notice the missing feed');
  const other = destOf(await session(), ctx.dest.vertical);
  ctx.senders.landscape = sendRtmp('landscape', ctx.feedInfo.landscape.fullUrl);
  const t0 = Date.now();
  await until(async () => destOf(await session(), ctx.dest.landscape)?.phase === 'live', 90000, 1000, 'the landscape destination to be live again');
  need(other?.phase === 'live', `the vertical destination was disturbed (${other?.phase}) by the landscape drop`);
  return `feed gone -> "${waiting.phase}"; vertical stayed live; back to live ${Math.round((Date.now() - t0) / 1000)} s after the feed returned`;
});

test('platform-drops', 'Platform drops and returns: destination retries, then recovers', async () => {
  need(ctx.live, 'not run: the session is not live');
  await kill(ctx.sink);
  let maxRetries = 0;
  const down = await until(async () => {
    const s = await session();
    const d = [destOf(s, ctx.dest.landscape), destOf(s, ctx.dest.vertical)];
    return d.every((x) => x && x.phase !== 'live') ? d : null;
  }, 60000, 1000, 'both destinations to notice the platform is gone');
  const feedsOk = ((await session()).feeds ?? []).filter((f) => f.online).length;
  ctx.sink = startSink();
  const t0 = Date.now();
  await until(async () => {
    const s = await session();
    const d = [destOf(s, ctx.dest.landscape), destOf(s, ctx.dest.vertical)];
    maxRetries = Math.max(maxRetries, ...d.map((x) => x?.retries ?? 0));
    return d.every((x) => x?.phase === 'live') ? d : null;
  }, 180000, 2000, 'both destinations to be live again');
  need(feedsOk === 2, `OBS feeds were disturbed by the platform outage (${feedsOk} of 2 online)`);
  return `platform gone -> "${[...new Set(down.map((d) => d.phase))].join('/')}"; OBS feeds stayed online; live again ${Math.round((Date.now() - t0) / 1000)} s after it returned (most retries seen: ${maxRetries})`;
});

test('stop', 'Stop ends the session and the platform stops receiving', stopSession);

test('auto-go-live', 'Auto go-live starts the session when OBS starts sending', async () => {
  need(ctx.guarded, 'not run: destinations were not verified');
  need((await session()).status === 'offline', 'the session is not offline');
  await kill(ctx.senders.landscape);
  await kill(ctx.senders.vertical);
  await until(async () => ((await session()).feeds ?? []).every((f) => !f.online), 45000, 1000, 'the feeds to go offline');
  await ok('PUT', '/api/session/auto', ctx.obsInServer ? { autoGoLive: true, confirm: true } : { autoGoLive: true });
  const t0 = Date.now();
  try {
    for (const feed of ['landscape', 'vertical']) ctx.senders[feed] = sendRtmp(feed, ctx.feedInfo[feed].fullUrl);
    await until(async () => {
      const s = await session();
      return s.status === 'live' && [ctx.dest.landscape, ctx.dest.vertical].every((id) => destOf(s, id)?.phase === 'live') ? s : null;
    }, 90000, 1000, 'the session to go live by itself');
    return `live ${Math.round((Date.now() - t0) / 1000)} s after OBS started sending, with nobody pressing Go live`;
  } finally {
    await http('PUT', '/api/session/auto', { autoGoLive: false });
    await http('POST', '/api/session/stop');
    await until(async () => (await session()).status === 'offline', 45000, 1000, 'the session to stop').catch(() => {});
  }
});

test('feeds-srt', 'Simulated OBS sends both feeds over SRT (encrypted)', async () => {
  await kill(ctx.senders.landscape);
  await kill(ctx.senders.vertical);
  await until(async () => ((await session()).feeds ?? []).every((f) => !f.online), 45000, 1000, 'the RTMP feeds to go offline');
  for (const feed of ['landscape', 'vertical']) ctx.senders[feed] = sendSrt(feed, ctx.feedInfo[feed].srtUrl);
  const state = await until(
    async () => {
      for (const feed of ['landscape', 'vertical']) if (!alive(ctx.senders[feed])) throw new Fatal(`the ${feed} SRT sender stopped: ${ctx.senders[feed].tail.slice(-2).join(' | ')}`);
      const s = await session();
      return (s.feeds ?? []).filter((f) => f.online && f.video).length >= 2 ? s : null;
    },
    45000, 1000, 'both feeds to come online over SRT',
  );
  ctx.srtFeeds = true;
  const hasPass = /passphrase=/.test(ctx.feedInfo.landscape.srtUrl);
  return `${state.feeds.map((f) => `${f.feed} ${f.video.codec} ${f.video.width ?? '?'}x${f.video.height ?? '?'}`).join('; ')}; address carries a passphrase: ${hasPass ? 'yes' : 'NO'}`;
});

test('thumbnail', 'Dashboard thumbnails for both feeds', async () => {
  const parts = [];
  for (const feed of ['landscape', 'vertical']) {
    const path = `/api/profiles/default/feeds/${feed}/preview.jpg`;
    const r = await until(async () => {
      const x = await raw('GET', path);
      return x.status === 200 ? x : null;
    }, 45000, 2000, `the ${feed} thumbnail`);
    need(/image\/jpeg/.test(r.headers.get('content-type') ?? '') && r.buf[0] === 0xff && r.buf[1] === 0xd8, `${feed}: the reply is not a JPEG picture`);
    parts.push(`${feed} ${Math.round(r.buf.length / 1024)} KB`);
  }
  const anon = await raw('GET', '/api/profiles/default/feeds/landscape/preview.jpg', { auth: false });
  need(anon.status === 401, `a signed-out thumbnail request got HTTP ${anon.status}, expected 401`);
  return `${parts.join(', ')}; signed-out request refused (401)`;
});

test('live-preview', 'Live preview (Watch) playlist for the landscape feed', async () => {
  const r = await until(async () => {
    const x = await http('GET', '/api/profiles/default/feeds/landscape/live.m3u8');
    if (x.status === 409) throw new Fatal(`live preview refused the feed codec: ${x.text.slice(0, 120)}`);
    return x.status === 200 && x.text.includes('#EXTM3U') ? x : null;
  }, 60000, 2000, 'the live preview playlist');
  return `playlist served, ${r.text.split('\n').filter((l) => l.trim()).length} lines`;
});

test('pull-link', 'Pull link: read a feed back over RTMP and SRT; wrong and revoked keys refused', async () => {
  const path = '/api/profiles/default/feeds/landscape/pull';
  const info = await ok('PUT', path, { enabled: true });
  need(info?.enabled && info.url, 'the pull link did not turn on');
  const isVideo = (s) => s.codec_type === 'video';
  const viaRtmp = await probe(toRelay(info.url));
  need(viaRtmp.some((s) => isVideo(s) && s.width === 1280), `RTMP read gave ${describe(viaRtmp)}`);
  let srtText = 'no SRT address offered';
  if (info.srtUrl) {
    const viaSrt = await probe(toRelay(info.srtUrl));
    need(viaSrt.some(isVideo), `SRT read gave ${describe(viaSrt)}`);
    srtText = `SRT read ${describe(viaSrt)}`;
  }
  const wrong = await probe(toRelay(info.url).replace(/key=[^&]+/, 'key=wrong-read-key'), 12000);
  need(wrong.length === 0, 'a wrong read key could read the feed');
  const del = await http('DELETE', path);
  need(del.status === 204 || del.status === 200, `turning the pull link off got HTTP ${del.status}`);
  const revoked = await probe(toRelay(info.url), 12000);
  need(revoked.length === 0, 'a revoked pull link can still read the feed');
  return `RTMP read ${describe(viaRtmp)}; ${srtText}; wrong key refused; revoked link refused (limit ${info.maxReaders} readers)`;
});

test('transcode', 'A destination re-encoded smaller on the server CPU (no GPU)', async () => {
  need(ctx.guarded && ctx.srtFeeds, 'not run: the feeds are not online');
  need((await session()).status === 'offline', 'the session is not offline');
  const dest = `/api/destinations/${ctx.dest.vertical}`;
  await ok('PUT', '/api/system/transcode', { enabled: true, maxWorkers: 2 });
  const caps = await until(async () => {
    const c = await ok('GET', '/api/system/transcode-capabilities');
    return c.state === 'ready' ? c : null;
  }, 90000, 2000, 'the encoder self-test');
  const working = (caps.encoders ?? []).filter((e) => e.ok).map((e) => e.encoder);
  try {
    await ok('PATCH', dest, { transcode: { mode: 'transcode', video: { codec: 'h264', width: 540, height: 960, fps: null, bitrateKbps: 1500, keyframeSec: 2, encoder: 'auto' }, audio: 'copy', fallback: 'stop' } });
    await ok('POST', '/api/session/start');
    const d = await until(async () => {
      const x = destOf(await session(), ctx.dest.vertical);
      if (x?.phase === 'error') throw new Fatal(`destination error: ${x.message}`);
      return x?.phase === 'live' && x.transcode?.state === 'running' ? x : null;
    }, 90000, 1000, 'the re-encoded destination to be live');
    await sleep(8000);
    const streams = await probe(`rtmp://127.0.0.1:${SINK_PORT}/sink/vertical`);
    const v = streams.find((s) => s.codec_type === 'video');
    need(v && v.width === 540 && v.height === 960, `the platform sees ${describe(streams)}, expected 540x960`);
    const now = destOf(await session(), ctx.dest.vertical)?.transcode ?? d.transcode;
    need(now.state === 'running', `transcoding state became "${now.state}": ${now.message ?? ''}`);
    return `platform receives ${describe(streams)}; encoder ${now.encoder}, speed ${now.speed ?? '?'}x; working encoders: ${working.join(', ') || 'none'}`;
  } finally {
    await http('POST', '/api/session/stop');
    await until(async () => (await session()).status === 'offline', 45000, 1000, 'the session to stop').catch(() => {});
    await http('PATCH', dest, { transcode: null });
    await http('PUT', '/api/system/transcode', { enabled: false, maxWorkers: 2 });
  }
});

test('guest-feed', 'Extra (guest) feed: make a slot and send to it', async () => {
  const made = await ok('POST', '/api/profiles/default/guest-feeds', { name: 'Sim guest' });
  const slot = made?.guestFeed?.slot;
  need(slot && made.ingest?.fullUrl, 'no slot or no address for the guest');
  ctx.guest = { slot, base: `/api/profiles/default/guest-feeds/${slot}` };
  ctx.senders.guest = sendRtmp('guest', made.ingest.fullUrl);
  let list;
  const g = await until(async () => {
    if (!alive(ctx.senders.guest)) throw new Fatal(`the guest sender stopped: ${ctx.senders.guest.tail.slice(-2).join(' | ')}`);
    list = await ok('GET', '/api/profiles/default/guest-feeds');
    const x = (list.guestFeeds ?? []).find((f) => f.slot === slot);
    return x?.online && x.video ? x : null;
  }, 45000, 1000, 'the guest feed to come online');
  return `guest online: ${g.video.codec} ${g.video.width ?? '?'}x${g.video.height ?? '?'}; limit ${list.maxSlots} slots`;
});

async function waitRoute(base, id) {
  return until(async () => {
    const l = await ok('GET', `${base}/routes`);
    const x = (l.routes ?? []).find((r) => r.id === id);
    if (x && ['failed', 'blocked'].includes(x.state)) throw new Fatal(`route is ${x.state}: ${x.message ?? ''}`);
    return x?.state === 'running' ? x : null;
  }, 60000, 1000, 'the route to run');
}

test('guest-route-out', 'Guest feed sent on to a custom RTMP target', async () => {
  need(ctx.guest, 'not run: there is no guest feed');
  const { base } = ctx.guest;
  const loop = await http('POST', `${base}/routes`, { kind: 'rtmp', url: 'rtmp://127.0.0.1:1935/sink', streamKey: 'guest', auto: false });
  need(loop.status === 400, `a loopback target was answered with HTTP ${loop.status}, expected 400`);
  const made = await ok('POST', `${base}/routes`, { kind: 'rtmp', url: SINK_URL, streamKey: 'guest', auto: true });
  const id = (made.route ?? made).id;
  need(id, 'the route has no id');
  await waitRoute(base, id);
  await until(async () => (await sinkPath('sink/guest'))?.ready, 30000, 1000, 'the guest stream at the simulated platform');
  const streams = await probe(`rtmp://127.0.0.1:${SINK_PORT}/sink/guest`);
  const v = streams.find((s) => s.codec_type === 'video');
  need(v && v.width === FEEDS.guest.w && v.height === FEEDS.guest.h, `the platform sees ${describe(streams)}`);
  const del = await http('DELETE', `${base}/routes/${id}`);
  need(del.status === 204, `deleting the route got HTTP ${del.status}`);
  return `loopback target refused (400); platform receives ${describe(streams)}`;
});

test('guest-route-in', "Guest feed used as the profile's landscape input", async () => {
  need(ctx.guest, 'not run: there is no guest feed');
  const { base } = ctx.guest;
  const landscape = async () => ((await session()).feeds ?? []).find((f) => f.feed === 'landscape');
  await kill(ctx.senders.landscape);
  await until(async () => !(await landscape())?.online, 45000, 1000, 'the landscape input to be free');
  const made = await ok('POST', `${base}/routes`, { kind: 'profile', profileId: 'default', feed: 'landscape', auto: true });
  const id = (made.route ?? made).id;
  await waitRoute(base, id);
  const f = await until(async () => {
    const x = await landscape();
    return x?.online && x.video?.width === FEEDS.guest.w ? x : null;
  }, 45000, 1000, 'the guest picture on the landscape input');
  await http('DELETE', `${base}/routes/${id}`);
  await kill(ctx.senders.guest);
  const gone = await http('DELETE', base);
  need(gone.status === 204 || gone.status === 200, `deleting the guest slot got HTTP ${gone.status}`);
  return `landscape input now shows the guest picture (${f.video.width}x${f.video.height}); route and slot removed again`;
});

test('api-token', 'API token: v1 answers with it, refuses without it and outside its scope', async () => {
  const made = await ok('POST', '/api/tokens', { name: 'sim', scopes: ['status:read', 'apps:read'], profileId: null });
  need(made?.secret && made.token?.id, 'no token was returned');
  ctx.token = { id: made.token.id, secret: made.secret };
  ctx.v1 = (path, tok = ctx.token.secret) => http('GET', `/api/v1${path}`, undefined, { auth: false, headers: tok ? { authorization: `Bearer ${tok}` } : {} });
  const root = await ctx.v1('/');
  need(root.status === 200 && root.json?.version, `v1 root got HTTP ${root.status}`);
  const profiles = await ctx.v1('/profiles');
  need(profiles.status === 200 && (profiles.json?.items ?? []).length >= 1, `v1 profiles got HTTP ${profiles.status}`);
  const status = await ctx.v1('/status?profile=default');
  need(status.status === 200 && status.json?.session && Array.isArray(status.json.feeds), `v1 status got HTTP ${status.status}`);
  const anon = await ctx.v1('/status?profile=default', null);
  need(anon.status === 401, `v1 without a token got HTTP ${anon.status}, expected 401`);
  const outside = await ctx.v1('/profiles/default/ingest');
  need(outside.status === 403, `a token without the ingest scope got HTTP ${outside.status} on stream keys, expected 403`);
  ctx.extra.version = { version: root.json.version, api: root.json.apiRevision, build: root.json.build?.commit ?? null };
  return `version ${root.json.version}, API ${root.json.apiRevision}, build ${root.json.build?.commit ?? '?'}; ${profiles.json.items.length} profile(s); no token 401; stream keys without the scope 403`;
});

test('studio', 'Studio (CTD Overlay) runs inside and is linked to Relay', async () => {
  const st = await ok('GET', '/api/system/studio');
  need(st.state === 'running', `Studio state is "${st.state}": ${st.problem ?? ''}`);
  const page = await http('GET', '/studio/');
  need(page.status === 200, `/studio/ signed in got HTTP ${page.status}`);
  const anon = await http('GET', '/studio/', undefined, { auth: false });
  need(anon.status === 401 || (anon.status >= 300 && anon.status < 400), `/studio/ signed out got HTTP ${anon.status}`);
  let apps = 'connected apps not checked (no token)';
  if (ctx.v1) {
    let a = await ctx.v1('/apps');
    if (a.status === 200 && !(a.json?.items ?? []).length) a = await ctx.v1('/apps?profile=*');
    const o = (a.json?.items ?? []).find((x) => x.kind === 'ctd-overlay');
    need(a.status === 200 && o?.online, `Overlay is not listed as an online connected app (HTTP ${a.status})`);
    apps = `connected app "${o.name}" ${o.version ?? ''} online`;
  }
  return `Studio ${st.state}, restarts ${st.restarts ?? 0}; /studio/ signed in 200, signed out ${anon.status}; ${apps}`;
});

test('token-revoke', 'A revoked API token stops working', async () => {
  need(ctx.token, 'not run: no token was made');
  const del = await http('DELETE', `/api/tokens/${ctx.token.id}`);
  need(del.status >= 200 && del.status < 300, `revoking got HTTP ${del.status}`);
  const r = await ctx.v1('/');
  need(r.status === 401, `the revoked token got HTTP ${r.status}, expected 401`);
  return 'the revoked token is refused (401)';
});

test('srtla', 'SRTLA receiver is up and every feed has a bonded address', async () => {
  const info = await ok('GET', '/api/ingest');
  const st = info.srtlaStatus;
  need(st?.enabled, `SRTLA is off: ${st?.reason ?? 'no reason given'}`);
  need(info.feeds.every((f) => f.srtla?.url || f.srtla?.streamId), 'a feed has no SRTLA address');
  return `receiver on UDP ${st.port}, up to ${st.maxGroups} bonded senders`;
});

test('srtla-send', 'Bonded send over several links', async () => skip('the image has no bonded sender (srtla_send), so this is not simulated; plain SRT covers the same key and passphrase path'));

test('obs-in-server', 'CTD OBS inside the server (Relay Pro Max only)', async () => {
  const h = (await http('GET', '/healthz', undefined, { auth: false })).json ?? {};
  const page = await http('GET', '/obs/', undefined, { headers: { accept: 'application/json' } });
  if (!('obs' in h)) {
    if (page.status === 503 && page.json?.code === 'obs_disabled') return 'a Max image with CTD OBS switched off: the health check has no "obs" field and /obs/ answers 503 obs_disabled';
    skip(`not a Max image: the health check has no "obs" field (/obs/ answers HTTP ${page.status})`);
  }
  need(OBS_ON, `the health check says obs="${h.obs}" although this run did not switch CTD OBS on`);
  const st = await until(async () => { const x = await obsStatus(); return x.state === 'running' ? x : null; }, 180000, 3000, 'CTD OBS to report running');
  need(page.status === 200, `/obs/ signed in got HTTP ${page.status}`);
  const anon = await http('GET', '/obs/', undefined, { auth: false });
  need(anon.status !== 200, 'the CTD OBS page opens without signing in');
  return `switched on: state ${st.state}, restarts since the server started ${st.restarts ?? 0}; /obs/ signed in 200, signed out ${anon.status}`;
});

if (OBS_ON) {
  test('obs-relink', 'Linking the inputs again makes CTD OBS the source again', async () => {
    need(ctx.unlinked, 'not run: the inputs were not unlinked');
    for (const k of ['landscape', 'vertical', 'guest']) await kill(ctx.senders[k]);
    await until(async () => ((await session()).feeds ?? []).every((f) => !f.online), 60000, 1000, 'the outside feeds to go offline');
    need((await session()).status === 'offline', 'the session is not offline');
    await ok('PUT', '/api/obs-local/default', { landscape: true, vertical: true });
    const t0 = Date.now();
    await until(async () => {
      const [st, s, m] = [await obsStatus(), await session(), await obsLocal()];
      const fed = ['landscape', 'vertical'].every((f) => m.inputs?.[f]?.fedBy === 'ctd-obs-server' && m.inputs[f].publishing === true);
      return st.state === 'running' && fed && (s.feeds ?? []).filter((f) => f.online && f.video).length >= 2;
    }, 120000, 1000, 'CTD OBS to feed both inputs again');
    need((await session()).status === 'offline', 'linking the inputs started a session');
    return `CTD OBS fed both inputs again ${Math.round((Date.now() - t0) / 1000)} s after linking; session still offline`;
  });
}

test('save-state', 'Remember settings for the restart check', async () => {
  const info = await ok('GET', '/api/ingest');
  const dests = await ok('GET', '/api/destinations');
  const state = {
    keys: Object.fromEntries(info.feeds.map((f) => [f.feed, sha(f.streamKey)])),
    srt: sha(info.feeds[0]?.srtUrl ?? ''),
    destinations: dests.map((d) => `${d.platform}:${d.name}:${d.feed}`).sort(),
    extra: ctx.extra,
  };
  fs.writeFileSync(`${OUT}/state.json`, JSON.stringify(state));
  return `${dests.length} destinations and ${Object.keys(state.keys).length} stream keys noted (as fingerprints only)`;
});

// ================================================================ AFTER-RESTART PHASE
test('r-health', 'Server is healthy after a restart', async () => {
  const r = await http('GET', '/healthz', undefined, { auth: false });
  need(r.status === 200 && r.json?.ok === true, `healthz HTTP ${r.status}`);
  return `version ${r.json.version}`;
}, 'after-restart');

test('r-setup', 'No new first-run setup after a restart', async () => {
  const s = await ok('GET', '/api/setup/status', undefined, { auth: false });
  need(s.needsSetup === false, 'the instance asks for setup again');
  return 'the admin account survived';
}, 'after-restart');

test('r-login', 'The same admin can sign in', async () => {
  const me = await ok('POST', '/api/auth/login', { username: USER, password: PASS });
  need(me?.csrfToken, 'sign-in failed');
  csrf = me.csrfToken;
  return 'signed in';
}, 'after-restart');

test('r-settings', 'Stream keys, SRT passphrase and destinations are unchanged', async () => {
  const before = JSON.parse(fs.readFileSync(`${OUT}/state.json`, 'utf8'));
  const info = await ok('GET', '/api/ingest');
  const dests = await ok('GET', '/api/destinations');
  const keys = Object.fromEntries(info.feeds.map((f) => [f.feed, sha(f.streamKey)]));
  need(JSON.stringify(keys) === JSON.stringify(before.keys), 'a stream key changed across the restart');
  need(sha(info.feeds[0]?.srtUrl ?? '') === before.srt, 'the SRT address or passphrase changed across the restart');
  const now = dests.map((d) => `${d.platform}:${d.name}:${d.feed}`).sort();
  need(JSON.stringify(now) === JSON.stringify(before.destinations), `destinations changed: ${now.length} now, ${before.destinations.length} before`);
  const s = await session();
  need(s.status === 'offline', `session is ${s.status} after a restart, expected offline`);
  return `${dests.length} destinations, both stream keys and the SRT passphrase identical; session offline`;
}, 'after-restart');

if (OBS_ON) {
  test('r-obs', 'After a server restart CTD OBS runs and feeds again, and nothing goes live by itself', async () => {
    const t0 = Date.now();
    await until(async () => {
      const [st, s, m] = [await obsStatus(), await session(), await obsLocal()];
      if (st.state === 'stopped' || st.state === 'disabled') throw new Fatal(`CTD OBS is ${st.state}: ${st.problem ?? 'no reason given'}`);
      const fed = ['landscape', 'vertical'].every((f) => m.inputs?.[f]?.fedBy === 'ctd-obs-server' && m.inputs[f].publishing === true);
      return st.state === 'running' && st.health?.ok && fed && (s.feeds ?? []).filter((f) => f.online && f.video).length >= 2;
    }, 240000, 2000, 'CTD OBS to run and feed both inputs after the restart');
    const secs = Math.round((Date.now() - t0) / 1000);
    need((await session()).autoGoLive === false, 'auto go-live is ON after the restart');
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      const s = await session();
      need(s.status === 'offline', `the session became "${s.status}" by itself after the restart`);
      await sleep(2500);
    }
    return `CTD OBS running and feeding both inputs ${secs} s into the check; auto go-live still off; session stayed offline for 15 s with the feeds online`;
  }, 'after-restart');
}

await runAll();
