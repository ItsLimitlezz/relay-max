// Relay Pro under test: started from source (mode 1) or from a built image (mode 2), then driven only
// over HTTP/WebSocket like a person or an app would: first-run setup, sign-in, the web API.

import fs from 'node:fs';
import path from 'node:path';
import { until } from './util.mjs';

/**
 * Start Relay Pro. `env` is Relay's environment (ports, binaries, DATA_DIR on the host). Mode
 * `source`: node --import tsx relay/server/src/index.ts in the relay-pro checkout. Mode `image`:
 * docker run --network host with the data dir mounted at /data (so every loopback port is the
 * host's, and the stub and sinks on the host reach it, and it them).
 */
export function startRelay({ mode, procs, relayDir, image, env, dataDir, onLine }) {
  if (mode === 'image') {
    const name = `ctd-e2e-${process.pid}-${Date.now()}`;
    const args = ['run', '--rm', '--name', name, '--network', 'host', '--shm-size', '1g', '--user', `${process.getuid()}:${process.getgid()}`, '-v', `${dataDir}:/data`];
    for (const [k, v] of Object.entries(env)) {
      if (['DATA_DIR', 'MEDIAMTX_BIN', 'FFMPEG_BIN', 'WEB_DIR', 'OVERLAY_DIR', 'SRTLA_BIN'].includes(k)) continue; // the image's own
      args.push('-e', `${k}=${v}`);
    }
    args.push(image);
    const child = procs.start('relay', 'docker', args, { onLine });
    child.containerName = name;
    return child;
  }
  return procs.start('relay', process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
    cwd: relayDir,
    env: { ...process.env, ...env, DATA_DIR: dataDir },
    onLine,
  });
}

/** A signed-in (or not) client for Relay's web API: session cookie + CSRF header, or a bearer token. */
export class RelayClient {
  constructor(base) {
    this.base = base;
    this.cookie = null;
    this.csrf = null;
    this.bearer = null;
  }

  anonymous() {
    return new RelayClient(this.base);
  }

  withBearer(token) {
    const c = new RelayClient(this.base);
    c.bearer = token;
    return c;
  }

  async raw(method, url, { body, headers = {}, redirect = 'manual' } = {}) {
    const h = { ...headers };
    if (this.cookie) h.cookie = `ctd_session=${this.cookie}`;
    if (this.cookie && this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    if (this.bearer) h.authorization = `Bearer ${this.bearer}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    return fetch(`${this.base}${url}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect });
  }

  async json(method, url, body, okStatuses = [200, 201, 204]) {
    const res = await this.raw(method, url, { body });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!okStatuses.includes(res.status)) {
      const msg = typeof data === 'object' && data ? data.message || data.error || data.detail || JSON.stringify(data).slice(0, 200) : String(data).slice(0, 200);
      const err = new Error(`${method} ${url} → ${res.status}: ${msg}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  get(url) {
    return this.json('GET', url);
  }
  post(url, body = {}) {
    return this.json('POST', url, body);
  }
  put(url, body = {}) {
    return this.json('PUT', url, body);
  }

  /** First-run setup with the code from Relay's log: creates the admin and signs in. */
  async setup(setupCode, username, password) {
    const res = await this.raw('POST', '/api/setup', { body: { setupCode, username, password } });
    if (res.status !== 200 && res.status !== 201) throw new Error(`POST /api/setup → ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    this.takeCookie(res);
    this.csrf = data.csrfToken;
    return data;
  }

  async login(username, password) {
    const res = await this.raw('POST', '/api/auth/login', { body: { username, password } });
    if (res.status !== 200) throw new Error(`POST /api/auth/login → ${res.status}`);
    const data = await res.json();
    this.takeCookie(res);
    this.csrf = data.csrfToken;
    return data;
  }

  takeCookie(res) {
    const all = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
    for (const c of all) {
      const m = /ctd_session=([^;]+)/.exec(c);
      if (m) this.cookie = m[1];
    }
    if (!this.cookie) throw new Error('no session cookie');
  }
}

/** Wait for the setup code in Relay's log (a pino warn line with "setupCode"). */
export function setupCodeFrom(lines, timeoutMs) {
  return until(() => {
    for (const l of lines) {
      const m = /"setupCode":"([A-Z0-9-]+)"/.exec(l);
      if (m) return m[1];
    }
    return null;
  }, timeoutMs, 'the setup code in Relay\'s log');
}

/** Write a secret file the way Relay does (0600, its directory 0700). */
export function writeSecret(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${value}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
