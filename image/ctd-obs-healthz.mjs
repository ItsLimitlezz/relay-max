#!/usr/bin/env node
// CTD OBS launcher's GET /healthz stand-in (image/ctd-obs-server; installed at
// /opt/ctd-obs/share/ctd-obs-server/healthz.mjs). Plain Node 24, no packages.
//
// TODO(ctd-obs supervised mode): CTD OBS's supervised mode serves /healthz itself on CTD_OBS_WEB_PORT (docs/PLAN.md).
// Until the pinned ctd-obs has it, the launcher runs this on 127.0.0.1:CTD_OBS_WEB_PORT with the same shape:
//
//   { ok, obs: "running" | "starting" | "crashed", outputs: { landscape, vertical }, fps, cpu, skippedFrames,
//     mode, standIn: true }
//
// "running" means CTD OBS's process is alive AND obs-websocket answered an authenticated GetStats (so the scene
// graph, the plugins and the password all work). "starting": alive, not answering yet. "crashed": the process is gone.
// HTTP 200 when running, 503 otherwise.

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const env = process.env;
const WEB_PORT = Number(env.CTD_OBS_WEB_PORT ?? 4860);
const WS_PORT = Number(env.CTD_OBS_WS_PORT ?? 4455);
const PASSWORD_FILE = env.CTD_OBS_WS_PASSWORD_FILE ?? '';
const OBS_PID = Number(env.CTD_OBS_PID ?? 0);
const MODE = env.CTD_OBS_LAUNCH_MODE ?? 'plain';
const PROBE_TIMEOUT_MS = 3000;
const CACHE_MS = 1000;

/** obs-websocket 5's authentication string: base64(sha256(base64(sha256(password + salt)) + challenge)). */
export function obsAuth(password, salt, challenge) {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
}

function processAlive(pid) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function readPassword() {
  try {
    return readFileSync(PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '');
  } catch {
    return null;
  }
}

/**
 * One authenticated obs-websocket session: Hello -> Identify -> GetStats (+ GetStreamStatus). Resolves to the stats,
 * or null when obs-websocket doesn't answer (yet). Never rejects.
 */
function probeObs() {
  return new Promise((resolve) => {
    let ws;
    let done = false;
    const results = {};
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        /* closing */
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    try {
      ws = new WebSocket(`ws://127.0.0.1:${WS_PORT}`, 'obswebsocket.json');
    } catch {
      finish(null);
      return;
    }
    const send = (op, d) => ws.send(JSON.stringify({ op, d }));
    ws.addEventListener('error', () => finish(null));
    ws.addEventListener('close', () => finish(null));
    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        finish(null);
        return;
      }
      if (msg.op === 0) {
        // Hello
        const identify = { rpcVersion: 1, eventSubscriptions: 0 };
        if (msg.d?.authentication) {
          const password = readPassword();
          if (password === null) {
            finish(null);
            return;
          }
          identify.authentication = obsAuth(password, msg.d.authentication.salt, msg.d.authentication.challenge);
        }
        send(1, identify);
      } else if (msg.op === 2) {
        // Identified
        send(6, { requestType: 'GetStats', requestId: `stats-${randomUUID()}` });
        send(6, { requestType: 'GetStreamStatus', requestId: `stream-${randomUUID()}` });
      } else if (msg.op === 7) {
        // RequestResponse
        const id = String(msg.d?.requestId ?? '');
        if (id.startsWith('stats-')) results.stats = msg.d.requestStatus?.result ? msg.d.responseData : null;
        if (id.startsWith('stream-')) results.stream = msg.d.requestStatus?.result ? msg.d.responseData : null;
        if ('stats' in results && 'stream' in results) finish(results.stats ? results : null);
      }
    });
  });
}

let cached = null;
let cachedAt = 0;
let inflight = null;

export async function health() {
  if (cached && Date.now() - cachedAt < CACHE_MS) return cached;
  if (!inflight) {
    inflight = (async () => {
      const alive = processAlive(OBS_PID);
      const probe = alive ? await probeObs() : null;
      const stats = probe?.stats;
      const body = {
        ok: Boolean(alive && stats),
        obs: !alive ? 'crashed' : stats ? 'running' : 'starting',
        outputs: {
          landscape: probe ? Boolean(probe.stream?.outputActive) : null,
          vertical: null, // the vertical canvas's output state comes with supervised mode
        },
        fps: stats ? Math.round(stats.activeFps * 100) / 100 : null,
        cpu: stats ? Math.round(stats.cpuUsage * 100) / 100 : null,
        skippedFrames: stats ? stats.renderSkippedFrames + stats.outputSkippedFrames : null,
        mode: MODE,
        standIn: true,
      };
      cached = body;
      cachedAt = Date.now();
      return body;
    })().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

export function serve() {
  const server = http.createServer(async (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || (path !== '/healthz' && path !== `${env.CTD_OBS_WEB_BASE_PATH ?? '/obs'}/healthz`)) {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}\n');
      return;
    }
    const body = await health();
    res
      .writeHead(body.ok ? 200 : 503, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(`${JSON.stringify(body)}\n`);
  });
  server.listen(WEB_PORT, '127.0.0.1', () => {
    console.log(`[ctd-obs-server] /healthz stand-in on 127.0.0.1:${WEB_PORT} (mode ${MODE})`);
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve();
