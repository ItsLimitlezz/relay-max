// What says that an overlay is in the picture (lib/studio.mjs), without an engine: the pictures are what is in them.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { afterCrash, covered, draws, Engine, h265, lastChanges, vertical } from '../lib/studio.mjs';
import { freeTcpPort, sleep } from '../lib/util.mjs';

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

test('a film in which something covers the camera is a failure', async () => {
  const kept = [];
  const pages = { look: async (p) => p, keep: (name) => kept.push(name) };
  const film = (...pictures) => pictures.map((picture, i) => ({ at: 1000 + i * 40, picture }));
  const nothing = { drawn: 0, flat: 0, colour: '#000' };
  const black = { drawn: 1, flat: 1, colour: '#000' };
  const camera = { drawn: 1, flat: 0.2, colour: '#f00' };
  const white = { drawn: 1, flat: 1, colour: '#fff' };
  assert.equal(await covered(pages, film(nothing, black, camera, camera)), 'the camera was never covered (4 pictures)');
  assert.deepEqual(kept, []);
  await assert.rejects(covered(pages, []), /no picture/);
  await assert.rejects(covered(pages, film(camera, white, white, camera)), /COVERED in 2 of 4 pictures \(#fff, 40 ms/);
  await assert.rejects(covered(pages, film(camera, black, camera)), /COVERED in 1 of 3 pictures \(#000, 0 ms/);
  await assert.rejects(covered(pages, film(white, camera)), /COVERED in 1 of 2/, 'white before the camera was seen is an overlay too');
  // CTD OBS was killed and is back.
  assert.equal(await covered(pages, film(camera, null, black, camera)), 'the camera was never covered (3 pictures)');
  await assert.rejects(covered(pages, film(camera, null, camera, white, camera)), /COVERED in 1 of 4/);
  // Its camera shows the CONNECTING card first, with an overlay on it or not.
  const card = (flat) => ({ drawn: 1, flat, colour: '#000' });
  assert.equal(await covered(pages, film(camera, null, card(0.88), card(0.92), camera)), 'the camera was never covered (4 pictures)');
  await assert.rejects(covered(pages, film(camera, null)), /no picture/, 'it never came back');
  assert.deepEqual(kept, ['covered', 'covered', 'covered', 'covered']);
});

/** A server with one more camera: what Relay says of it, and what CTD OBS shows of it at the n-th look. `did`: what was done, in order. */
const another = ({ codec = 'hevc', message = '"H.265 camera" sends H.265 (HEVC) video. It shows in OBS, but not in the browser.', picture }) => {
  const did = [];
  let looks = 0;
  return {
    did,
    profile: 'default',
    pages: { keep: (name, one) => did.push(`kept ${name}: ${one}`) },
    sendH265: ({ srtUrl }) => (did.push(`sends to ${srtUrl}`), { kill: () => did.push('camera stopped') }),
    admin: {
      post: async () => ({ guestFeed: { slot: 'a1' }, ingest: { srtUrl: 'srt://x' } }),
      get: async () => ({ guestFeeds: [{ slot: 'other' }, { slot: 'a1', online: true, video: { codec }, problem: { message } }] }),
      raw: async (method, url) => did.push(`${method} ${url}`),
    },
    engine: {
      program: async () => ({ ref: { sceneUuid: 'live' } }),
      ask: async (what) => (did.push(what), { sceneItemId: 7 }),
      picture: async () => picture(looks++),
    },
  };
};
const brief = { online: 50, moving: 100, every: 5 };

test('a camera that sends H.265 is shown when its picture keeps changing; it is taken away again', async () => {
  const it = another({ picture: (n) => `frame ${n}` });
  assert.match((await h265(it, brief)).summary, /moves in CTD OBS .* It shows in OBS/);
  assert.deepEqual(it.did, ['sends to srt://x', 'CreateInput', 'SetInputMute', 'SetSceneItemTransform', 'SetSceneItemEnabled', 'RemoveInput', 'camera stopped', 'DELETE /api/profiles/default/guest-feeds/a1']);
});

for (const [what, about, says] of [
  ['CTD OBS shows its card, one after another', { picture: (n) => (n < 3 ? 'connecting' : 'send H.264') }, /picture of a camera that sends H\.265 to move in CTD OBS/],
  ['Relay still says that it needs H.264', { message: 'it needs H.264', picture: (n) => `frame ${n}` }, /\(hevc\) Relay says: it needs H\.264/],
  ['it sends something else', { codec: 'h264', picture: (n) => `frame ${n}` }, /\(h264\)/],
]) test(`a camera that sends H.265 is not shown: ${what}`, async () => {
  const it = another(about);
  await assert.rejects(h265(it, brief), says);
  assert.deepEqual(it.did.slice(-3), ['RemoveInput', 'camera stopped', 'DELETE /api/profiles/default/guest-feeds/a1']);
});

test('the film goes on when CTD OBS was killed and is back', async () => {
  const port = await freeTcpPort();
  /** An obs-websocket that answers what a film asks; `life` is what its pictures show. */
  const start = async (life) => {
    const server = new WebSocketServer({ port, host: '127.0.0.1' });
    server.on('connection', (ws) => {
      const send = (op, d) => ws.send(JSON.stringify({ op, d }));
      send(0, { rpcVersion: 1 });
      ws.on('message', (raw) => {
        const { op, d } = JSON.parse(String(raw));
        if (op === 1) return send(2, { negotiatedRpcVersion: 1 });
        const responseData = d.requestType === 'GetSceneList' ? { currentProgramSceneName: 'Camera 1', currentProgramSceneUuid: 'live' } : { imageData: `${life} ${d.requestData.sourceUuid}` };
        return setTimeout(send, 5, 7, { ...d, requestStatus: { result: true, code: 100 }, responseData });
      });
    });
    await once(server, 'listening');
    return async () => {
      for (const ws of server.clients) ws.terminate();
      server.close();
      await once(server, 'close');
    };
  };
  const kill = await start('first');
  const stop = new Engine({ port, password: () => '' }).film();
  await sleep(300);
  await kill();
  await sleep(300);
  const end = await start('second');
  await sleep(300);
  const film = await stop();
  await end();
  assert.deepEqual([...new Set(film.map((f) => f.picture))], ['first live', null, 'second live']);
  assert.equal(film.filter((f) => !f.picture).length, 1);
});

test("the vertical canvas turned on: the camera is in CTD OBS's own picture, and it is turned off again either way", async () => {
  /** `flat`: how much of the picture has one colour, one look after another. */
  const server = (flat) => {
    const did = [];
    let on = false;
    let since = 0;
    return {
      did,
      pages: {
        verticalCanvas: async (want) => {
          did.push(want ? 'on' : 'off');
          on = want;
          since = Date.now();
        },
        look: async () => {
          const one = flat.length > 1 ? flat.shift() : flat[0];
          return { drawn: 1, flat: one, colour: one > 0.9 ? '#000' : '#ff0' };
        },
        keep: (name, picture) => did.push(`${name} ${picture}`),
      },
      admin: {
        get: async (url) => (url.startsWith('/api/session') ? { feeds: [{ feed: 'landscape' }, { feed: 'vertical', online: true, video: {}, since: new Date(since).toISOString() }] } : { verticalFromLandscape: { state: on ? 'off' : 'running' } }),
        raw: async () => new Response('seen'),
      },
    };
  };
  const kept = `vertical data:image/jpeg;base64,${Buffer.from('seen').toString('base64')}`;
  const good = server([1, 0.4]);
  assert.match((await vertical(good, { every: 1, seen: 500 })).summary, /^the camera is in CTD OBS's own vertical picture/);
  assert.deepEqual(good.did, ['on', kept, 'off']);
  const black = server([1]);
  await assert.rejects(vertical(black, { every: 1, seen: 50 }), /the camera is not in CTD OBS's own vertical picture: it is #000 from edge to edge$/);
  assert.deepEqual(black.did, ['on', kept, 'off'], 'the rest of the run has the picture it started with');
});

test('what was changed last before the crash has to be so after it', async () => {
  /** An engine with a camera and two overlays; `crash` sets what it has loaded again. */
  const studio = () => {
    const { pages, engine } = show({ own: 0.05, seen: 0.05 });
    const now = { shown: { clock: true, diagnostic: true }, db: 0 };
    return {
      now,
      sources: ['camera', 'clock', 'diagnostic'],
      pages: { ...pages, fullObs: async () => {}, at: async () => {} },
      engine: {
        ...engine,
        item: async (name) => ({ sceneItemEnabled: now.shown[name] }),
        setShown: async (name, on) => void (now.shown[name] = on),
        ask: async (request, { inputVolumeDb }) => (request === 'SetInputVolume' ? void (now.db = inputVolumeDb) : { inputVolumeDb: now.db }),
      },
    };
  };
  const kept = studio();
  await lastChanges(kept);
  assert.deepEqual(kept.now, { shown: { clock: true, diagnostic: false }, db: -6 });
  assert.match((await afterCrash(kept)).summary, /^an overlay hidden and the camera turned down just before are still so; "clock" and "diagnostic" draw again/);
  assert.deepEqual(kept.now, { shown: { clock: true, diagnostic: true }, db: 0 }, 'the run goes on as before');
  const lost = studio(); // never changed: as after a crash that undid it
  await assert.rejects(afterCrash(lost), /^Error: "diagnostic" was hidden before the crash and is visible after it; "camera" was turned down to -6 dB before the crash and is at 0\.0 dB after it$/);
});

test('a look that fails says why, not that there is nothing', async () => {
  const { pages, engine } = show({ own: 0.05, seen: 0.05 });
  const refused = async () => {
    throw new Error('CTD OBS refused CreateScene: 601');
  };
  await assert.rejects(draws({ pages, engine: { ...engine, alone: refused } }, 'clock', quick), /"clock" on Program \(last error: CTD OBS refused CreateScene: 601\)/);
  await assert.rejects(draws({ pages, engine: { ...engine, picture: refused } }, 'clock', quick), /a picture of "clock" \(last error: CTD OBS refused/);
});

test('a source alone: its copy goes into the scene made for it, and nothing stays behind', async () => {
  // CTD OBS was killed and loaded the scene of an earlier look again.
  const scenes = { live: [{ sceneItemId: 7, sourceName: 'camera' }, { sceneItemId: 8, sourceName: 'clock' }], left: [] };
  const names = { live: 'Camera 1', left: 'e2e: only clock' };
  const engine = new Engine({ port: 1, password: () => '' });
  engine.ask = async (request, data) => {
    if (request === 'GetSceneList') return { currentProgramSceneName: 'Camera 1', currentProgramSceneUuid: 'live', scenes: Object.keys(scenes).map((sceneUuid) => ({ sceneUuid, sceneName: names[sceneUuid] })) };
    if (request === 'GetSceneItemList') return { sceneItems: scenes[data.sceneUuid] };
    if (request === 'CreateScene') {
      if (Object.keys(scenes).some((k) => names[k] === data.sceneName)) throw new Error('CTD OBS refused CreateScene: 601');
      return (names.made = data.sceneName), (scenes.made = []), { sceneUuid: 'made' };
    }
    if (request === 'RemoveScene') return delete scenes[data.sceneUuid], {};
    if (request === 'GetSourceScreenshot') return { imageData: scenes[data.sourceUuid].map((i) => i.sourceName).join() };
    // obs-websocket's rule: without the name of a scene the copy goes where the original is, whatever UUID is given.
    assert.equal(request, 'DuplicateSceneItem');
    const to = 'destinationSceneName' in data ? Object.keys(scenes).find((k) => names[k] === data.destinationSceneName) : data.sceneUuid;
    scenes[to].push(scenes[data.sceneUuid].find((i) => i.sceneItemId === data.sceneItemId));
    return { sceneItemId: 9 };
  };
  assert.equal(await engine.alone('clock'), 'clock');
  assert.deepEqual(Object.keys(scenes), ['live']);
  assert.equal(scenes.live.length, 2);
});
