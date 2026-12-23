// An obs-websocket 5.x client, as the Live apps speak it: through Relay's OBS socket (bearer token,
// Relay answers OBS's auth challenge itself) or straight to OBS with a password.

import crypto from 'node:crypto';
import WebSocket from 'ws';

const sha256b64 = (s) => crypto.createHash('sha256').update(s).digest('base64');

/** Connect, identify, run `requests` ([{requestType, requestData}]) in order; resolves {hello, responses}, each response with `at`, when it came. */
export function obsSession(url, { bearer, password, requests, timeoutMs = 20_000 }) {
  return new Promise((resolve, reject) => {
    const headers = bearer ? { authorization: `Bearer ${bearer}` } : {};
    const ws = new WebSocket(url, 'obswebsocket.json', { headers });
    const responses = [];
    let hello = null;
    let i = 0;
    const done = (err, val) => {
      clearTimeout(timer);
      try {
        ws.close(1000);
      } catch {
        /* closed */
      }
      err ? reject(err) : resolve(val);
    };
    const timer = setTimeout(() => done(new Error(`obs-websocket: no answer within ${timeoutMs / 1000} s`)), timeoutMs);
    const next = () => {
      if (i >= requests.length) return done(null, { hello, responses });
      const r = requests[i++];
      ws.send(JSON.stringify({ op: 6, d: { requestType: r.requestType, requestId: `e2e-${i}`, ...(r.requestData ? { requestData: r.requestData } : {}) } }));
    };
    ws.on('unexpected-response', (_req, res) => done(Object.assign(new Error(`obs socket: HTTP ${res.statusCode}`), { status: res.statusCode })));
    ws.on('error', (err) => done(err));
    ws.on('close', (code, reason) => done(Object.assign(new Error(`obs socket closed ${code} ${String(reason)}`), { closeCode: code })));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.op === 0) {
        hello = msg.d;
        const auth = msg.d.authentication && password ? { authentication: sha256b64(sha256b64(password + msg.d.authentication.salt) + msg.d.authentication.challenge) } : {};
        ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0, ...auth } }));
      } else if (msg.op === 2) {
        next();
      } else if (msg.op === 7) {
        responses.push({ ...msg.d, at: Date.now() });
        next();
      }
    });
  });
}
