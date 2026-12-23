// The test's stand-in for a platform: what it says about what arrived, and what a viewer missed.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RtmpSink } from '../lib/sink.mjs';

/** A sink whose files are only numbers: size[0] is what its first connection wrote. */
function sinkOf(size) {
  const sink = Object.assign(Object.create(RtmpSink.prototype), { size, n: size.length });
  sink.bytes = (after = 0) => size.slice(after, sink.n).reduce((sum, x) => sum + x, 0);
  return sink;
}

function clock(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const wait = (ms) => t.mock.timers.tick(ms);
  const write = (sink, ms) => {
    for (let i = 0; i < ms; i += 100) {
      sink.size[sink.size.length - 1] += 10;
      wait(100);
    }
  };
  return { wait, write };
}

test('missed after a crash: up to the first byte of the next connection, not up to what the old one writes as it ends', (t) => {
  const { wait, write } = clock(t);
  const sink = sinkOf([500]);
  const end = sink.missing();
  wait(3400);
  write(sink, 100); // the rest of the old picture
  sink.n = sink.size.push(0); // it listens again; Relay comes later
  wait(3500);
  write(sink, 2000);
  wait(9000); // a later pause is another thing
  assert.equal(end(), 7100); // 3400 + 100 + 3500, and the look that saw it
});

test('missed on a connection that is kept: the longest time without a byte, one that still goes on too', (t) => {
  const { wait, write } = clock(t);
  const sink = sinkOf([500]);
  const end = sink.missing();
  write(sink, 1000);
  wait(2000);
  write(sink, 500);
  assert.equal(end(), 2100);

  const still = sink.missing();
  write(sink, 300);
  wait(4000);
  assert.equal(still(), 4000);
});
