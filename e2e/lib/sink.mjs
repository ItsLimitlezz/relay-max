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

  get files() {
    const out = [];
    for (let i = 1; i <= this.n; i++) if (fs.existsSync(this.file(i))) out.push(this.file(i));
    return out;
  }

  /** Bytes in every file so far (grows while Relay pushes). */
  bytes() {
    return this.files.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  }

  start() {
    if (this.stopped) return;
    this.n++;
    const n = this.n;
    const child = this.procs.start(`sink-${this.name}`, this.ffmpeg, [
      '-hide_banner', '-nostdin', '-loglevel', 'info', '-nostats',
      '-listen', '1', '-timeout', '-1', '-i', this.url,
      '-map', '0', '-c', 'copy', '-f', 'mpegts', '-y', this.file(n),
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
