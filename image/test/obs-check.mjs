// Run inside the Relay Pro Max container by image/test/smoke.sh (docker exec -i … node --input-type=module -), against
// the CTD OBS that Relay Pro supervises. Over obs-websocket, with the password Relay wrote for it:
//   1. a browser source showing a solid colour really draws (CEF, headless, Xvfb, no GPU): screenshot, pixel check;
//   2. an encoder runs: a short recording (software x264), then its file is checked non-empty.
// Removes what it added. Plain Node 24 (global WebSocket); no packages.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

const port = Number(process.env.CTD_OBS_WS_PORT ?? 4455);
const passwordFile = process.env.CTD_OBS_WS_PASSWORD_FILE ?? `${process.env.DATA_DIR ?? '/data'}/obs-config/ws-password`;
const password = readFileSync(passwordFile, 'utf8').trim();
const INPUT = 'smoke-browser-source';
const COLOUR = [0xff, 0x22, 0x88];

const sha256 = (s) => createHash('sha256').update(s).digest('base64');
const ws = new WebSocket(`ws://127.0.0.1:${port}`, 'obswebsocket.json');
const pending = new Map();
let nextId = 0;
const identified = new Promise((resolve, reject) => {
  ws.addEventListener('error', () => reject(new Error('obs-websocket connection failed')));
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.op === 0) {
      const auth = msg.d.authentication;
      const d = { rpcVersion: 1, eventSubscriptions: 0 };
      if (auth) d.authentication = sha256(sha256(password + auth.salt) + auth.challenge);
      ws.send(JSON.stringify({ op: 1, d }));
    } else if (msg.op === 2) {
      resolve();
    } else if (msg.op === 7) {
      const p = pending.get(msg.d.requestId);
      pending.delete(msg.d.requestId);
      if (!p) return;
      if (msg.d.requestStatus.result) p.resolve(msg.d.responseData ?? {});
      else p.reject(new Error(`${p.type}: ${msg.d.requestStatus.code} ${msg.d.requestStatus.comment ?? ''}`));
    }
  });
});

function call(requestType, requestData = {}) {
  const requestId = String(++nextId);
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject, type: requestType });
    ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The pixel at (x, y) of a 24/32-bit uncompressed BMP. */
function bmpPixel(buf, x, y) {
  if (buf.toString('latin1', 0, 2) !== 'BM') throw new Error('screenshot is not a BMP');
  const offset = buf.readUInt32LE(10);
  const width = buf.readInt32LE(18);
  const height = buf.readInt32LE(22);
  const bytes = buf.readUInt16LE(28) / 8;
  const stride = Math.ceil((width * bytes) / 4) * 4;
  const row = height > 0 ? height - 1 - y : y;
  const i = offset + row * stride + x * bytes;
  return [buf[i + 2], buf[i + 1], buf[i]];
}

async function browserSource() {
  const { currentProgramSceneName: scene } = await call('GetCurrentProgramScene');
  const hex = COLOUR.map((c) => c.toString(16).padStart(2, '0')).join('');
  await call('CreateInput', {
    sceneName: scene,
    inputName: INPUT,
    inputKind: 'browser_source',
    inputSettings: { url: `data:text/html,<html><body style="margin:0;background:%23${hex}"></body></html>`, width: 320, height: 180 },
  });
  let pixel = null;
  try {
    for (let attempt = 0; attempt < 20; attempt++) {
      await sleep(1000);
      const shot = await call('GetSourceScreenshot', { sourceName: INPUT, imageFormat: 'bmp', imageWidth: 64, imageHeight: 36 });
      pixel = bmpPixel(Buffer.from(String(shot.imageData).replace(/^data:[^,]*,/, ''), 'base64'), 32, 18);
      if (pixel.every((c, i) => Math.abs(c - COLOUR[i]) <= 12)) {
        console.log(`browser source: drew rgb(${pixel}) as asked`);
        return;
      }
    }
    throw new Error(`browser source: expected rgb(${COLOUR}) at the centre, got rgb(${pixel})`);
  } finally {
    await call('RemoveInput', { inputName: INPUT }).catch(() => {});
  }
}

async function recording() {
  const before = await call('GetRecordStatus');
  if (before.outputActive) throw new Error('recording: one is already running');
  await call('StartRecord');
  let status = null;
  for (let i = 0; i < 10; i++) {
    await sleep(1000);
    status = await call('GetRecordStatus');
    if (status.outputActive && status.outputBytes > 0 && i >= 3) break;
  }
  const { outputPath } = await call('StopRecord');
  if (!status?.outputActive || !(status.outputBytes > 0)) {
    throw new Error(`recording: the encoder produced nothing (${JSON.stringify(status)})`);
  }
  // the muxer finishes the file after StopRecord answers
  let size = 0;
  for (let i = 0; i < 30 && !(size > 0); i++) {
    await sleep(500);
    try {
      size = outputPath ? statSync(outputPath).size : 0;
    } catch {
      size = 0;
    }
  }
  if (!(size > 0)) throw new Error(`recording: ${outputPath} is still empty 15 s after the stop`);
  console.log(`recording: ${status.outputTimecode}, ${size} bytes in ${outputPath}`);
}

const timeout = setTimeout(() => {
  console.error('obs check: timed out');
  process.exit(1);
}, 90_000);
try {
  await identified;
  const v = await call('GetVersion');
  console.log(`obs-websocket ${v.obsWebSocketVersion}, OBS ${v.obsVersion}, ${v.platformDescription}`);
  await browserSource();
  await recording();
  clearTimeout(timeout);
  ws.close();
  process.exit(0);
} catch (err) {
  console.error(`obs check: ${err.message}`);
  process.exit(1);
}
