// What the checks with a camera need from inside the server's container, because CTD OBS takes orders, and keeps its log, only
// there. run-sim.sh runs this with docker exec each time sim.mjs asks; it does one thing and prints one line of JSON.
//   node --input-type=module - show <extra feed> [size] < camera.mjs
//       Shows that Relay feed in every camera source of CTD OBS's scenes. Prints the cameras of the current scene, once one of
//       them is to be seen (with a size: once it has that size) or after 30 s, and "log", how long CTD OBS's log is by then. The
//       camera of a new CTD OBS is hidden until it has a feed, and is shown a moment after it was given one.
//   node --input-type=module - log <from> < camera.mjs
//       Prints what the camera sources wrote in CTD OBS's log after that point, and "over", how they read the camera now:
//       a source writes that only when it changes, so it is often said before that point.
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
if (order !== 'show') stop(`camera.mjs doesn't know "${order}"`);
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
