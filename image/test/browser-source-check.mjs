// Run inside the Relay Pro Max container by image/test/smoke.sh (docker exec -i … node --input-type=module -):
// adds a CTD OBS browser source showing a solid colour, takes a screenshot of it over obs-websocket and checks the
// colour is really drawn (CEF renders headless, under Xvfb, without a GPU). Removes the source afterwards.
// Plain Node 24 (global WebSocket); reuses the launcher's obs-websocket authentication.
import { readFileSync } from 'node:fs';
import { obsAuth } from '/opt/ctd-obs/share/ctd-obs-server/healthz.mjs';

const port = Number(process.env.CTD_OBS_WS_PORT ?? 4455);
const password = readFileSync(process.env.CTD_OBS_WS_PASSWORD_FILE ?? '/data/obs/obs-websocket-password', 'utf8').trim();
const INPUT = 'smoke-browser-source';
const COLOUR = [0xff, 0x22, 0x88]; // r, g, b

const ws = new WebSocket(`ws://127.0.0.1:${port}`, 'obswebsocket.json');
const pending = new Map();
let nextId = 0;
const identified = new Promise((resolve, reject) => {
  ws.addEventListener('error', () => reject(new Error('obs-websocket connection failed')));
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.op === 0) {
      const auth = msg.d.authentication;
      ws.send(JSON.stringify({
        op: 1,
        d: { rpcVersion: 1, eventSubscriptions: 0, ...(auth ? { authentication: obsAuth(password, auth.salt, auth.challenge) } : {}) },
      }));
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

/** The pixel at (x, y) of a 24/32-bit uncompressed BMP. */
function bmpPixel(buf, x, y) {
  if (buf.toString('latin1', 0, 2) !== 'BM') throw new Error('screenshot is not a BMP');
  const offset = buf.readUInt32LE(10);
  const width = buf.readInt32LE(18);
  const height = buf.readInt32LE(22);
  const bpp = buf.readUInt16LE(28);
  const bytes = bpp / 8;
  const stride = Math.ceil((width * bytes) / 4) * 4;
  const row = height > 0 ? height - 1 - y : y; // bottom-up unless height < 0
  const i = offset + row * stride + x * bytes;
  return [buf[i + 2], buf[i + 1], buf[i]];
}

const timeout = setTimeout(() => {
  console.error('browser source check: timed out');
  process.exit(1);
}, 60_000);

try {
  await identified;
  const { currentProgramSceneName: scene } = await call('GetCurrentProgramScene');
  const hex = COLOUR.map((c) => c.toString(16).padStart(2, '0')).join('');
  await call('CreateInput', {
    sceneName: scene,
    inputName: INPUT,
    inputKind: 'browser_source',
    inputSettings: {
      url: `data:text/html,<html><body style="margin:0;background:%23${hex}"></body></html>`,
      width: 320,
      height: 180,
    },
  });
  let pixel = null;
  let ok = false;
  for (let attempt = 0; attempt < 20 && !ok; attempt++) {
    await new Promise((r) => setTimeout(r, 1000));
    const shot = await call('GetSourceScreenshot', { sourceName: INPUT, imageFormat: 'bmp', imageWidth: 64, imageHeight: 36 });
    const data = Buffer.from(String(shot.imageData).replace(/^data:[^,]*,/, ''), 'base64');
    pixel = bmpPixel(data, 32, 18);
    ok = pixel.every((c, i) => Math.abs(c - COLOUR[i]) <= 12);
  }
  await call('RemoveInput', { inputName: INPUT }).catch(() => {});
  if (!ok) {
    console.error(`browser source check: expected rgb(${COLOUR}) at the centre, got rgb(${pixel})`);
    process.exit(1);
  }
  console.log(`browser source check: OK (the browser source drew rgb(${pixel}))`);
  clearTimeout(timeout);
  ws.close();
  process.exit(0);
} catch (err) {
  console.error(`browser source check: ${err.message}`);
  process.exit(1);
}
