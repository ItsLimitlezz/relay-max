// The steps of a run: what passes, what fails and what goes on.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Steps } from '../lib/util.mjs';

test('a step that fails ends the run, unless it is one that goes on: then it is on the list as failed', async () => {
  const steps = new Steps({ strict: false });
  assert.equal(
    await steps.run('a', 'goes on', async () => {
      throw new Error('nothing drawn');
    }, { goOn: true }),
    null,
  );
  assert.deepEqual(await steps.run('b', 'passes', async () => ({ summary: 'fine' })), { summary: 'fine' });
  await assert.rejects(
    steps.run('c', 'ends it', async () => {
      throw new Error('no picture');
    }),
    /no picture/,
  );
  assert.deepEqual(steps.results.map((s) => [s.id, s.status]), [['a', 'failed'], ['b', 'passed'], ['c', 'failed']]);
  assert.equal(steps.results[0].detail.error, 'nothing drawn');
});

test('a pending step is no failure, and one in strict mode, going on or not', async () => {
  const run = (strict) => new Steps({ strict }).run('a', 'not there yet', async (pending) => pending('no such thing'), { goOn: true });
  assert.equal(await run(false), null);
  await assert.rejects(run(true), /pending in strict mode/);
});
