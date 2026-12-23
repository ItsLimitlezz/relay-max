// A test-mode restream target: a local RTMP server (FFmpeg -listen) standing in for a platform.
// Never a real platform. Every connection Relay makes is written to its own file
// (<dir>/<name>-<n>.ts, stream copy), and the listener comes back after each one, so a push that
// reconnects (after CTD OBS restarts, say) lands in the next file. The assertions ffprobe the files.

import fs from 'node:fs';
import path from 'node:path';
import { sleep } from './util.mjs';

export class RtmpSink {
  constructor({ procs, ffmpeg, name, port, dir }) {
    Object.assign(this, { procs, ffmpeg, name, port, dir });
    this.key = `e2e-${name}`;
    this.url = `rtmp://127.0.0.1:${port}/sink/${this.key}`;
    this.n = 0;
    this.connections = 0;
    this.stopped = false;
    this.child = null;
    fs.mkdirSync(dir, { recursive: true });
  }

  /** The file the n-th connection writes. */
  file(n) {
    return path.join(this.dir, `${this.name}-${n}.ts`);
  }

  /** Bytes in every file so far (grows while Relay pushes). `after`: only of the connections that came after that one. */
  bytes(after = 0) {
    let sum = 0;
    for (let i = after + 1; i <= this.n; i++) if (fs.existsSync(this.file(i))) sum += fs.statSync(this.file(i)).size;
    return sum;
  }

  /**
   * What a viewer misses from now on: the time to the first byte of the next connection (what the old one still writes
   * as it ends is the old picture). When the connection is kept: the longest time without a byte. Returns a function
   * that ends it and says it, in ms.
   */
  missing(every = 100) {
    const from = Date.now();
    const old = this.n;
    let bytes = this.bytes();
    let at = from;
    let longest = 0;
    let next = null;
    const look = () => {
      const now = this.bytes();
      longest = Math.max(longest, Date.now() - at);
      if (now !== bytes) [bytes, at] = [now, Date.now()];
      if (next === null && this.bytes(old) > 0) next = Date.now() - from;
    };
    const timer = setInterval(look, every);
    return () => {
      clearInterval(timer);
      look();
      return next ?? longest;
    };
  }

  start() {
    if (this.stopped) return;
    this.n++;
    const n = this.n;
    const child = this.procs.start(`sink-${this.name}`, this.ffmpeg, [
      '-hide_banner', '-nostdin', '-loglevel', 'info', '-nostats',
      '-listen', '1', '-timeout', '-1', '-i', this.url,
      '-map', '0', '-c', 'copy', '-flush_packets', '1', '-f', 'mpegts', '-y', this.file(n), // else 256 KB arrive at once
    ], {
      onLine: (l) => {
        if (/Input #0/.test(l)) this.connections++;
      },
    });
    this.child = child;
    child.on('exit', async () => {
      if (this.stopped) return;
      await sleep(200);
      this.start();
    });
    return this;
  }

  /** Wait until the listener is bound (FFmpeg gives no signal; a probe would eat the single accept). */
  async ready() {
    await sleep(1500);
  }

  stop() {
    this.stopped = true;
    this.child?.kill('SIGINT');
  }
}
