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
// The lowest frame rate CTD OBS in the server may draw at during the soak, over each 5 s of it, and how many of all its pictures
// may be late. The destination always gets 30 fps, because OBS repeats the last picture when it is late, so only this shows a
// choppy show: the first limit a bad stretch, the second small stutters again and again.
const OBS_MIN_FPS = Number(process.env.SIM_OBS_MIN_FPS) || 25;
const OBS_MAX_LATE = Number(process.env.SIM_OBS_MAX_LATE) || 0.02;
// A camera for CTD OBS's scene during the soak (SIM_CAMERA=cam720 or cam1080; run-sim.sh makes the clip and checks the value).
const CAMERA = process.env.SIM_CAMERA ?? '';
const CAMERA_SIZE = { cam720: '1280x720', cam1080: '1920x1080' }[CAMERA] ?? '';
// What both inputs are sent at with CTD OBS in the server, still picture or not (constant bitrate): CTD OBS's fresh profile
// (ctd-live-source, docs/supervised.md), and Relay's own vertical without a graphics card (relay-pro, media/vertical-crop.ts).
// Less than three quarters of it for more than LOW_MAX_SECONDS means the encoder started wrong: a blocky picture, while all
// else looks fine. (Not half: an encoder that takes 30 fps for 60 settles just above half. Good starts stay within 4 %.)
const TARGET_KBPS = { landscape: 4500, vertical: 3500, verticalByRelay: 4000 };
const LOW_MAX_SECONDS = 10;
const LOW_SHARE = 0.75;
// How long the camera that starts late is watched.
const LATE_SECONDS = 45;
/** How soon it must be shown. CTD OBS hears from the server that it started, and looks every 10 s by itself. */
const LATE_SHOWN_SECONDS = 15;
/** How soon after a phone lost its network the backup must be on (it takes about 4.5 s), and how soon after it sends again the phone (6 to 7 s). */
const BACKUP_SECONDS = 10;
const RETURN_SECONDS = 20;
/** Between two pictures there may be a fade (it shows neither, for 0.2 s). Longer than this it was the reconnecting card. */
const FADE_SECONDS = 1;
/** With no backup to go to: how soon after a phone was lost its reconnecting card must be up (it takes about 2 s), and how long that is watched. */
const CARD_SECONDS = 4;
const ALONE_SECONDS = 12;
/** How long CTD OBS compares every picture of a camera with its failure picture before that comes, and how many pictures of it viewers may see (2 as a rule). */
const COMPARE_SECONDS = 30;
const FAILED_PICTURES = 5;
/** How often obs-take-give takes both inputs away from CTD OBS and gives them back. */
const TAKE_ROUNDS = 8;
/** How much more memory (MB) CTD OBS may use after that. It closes and opens its video encoders every time. */
const TAKE_GROWTH_MB = 300;
// How far that camera's sound may be from its picture in what CTD OBS records, in ms: before it (which is easier to notice) and
// after it. Broadcasters allow 40 and 60 (EBU R 37); a picture OBS draws late, on a busy machine, comes on top here.
const SOUND_EARLY_MS = Number(process.env.SIM_SOUND_EARLY_MS) || 50;
const SOUND_LATE_MS = Number(process.env.SIM_SOUND_LATE_MS) || 80;
const FEED_STARTS = Math.max(1, Number(process.env.SIM_FEED_STARTS) || 6);
const targetKbps = (feed, byRelay) => TARGET_KBPS[feed === 'vertical' && byRelay ? 'verticalByRelay' : feed];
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

// ---------------------------------------------------------------- CTD OBS inside the server
// With CTD OBS on in the server (SIM_OBS=1 on a Max image), IT is the OBS that feeds the profile:
// Relay marks both inputs as fed by it, gives it its own key, and refuses the profile's own key on
// those inputs (one publisher per input, so two can never kick each other off mid-show). The checks
// below that are about "OBS sends" or "OBS stops sending" then act on that child, the way an admin
// does in Settings, instead of on a simulated desktop OBS.
const serverObs = () => ctx.obsInServer === true;
const obsState = async () => (await ok('GET', '/api/system/obs')).state;
const feedsOnline = async () => ((await session()).feeds ?? []).filter((f) => f.online && f.video).length;
async function serverObsStop() {
  await ok('POST', '/api/system/obs/stop');
  await until(async () => (await feedsOnline()) === 0, 45000, 1000, 'the inputs to go offline after CTD OBS was stopped');
}
async function serverObsStart() {
  await ok('POST', '/api/system/obs/start');
  await until(async () => (await obsState()) === 'running', 120000, 1000, 'CTD OBS to run again');
}
const obsStatus = () => ok('GET', '/api/system/obs');
const obsLocal = () => ok('GET', '/api/obs-local/default');
/**
 * Without a graphics card CTD OBS sends landscape only (its vertical canvas is off) and Relay makes
 * the vertical input itself from the landscape one (relay-pro #15). The status of CTD OBS says so
 * (`verticalFromLandscape`). True when that is the case on this server right now.
 */
// The stand-in image (no real CTD OBS) sends at bitrates of its own: the targets do not apply to it. Only it answers with an identity.
const isStandIn = async () => !!(await http('GET', '/obs/whoami')).json?.identity;
const relayMakesVertical = (st) => !!st?.verticalFromLandscape;
/**
 * Is this input fed by who should feed it? Linked to CTD OBS in the server and published by it; or,
 * for a vertical input Relay makes itself, linked and NOT published by CTD OBS (Relay publishes it).
 */
const sourceOk = (inputs, feed, relayVertical) =>
  inputs?.[feed]?.fedBy === 'ctd-obs-server' && (feed === 'vertical' && relayVertical ? inputs[feed].publishing !== true : inputs[feed].publishing === true);
/** CTD OBS's own word for its outputs: both live, or landscape live and vertical "off" while Relay makes the vertical input. */
const outputsOk = (outputs, relayVertical) => outputs?.landscape === 'live' && outputs?.vertical === (relayVertical ? 'off' : 'live');
/** True when every one of these inputs is fed by who should feed it (see sourceOk). */
const fedByServerObs = (marks, relayVertical = false, feeds = ['landscape', 'vertical']) => feeds.every((f) => sourceOk(marks.inputs, f, relayVertical));
const tcpOpen = (host, port) =>
  new Promise((resolve) => {
    const c = net.connect({ host, port, timeout: 3000 });
    c.once('connect', () => (c.destroy(), resolve(true)));
    c.once('timeout', () => (c.destroy(), resolve(false)));
    c.once('error', () => resolve(false));
  });
/** Ask for a WebSocket by hand, so the check controls the Origin and Cookie headers. Returns the HTTP status (101 = accepted). */
function wsUpgrade(path, { cookie = true, origin = BASE } = {}) {
  return new Promise((resolve) => {
    const u = new URL(BASE + path);
    const mod = u.protocol === 'https:' ? httpsMod : httpMod;
    const headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64') };
    if (origin) headers.Origin = origin;
    if (cookie && jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const req = mod.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'GET', headers, rejectUnauthorized: false, timeout: 8000 });
    req.on('upgrade', (_res, socket) => (socket.destroy(), resolve(101)));
    req.on('response', (res) => (res.resume(), resolve(res.statusCode)));
    req.on('error', () => resolve(0));
    req.on('timeout', () => (req.destroy(), resolve(0)));
    req.end();
  });
}
/** Picture size: exact for the simulated OBS; for CTD OBS in the server its own canvas, right way up. */
function sizeOk(feed, w, h) {
  if (!serverObs()) return w === FEEDS[feed].w && h === FEEDS[feed].h;
  return feed === 'vertical' ? h > w : w > h;
}
const destOf = (state, id) => (state.destinations ?? []).find((d) => d.destinationId === id);

// ---------------------------------------------------------------- a camera in CTD OBS
// Only from inside the server's container can CTD OBS be given orders and its log be read, so run-sim.sh runs camera.mjs there
// for every out/camera-ask-<n> written here, and puts what it printed into out/camera-answer-<n>.
let asks = 0;
async function inServer(...order) {
  const n = ++asks;
  fs.writeFileSync(`${OUT}/camera-ask-${n}.part`, `${order.join(' ')}\n`);
  fs.renameSync(`${OUT}/camera-ask-${n}.part`, `${OUT}/camera-ask-${n}`);
  const answer = `${OUT}/camera-answer-${n}`;
  await until(async () => fs.existsSync(answer), 60000, 500, 'an answer from inside the server');
  const said = fs.readFileSync(answer, 'utf8').trim();
  try {
    return JSON.parse(said);
  } catch {
    throw new Error(`CTD OBS and its camera: ${said.slice(0, 200)}`);
  }
}
/** What the camera sources wrote in CTD OBS's log after `from`: over what they play, when a picture came, how often the reconnecting card took its place. */
async function cameraLog(from) {
  const { over, lines } = await inServer('log', from);
  return {
    over,
    live: lines.filter((l) => l.endsWith(' → live')),
    lost: lines.filter((l) => l.includes(': no signal for ')).length,
  };
}
/** Milliseconds from a moment to a line of that log, which begins with the time of day in UTC. */
const lineAfter = (line, moment) => (((Date.parse(`1970-01-01T${line.slice(0, 12)}Z`) - moment) % 864e5) + 864e5) % 864e5;
const extraFeed = async (slot) => ((await ok('GET', '/api/profiles/default/guest-feeds')).guestFeeds ?? []).find((f) => f.slot === slot);
/** The extra feeds of one check, and the way to get rid of them. */
function extraFeeds() {
  const slots = [];
  return {
    async add(name) {
      const made = await ok('POST', '/api/profiles/default/guest-feeds', { name });
      slots.push(made.guestFeed.slot);
      return { slot: made.guestFeed.slot, url: toRelay(made.ingest.srtUrl) };
    },
    async remove() {
      for (const slot of slots) await http('DELETE', `/api/profiles/default/guest-feeds/${slot}`).catch(() => {});
    },
  };
}
/** Waits until Relay says that this extra feed is online. */
const feedOnline = (slot, sender) =>
  until(async () => {
    if (!alive(sender)) throw new Fatal(`the camera stopped: ${sender.tail.slice(-2).join(' | ')}`);
    return (await extraFeed(slot))?.online;
  }, 45000, 1000, 'the camera to come online');

// ---------------------------------------------------------------- child processes
const procs = new Set();
function run(name, cmd, args, stdin = 'ignore') {
  const child = spawn(cmd, args, { stdio: [stdin, 'ignore', 'pipe'] });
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
/** A camera that claps once a second: three white pictures, and a 2 kHz tone for as long. Its lip sync can be measured. */
function clapping({ size, fps, kbps }) {
  const on = `lt(mod(t,1),${(2.5 / fps).toFixed(3)})`;
  const args = pattern({ size, fps, kbps });
  args[args.indexOf('-i') + 1] += `,drawbox=t=fill:color=white:enable='${on}'`;
  args[args.lastIndexOf('-i') + 1] = `aevalsrc='0.5*sin(2*PI*2000*t)*${on}':s=48000:c=stereo`;
  return args;
}
/** The moments (s) at which one of the numbers FFmpeg prints for each picture or piece of sound rises above a limit. */
function rises(file, args, key, on, off) {
  return new Promise((resolve) => {
    const c = spawn(FFMPEG, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', file, ...args, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('close', () => {
      const at = [];
      let t = 0;
      let up = false;
      for (const line of out.split('\n')) {
        const time = line.match(/pts_time:([-\d.]+)/);
        if (time) t = Number(time[1]);
        if (!line.startsWith(`${key}=`)) continue;
        const v = Number(line.slice(key.length + 1)); // "-inf" (no sound at all) is not a number
        if (v > on && !up) at.push(t);
        if (v > on) up = true;
        else if (!(v >= off)) up = false;
      }
      resolve(at);
    });
  });
}
/** How long after its picture a clapping camera's sound comes in a recording, in ms (below 0: before it), over all its claps. */
async function soundAfterPicture(file) {
  const [white, tone] = await Promise.all([
    rises(file, ['-an', '-vf', 'scale=64:36:flags=area,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-'], 'lavfi.signalstats.YAVG', 200, 170),
    rises(file, ['-vn', '-af', 'bandpass=f=2000:width_type=h:w=400,asetnsamples=n=240:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-'], 'lavfi.astats.Overall.RMS_level', -20, -30),
  ]);
  const apart = white
    .map((w) => tone.map((x) => (x - w) * 1000).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a), Infinity))
    .filter((d) => Math.abs(d) < 480)
    .sort((a, b) => a - b);
  return { claps: apart.length, ms: Math.round(apart[apart.length >> 1]), from: Math.round(apart[0]), to: Math.round(apart.at(-1)) };
}
const sendSrt = (feed, url) => run(`obs-srt-${feed}`, FFMPEG, [...pattern(FEEDS[feed]), '-f', 'mpegts', toRelay(url)]);
/**
 * What a recording shows, one after the other, and for how many pictures and seconds: "camera" (the test pattern), "backup" (green),
 * "failure" (the blue screen of failingCamera) or "card" (none of them: the reconnecting card, nothing at all, or a fade halfway).
 */
function shows(file) {
  return new Promise((resolve) => {
    const c = spawn(FFMPEG, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', file, '-an', '-vf', 'scale=64:36:flags=area,signalstats,metadata=print:file=-', '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('close', () => {
      const parts = [];
      for (const picture of out.split(/^frame:/m).slice(1)) {
        const of = (key) => Number(picture.match(new RegExp(`${key}[=:]([-\\d.]+)`))?.[1]);
        const [u, v, colour] = [of('UAVG'), of('VAVG'), of('SATAVG')];
        // Measured: camera U 115-137, V 112-131, colour 78-101; backup 43, 27, 132; card 126-132, 121-126, 5-8; failure 191, 103, 67.
        const what = u < 80 && v < 80 ? 'backup' : u > 160 ? 'failure' : colour > 50 && v > 100 ? 'camera' : 'card';
        const at = of('pts_time');
        if (parts.length) parts.at(-1).seconds = at - parts.at(-1).from;
        if (parts.at(-1)?.what !== what) parts.push({ what, from: at, pictures: 0, seconds: 0 });
        parts.at(-1).pictures++;
      }
      resolve(parts);
    });
  });
}
/** The same in words. The short ones are told in pictures too. */
const inWords = (parts) => parts.map((p) => `${p.what} ${p.seconds.toFixed(1)} s${p.pictures <= 30 ? ` (${p.pictures} pictures)` : ''}`).join(', ');
/**
 * A camera on a capture card: it never stops sending, and shows the card's "no signal" screen (blue, with a white sign) for as long as it
 * is told to. FFmpeg takes orders on its standard input: "C", then the filters, the time (-1: now), what to set, and to what.
 */
function failingCamera({ size, fps, kbps }, url) {
  const args = pattern({ size, fps, kbps });
  args.splice(args.indexOf('-c:v'), 0, '-vf', 'format=yuv420p,drawbox=t=fill:color=0x1038C8:enable=0,drawbox=x=iw/4:y=ih*2/5:w=iw/2:h=ih/5:t=fill:color=white:enable=0');
  const camera = run('camera', FFMPEG, [...args, '-f', 'mpegts', url], 'pipe');
  camera.stdin.on('error', () => {}); // it stopped: the check says so
  camera.fails = (on) => camera.stdin.write(`Cdrawbox -1 enable ${on ? 1 : 0}\n`);
  return camera;
}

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
    const row = { id: t.id, name: t.name, status, detail: clean(detail).slice(0, 400), seconds: Math.round((Date.now() - t0) / 100) / 10, at: new Date(t0).toISOString().slice(11, 19) };
    results.push(row);
    console.log(`${status.toUpperCase().padEnd(4)} ${t.id.padEnd(14)} ${row.name}${row.detail ? ` :: ${row.detail}` : ''}`);
  }
  await killAll();
  const count = (s) => results.filter((r) => r.status === s).length;
  const summary = { phase: PHASE, started, finished: new Date().toISOString(), pass: count('pass'), fail: count('fail'), skip: count('skip') };
  try {
    fs.writeFileSync(`${OUT}/report-${PHASE}.json`, JSON.stringify({ summary, results }, null, 2));
    const lines = results.map((r) => `${r.status.toUpperCase().padEnd(4)}  ${r.id.padEnd(14)}  ${r.name}${r.detail ? `\n      ${r.detail}` : ''}`);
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

test('bad-key', 'A wrong stream key is refused', async () => {
  const good = ctx.feedInfo.landscape.fullUrl;
  const bad = good.replace(/key=[^&]+/, 'key=wrong-key-from-the-simulation');
  need(bad !== good, 'could not build a wrong-key address');
  const c = sendRtmp('landscape', bad);
  const refused = await until(async () => !alive(c), 20000, 500, 'the wrong-key sender to be refused').catch(() => false);
  const online = ((await session()).feeds ?? []).some((f) => f.online);
  await kill(c);
  need(refused, 'the server kept a sender with a wrong key connected for 20 s');
  if (serverObs()) {
    // The inputs are CTD OBS's here (it may already be sending, with its own key), so "no feed came
    // online" says nothing. What must hold instead: the profile's own, right key is refused too.
    const d = sendRtmp('landscape', good);
    const alsoRefused = await until(async () => !alive(d), 20000, 500, "the profile's own key to be refused").catch(() => false);
    await kill(d);
    need(alsoRefused, "the profile's own key was accepted on an input CTD OBS in the server feeds: two publishers would fight over it mid-show");
    return "a wrong key was disconnected, and so was the profile's own key: CTD OBS in the server is the one publisher of this input";
  }
  need(!online, 'a feed came online with a wrong key');
  return 'the sender was disconnected and no feed came online';
});

test('feeds-rtmp', 'Simulated OBS sends landscape and vertical over RTMP', async () => {
  // CTD OBS in the server sends by itself (over loopback SRT): nothing is sent from here.
  if (!serverObs()) for (const feed of ['landscape', 'vertical']) ctx.senders[feed] = sendRtmp(feed, ctx.feedInfo[feed].fullUrl);
  let state = await until(
    async () => {
      const s = await session();
      if (!serverObs()) for (const feed of ['landscape', 'vertical']) if (!alive(ctx.senders[feed])) throw new Fatal(`the ${feed} sender stopped: ${ctx.senders[feed].tail.slice(-2).join(' | ')}`);
      return (s.feeds ?? []).filter((f) => f.online && f.video).length >= 2 ? s : null;
    },
    serverObs() ? 180000 : 45000, 1000, serverObs() ? 'CTD OBS in the server to feed both inputs' : 'both feeds to come online',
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
    if (f.video.width) need(sizeOk(f.feed, f.video.width, f.video.height), `${f.feed}: ${f.video.width}x${f.video.height}, expected ${serverObs() ? `a ${f.feed} picture` : want.size}`);
    parts.push(`${f.feed} ${f.video.codec} ${f.video.width ?? '?'}x${f.video.height ?? '?'}@${f.video.fps ?? '?'} + ${f.audio?.codec ?? 'no audio'} ${f.bitrateKbps ?? '?'} kbps`);
  }
  if (serverObs()) {
    const fed = (await ok('GET', '/api/obs-local/default')).inputs ?? {};
    const byRelay = relayMakesVertical(await obsStatus());
    for (const feed of ['landscape', 'vertical']) need(sourceOk(fed, feed, byRelay), `${feed} is online but not fed by who should feed it (${JSON.stringify(fed[feed] ?? null)}; vertical made by Relay: ${byRelay})`);
    return `${byRelay ? 'landscape fed by CTD OBS in the server, vertical made by Relay from it' : 'fed by CTD OBS in the server'}, nothing sent from here: ${parts.join('; ')}`;
  }
  return parts.join('; ');
});

// Only with SIM_OBS=1: what Relay must guarantee around the CTD OBS it runs itself.
if (OBS_ON) {
  test('obs-state', 'CTD OBS runs inside the server under the supervisor', async () => {
    if (!serverObs()) skip('not a Max image: the health check has no "obs" field');
    const st = await until(async () => {
      const x = await obsStatus();
      if (x.state === 'stopped' || x.state === 'disabled') throw new Fatal(`CTD OBS is ${x.state}: ${x.problem ?? 'no reason given'}`);
      return x.state === 'running' && x.health?.ok ? x : null;
    }, 180000, 2000, 'CTD OBS to report running and healthy');
    need(st.enabled === true && st.forced === true, `switch state is enabled=${st.enabled} forced=${st.forced}, expected both true with RELAY_PRO_OBS=1`);
    const byRelay = relayMakesVertical(st);
    // SIM_GPU=1: drawing in software after all (a card that can't be used) would pass every other check.
    if (process.env.SIM_GPU) need(st.health.renderer === 'gpu', `CTD OBS draws with ${st.health.rendererName ?? st.health.renderer ?? 'nothing it reports'}, not on the graphics card`);
    need(outputsOk(st.health.outputs, byRelay), `CTD OBS outputs are ${JSON.stringify(st.health.outputs ?? null)}, expected ${byRelay ? 'landscape live and vertical off (Relay makes the vertical input)' : 'both live'}`);
    // CTD OBS's own web and WebSocket ports are for Relay only: the one way in is /obs/, behind the sign-in.
    const open = [];
    for (const port of [st.webPort ?? 4860, st.wsPort ?? 4455]) if (await tcpOpen(RELAY_HOST, port)) open.push(port);
    need(open.length === 0, `CTD OBS's own port(s) ${open.join(', ')} can be reached from another machine; they must be loopback only`);
    ctx.obs = { profile: st.profileId };
    const crashes = typeof st.crashes === 'number' ? `, crashes ${st.crashes}` : '';
    return `state running, ${process.env.SIM_GPU ? `drawing on ${st.health.rendererName}, ` : ''}switched on by the container setting, feeds profile "${st.profileId}", restarts ${st.restarts ?? 0}${crashes}; inside: ${st.health.fps} fps, cpu ${st.health.cpu}, ${byRelay ? 'landscape output live, vertical canvas off' : 'both outputs live'}; its own two ports are closed to other machines`;
  });

  test('obs-vertical-by-relay', 'Without a graphics card: CTD OBS sends landscape only and Relay makes the vertical input', async () => {
    if (!serverObs()) skip('not a Max image: the health check has no "obs" field');
    const first = await obsStatus();
    const h = first.health ?? {};
    // Only where CTD OBS itself says so: software rendering with its vertical canvas off.
    if (!(h.renderer === 'software' && h.verticalCanvas === false)) {
      need(!relayMakesVertical(first), `Relay makes the vertical input although CTD OBS reports renderer=${h.renderer ?? 'not reported'}, verticalCanvas=${h.verticalCanvas ?? 'not reported'}`);
      skip(`CTD OBS sends the vertical input itself here (renderer ${h.renderer ?? 'not reported'}, vertical canvas ${h.verticalCanvas === false ? 'off' : h.verticalCanvas === true ? 'on' : 'not reported'})`);
    }
    const t0 = Date.now();
    const st = await until(async () => {
      const x = await obsStatus();
      if (x.verticalFromLandscape?.state === 'failed') throw new Fatal(`Relay's vertical picture failed: ${x.verticalFromLandscape.message ?? 'no reason given'}`);
      return x.verticalFromLandscape?.state === 'running' ? x : null;
    }, 90000, 1000, 'Relay to make the vertical input from landscape');
    const feeds = (await session()).feeds ?? [];
    const v = feeds.find((f) => f.feed === 'vertical');
    const l = feeds.find((f) => f.feed === 'landscape');
    need(l?.online && v?.online, `landscape online=${l?.online}, vertical online=${v?.online}`);
    need(/264/i.test(v.video?.codec ?? '') && v.video?.width === 720 && v.video?.height === 1280, `the vertical input is ${v.video?.codec} ${v.video?.width}x${v.video?.height}, expected H.264 720x1280`);
    const fed = (await obsLocal()).inputs ?? {};
    need(fed.vertical?.fedBy === 'ctd-obs-server', 'the vertical input is not linked to CTD OBS in the server');
    need(fed.vertical?.publishing !== true, 'CTD OBS publishes the vertical input although its vertical canvas is off');
    need(fed.landscape?.publishing === true, 'CTD OBS is not publishing the landscape input');
    need(st.health?.outputs?.vertical === 'off', `CTD OBS reports its vertical output as "${st.health?.outputs?.vertical}", expected "off"`);
    need(!/rtmp:|srt:|key=|pass=/.test(JSON.stringify(st)), 'the status of CTD OBS holds an address or a key');
    need((await session()).status === 'offline', 'a show started by itself when the vertical input came online');
    return `software rendering, vertical canvas off: Relay makes the vertical input (${v.video.codec} ${v.video.width}x${v.video.height}${v.video.fps ? `@${v.video.fps}` : ''}) from landscape ${l.video?.width ?? '?'}x${l.video?.height ?? '?'}, running ${Math.round((Date.now() - t0) / 1000)} s into the check; CTD OBS publishes landscape only; no show started`;
  });

  test('obs-proxy', 'CTD OBS Web opens only through Relay and only when signed in', async () => {
    if (!serverObs()) skip('not a Max image: the health check has no "obs" field');
    const page = await http('GET', '/obs/', undefined, { headers: { accept: 'text/html' } });
    need(page.status === 200, `/obs/ signed in got HTTP ${page.status}`);
    const anonPage = await http('GET', '/obs/', undefined, { auth: false, headers: { accept: 'text/html' } });
    need(anonPage.status === 302 && /\/login/.test(anonPage.headers.get('location') ?? ''), `/obs/ signed out got HTTP ${anonPage.status}, expected a redirect to the sign-in page`);
    const anonApi = await http('GET', '/obs/whoami', undefined, { auth: false, headers: { accept: 'application/json' } });
    need(anonApi.status === 401, `a signed-out request under /obs/ got HTTP ${anonApi.status}, expected 401`);
    // Relay decides these before anything reaches CTD OBS, so they hold for the stand-in and the real one.
    const ws = {
      own: await wsUpgrade('/obs/ws'),
      noOrigin: await wsUpgrade('/obs/ws', { origin: null }),
      foreign: await wsUpgrade('/obs/ws', { origin: 'https://other.example' }),
      anon: await wsUpgrade('/obs/ws', { cookie: false }),
    };
    need(ws.noOrigin === 403 && ws.foreign === 403, `a WebSocket without or with a foreign Origin got HTTP ${ws.noOrigin}/${ws.foreign}, expected 403`);
    need(ws.anon === 401, `a signed-out WebSocket got HTTP ${ws.anon}, expected 401`);
    // The stand-in image answers /obs/whoami with the identity Relay signed for it, and has a control
    // API that must never be reachable from outside. The real CTD OBS has neither; those parts are then left out.
    const who = await http('GET', '/obs/whoami');
    if (who.status === 200 && who.json?.identity) {
      need(who.json.identity.verified === true, `the stand-in did not accept the identity Relay sent (reason ${who.json.identity.reason ?? 'none'})`);
      const role = who.json.identity.claims?.role;
      need(role === 'admin', `the stand-in sees the role "${role}", expected admin`);
      need(ws.own === 101, `the WebSocket from Relay's own page got HTTP ${ws.own}, expected 101`);
      const control = await http('GET', '/obs/__stub/state');
      need(control.status >= 400, `the stand-in's control API answered HTTP ${control.status} through Relay`);
      return `signed in: page 200, identity accepted, role ${role}; signed out: page redirects to sign-in, API 401; WebSocket: own page 101, no Origin 403, foreign Origin 403, signed out 401; stand-in control API HTTP ${control.status}`;
    }
    return `signed in: page 200; signed out: page redirects to sign-in, API 401; WebSocket: no Origin 403, foreign Origin 403, signed out 401, own page HTTP ${ws.own}; identity and control API not checked (not the stand-in image)`;
  });
}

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

test('go-live', 'Session goes live and both destinations reach "live"', async () => {
  need(ctx.guarded, 'not run: destinations were not verified');
  const t0 = Date.now();
  await ok('POST', '/api/session/start');
  const state = await until(
    async () => {
      const s = await session();
      const d = [destOf(s, ctx.dest.landscape), destOf(s, ctx.dest.vertical)];
      const bad = d.find((x) => x?.phase === 'error');
      if (bad) throw new Fatal(`destination error: ${bad.message}`);
      return s.status === 'live' && d.every((x) => x?.phase === 'live') ? s : null;
    },
    60000, 1000, 'both destinations to be live',
  );
  ctx.live = true;
  return `live after ${Math.round((Date.now() - t0) / 100) / 10} s; session status ${state.status}`;
});

test('platform-gets', 'Simulated platform receives the right picture and sound', async () => {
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
    need(v.codec_name === 'h264' && sizeOk(feed, v.width, v.height), `${feed}: video is ${describe([v])}, expected h264 ${serverObs() ? `, a ${feed} picture` : want.size}`);
    need(Math.abs(fpsOf(v) - want.fps) < 1.5, `${feed}: ${fpsOf(v).toFixed(1)} fps, expected ${want.fps}`);
    need(a.codec_name === 'aac', `${feed}: audio is ${a.codec_name}`);
    parts.push(`${feed}: ${describe(streams)}`);
  }
  return parts.join('; ');
});

if (OBS_ON && CAMERA) {
  test('camera', `A ${CAMERA_SIZE} camera is shown in CTD OBS's scene for the soak`, async () => {
    need(ctx.live, 'not run: the session is not live');
    if (!serverObs()) skip('not a Max image: there is no CTD OBS in the server');
    const made = await ok('POST', '/api/profiles/default/guest-feeds', { name: 'Sim camera' });
    const slot = made.guestFeed.slot;
    // A ready-made clip sent as it is, so the sender itself costs next to nothing.
    const sender = run('camera', FFMPEG, ['-nostdin', '-loglevel', 'error', '-re', '-stream_loop', '-1', '-i', `/clip/${CAMERA}.flv`, '-c', 'copy', '-f', 'flv', toRelay(made.ingest.fullUrl)]);
    ctx.camera = { slot, sender };
    await feedOnline(slot, sender);
    const r = await inServer('show', slot, CAMERA_SIZE);
    need(r.shown.some((x) => x.source === CAMERA_SIZE && x.visible), `the scene shows no ${CAMERA_SIZE} camera: ${JSON.stringify(r.shown).slice(0, 300)}`);
    ctx.camera.log = r.log;
    await sleep(15000); // let it settle before the soak measures
    return `${r.shown.length} camera source(s) in the scene: ${r.shown.map((x) => `${x.source} drawn ${x.drawn}`).join(', ')}`;
  });
}

test('soak', `Stays live for ${SECONDS} s with steady frame rate and no reconnects`, async () => {
  need(ctx.live, 'not run: the session is not live');
  const ids = [ctx.dest.landscape, ctx.dest.vertical];
  const seen = { fps: [], speed: [], kbps: [], byFeed: { landscape: [], vertical: [] }, notLive: 0, retries: 0, recoveries: 0 };
  // With CTD OBS in the server as the source, its own health is read too: it must stay up the whole time.
  const obs = { fps: [], cpu: [], skipped: [], bad: 0, restarts: 0, crashes: 0 };
  const obs0 = serverObs() ? await obsStatus() : null;
  // The rate CTD OBS drew at since the reading before, from its count of late pictures: that misses none. Its own `fps` is of
  // one second only, so with a reading every 5 s it would be luck whether a stutter is seen.
  const drawn = [];
  let before = null;
  const late = { first: null, last: null, pictures: 0 };
  const drawnSince = (h) => {
    const now = typeof h?.renderLagged === 'number' && h.at ? { ms: Date.parse(h.at), late: h.renderLagged, rate: h.fpsTarget ?? 30 } : null;
    const last = before;
    before = now;
    late.first ??= now?.late ?? null;
    if (!now || !last || now.ms <= last.ms) return undefined;
    const seconds = (now.ms - last.ms) / 1000;
    late.last = now.late;
    late.pictures += now.rate * seconds;
    const rate = Math.round((now.rate - (now.late - last.late) / seconds) * 10) / 10;
    drawn.push(rate);
    return rate;
  };
  drawnSince(obs0?.health);
  // Every sample, for soak.json beside the report: a low figure means little without which stream it was and when.
  const rows = [];
  const started = Date.now();
  const bytes0 = Object.fromEntries((await sinkPaths()).map((p) => [p.name, p.bytesReceived ?? 0]));
  const end = Date.now() + SECONDS * 1000;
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
        seen.byFeed[id === ctx.dest.vertical ? 'vertical' : 'landscape'].push(d.stats.bitrateKbps);
      }
      const feed = id === ctx.dest.vertical ? 'vertical' : 'landscape';
      const input = s.feeds?.find((f) => f.feed === feed);
      rows.push({ at: Math.round((Date.now() - started) / 100) / 10, feed, phase: d?.phase, ...d?.stats, input: input?.online ? input.bitrateKbps : 'offline' });
    }
    if (obs0) {
      const st = await obsStatus();
      const h = st.health ?? {};
      // Vertical "off" is right while Relay makes that input (no graphics card); then Relay's picture must be running.
      const byRelay = relayMakesVertical(st);
      if (st.state !== 'running' || h.ok !== true || !outputsOk(h.outputs, byRelay) || (byRelay && st.verticalFromLandscape.state !== 'running')) obs.bad++;
      obs.restarts = Math.max(obs.restarts, (st.restarts ?? 0) - (obs0.restarts ?? 0));
      obs.crashes = Math.max(obs.crashes, (st.crashes ?? 0) - (obs0.crashes ?? 0));
      if (typeof h.fps === 'number') obs.fps.push(h.fps);
      if (typeof h.cpu === 'number') obs.cpu.push(h.cpu);
      if (typeof h.skippedFrames === 'number') obs.skipped.push(h.skippedFrames);
      rows.push({ at: Math.round((Date.now() - started) / 100) / 10, feed: 'CTD OBS', state: st.state, fps: h.fps, drawn: drawnSince(h), drawMs: h.renderTimeMs, lateDrawing: h.renderLagged, lateEncoding: h.encodeLagged });
    }
  }
  fs.writeFileSync(`${OUT}/soak.json`, `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
  const grew = (await sinkPaths()).filter((p) => (p.bytesReceived ?? 0) > (bytes0[p.name] ?? 0)).length;
  const min = (a) => (a.length ? Math.min(...a) : NaN);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  ctx.soak = { minFps: min(seen.fps), minSpeed: min(seen.speed), avgKbps: avg(seen.kbps) };
  need(seen.notLive === 0, `a destination was not live in ${seen.notLive} sample(s)`);
  need(seen.retries === 0 && seen.recoveries === 0, `reconnects happened: retries ${seen.retries}, recoveries ${seen.recoveries}`);
  need(grew === 2, `only ${grew} of 2 streams kept growing at the simulated platform`);
  need(seen.fps.length > 0, 'the server reported no push statistics');
  const lowest = (key) => {
    const r = rows.filter((x) => x.uptimeSec > 8).reduce((a, b) => (b[key] < a[key] ? b : a));
    return `${r[key]} (${r.feed}, ${r.at} s into the soak)`;
  };
  need(min(seen.fps) >= 27 && min(seen.speed) >= 0.95, `lowest frame rate ${lowest('fps')}, lowest speed ${lowest('speed')}`);
  const text = `${seen.fps.length} samples: lowest ${min(seen.fps).toFixed(1)} fps, lowest speed ${min(seen.speed).toFixed(2)}x, average ${Math.round(avg(seen.kbps))} kbps per destination, 0 reconnects`;
  if (!obs0) return text;
  const max = (a) => (a.length ? Math.max(...a) : NaN);
  need(obs.bad === 0, `CTD OBS was not running and healthy with both outputs live in ${obs.bad} sample(s)`);
  need(obs.restarts === 0 && obs.crashes === 0, `CTD OBS restarted ${obs.restarts} time(s) and crashed ${obs.crashes} time(s) during the soak`);
  const skipped = obs.skipped.length ? max(obs.skipped) - obs.skipped[0] : NaN;
  // The stand-in and older images don't count late pictures: their one-second readings have to do.
  const rates = drawn.length ? drawn : obs.fps;
  const lateShare = drawn.length ? (late.last - late.first) / late.pictures : 0;
  const lateText = drawn.length ? `${late.last - late.first} of ${Math.round(late.pictures)} pictures late (${(lateShare * 100).toFixed(1)} %), ` : '';
  const own = `CTD OBS itself: ${min(rates)} to ${max(rates)} fps, ${lateText}cpu up to ${max(obs.cpu)}, ${skipped} skipped frames`;
  if (!(await isStandIn())) for (const feed of ['landscape', 'vertical']) {
    const target = targetKbps(feed, relayMakesVertical(obs0));
    const got = Math.round(avg(seen.byFeed[feed]));
    need(got >= target * LOW_SHARE, `the ${feed} averaged ${got} kbps at its destination, far below its target of ${target}`);
  }
  need(obs.fps.length > 0, 'CTD OBS reported no frame rate');
  const still = `The destinations still got ${min(seen.fps).toFixed(1)} fps or more, as repeated pictures`;
  need(min(rates) >= OBS_MIN_FPS, `${own}; the limit is ${OBS_MIN_FPS} fps over each 5 s. ${still}`);
  need(lateShare <= OBS_MAX_LATE, `${own}; the limit is ${OBS_MAX_LATE * 100} % late in all. ${still}`);
  return `${text}; ${own}, 0 restarts`;
});

if (OBS_ON && CAMERA) {
  test('camera-end', 'The camera was there for the whole soak', async () => {
    need(ctx.camera, 'not run: there was no camera');
    const { slot, sender, log } = ctx.camera;
    const feed = await extraFeed(slot);
    const ran = alive(sender);
    const last = sender.tail.slice(-2).join(' | ');
    const { over, lost } = log === undefined ? {} : await cameraLog(log);
    await kill(sender);
    await ok('DELETE', `/api/profiles/default/guest-feeds/${slot}`);
    need(ran, `the camera stopped during the soak: ${last}`);
    need(feed?.online, 'the server says the camera is offline at the end of the soak');
    need(log !== undefined, 'not measured: the scene never showed the camera');
    const most = Math.ceil(SECONDS / 300);
    need(lost <= most, `the reconnecting card took the camera's place ${lost} times during the soak, played over ${over}; the limit is ${most}`);
    return `still sending and online at the end, played over ${over}; the reconnecting card took its place ${lost} time(s); its slot is removed again`;
  });
}

test('obs-drops', 'OBS feed drops and returns: destination waits, then recovers', async () => {
  need(ctx.live, 'not run: the session is not live');
  if (serverObs()) {
    // CTD OBS in the server feeds both inputs: stopping it takes both pictures away. It is started
    // again as soon as the destinations noticed, well inside the 15 s Relay waits before it ends the show.
    const sessionId = (await session()).sessionId;
    await ok('POST', '/api/system/obs/stop');
    const tGone = Date.now();
    const noticed = await until(async () => {
      const s = await session();
      const ds = [ctx.dest.landscape, ctx.dest.vertical].map((id) => destOf(s, id));
      return ds.every((d) => d && d.phase !== 'live') ? ds : null;
    }, 45000, 500, 'both destinations to notice that CTD OBS stopped');
    await ok('POST', '/api/system/obs/start');
    const t0 = Date.now();
    await until(async () => {
      const s = await session();
      need(s.status !== 'offline', `the show ended ${Math.round((Date.now() - tGone) / 1000)} s after CTD OBS stopped, before it was back`);
      return [ctx.dest.landscape, ctx.dest.vertical].every((id) => destOf(s, id)?.phase === 'live') ? s : null;
    }, 120000, 1000, 'both destinations to be live again');
    const after = await session();
    need(after.sessionId === sessionId, 'the show was ended and started again, not kept');
    return `CTD OBS stopped -> destinations "${noticed.map((d) => d.phase).join('/')}"; started again: both live ${Math.round((Date.now() - t0) / 1000)} s later, the same show`;
  }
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

test('stop', 'Stop ends the session and the platform stops receiving', async () => {
  need(ctx.live, 'not run: the session is not live');
  await ok('POST', '/api/session/stop');
  await until(async () => (await session()).status === 'offline', 45000, 1000, 'the session to be offline');
  await until(async () => (await sinkPaths()).filter((p) => p.ready).length === 0, 30000, 1000, 'the simulated platform to stop receiving');
  ctx.live = false;
  const phases = ((await session()).destinations ?? []).map((d) => d.phase);
  return `session offline; destination phases ${[...new Set(phases)].join('/')}; simulated platform receives nothing`;
});

test('auto-go-live', 'Auto go-live starts the session when OBS starts sending', async () => {
  need(ctx.guarded, 'not run: destinations were not verified');
  need((await session()).status === 'offline', 'the session is not offline');
  if (serverObs()) {
    // Live safety: for the profile CTD OBS in the server feeds, auto go-live is an explicit choice.
    // Without the confirmation it is refused and nothing changes; with it, it is on, and it arms:
    need((await feedsOnline()) === 2, 'CTD OBS in the server is not feeding both inputs');
    const plain = await http('PUT', '/api/session/auto', { autoGoLive: true });
    need(plain.status === 409, `turning auto go-live on without the confirmation answered HTTP ${plain.status}, expected 409`);
    const still = await session();
    need(!still.autoGoLive && still.status === 'offline', 'auto go-live changed, or a show started, without the confirmation');
    try {
      // Switch on -> still offline. Turning it on never starts a show by itself, also not while CTD
      // OBS is sending: it counts from the next time CTD OBS STARTS sending.
      const on = await ok('PUT', '/api/session/auto', { autoGoLive: true, confirm: true });
      need(on.autoGoLive === true, 'auto go-live did not turn on with the confirmation');
      const end = Date.now() + 12000;
      while (Date.now() < end) {
        const s = await session();
        need(s.status === 'offline', `turning auto go-live on started a show by itself (session "${s.status}") while CTD OBS was already sending`);
        await sleep(2000);
      }
      need((await feedsOnline()) === 2, 'CTD OBS stopped feeding during the check');
      need((await sinkPaths()).filter((p) => p.ready).length === 0, 'the simulated platform received a stream right after auto go-live was turned on');
      // The next start of sending is what it was turned on for: CTD OBS is restarted, and the show goes live by itself.
      await serverObsStop();
      need((await session()).status === 'offline', 'a show started when CTD OBS stopped');
      const t1 = Date.now();
      await serverObsStart();
      await until(async () => {
        const s = await session();
        return s.status === 'live' && [ctx.dest.landscape, ctx.dest.vertical].every((id) => destOf(s, id)?.phase === 'live') ? s : null;
      }, 120000, 1000, 'the session to go live by itself once CTD OBS started sending again');
      return `refused without the confirmation (409, nothing changed); confirmed while CTD OBS was sending: still offline for 12 s, nothing at the platform; live by itself ${Math.round((Date.now() - t1) / 1000)} s after CTD OBS was started again`;
    } finally {
      await http('PUT', '/api/session/auto', { autoGoLive: false });
      await http('POST', '/api/session/stop');
      await until(async () => (await session()).status === 'offline', 45000, 1000, 'the session to stop').catch(() => {});
    }
  }
  await kill(ctx.senders.landscape);
  await kill(ctx.senders.vertical);
  await until(async () => ((await session()).feeds ?? []).every((f) => !f.online), 45000, 1000, 'the feeds to go offline');
  await ok('PUT', '/api/session/auto', { autoGoLive: true });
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
  if (serverObs()) {
    // CTD OBS in the server already sends over SRT, on loopback, with its own key and the passphrase.
    // It is stopped and started once: both inputs must go offline and come back fed by it.
    await serverObsStop();
    await serverObsStart();
    const state = await until(async () => {
      const s = await session();
      return (s.feeds ?? []).filter((f) => f.online && f.video).length >= 2 ? s : null;
    }, 120000, 1000, 'CTD OBS in the server to feed both inputs again');
    const fed = (await ok('GET', '/api/obs-local/default')).inputs ?? {};
    const byRelay = relayMakesVertical(await obsStatus());
    for (const feed of ['landscape', 'vertical']) need(sourceOk(fed, feed, byRelay), `${feed} is not fed by who should feed it after CTD OBS's restart (${JSON.stringify(fed[feed] ?? null)}; vertical made by Relay: ${byRelay})`);
    need((await session()).status === 'offline', 'a show started by itself when CTD OBS came back');
    ctx.srtFeeds = true;
    const hasPass = /passphrase=/.test(ctx.feedInfo.landscape.srtUrl);
    return `CTD OBS in the server stopped and started: ${state.feeds.map((f) => `${f.feed} ${f.video.codec} ${f.video.width ?? '?'}x${f.video.height ?? '?'}`).join('; ')} over loopback SRT, no show started by itself; SRT passphrase on: ${hasPass ? 'yes' : 'NO'}`;
  }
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

test('obs-restart-count', 'Restart CTD OBS: the restart is counted, it is not a crash, and no show starts', async () => {
  if (!serverObs()) skip('CTD OBS is not on in this server (SIM_OBS=1 on a Max image)');
  need((await session()).status === 'offline', 'the session is not offline');
  const before = await ok('GET', '/api/system/obs');
  need(Number.isInteger(before.restarts) && Number.isInteger(before.crashes), `the status has no restart and crash counts (restarts=${before.restarts}, crashes=${before.crashes})`);
  const t0 = Date.now();
  await ok('POST', '/api/system/obs/restart');
  const after = await until(async () => {
    const x = await ok('GET', '/api/system/obs');
    return x.state === 'running' && x.pid !== before.pid ? x : null;
  }, 120000, 1000, 'CTD OBS to run again as a new process');
  need(after.restarts === before.restarts + 1, `an admin's restart was not counted: restarts ${before.restarts} -> ${after.restarts}`);
  need(after.crashes === before.crashes, `an admin's restart was counted as a crash: crashes ${before.crashes} -> ${after.crashes}`);
  await until(async () => (await feedsOnline()) === 2, 120000, 1000, 'CTD OBS to feed both inputs again');
  const backMs = Date.now() - t0;
  need((await session()).status === 'offline', 'a show started by itself when CTD OBS came back');
  // The public status says the same, without the admin's details.
  const health = (await http('GET', '/healthz', undefined, { auth: false })).json ?? {};
  need(health.obs === 'running', `the health check says obs="${health.obs}" after the restart`);
  return `restarts ${before.restarts} -> ${after.restarts}, crashes ${before.crashes} -> ${after.crashes}; a new process, both inputs fed again ${Math.round(backMs / 1000)} s after the restart was pressed, no show started by itself`;
});

if (OBS_ON) {
  // Record in the Studio: CTD OBS records what it sends into its own folder under /data. A recording that
  // stayed at 0 bytes and never stopped, with nothing said on the page, was seen once: so the file must grow.
  test('record', 'Record makes a file that grows, stops when told, downloads and can be deleted', async () => {
    if (!serverObs()) skip('CTD OBS is not on in this server (SIM_OBS=1 on a Max image)');
    if (await isStandIn()) skip('a stand-in image: only the real CTD OBS records');
    need((await session()).status === 'offline', 'the session is not offline');
    const list = async () => (await ok('GET', '/api/system/recordings')).recordings ?? [];
    const before = new Set((await list()).map((r) => r.name));
    const mine = async () => (await list()).find((r) => !before.has(r.name));
    const file = (name) => `/api/system/recordings/${encodeURIComponent(name)}`;
    const obs0 = await obsStatus();
    let stopped = false;
    try {
      await ok('POST', '/api/system/record', { action: 'start' });
      const first = await until(async () => {
        const r = await mine();
        return r?.recording && r.size > 0 ? r : null;
      }, 30000, 1000, "the recording's file to start growing");
      await sleep(6000);
      const later = await mine();
      need(later?.recording && later.size > first.size, `the recording's file stopped growing: ${first.size} bytes, then ${later?.size} bytes 6 s later`);
      need((await raw('GET', file(first.name))).status !== 200, 'a recording can be downloaded while it is still being written');
      need((await session()).status === 'offline', 'recording started a show');
      const t0 = Date.now();
      await ok('POST', '/api/system/record', { action: 'stop' });
      const done = await until(async () => {
        const r = await mine();
        return r && !r.recording ? r : null;
      }, 30000, 1000, 'the recording to stop');
      stopped = true;
      const stopMs = Date.now() - t0;
      need(done.size >= later.size, `the stopped recording is smaller than it was while recording: ${done.size} bytes`);
      need(typeof done.duration === 'number' && done.duration >= 5, `the list says the recording lasts ${done.duration} s; it ran for more than 6 s`);
      const got = await raw('GET', file(done.name));
      need(got.status === 200 && got.buf.length === done.size, `the download answered HTTP ${got.status} with ${got.buf.length} bytes; the list says ${done.size}`);
      fs.writeFileSync('/tmp/sim-recording.mp4', got.buf);
      const streams = await probe('/tmp/sim-recording.mp4');
      fs.rmSync('/tmp/sim-recording.mp4', { force: true });
      const v = streams.find((x) => x.codec_type === 'video');
      const a = streams.find((x) => x.codec_type === 'audio');
      need(v && a && v.width > v.height, `the recording holds ${describe(streams)}; expected a landscape picture with sound`);
      need((await http('GET', '/api/system/recordings', undefined, { auth: false })).status === 401, 'the list of recordings can be read without signing in');
      need((await raw('GET', file(done.name), { auth: false })).status !== 200, 'a recording can be downloaded without signing in');
      await ok('DELETE', file(done.name));
      need(!(await mine()), 'the recording is still listed after it was deleted');
      const obs1 = await obsStatus();
      need(obs1.state === 'running' && obs1.restarts === obs0.restarts && obs1.crashes === obs0.crashes, `CTD OBS did not stay up through the recording: ${obs1.state}, restarts ${obs0.restarts} -> ${obs1.restarts}, crashes ${obs0.crashes} -> ${obs1.crashes}`);
      need((await feedsOnline()) === 2, 'an input went offline during the recording');
      need((await session()).status === 'offline', 'a show started by itself during the recording');
      return `${done.duration.toFixed(1)} s, ${Math.round(done.size / 1024)} KiB, ${describe(streams)}; stopped ${Math.round(stopMs / 100) / 10} s after Stop; refused while recording and signed out; downloaded whole, then deleted; no show started`;
    } finally {
      // Never leave it recording for the checks that follow.
      if (!stopped) await http('POST', '/api/system/record', { action: 'stop' }).catch(() => {});
    }
  });
}

if (OBS_ON) {
  test('feed-starts', `Both inputs reach their bitrate in each of ${FEED_STARTS} starts`, async () => {
    if (!serverObs()) skip('not a Max image: there is no CTD OBS in the server');
    if (await isStandIn()) skip('the stand-in image sends at bitrates of its own');
    // A wrong start shows only now and then, so look at several. A restart of CTD OBS starts the encoders of both inputs again.
    const settled = { landscape: [], vertical: [] };
    const bad = [];
    for (let n = 1; n <= FEED_STARTS; n++) {
      const pid0 = (await obsStatus()).pid;
      await ok('POST', '/api/system/obs/restart');
      const st = await until(async () => {
        const x = await obsStatus();
        if (x.pid === pid0 || x.state !== 'running' || (relayMakesVertical(x) && x.verticalFromLandscape.state !== 'running')) return null;
        return (await feedsOnline()) >= 2 ? x : null;
      }, 120000, 1000, `both inputs to be fed again after restart ${n}`);
      const low = { landscape: 0, vertical: 0 }; // seconds far below the target, without a break
      const worst = { landscape: 0, vertical: 0 };
      const last = {};
      let t = Date.now();
      const end = t + (LOW_MAX_SECONDS + 8) * 1000;
      while (Date.now() < end) {
        await sleep(1000);
        const feeds = (await session()).feeds ?? [];
        const now = Date.now();
        for (const feed of ['landscape', 'vertical']) {
          last[feed] = feeds.find((f) => f.feed === feed)?.bitrateKbps ?? 0;
          low[feed] = last[feed] < targetKbps(feed, relayMakesVertical(st)) * LOW_SHARE ? low[feed] + (now - t) / 1000 : 0;
          worst[feed] = Math.max(worst[feed], low[feed]);
        }
        t = now;
      }
      for (const feed of ['landscape', 'vertical']) {
        settled[feed].push(last[feed]);
        if (worst[feed] > LOW_MAX_SECONDS) bad.push(`${feed} in start ${n} (${last[feed]} of ${targetKbps(feed, relayMakesVertical(st))} kbps)`);
      }
    }
    const all = `landscape ${settled.landscape.join(', ')}; vertical ${settled.vertical.join(', ')} kbps`;
    need(!bad.length, `less than ${LOW_SHARE * 100} % of the bitrate for more than ${LOW_MAX_SECONDS} s: ${bad.join(', ')}. All: ${all}`);
    return all;
  });
}

if (OBS_ON) {
  // The order a person does it in: first the camera is added, then it starts, and CTD OBS has been waiting for it. Such a camera
  // was once read over HLS for as long as it sent, and the reconnecting card took its place up to 11 times a minute. One that
  // sends before CTD OBS looks for it, like the soak's, was read over RTSP and was fine.
  test('camera-late', 'A camera that starts while CTD OBS is waiting for it is shown, and stays', async () => {
    if (!serverObs()) skip('not a Max image: there is no CTD OBS in the server');
    if (await isStandIn()) skip('a stand-in image: only the real CTD OBS shows a camera');
    const made = await ok('POST', '/api/profiles/default/guest-feeds', { name: 'Late camera' });
    const slot = made.guestFeed.slot;
    let sender;
    try {
      const { shown, log } = await inServer('show', slot);
      need(shown.some((x) => x.visible), 'the current scene has no camera source to show it in');
      // CTD OBS looks for it ever less often, over RTSP and over HLS in turns. 24 s after it began, HLS is next for 15 s.
      await sleep(24000);
      sender = run('camera', FFMPEG, [...clapping(FEEDS.guest), '-f', 'flv', toRelay(made.ingest.fullUrl)]);
      const t0 = Date.now();
      await feedOnline(slot, sender);
      const first = await until(async () => (await cameraLog(log)).live[0], 40000, 1000, 'CTD OBS to show the camera');
      const watched = Date.now();
      ctx.claps = await recordClaps().catch((e) => ({ error: e.message })); // judged by camera-sync, the next check
      await sleep(Math.max(0, LATE_SECONDS * 1000 - (Date.now() - watched)));
      const { over, lost } = await cameraLog(log);
      need(alive(sender), `the camera stopped: ${sender.tail.slice(-2).join(' | ')}`);
      const shownAfter = lineAfter(first, t0) / 1000;
      const text = `shown ${shownAfter.toFixed(1)} s after it started, played over ${over}; in the ${LATE_SECONDS} s after that the reconnecting card took its place ${lost} time(s)`;
      // How often a camera is lost over HLS is luck (1 to 11 times a minute), so over what it is read counts by itself.
      need(shownAfter <= LATE_SHOWN_SECONDS && over.startsWith('RTSP') && lost <= 1, text);
      return text;
    } finally {
      await kill(sender);
      await http('DELETE', `/api/profiles/default/guest-feeds/${slot}`).catch(() => {});
    }
  });
}

/** CTD OBS records what it sends while `during` runs. Returns a copy of the recording; its own is deleted. */
async function recorded(during) {
  const list = async () => (await ok('GET', '/api/system/recordings')).recordings ?? [];
  const before = new Set((await list()).map((r) => r.name));
  const mine = async () => (await list()).find((r) => !before.has(r.name));
  await ok('POST', '/api/system/record', { action: 'start' });
  try {
    await during();
  } finally {
    await ok('POST', '/api/system/record', { action: 'stop' });
  }
  const done = await until(async () => {
    const r = await mine();
    return r && !r.recording ? r : null;
  }, 30000, 1000, 'the recording to stop');
  const path = `/api/system/recordings/${encodeURIComponent(done.name)}`;
  const copy = '/tmp/sim-recorded.mp4';
  fs.writeFileSync(copy, (await raw('GET', path)).buf);
  await ok('DELETE', path);
  return copy;
}
/** CTD OBS records what it sends for 24 s, and the camera in it claps: how far apart are its sound and its picture? */
async function recordClaps() {
  await sleep(3000);
  const film = await recorded(() => sleep(24000));
  const heard = await soundAfterPicture(film);
  fs.rmSync(film, { force: true });
  return heard;
}

if (OBS_ON) {
  // Someone who speaks into a phone: do the words come with the lips?
  test('camera-sync', "A camera's sound comes with its picture", async () => {
    if (!serverObs()) skip('not a Max image: there is no CTD OBS in the server');
    if (await isStandIn()) skip('a stand-in image: only the real CTD OBS shows a camera');
    need(ctx.claps, 'camera-late did not get as far as recording the camera');
    const { error, claps, ms, from, to } = ctx.claps;
    need(!error, `the recording of the camera failed: ${error}`);
    need(claps >= 12, `only ${claps} claps to be seen and heard in 24 s of recording`);
    const text = `the sound comes ${Math.abs(ms)} ms ${ms < 0 ? 'before' : 'after'} the picture (${from} to ${to} ms over ${claps} claps); allowed: ${SOUND_EARLY_MS} before, ${SOUND_LATE_MS} after`;
    need(ms >= -SOUND_EARLY_MS && ms <= SOUND_LATE_MS, text);
    return text;
  });
}

if (OBS_ON) {
  // A phone loses its network in the middle of a show. With camera failover on (ctd-obs #172) CTD OBS goes to a backup by itself, and
  // back when the phone sends again. Nothing shows a backup's camera before, so only Relay can say whether it sends: the first backup
  // here has one that doesn't, and must be passed over. The phone sends over SRT and is gone without a goodbye, as without a network.
  // Until the backup is on, viewers keep the phone's last picture instead of its reconnecting card (ctd-obs #179). With nowhere to go
  // that would be wrong: everybody would sit in front of a still that looks like a camera. So the phone is lost once more, with only
  // the dead backup left. Then the card has to come, and stay: the server gives the connection up seconds later, and a last picture
  // that comes through at that moment is not the phone coming back.
  test('camera-failover', 'A camera on program is lost: a backup takes its place, and the camera comes back by itself', async () => {
    if (!serverObs()) skip('not a Max image: there is no CTD OBS in the server');
    if (await isStandIn()) skip('a stand-in image: only the real CTD OBS shows a camera');
    const feeds = extraFeeds();
    let phone;
    let on;
    let film;
    try {
      const camera = await feeds.add('Phone');
      const send = () => (phone = run('camera', FFMPEG, [...pattern(FEEDS.guest), '-f', 'mpegts', camera.url]));
      await feedOnline(camera.slot, send());
      const { shown } = await inServer('show', camera.slot, FEEDS.guest.size);
      need(shown.some((x) => x.visible && x.source === FEEDS.guest.size), `CTD OBS doesn't show the phone before it is lost: ${JSON.stringify(shown)}`);
      on = await inServer('failover', 'on', `${(await feeds.add('Phone that is off')).slot}=down`, 'green');
      need(on.was === false, 'camera failover was on in a new CTD OBS; it has to be off until a person switches it on');
      need(on.shown === 'live', `failover takes the phone on program for "${on.shown}", though it sends`);
      need(on.backups[0].health === 'down', `failover takes a backup's camera that doesn't send for "${on.backups[0].health}": it doesn't know what Relay says about it`);
      let lost;
      let again;
      let alone;
      let cut;
      let back;
      film = await recorded(async () => {
        await sleep(4000);
        lost = Date.now();
        phone.kill('SIGKILL');
        cut = await inServer('failover', 'wait', 30000, on.backups[1].scene);
        need(cut.ok, `30 s after the phone was lost the backup isn't on program, but "${cut.program}" (failover said: ${cut.said.join('; ') || 'nothing'})`);
        await sleep(5000);
        again = Date.now();
        send();
        back = await inServer('failover', 'wait', 40000, on.program);
        need(back.ok, `40 s after the phone sent again it isn't on program, but "${back.program}" (failover said: ${back.said.join('; ')})`);
        await sleep(4000);
        need(alive(phone), `the phone stopped: ${phone.tail.slice(-2).join(' | ')}`);
        await inServer('failover', 'only', on.backups[0].scene);
        phone.kill('SIGKILL');
        alone = Date.now();
        await sleep(ALONE_SECONDS * 1000);
        alone = (Date.now() - alone) / 1000;
      });
      const [cutAfter, backAfter] = [(cut.at - lost) / 1000, (back.at - again) / 1000];
      const seen = await shows(film);
      const text = `the backup was on ${cutAfter.toFixed(1)} s after the phone was lost, and the phone ${backAfter.toFixed(1)} s after it sent again; the recording shows ${inWords(seen)} (at the end the phone was lost again, with no backup left); a backup whose camera is off was passed over`;
      // Once there and once back: failover leaves 3 s between two switches, so none of them can be missed.
      need(/camera (card )?backup (card )?camera card$/.test(seen.map((p) => p.what).join(' ')), `the recording doesn't show the phone, the backup, the phone again and, once it has nowhere to go, the reconnecting card until the end: ${text} (failover said: ${back.said.join('; ')})`);
      const between = (part) => (part.what === 'card' ? part.seconds : 0);
      need(between(seen[seen.findIndex((p) => p.what === 'backup') - 1]) <= FADE_SECONDS, `viewers saw the reconnecting card before the backup, and not the phone's last picture: ${text}`);
      need(between(seen.at(-3)) <= FADE_SECONDS, `the phone was put back on before it had a picture: ${text}`);
      const cardAfter = alone - seen.at(-1).seconds;
      need(cardAfter <= CARD_SECONDS, `with no backup left the phone's last picture stayed for ${cardAfter.toFixed(1)} s before the reconnecting card came; allowed: ${CARD_SECONDS} s: ${text}`);
      need(cutAfter <= BACKUP_SECONDS && backAfter <= RETURN_SECONDS, `${text}; allowed: ${BACKUP_SECONDS} and ${RETURN_SECONDS} s`);
      return text;
    } finally {
      if (on) await inServer('failover', 'off', on.program).catch(() => {});
      if (film) fs.rmSync(film, { force: true });
      await kill(phone);
      await feeds.remove();
    }
  });

  // A capture card doesn't go quiet when its camera is gone: it sends a "no signal" screen of its own. Saved as the camera's failure
  // picture (ctd-obs #178), CTD OBS compares every picture of the camera with it and cuts away at once. The backup is a second phone:
  // it has to be playing already, because nothing waits for it. Reading every picture back from the graphics card is new, so it runs
  // for a while first, and both inputs are taken away and given back meanwhile: that is where CTD OBS hung before ctd-obs #177.
  test('failure-picture', 'A camera shows its "no signal" screen: the backup is on after a few pictures', async () => {
    if (!serverObs()) skip('not a Max image: there is no CTD OBS in the server');
    if (await isStandIn()) skip('a stand-in image: only the real CTD OBS shows a camera');
    const feeds = extraFeeds();
    const before = await obsStatus();
    let camera;
    let second;
    let on;
    let film;
    try {
      const [first, other] = [await feeds.add('Capture card'), await feeds.add('Phone 2')];
      camera = failingCamera(FEEDS.guest, first.url);
      const green = pattern(FEEDS.guest);
      green[green.indexOf('-i') + 1] = `color=c=0x00FF00:size=${FEEDS.guest.size}:rate=${FEEDS.guest.fps}`;
      second = run('camera-2', FFMPEG, [...green, '-f', 'mpegts', other.url]);
      await feedOnline(first.slot, camera);
      await feedOnline(other.slot, second);
      await inServer('show', first.slot, FEEDS.guest.size);
      // As a person does it: let the card show its screen, save that, and plug the camera in again.
      camera.fails(true);
      const { pictures } = await inServer('failover', 'picture');
      need(pictures.length === 1 && !pictures[0].plain, `the "no signal" screen was not saved as it is: ${JSON.stringify(pictures)}`);
      camera.fails(false);
      on = await inServer('failover', 'on', `${other.slot}=live`);
      need(on.was === false, 'camera failover was on already');
      need(on.shown === 'live', `failover takes the camera on program for "${on.shown}", though it shows its picture`);
      need(on.backups[0].health === 'live', `the backup's camera isn't kept playing (failover says "${on.backups[0].health}")`);

      const from = (await obsStatus()).health;
      await sleep(COMPARE_SECONDS * 1000);
      const to = (await obsStatus()).health;
      const seconds = (Date.parse(to.at) - Date.parse(from.at)) / 1000;
      const drawn = Math.round(seconds * (to.fpsTarget ?? 30));
      const late = to.renderLagged - from.renderLagged;
      const cost = `while it compared them for ${Math.round(seconds)} s, CTD OBS drew ${late} of ${drawn} pictures late, at ${to.renderTimeMs?.toFixed(1)} ms each, and its memory went ${Math.round(from.memoryMb)} -> ${Math.round(to.memoryMb)} MB`;
      need(late <= drawn * OBS_MAX_LATE, `${cost}; the limit is ${OBS_MAX_LATE * 100} % late`);
      const link = (both) => ok('PUT', '/api/obs-local/default', { landscape: both, vertical: both });
      await link(false);
      await sleep(1000);
      await link(true);
      const given = await inServer('outputs', relayMakesVertical(before) ? 'landscape' : 'landscape,vertical', 2500, 30000);
      need(given.ok, `both inputs were taken away and given back, and CTD OBS doesn't send within 30 s (it says ${JSON.stringify(given.last)})`);
      await until(async () => (await feedsOnline()) >= 2, 60000, 1000, 'both inputs to be online again after they were given back');

      let again;
      let back;
      film = await recorded(async () => {
        await sleep(4000);
        camera.fails(true);
        const cut = await inServer('failover', 'wait', 20000, on.backups[0].scene);
        need(cut.ok, `20 s after the camera showed its "no signal" screen the backup isn't on program, but "${cut.program}" (failover said: ${cut.said.join('; ') || 'nothing'})`);
        await sleep(5000);
        again = Date.now();
        camera.fails(false);
        back = await inServer('failover', 'wait', 40000, on.program);
        need(back.ok, `40 s after the camera had its picture again it isn't on program, but "${back.program}" (failover said: ${back.said.join('; ')})`);
        await sleep(4000);
      });
      need(alive(camera) && alive(second), `a camera stopped: ${[...camera.tail.slice(-2), ...second.tail.slice(-2)].join(' | ')}`);
      const backAfter = (back.at - again) / 1000;
      const seen = await shows(film);
      const failure = seen.find((p) => p.what === 'failure')?.pictures ?? 0;
      const text = `viewers saw that screen for ${failure} pictures; the camera was back on ${backAfter.toFixed(1)} s after it had its picture again; the recording shows ${inWords(seen)}; ${cost}`;
      // Nothing between the screen and the backup: a hard cut, and the backup had its picture. In a fade halves of both would be seen.
      need(/^camera failure backup (card )?camera$/.test(seen.map((p) => p.what).join(' ')), `the recording doesn't show the camera, its "no signal" screen, a hard cut to the backup and the camera again: ${text} (failover said: ${back.said.join('; ')})`);
      need(failure <= FAILED_PICTURES && backAfter <= RETURN_SECONDS, `${text}; allowed: ${FAILED_PICTURES} pictures and ${RETURN_SECONDS} s`);
      const after = await obsStatus();
      need((after.crashes ?? 0) === (before.crashes ?? 0) && (after.restarts ?? 0) === (before.restarts ?? 0), `CTD OBS crashed or was restarted meanwhile (crashes ${before.crashes ?? 0} -> ${after.crashes ?? 0}, restarts ${before.restarts ?? 0} -> ${after.restarts ?? 0})`);
      return text;
    } finally {
      await inServer('failover', 'off', on?.program ?? 'Camera 1').catch(() => {});
      if (film) fs.rmSync(film, { force: true });
      await kill(camera);
      await kill(second);
      await feeds.remove();
    }
  });
}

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
  // As wide as the input is: CTD OBS in the server may draw another size than the simulated OBS (SIM_LIGHT=1).
  const sent = ((await session()).feeds ?? []).find((f) => f.feed === 'landscape')?.video?.width ?? FEEDS.landscape.w;
  const viaRtmp = await probe(toRelay(info.url));
  need(viaRtmp.some((s) => isVideo(s) && s.width === sent), `RTMP read gave ${describe(viaRtmp)}; the input is ${sent} wide`);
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
  const measured = () => until(async () => {
    const c = await ok('GET', '/api/system/transcode-capabilities');
    return c.state === 'ready' ? c : null;
  }, 90000, 2000, 'the encoder self-test');
  let caps = await measured();
  const speed = () => `libx264 ${caps.encoders?.find((e) => e.encoder === 'libx264')?.speed ?? '?'}x`;
  const encode = { transcode: { mode: 'transcode', video: { codec: 'h264', width: 540, height: 960, fps: null, bitrateKbps: 1500, keyframeSec: 2, encoder: 'auto' }, audio: 'copy', fallback: 'stop' } };
  let first = '';
  try {
    // Relay measures its encoders once, as it starts. On a machine that is busy just then they look too slow and
    // "Auto" is refused, until somebody presses Settings › Transcoding › Check again. So does this, once, and says so.
    const refused = await http('PATCH', dest, encode);
    if (refused.status === 400 && refused.json?.code === 'transcode_invalid') {
      first = `; REFUSED at first, as too slow (${speed()} at the start), accepted after "Check again"`;
      await ok('POST', '/api/system/transcode-capabilities/refresh', undefined, { timeout: 90000 });
      caps = await measured();
    }
    if (refused.status !== 200) await ok('PATCH', dest, encode);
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
    const working = (caps.encoders ?? []).filter((e) => e.ok).map((e) => e.encoder);
    return `platform receives ${describe(streams)}; encoder ${now.encoder}, speed ${now.speed ?? '?'}x; working encoders: ${working.join(', ') || 'none'} (${speed()})${first}`;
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
  if (serverObs()) {
    // The landscape input is CTD OBS's. An admin hands it over by unmarking it (CTD OBS is disconnected
    // from it at once); it is given back at the end.
    need((await session()).status === 'offline', 'the session is not offline');
    await ok('PUT', '/api/obs-local/default', { landscape: false });
  } else await kill(ctx.senders.landscape);
  await until(async () => !(await landscape())?.online, 45000, 1000, 'the landscape input to be free');
  const made = await ok('POST', `${base}/routes`, { kind: 'profile', profileId: 'default', feed: 'landscape', auto: true });
  const id = (made.route ?? made).id;
  await waitRoute(base, id);
  const f = await until(async () => {
    const x = await landscape();
    return x?.online && x.video?.width === FEEDS.guest.w ? x : null;
  }, 45000, 1000, 'the guest picture on the landscape input');
  await http('DELETE', `${base}/routes/${id}`);
  if (serverObs()) {
    // Given back in a fixed order, so the result does not depend on which message CTD OBS happens to
    // act on: the route is gone and the input is free, THEN it is linked again, and only then the
    // guest slot is removed. Linking tells CTD OBS to ask for its addresses (relay-pro max 3ee5ee2);
    // on an image from before that, removing the slot afterwards does (both send guest.feeds.changed).
    // Before, the slot was removed first and the link came last: an older Relay then told CTD OBS
    // nothing after the link, and it found its address only if another event happened to follow.
    await until(async () => !(await landscape())?.online, 45000, 1000, 'the landscape input to be free again');
    await ok('PUT', '/api/obs-local/default', { landscape: true });
    const linked = (await ok('GET', '/api/obs-local/default')).inputs ?? {};
    need(linked.landscape?.fedBy === 'ctd-obs-server', 'the landscape input is not linked to CTD OBS after linking it');
  }
  await kill(ctx.senders.guest);
  const gone = await http('DELETE', base);
  need(gone.status === 204 || gone.status === 200, `deleting the guest slot got HTTP ${gone.status}`);
  if (serverObs()) {
    const back = await until(async () => {
      const x = await landscape();
      return x?.online && x.video?.width !== FEEDS.guest.w ? x : null;
    }, 120000, 1000, 'CTD OBS in the server to feed the landscape input again');
    return `landscape handed to the guest picture (${f.video.width}x${f.video.height}) and given back to CTD OBS in the server (${back.video.width}x${back.video.height}); route and slot removed again`;
  }
  return `landscape input now shows the guest picture (${f.video.width}x${f.video.height}); route and slot removed again`;
});

if (OBS_ON) {
  test('obs-unlink', 'Unlinked inputs are free for an outside OBS; CTD OBS keeps running', async () => {
    if (!serverObs()) skip('not a Max image: the health check has no "obs" field');
    need((await session()).status === 'offline', 'the session is not offline');
    await ok('PUT', '/api/obs-local/default', { landscape: false, vertical: false });
    ctx.unlinked = true;
    await until(async () => (await feedsOnline()) === 0, 60000, 1000, 'both inputs to go offline after unlinking');
    const marks = await obsLocal();
    need(['landscape', 'vertical'].every((f) => !marks.inputs?.[f]?.fedBy), 'an input is still marked as fed by CTD OBS in the server');
    await sleep(8000);
    need((await feedsOnline()) === 0, 'CTD OBS in the server came back onto an unlinked input');
    need((await obsState()) === 'running', 'CTD OBS stopped when the inputs were unlinked');
    // The dashboard says "unlink to send from another OBS": the profile's own key must work again now.
    const outside = sendRtmp('landscape', ctx.feedInfo.landscape.fullUrl);
    try {
      const t0 = Date.now();
      await until(async () => {
        if (!alive(outside)) throw new Fatal(`the outside OBS was refused on an unlinked input: ${outside.tail.slice(-2).join(' | ')}`);
        return ((await session()).feeds ?? []).some((f) => f.feed === 'landscape' && f.online && f.video);
      }, 45000, 1000, 'the outside OBS to come online on the unlinked landscape input');
      need(!(await obsLocal()).inputs?.landscape?.fedBy, 'the landscape input is marked as fed by CTD OBS while an outside OBS feeds it');
      need((await session()).status === 'offline', 'a show started by itself when the outside OBS came online');
      return `both inputs offline and unmarked, and they stayed free for 8 s; CTD OBS keeps running; an outside OBS with the profile's own key was accepted on the landscape input after ${Math.round((Date.now() - t0) / 1000)} s`;
    } finally {
      await kill(outside);
    }
  });

  test('obs-relink', 'Linking the inputs again makes CTD OBS the source again', async () => {
    if (!serverObs()) skip('not a Max image: the health check has no "obs" field');
    need(ctx.unlinked, 'not run: the inputs were not unlinked');
    await until(async () => (await feedsOnline()) === 0, 60000, 1000, 'the outside feed to go offline');
    need((await session()).status === 'offline', 'the session is not offline');
    await ok('PUT', '/api/obs-local/default', { landscape: true, vertical: true });
    const t0 = Date.now();
    await until(async () => (await obsState()) === 'running' && fedByServerObs(await obsLocal(), relayMakesVertical(await obsStatus())) && (await feedsOnline()) >= 2, 120000, 1000, 'CTD OBS in the server to feed both inputs again');
    need((await session()).status === 'offline', 'linking the inputs started a show');
    return `CTD OBS in the server fed both inputs again ${Math.round((Date.now() - t0) / 1000)} s after linking; no show started by itself`;
  });

  // Relay takes an input away from CTD OBS when a guest gets it or an admin unlinks it, and gives it back later. Where CTD OBS makes
  // the vertical itself (with a graphics card), the vertical once went off together with the landscape, and now and then CTD OBS
  // stopped answering for good, crashed, or grew until it was killed (ctd-obs #177). Without a card its vertical canvas is switched
  // on for this check.
  test('obs-take-give', 'Inputs taken away from CTD OBS and given back: the other one stays on, and both always come back', async () => {
    if (!serverObs()) skip('not a Max image: there is no CTD OBS in the server');
    if (await isStandIn()) skip('a stand-in image: only the real CTD OBS has a vertical canvas');
    need((await session()).status === 'offline', 'the session is not offline');
    const link = (landscape, vertical) => ok('PUT', '/api/obs-local/default', { landscape, vertical });
    let memory = 0;
    const live = async (what, seconds = 30, steady = 2500) => {
      const r = await inServer('outputs', 'landscape,vertical', steady, seconds * 1000);
      need(r.ok, `${what}: CTD OBS doesn't send both within ${seconds} s (it says ${JSON.stringify(r.last)})`);
      memory = r.memory;
      return r.after - steady;
    };
    const canvas = async (on) => {
      const r = await inServer('canvas', on ? 'on' : 'off');
      need(r.ok, `the vertical canvas can't be switched ${on ? 'on' : 'off'}: ${r.error}`);
    };
    const before = await obsStatus();
    const byRelay = relayMakesVertical(before);
    if (byRelay) await canvas(true);
    const slowest = { ms: 0 };
    let grew = '';
    try {
      await live('at the start', 40, 5000); // its own vertical just switched on waits for Relay's to go
      const first = memory;
      await link(false, true);
      const kept = await inServer('outputs', 'vertical', 5000, 8000);
      need(kept.ok && !kept.breaks, `the landscape input was taken away and the vertical went off with it (CTD OBS says ${JSON.stringify(kept.last)})`);
      await link(true, true);
      await live('after the landscape alone was taken away');
      for (let n = 0; n < TAKE_ROUNDS; n++) {
        const pause = [0, 300, 1000, 2500][n % 4];
        await link(false, false);
        await sleep(pause);
        await link(true, true);
        const ms = await live(`round ${n + 1} of ${TAKE_ROUNDS}, given back ${pause} ms after they were taken away`);
        if (ms > slowest.ms) Object.assign(slowest, { ms, pause });
      }
      await live('after the last round', 30, 5000);
      grew = `${first} -> ${memory} MB`;
      need(memory - first <= TAKE_GROWTH_MB, `CTD OBS's memory grew with every round: ${grew} after ${TAKE_ROUNDS} rounds, at most ${TAKE_GROWTH_MB} MB more is fine`);
    } finally {
      if (byRelay) await canvas(false);
    }
    if (byRelay) await until(async () => (await obsStatus()).verticalFromLandscape?.state === 'running' && (await feedsOnline()) >= 2, 90000, 1000, 'Relay to make the vertical input again');
    need((await session()).status === 'offline', 'giving the inputs back started a show');
    // A crashed CTD OBS is back within seconds, so the rounds alone don't show it.
    const after = await obsStatus();
    need((after.crashes ?? 0) === (before.crashes ?? 0) && (after.restarts ?? 0) === (before.restarts ?? 0), `CTD OBS crashed or was restarted meanwhile (crashes ${before.crashes ?? 0} -> ${after.crashes ?? 0}, restarts ${before.restarts ?? 0} -> ${after.restarts ?? 0})`);
    return `the vertical stayed on while the landscape was away; both taken away and given back ${TAKE_ROUNDS} times, each time both live again, at the latest ${(slowest.ms / 1000).toFixed(1)} s later; memory ${grew}${byRelay ? '; the vertical canvas was switched on for this' : ''}`;
  });
}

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

test('obs-in-server', 'CTD OBS inside the server (Relay Max only)', async () => {
  const h = (await http('GET', '/healthz', undefined, { auth: false })).json ?? {};
  const page = await http('GET', '/obs/');
  if (!('obs' in h)) skip(`not a Max image: the health check has no "obs" field (/obs/ answers HTTP ${page.status})`);
  if (!OBS_ON) {
    need(page.status === 503, `CTD OBS is switched off but /obs/ answers HTTP ${page.status}, expected 503`);
    return `switched off: health says obs="${h.obs}", /obs/ answers 503`;
  }
  const up = await until(async () => {
    const x = (await http('GET', '/healthz', undefined, { auth: false })).json ?? {};
    return x.obs === 'running' ? x : null;
  }, 180000, 3000, 'CTD OBS to report running');
  const on = await http('GET', '/obs/');
  need(on.status === 200, `/obs/ signed in got HTTP ${on.status}`);
  const anon = await http('GET', '/obs/', undefined, { auth: false });
  need(anon.status !== 200, 'the CTD OBS page opens without signing in');
  return `switched on: health says obs="${up.obs}", /obs/ signed in 200, signed out ${anon.status}`;
});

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
    const h = (await http('GET', '/healthz', undefined, { auth: false })).json ?? {};
    if (!('obs' in h)) skip('not a Max image: the health check has no "obs" field');
    const t0 = Date.now();
    await until(async () => {
      const st = await obsStatus();
      if (st.state === 'stopped' || st.state === 'disabled') throw new Fatal(`CTD OBS is ${st.state}: ${st.problem ?? 'no reason given'}`);
      return st.state === 'running' && st.health?.ok && fedByServerObs(await obsLocal(), relayMakesVertical(st)) && (await feedsOnline()) >= 2;
    }, 240000, 2000, 'CTD OBS to run and feed both inputs after the restart');
    const secs = Math.round((Date.now() - t0) / 1000);
    need((await session()).autoGoLive === false, 'auto go-live is ON after the restart');
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      const s = await session();
      need(s.status === 'offline', `the session became "${s.status}" by itself after the restart`);
      await sleep(2500);
    }
    return `CTD OBS running and feeding both inputs ${secs} s into the check; auto go-live still off; the session stayed offline for 15 s with the feeds online`;
  }, 'after-restart');
}

// ================================================================ SERVER-LOG PHASE
// run-sim.sh runs this last, with the cleaned server log of the whole run mounted at /host.
if (OBS_ON) {
  test('obs-clean-stop', 'CTD OBS quits cleanly every time it is stopped', async () => {
    // The status can call a crash at a stop a normal stop (the launcher ends with 0 either way), so this
    // reads what the launcher's shell wrote when the process died, and how each stop ended.
    const lines = fs.readFileSync('/host/relay.log', 'utf8').split('\n').flatMap((l) => {
      try {
        const j = JSON.parse(l);
        return j.mod === 'obs' ? [j] : [];
      } catch {
        return [];
      }
    });
    if (!lines.length) skip('not a Max image: the server log has no CTD OBS lines');
    const stops = { done: 0, crashed: 0, killed: 0, badExit: [] };
    let stopping = false;
    let otherCrashes = 0;
    for (const j of lines) {
      const msg = String(j.msg ?? '');
      if (msg === 'stopping CTD OBS') stopping = true;
      else if (/core dumped|\bAborted\b|Segmentation fault|Bus error|Illegal instruction|Floating point exception/.test(msg)) stopping ? stops.crashed++ : otherCrashes++;
      else if (/didn't quit in/.test(msg)) stops.killed++;
      else if (msg === 'CTD OBS stopped') {
        stops.done++;
        stopping = false;
        // 143 and SIGTERM are a process that simply ended when asked to.
        if (![0, 143, null, undefined].includes(j.code) || ![null, undefined, 'SIGTERM'].includes(j.signal)) stops.badExit.push(j.signal ?? j.code);
      } else if (msg === 'CTD OBS started') stopping = false;
    }
    need(stops.done > 0, 'CTD OBS was not stopped once in this run, so nothing was checked');
    const bad = [
      stops.crashed && `crashed in ${stops.crashed} of ${stops.done} stops`,
      stops.killed && `had to be killed in ${stops.killed} of ${stops.done} stops`,
      stops.badExit.length && `ended with ${stops.badExit.join(', ')} in ${stops.badExit.length} of ${stops.done} stops`,
      otherCrashes && `crashed ${otherCrashes} time(s) while it was not being stopped`,
    ].filter(Boolean);
    need(!bad.length, `CTD OBS ${bad.join('; ')}`);
    return `${stops.done} stops in this run, all clean: no crash, not killed, normal exit`;
  }, 'server-log');
}

await runAll();
