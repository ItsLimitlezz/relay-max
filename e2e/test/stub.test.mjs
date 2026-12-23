// The CTD OBS stub's contract surface (no media): obs-websocket auth and requests, /healthz, and
// CTD OBS Web taking only Relay's signed identity header (the scheme of relay-pro's identity.ts).
//   node --test test/*.test.mjs

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { obsSession } from '../lib/obsws.mjs';
import { freeTcpPort, redact, until } from '../lib/util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-stub-test-'));
const password = crypto.randomBytes(12).toString('base64url');
const secret = crypto.randomBytes(32);
let child;
let webPort;
let wsPort;

// Relay's signIdentity (relay/server/src/studio/identity.ts), for the test.
function sign(claims, key = secret) {
  const body = `v1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${body}.${crypto.createHmac('sha256', key).update(body).digest('base64url')}`;
}
const claims = (p, extra = {}) => {
  const iat = Date.now();
  return { v: 1, uid: 'u1', name: 'e2e-admin', role: 'admin', owner: true, sid: 's', iat, exp: iat + 30_000, jti: crypto.randomBytes(16).toString('base64url'), m: 'GET', p, ...extra };
};

before(async () => {
  [webPort, wsPort] = await Promise.all([freeTcpPort(), freeTcpPort()]);
  fs.writeFileSync(path.join(dir, 'pw'), `${password}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'id.key'), `${secret.toString('hex')}\n`, { mode: 0o600 });
  child = spawn(process.execPath, [path.join(HERE, '..', 'stub', 'ctd-obs-stub.mjs')], {
    env: { ...process.env, CTD_OBS_SUPERVISED: '1', CTD_OBS_DATA_DIR: path.join(dir, 'obs'), CTD_OBS_WEB_PORT: String(webPort), CTD_OBS_WS_PORT: String(wsPort), CTD_OBS_WS_PASSWORD_FILE: path.join(dir, 'pw'), CTD_OBS_IDENTITY_FILE: path.join(dir, 'id.key') },
    stdio: 'ignore',
  });
  await until(async () => (await fetch(`http://127.0.0.1:${webPort}/healthz`)).ok, 10_000, 'the stub');
});

after(() => {
  child?.kill('SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('healthz has the contract fields', async () => {
  const h = await (await fetch(`http://127.0.0.1:${webPort}/healthz`)).json();
  assert.equal(h.ok, true);
  assert.ok(['running', 'starting', 'crashed'].includes(h.obs));
  assert.deepEqual(Object.keys(h.outputs).sort(), ['landscape', 'vertical']);
  for (const k of ['fps', 'cpu', 'skippedFrames']) assert.equal(typeof h[k], 'number');
  assert.equal(fs.statSync(path.join(dir, 'obs')).mode & 0o777, 0o700);
});

test('obs-websocket: the right password gets GetSceneList with both canvases', async () => {
  const r = await obsSession(`ws://127.0.0.1:${wsPort}`, { password, requests: [{ requestType: 'GetVersion' }, { requestType: 'GetSceneList' }, { requestType: 'NoSuchRequest' }] });
  assert.ok(r.hello.authentication, 'auth is required');
  const scenes = r.responses[1].responseData.scenes.map((s) => s.sceneName).sort();
  assert.deepEqual(scenes, ['Landscape', 'Vertical']);
  assert.equal(r.responses[2].requestStatus.code, 204);
});

test('obs-websocket: a wrong password is closed with 4009', async () => {
  await assert.rejects(obsSession(`ws://127.0.0.1:${wsPort}`, { password: 'wrong-password', requests: [{ requestType: 'GetVersion' }] }), (e) => e.closeCode === 4009);
});

test('CTD OBS Web: refused without a signed identity, served with one, never twice', async () => {
  const url = `http://127.0.0.1:${webPort}/obs/`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { 'x-relaypro-identity': sign(claims('/obs/'), crypto.randomBytes(32)) } })).status, 401, 'another key');
  assert.equal((await fetch(url, { headers: { 'x-relaypro-identity': sign(claims('/obs/other')) } })).status, 401, 'another path');
  assert.equal((await fetch(url, { headers: { 'x-relaypro-identity': sign(claims('/obs/', { exp: Date.now() - 1 })) } })).status, 401, 'expired');
  const good = sign(claims('/obs/'));
  const res = await fetch(url, { headers: { 'x-relaypro-identity': good } });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /CTD OBS Web/);
  assert.equal((await fetch(url, { headers: { 'x-relaypro-identity': good } })).status, 401, 'replayed');
});

test('redact masks secrets and secret-shaped query values', () => {
  const out = redact('srt://h:1?streamid=publish:live/x:key=abc&passphrase=Very%2BSecret "setupCode":"ABCD-EFGH-JKLM" Bearer ctd_pat_xyz s3cr3t-value', ['s3cr3t-value']);
  for (const s of ['abc', 'Very%2BSecret', 'ABCD-EFGH-JKLM', 'ctd_pat_xyz', 's3cr3t-value']) assert.ok(!out.includes(s), `${s} in ${out}`);
});

test('redact leaves a report readable: an error text with key="…" in it', () => {
  const text = 'found <li data-key="Camera 1 #22"> at rtmp://h/live?key=abc';
  assert.equal(JSON.parse(redact(JSON.stringify({ text }))).text, 'found <li data-key="Camera 1 #22"> at rtmp://h/live?key=<redacted>');
});
