// Procs (lib/util.mjs): a child's output that arrives after it exited still goes to its log, without
// "write after end" (the stdio pipes are done at 'close', which can come after 'exit').
//   node --test test/*.test.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Procs } from '../lib/util.mjs';

test("output after the child's exit is kept in its log, and nothing throws", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-procs-test-'));
  try {
    const procs = new Procs(dir, []);
    // The shell exits at once; a background job it started keeps the pipe and writes 300 ms later.
    const child = procs.start('late', 'sh', ['-c', 'echo first; (sleep 0.3; echo late-line) & exit 0']);
    const closed = new Promise((resolve) => child.on('close', resolve));
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 50)); // let the log file finish
    const log = fs.readFileSync(path.join(dir, 'late.log'), 'utf8');
    assert.match(log, /^first$/m);
    assert.match(log, /^late-line$/m);
    assert.match(log, /^--- exited code=0 signal=null$/m);
    assert.ok(log.indexOf('late-line') < log.indexOf('--- exited'), 'the late line comes before the exit line');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
