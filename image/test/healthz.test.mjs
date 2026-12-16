// Unit tests for the CTD OBS launcher's /healthz stand-in (image/ctd-obs-healthz.mjs). Plain node:test, no packages:
//   node --test image/test/
// The "running" state needs a real CTD OBS: image/test/smoke.sh covers it against the built image.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'ctd-obs-healthz.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startStandIn(extraEnv) {
  const webPort = await freePort();
  const wsPort = await freePort(); // nothing listens there: obs-websocket "isn't up yet"
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, CTD_OBS_WEB_PORT: String(webPort), CTD_OBS_WS_PORT: String(wsPort), ...extraEnv },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`stand-in exited early (${code})`)));
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('/healthz stand-in on')) resolve();
    });
  });
  return { child, webPort };
}

async function getHealth(port, urlPath = '/healthz') {
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`);
  return { status: res.status, body: await res.json() };
}

test('obsAuth matches obs-websocket 5 authentication', async () => {
  const { obsAuth } = await import(script);
  // base64(sha256(base64(sha256("supersecretpassword" + "lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=")) +
  //   "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY="))
  const auth = obsAuth(
    'supersecretpassword',
    'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=',
    '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY=',
  );
  assert.equal(auth, '1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=');
});

test('reports "crashed" with 503 when CTD OBS is gone', async (t) => {
  const { child, webPort } = await startStandIn({ CTD_OBS_PID: '0' });
  t.after(() => child.kill('SIGTERM'));
  const { status, body } = await getHealth(webPort);
  assert.equal(status, 503);
  assert.equal(body.ok, false);
  assert.equal(body.obs, 'crashed');
  assert.equal(body.standIn, true);
  assert.deepEqual(body.outputs, { landscape: null, vertical: null });
});

test('reports "starting" while CTD OBS is alive but obs-websocket does not answer', async (t) => {
  const { child, webPort } = await startStandIn({ CTD_OBS_PID: String(process.pid), CTD_OBS_LAUNCH_MODE: 'plain' });
  t.after(() => child.kill('SIGTERM'));
  const { status, body } = await getHealth(webPort);
  assert.equal(status, 503);
  assert.equal(body.obs, 'starting');
  assert.equal(body.mode, 'plain');
  assert.equal(body.fps, null);
});

test('answers under the web base path too, and 404 elsewhere', async (t) => {
  const { child, webPort } = await startStandIn({ CTD_OBS_PID: '0', CTD_OBS_WEB_BASE_PATH: '/obs' });
  t.after(() => child.kill('SIGTERM'));
  assert.equal((await getHealth(webPort, '/obs/healthz')).body.obs, 'crashed');
  const res = await fetch(`http://127.0.0.1:${webPort}/other`);
  assert.equal(res.status, 404);
});
