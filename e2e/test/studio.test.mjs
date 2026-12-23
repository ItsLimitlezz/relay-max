// What says that an overlay is in the picture (lib/studio.mjs), without an engine: the pictures are what is in them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { covered, draws } from '../lib/studio.mjs';

const quick = { says: 50, own: 50, seen: 50 };
/** An engine with one overlay: how much its own picture has (one after another), and how much of it is seen on Program. */
const show = ({ own, seen, state = 'drawing' }) => {
  const next = [own].flat();
  return {
    pages: { look: async (picture) => picture, keep() {} },
    engine: {
      ctd: async () => ({ ok: true, state, text: '' }),
      picture: async () => ({ drawn: next.length > 1 ? next.shift() : next[0], colour: '#fff' }),
      alone: async () => ({ drawn: seen }),
    },
  };
};

test('an overlay counts as in the picture when the viewers get as much of it as it draws', async () => {
  assert.equal(await draws(show({ own: 0.05, seen: 0.052 }), 'clock', quick), 0.052);
});

test('opaque at first and then right: waited for', async () => {
  assert.equal(await draws(show({ own: [1, 0, 0.05], seen: 0.05 }), 'clock', { ...quick, own: 2000 }), 0.05);
});

for (const [what, about, says] of [
  ['CTD OBS says it does not draw', { own: 0.05, seen: 0.05, state: 'problem' }, /"clock" to draw.*problem/],
  ['its own picture is empty', { own: 0, seen: 0 }, /"clock" draws, but its picture is empty/],
  ['it covers everything', { own: 1, seen: 1 }, /covers everything \(mostly #fff\)/],
  ['it is outside the picture', { own: 0.046, seen: 0 }, /4\.6 % of its own picture and 0\.0 % of Program: it is cut off, or outside/],
  ['it went in one to one into a smaller picture', { own: 0.095, seen: 0.375 }, /larger than the picture/],
]) test(`not in the picture: ${what}`, () => assert.rejects(draws(show(about), 'clock', quick), says));

test('a film says when something covered the camera', async () => {
  const kept = [];
  const pages = { look: async (p) => p, keep: (name) => kept.push(name) };
  const film = (...pictures) => pictures.map((picture, i) => ({ at: 1000 + i * 40, picture }));
  const nothing = { drawn: 0, flat: 0, colour: '#000' };
  const black = { drawn: 1, flat: 1, colour: '#000' };
  const camera = { drawn: 1, flat: 0.2, colour: '#f00' };
  const white = { drawn: 1, flat: 1, colour: '#fff' };
  assert.equal(await covered(pages, film(nothing, black, camera, camera)), 'the camera was never covered (4 pictures)');
  assert.deepEqual(kept, []);
  assert.match(await covered(pages, film(camera, white, white, camera)), /COVERED in 2 of 4 pictures \(#fff, 40 ms/);
  assert.match(await covered(pages, film(camera, black, camera)), /COVERED in 1 of 3 pictures \(#000, 0 ms/);
  assert.match(await covered(pages, film(white, camera)), /COVERED in 1 of 2/, 'white before the camera was seen is an overlay too');
  assert.deepEqual(kept, ['covered', 'covered', 'covered']);
});
