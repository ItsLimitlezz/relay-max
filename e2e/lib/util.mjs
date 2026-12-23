// Small helpers for the end-to-end run: processes with their logs on disk, free ports, waiting,
// steps with timings, ffprobe. Plain Node, no packages.

import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Anything that looks like a secret in a URL or a line of text, masked (logs and reports never carry one). */
export function redact(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('<redacted>').split(encodeURIComponent(s)).join('<redacted>');
  return out
    .replace(/"setupCode":"[^"]+"/g, '"setupCode":"<redacted>"')
    .replace(/(Setup code:\s+)[A-Z0-9-]+/g, '$1<redacted>')
    .replace(/(passphrase|key|token|password|secret|streamid)=([^&\s"'\\]+)/gi, '$1=<redacted>')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/g, '$1<redacted>');
}

export function freeTcpPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export async function freeUdpPort() {
  for (let i = 0; i < 50; i++) {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const ok = await new Promise((resolve) => {
      const s = dgram.createSocket('udp4');
      s.once('error', () => resolve(false));
      s.bind(port, '127.0.0.1', () => s.close(() => resolve(true)));
    });
    if (ok && (await tcpFree(port))) return port;
  }
  throw new Error('no free UDP port');
}

function tcpFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/**
 * Processes the run starts. Each writes its output to <logDir>/<name>.log (redacted line by line) and
 * keeps its last lines in memory for error messages.
 */
export class Procs {
  constructor(logDir, secrets) {
    this.logDir = logDir;
    this.secrets = secrets; // a live array: secrets learnt later are masked too
    this.all = new Set();
    fs.mkdirSync(logDir, { recursive: true });
  }

  start(name, cmd, args, opts = {}) {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    const file = fs.createWriteStream(path.join(this.logDir, `${name}.log`), { flags: 'a' });
    child.label = name;
    child.tail = [];
    child.lines = [];
    child.keepAll = !!opts.keepAll;
    const onData = (d) => {
      for (const raw of String(d).split(/\r?\n/)) {
        if (!raw) continue;
        const l = redact(raw, this.secrets);
        file.write(`${l}\n`);
        child.tail.push(l);
        if (child.tail.length > 40) child.tail.shift();
        if (child.keepAll) child.lines.push(raw);
        opts.onLine?.(raw);
      }
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    // The process is gone at 'exit' (stopAll and exited() go by that), but its stdout/stderr can still deliver
    // output until 'close' (same code and signal): the log file ends there, or a late line is lost or throws
    // "write after end".
    child.on('exit', () => this.all.delete(child));
    child.on('close', (code, sig) => {
      file.write(`--- exited code=${code} signal=${sig}\n`);
      file.end();
    });
    this.all.add(child);
    return child;
  }

  async stopAll() {
    const kids = [...this.all];
    for (const c of kids) c.kill('SIGTERM');
    await Promise.race([Promise.all(kids.map((c) => exited(c, 15_000))), sleep(15_000)]);
    for (const c of this.all) c.kill('SIGKILL');
  }
}

export function exited(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode ?? child.signalCode);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), timeoutMs);
    child.once('exit', (code, sig) => {
      clearTimeout(t);
      resolve(code ?? sig);
    });
  });
}

/** Poll `fn` until it returns a truthy value (returned) or throws after timeoutMs. Errors inside fn count as "not yet". */
export async function until(fn, timeoutMs, what, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    if (Date.now() > deadline) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}${last ? ` (last error: ${last.message})` : ''}`);
    await sleep(intervalMs);
  }
}

/** ffprobe a file or URL: { streams, format }. */
export function ffprobe(bin, input, extra = []) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', ...extra, input], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => p.kill('SIGKILL'), 30_000);
    p.on('exit', (code) => {
      clearTimeout(t);
      if (code !== 0) return reject(new Error(`ffprobe exited ${code}: ${redact(err.trim().split('\n').slice(-2).join(' | '))}`));
      try {
        resolve(JSON.parse(out));
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** The video + audio summary of an ffprobe result. */
export function avSummary(probe) {
  const v = probe.streams?.find((s) => s.codec_type === 'video');
  const a = probe.streams?.find((s) => s.codec_type === 'audio');
  return {
    video: v ? { codec: v.codec_name, width: v.width, height: v.height, fps: v.avg_frame_rate || v.r_frame_rate } : null,
    audio: a ? { codec: a.codec_name, sampleRate: Number(a.sample_rate) || null, channels: a.channels } : null,
    durationSec: Number(probe.format?.duration) || null,
    sizeBytes: Number(probe.format?.size) || null,
  };
}

/**
 * The steps of the run. Each one is passed, failed or pending (the product doesn't have that piece
 * yet: said once with the reason, and a failure only when strict). Timings go to the report.
 */
export class Steps {
  constructor({ strict, onLog = console.log }) {
    this.strict = strict;
    this.results = [];
    this.log = onLog;
    this.t0 = Date.now();
  }

  /** `goOn`: the step failing doesn't end the run (null comes back); whoever runs the steps fails the run at its end. */
  async run(id, name, fn, { goOn = false } = {}) {
    const t = Date.now();
    const rec = { id, name, status: 'passed', ms: 0, detail: null };
    this.results.push(rec);
    process.stdout.write(`- [${id}] ${name} ... `);
    try {
      const detail = await fn((reason) => {
        throw new Pending(reason);
      });
      rec.detail = detail ?? null;
      rec.ms = Date.now() - t;
      console.log(`ok (${(rec.ms / 1000).toFixed(1)} s)${detail?.summary ? `\n    ${detail.summary}` : ''}`);
      return detail;
    } catch (err) {
      rec.ms = Date.now() - t;
      if (err instanceof Pending) {
        rec.status = 'pending';
        rec.detail = { reason: err.message };
        console.log(`PENDING: ${err.message}`);
        if (this.strict) throw new Error(`[${id}] pending in strict mode: ${err.message}`);
        return null;
      }
      rec.status = 'failed';
      rec.detail = { error: redact(err?.message ?? String(err)) };
      console.log(`FAILED\n    ${rec.detail.error}`);
      if (goOn) return null;
      throw err;
    }
  }

  get failed() {
    return this.results.some((r) => r.status === 'failed');
  }
}

export class Pending extends Error {}

/**
 * Re-redact every text file under `dir` with every secret the run knew by the end (some are learnt
 * after a log line was written), then check none is left. Returns the files that still held one.
 */
export function scrubArtifacts(dir, secrets) {
  const leaks = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(log|json|md|txt)$/.test(e.name)) {
        const before = fs.readFileSync(p, 'utf8');
        const after = redact(before, secrets);
        if (after !== before) fs.writeFileSync(p, after);
        if (secrets.some((s) => s && s.length >= 4 && after.includes(s))) leaks.push(p);
      }
    }
  };
  walk(dir);
  return leaks;
}
