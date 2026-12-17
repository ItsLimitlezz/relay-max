// Shows one Relay feed in every camera source of CTD OBS's scenes, then prints one line of JSON: the cameras the current
// scene shows. run-sim.sh runs this inside the server's container (docker exec), because CTD OBS takes orders only from there.
//   node --input-type=module - <guest slot> <size the camera sends> < camera.mjs
// The password is the one Relay wrote for its own use; it is read here and never printed.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const CAMERA_KIND = 'ctd_relay_feed_source';
const [slot, size] = process.argv.slice(2);
const stop = (why) => {
  console.log(why);
  process.exit(1);
};
setTimeout(() => stop('CTD OBS did not answer within 45 s'), 45000);
process.on('uncaughtException', (e) => stop(`error: ${e.message}`));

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
for (let i = 0; i < 30 && !shown.some((s) => s.visible && s.source === size); i++) {
  await new Promise((r) => setTimeout(r, 1000));
  shown = await look();
}
console.log(JSON.stringify({ cameras: cameras.length, shown }));
process.exit(0);
