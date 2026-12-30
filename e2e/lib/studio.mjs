// The steps that need the built image: the set-up guide, an overlay in the picture, the pages. A person's side of them
// is in the browser (pages.mjs); whether it is so is asked of CTD OBS itself (Engine), not of the page.
//
// `show` is what they share: { pages, engine, admin (RelayClient), base, profile, camera (its name), slot, address (what
// it connected with), sendH265 (starts another camera), sources (the names of the camera and the overlays in CTD OBS: set
// by the guide, added to by overlays()) }.

import { obsSession } from './obsws.mjs';
import { sleep, until } from './util.mjs';

const OVERLAY_KIND = 'ctd_overlay_source';
const CAMERA_KIND = 'ctd_relay_feed_source';

/** CTD OBS itself, over its own obs-websocket on this machine. */
export class Engine {
  /** `password`: a function, because Relay writes a new one when it likes. */
  constructor({ port, password }) {
    this.url = `ws://127.0.0.1:${port}`;
    this.password = password;
  }

  async ask(requestType, requestData) {
    const r = await obsSession(this.url, { password: this.password(), requests: [{ requestType, requestData }] });
    const { requestStatus, responseData } = r.responses[0];
    if (!requestStatus?.result) throw new Error(`CTD OBS refused ${requestType}: ${requestStatus?.code} ${requestStatus?.comment ?? ''}`.trim());
    return responseData ?? {};
  }

  /** A request of CTD OBS's own (vendor "ctd"). */
  async ctd(requestType, requestData = {}) {
    return (await this.ask('CallVendorRequest', { vendorName: 'ctd', requestType, requestData })).responseData ?? {};
  }

  /** The scene on Program: its name, and how requests name it (another canvas may have a scene of the same name). */
  async program() {
    const { currentProgramSceneName: name, currentProgramSceneUuid: sceneUuid } = await this.ask('GetSceneList');
    return { name, ref: { sceneUuid } };
  }

  /** What is in the scene on Program. */
  async items() {
    return (await this.ask('GetSceneItemList', (await this.program()).ref)).sceneItems ?? [];
  }

  async item(sourceName) {
    return (await this.items()).find((i) => i.sourceName === sourceName) ?? null;
  }

  /** A source of the scene on Program, hidden or shown: the request the Studio sends. */
  async setShown(sourceName, sceneItemEnabled) {
    const { ref } = await this.program();
    await this.ask('SetSceneItemEnabled', { ...ref, sceneItemId: (await this.item(sourceName)).sceneItemId, sceneItemEnabled });
  }

  /** A source's own picture, with what is transparent in it. */
  async picture(sourceName) {
    return (await this.ask('GetSourceScreenshot', { sourceName, imageFormat: 'png', imageWidth: 640 })).imageData;
  }

  /** What the viewers get: the scene on Program, as large as it is. */
  async programPicture() {
    return (await this.ask('GetSourceScreenshot', { sourceUuid: (await this.program()).ref.sceneUuid, imageFormat: 'png' })).imageData;
  }

  /** One source of the scene on Program, where and as large as it is there, with nothing else: in a scene made for it, which nobody sees. */
  async alone(sourceName) {
    const { ref } = await this.program();
    const { sceneItemId } = await this.item(sourceName);
    const sceneName = `e2e: only ${sourceName}`;
    // The one of an earlier look can be back: CTD OBS may load it again after a crash, although it was removed.
    const left = (await this.ask('GetSceneList')).scenes?.find((s) => s.sceneName === sceneName);
    if (left) await this.ask('RemoveScene', { sceneUuid: left.sceneUuid });
    const { sceneUuid } = await this.ask('CreateScene', { sceneName });
    try {
      // By its name: with the UUID alone obs-websocket puts the copy into the scene it came from.
      await this.ask('DuplicateSceneItem', { ...ref, sceneItemId, destinationSceneName: sceneName });
      return (await this.ask('GetSourceScreenshot', { sourceUuid: sceneUuid, imageFormat: 'png', imageWidth: 640 })).imageData;
    } finally {
      await this.ask('RemoveScene', { sceneUuid });
    }
  }

  /**
   * What the viewers get from now on, as fast as CTD OBS draws, small, for two minutes at most. It goes on when CTD OBS
   * was killed and is back: `picture` is null once in between. Call what it returns to stop: it resolves with [{ at, picture }].
   */
  film() {
    const taken = [];
    const end = Date.now() + 120_000;
    let going = true;
    const done = (async () => {
      let one = null;
      while (going && Date.now() < end) {
        try {
          one ??= { requestType: 'GetSourceScreenshot', requestData: { sourceUuid: (await this.program()).ref.sceneUuid, imageFormat: 'png', imageWidth: 160 } };
          const { responses } = await obsSession(this.url, { password: this.password(), requests: Array(10).fill(one) });
          for (const r of responses) if (r.responseData?.imageData) taken.push({ at: r.at, picture: r.responseData.imageData });
        } catch {
          if (taken.at(-1)?.picture) taken.push({ at: Date.now(), picture: null });
          await sleep(50);
        }
      }
    })();
    return async () => {
      going = false;
      await done;
      return taken;
    };
  }
}

const named = (items) => items.map((i) => `${i.sourceName} (${i.inputKind})`).join(', ') || 'nothing';

/**
 * An overlay draws: CTD OBS says so, there is something in its picture, and the rest of it is free for the camera. And
 * the viewers get it: as it is placed on Program, as much of the picture is drawn. Less, and it is cut off or outside.
 * Resolves with how much that is. `ms`: how long to wait for each of the three.
 */
export async function draws({ pages, engine }, sourceName, { says = 60_000, own: ownMs = 20_000, seen: seenMs = 10_000 } = {}) {
  let said = null;
  await until(async () => {
    said = await engine.ctd('GetOverlayState', { sourceName });
    return said.state === 'drawing';
  }, says, `"${sourceName}" to draw`).catch((err) => {
    throw new Error(`${err.message}; CTD OBS says of it: ${JSON.stringify(said && { ok: said.ok, state: said.state, text: said.text })}`);
  });
  // Null at the end: the last look failed, and `until` says why.
  let own = null;
  const good = async () => {
    own = null;
    own = await pages.look(await engine.picture(sourceName));
    return own.drawn > 0 && own.drawn < 0.9;
  };
  await until(good, ownMs, `a picture of "${sourceName}"`).catch((err) => {
    throw own ? new Error(`CTD OBS says "${sourceName}" draws, but its picture ${own.drawn ? `covers everything (mostly ${own.colour})` : 'is empty'}`) : err;
  });
  let seen = null;
  const same = async () => {
    seen = null;
    seen = (await pages.look(await engine.alone(sourceName))).drawn;
    return Math.abs(seen - own.drawn) < own.drawn * 0.35;
  };
  await until(same, seenMs, `a picture of "${sourceName}" on Program`, 1000).catch((err) => {
    throw seen === null ? err : new Error(`"${sourceName}" fills ${percent(own.drawn)} of its own picture and ${percent(seen)} of Program: ${seen < own.drawn ? 'it is cut off, or outside the picture' : 'it is larger than the picture'}`);
  });
  return seen;
}

const percent = (share) => `${(share * 100).toFixed(1)} %`;

/**
 * An overlay going on air never covers the camera: in a film of it no picture has one colour from edge to edge (CTD OBS
 * once drew a page's first picture, which is white: ctd-obs #157).
 */
export async function covered(pages, film) {
  if (!film.at(-1)?.picture) throw new Error('no picture of Program was taken while the overlay went on air');
  const flat = [];
  let camera = false;
  for (const { at, picture } of film) {
    if (!picture) {
      camera = false; // CTD OBS was away: the camera has to come again
      continue;
    }
    const { drawn, flat: one, colour } = await pages.look(picture);
    // The test's camera has 16 % of one colour at most. Its CONNECTING card is some 90 % black, a little more or less
    // with an overlay on it: that is not the camera yet.
    if (drawn > 0.9 && one <= 0.5) camera = true;
    else if (drawn > 0.9 && one > 0.9 && (camera || /^#[ef]{3}$/.test(colour))) flat.push({ at, colour, picture }); // black before the camera came is nothing
  }
  const pictures = film.filter((f) => f.picture).length;
  if (!flat.length) return `the camera was never covered (${pictures} pictures)`;
  pages.keep('covered', flat[0].picture);
  throw new Error(`the camera was COVERED in ${flat.length} of ${pictures} pictures (${flat[0].colour}, ${flat.at(-1).at - flat[0].at} ms from the first to the last)`);
}

/** 3g. A new server opens with the guide; at its end the camera and one overlay are in the first scene. The address it gives is the one the camera connected with. */
export async function guide(show) {
  const { pages, engine, admin, base, camera, slot, address } = show;
  const first = await admin.get('/api/system/first-start');
  if (first.show !== true) throw new Error(`a new server doesn't show its guide: ${JSON.stringify(first)}`);
  await until(async () => (await (await fetch(`${base}/healthz`)).json()).studio === 'running', 60_000, 'the overlays to run');
  const stop = engine.film();
  await pages.guide({ look: 'Text & Clock', camera, address });

  const items = await engine.items();
  const cameras = [];
  for (const i of items.filter((x) => x.inputKind === CAMERA_KIND)) {
    const { inputSettings } = await engine.ask('GetInputSettings', { inputName: i.sourceName });
    if (inputSettings.feed === `guest/${slot}`) cameras.push(i);
  }
  const overlays = items.filter((i) => i.inputKind === OVERLAY_KIND);
  if (cameras.length !== 1 || overlays.length !== 1) throw new Error(`the first scene should have the camera and one overlay, each once; it has ${named(items)}`);
  if ((await admin.get('/api/system/first-start')).show !== false) throw new Error('the guide was finished, and would open again');
  show.sources = [cameras[0].sourceName, overlays[0].sourceName];
  await draws(show, overlays[0].sourceName).catch(() => {}); // said in the next step; the film has its first picture
  return { summary: `"${(await engine.program()).name}" has ${named(items)}; ${await covered(pages, await stop())}` };
}

/** 3o. The overlay is drawn by CTD OBS's own Overlay source; the Studio hides it, shows it, and makes another one. */
export async function overlays(show) {
  const { pages, engine, admin } = show;
  const list = async () => (await admin.get('/api/system/video/overlays')).overlays;
  const [mine] = await list();
  const source = show.sources[1];
  // The source has the overlay's id. Its page's address, which holds a key, is in none of its settings.
  const { inputSettings } = await engine.ask('GetInputSettings', { inputName: source });
  if (inputSettings.overlay_id !== mine?.id) throw new Error(`"${source}" is not set to the overlay Relay made: its settings are ${Object.keys(inputSettings).join(', ')}`);
  if (/:\/\/|key/i.test(JSON.stringify(inputSettings))) throw new Error(`"${source}" keeps an address or a key in its settings: ${Object.keys(inputSettings).join(', ')}`);
  // Nothing to see is said at the end: the rest of the step is worth knowing all the same.
  const wrong = [];
  const drawn = async (name) => percent(await draws(show, name).catch((err) => wrong.push(err.message) && 0));
  const share = await drawn(source);

  await pages.fullObs(show.sources);
  await pages.at('studio');
  await pages.openDock();
  const shown = async (want) => until(async () => (await engine.item(source))?.sceneItemEnabled === want, 15_000, `the overlay to be ${want ? 'visible' : 'hidden'} in CTD OBS`);
  await pages.button(`Hide ${mine.name}`).click();
  await shown(false);
  await pages.button(`Show ${mine.name}`).click();
  await shown(true);

  const stop = engine.film();
  await pages.newOverlay('Diagnostic');
  const second = await until(async () => (await engine.items()).find((i) => i.inputKind === OVERLAY_KIND && i.sourceName !== source), 15_000, 'the second overlay in the scene');
  const secondShare = await drawn(second.sourceName);
  const film = await covered(pages, await stop()).catch((err) => wrong.push(err.message) && 'covered');
  show.sources.push(second.sourceName);
  await pages.fullObs(show.sources);
  await pages.at('studio-dock');
  pages.keep('program', await engine.programPicture());

  await pages.view('Simple view');
  await pages.page.getByRole('region', { name: 'Program', exact: true }).waitFor();
  await pages.live().catch((err) => wrong.push(`the simple view: ${err.message}`));
  await pages.at('studio-simple');
  await pages.view('Full OBS');
  if (wrong.length) throw new Error(wrong.join('; '));
  return { summary: `"${source}" fills ${share} of Program, was hidden and shown from the Studio; "${second.sourceName}", made there, fills ${secondShare}; ${film}` };
}

/**
 * 3h. A camera that sends H.265, as a phone's app may until somebody changes it. Relay says that OBS shows it and only a
 * browser can't play it, so CTD OBS has to. The camera is on Program, or it wouldn't play, but outside the picture.
 */
export async function h265({ pages, engine, admin, profile, sendH265 }, { online = 30_000, moving = 40_000, every = 500 } = {}) {
  const feeds = `/api/profiles/${profile}/guest-feeds`;
  const sourceName = 'e2e: H.265 camera';
  const { guestFeed, ingest } = await admin.post(feeds, { name: 'H.265 camera' });
  const camera = sendH265(ingest);
  try {
    const feed = await until(async () => {
      const it = (await admin.get(feeds)).guestFeeds.find((f) => f.slot === guestFeed.slot);
      return it?.online && it.video ? it : null;
    }, online, 'a camera that sends H.265 to arrive');
    const says = feed.problem?.message ?? 'nothing';
    if (feed.video.codec !== 'hevc' || !says.includes('shows in OBS')) throw new Error(`of a camera that sends H.265 (${feed.video.codec}) Relay says: ${says}`);

    const { ref } = await engine.program();
    const t = Date.now();
    const { sceneItemId } = await engine.ask('CreateInput', { ...ref, inputName: sourceName, inputKind: CAMERA_KIND, inputSettings: { profile, feed: `guest/${guestFeed.slot}` }, sceneItemEnabled: false });
    await engine.ask('SetInputMute', { inputName: sourceName, inputMuted: true });
    await engine.ask('SetSceneItemTransform', { ...ref, sceneItemId, sceneItemTransform: { positionX: 20_000, positionY: 20_000 } });
    await engine.ask('SetSceneItemEnabled', { ...ref, sceneItemId, sceneItemEnabled: true });
    // The card CTD OBS shows in place of a camera is a still picture. A camera's is another one each time.
    let last = null;
    let changes = 0;
    await until(async () => {
      const now = await engine.picture(sourceName);
      changes = last !== null && now !== last ? changes + 1 : 0;
      last = now;
      return changes >= 4;
    }, moving, 'the picture of a camera that sends H.265 to move in CTD OBS', every).catch((err) => {
      if (last) pages.keep('h265', last);
      throw err;
    });
    return { summary: `its picture moves in CTD OBS ${((Date.now() - t) / 1000).toFixed(1)} s after it was added; Relay says: ${says}` };
  } finally {
    await engine.ask('RemoveInput', { inputName: sourceName }).catch(() => {});
    camera.kill('SIGTERM');
    await admin.raw('DELETE', `${feeds}/${guestFeed.slot}`).catch(() => {});
  }
}

/**
 * 3v. A server without a graphics card starts with CTD OBS's vertical canvas off, and Relay makes the vertical picture.
 * Turned on in Settings, CTD OBS sends its own, and the camera is in it (it was black for good: ctd-obs #159). Turned
 * off again, Relay makes it as before. `every`: Relay's small picture of an input can be 2.5 s old.
 */
export async function vertical({ pages, admin }, { every = 3000, seen: seenMs = 15_000 } = {}) {
  /** Pressed, and the input has the picture of whoever makes it from then on. Resolves with how long that took. */
  const turn = async (on) => {
    const at = Date.now();
    await pages.verticalCanvas(on);
    await until(async () => {
      const input = (await admin.get('/api/session?profile=default')).feeds.find((f) => f.feed === 'vertical');
      const byRelay = (await admin.get('/api/system/obs')).verticalFromLandscape?.state === 'running';
      return input?.online && input.video && Date.parse(input.since) >= at && byRelay === !on;
    }, 45_000, `the vertical picture ${on ? 'CTD OBS' : 'Relay'} makes`);
    return `${((Date.now() - at) / 1000).toFixed(1)} s`;
  };
  const on = await turn(true);
  const wrong = [];
  let picture = null;
  let seen = null;
  await sleep(every);
  await until(async () => {
    const res = await admin.raw('GET', '/api/profiles/default/feeds/vertical/preview.jpg');
    if (!res.ok) throw new Error(`Relay has no picture of it: ${res.status}`);
    picture = `data:image/jpeg;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
    seen = await pages.look(picture);
    return seen.flat <= 0.9;
  }, seenMs, "a look at CTD OBS's own vertical picture", every).catch((err) => wrong.push(seen ? `the camera is not in CTD OBS's own vertical picture: it is ${seen.colour} from edge to edge` : err.message));
  if (picture) pages.keep('vertical', picture);
  const off = await turn(false).catch((err) => wrong.push(err.message));
  if (wrong.length) throw new Error(wrong.join('; '));
  return { summary: `the camera is in CTD OBS's own vertical picture, which came ${on} after the switch; turned off, Relay's was back after ${off}` };
}

/** 3p. Every page of the menu, the Library and Settings opens; then the Studio stays open for the rest of the run. */
export async function tour({ pages, admin, sources }) {
  await pages.tour(await admin.get('/api/pro/shell'));
  await pages.studio();
  if (sources) await pages.fullObs(sources);
  const { words, wide, console: said, answers } = pages.notes;
  return { summary: `${pages.stops.length} pictures so far; to look at: ${words.length} lines with words Relay Max doesn't use, ${wide.length} pages wider than the window, ${said.length} console errors, ${answers.length} answers of 500 and up` };
}

/** 4p. The Studio that is open says the show is live. */
export async function live({ pages }) {
  await pages.button('End stream').waitFor();
  await pages.at('studio-live');
}

const TURNED_DOWN = -6;

/**
 * 7, before the kill: what somebody changes last in the Studio. No scene and no source comes or goes with it, which
 * would make CTD OBS save everything: these it has to write down by themselves.
 */
export async function lastChanges({ engine, sources }) {
  await engine.setShown(sources.at(-1), false);
  await engine.ask('SetInputVolume', { inputName: sources[0], inputVolumeDb: TURNED_DOWN });
}

/** What of it a crash undid, in words. The run goes on with the overlay shown and the camera as loud as before. */
async function forgotten({ engine, sources }) {
  const [camera, overlay] = [sources[0], sources.at(-1)];
  const wrong = [];
  if ((await engine.item(overlay)).sceneItemEnabled) wrong.push(`"${overlay}" was hidden before the crash and is visible after it`);
  const { inputVolumeDb } = await engine.ask('GetInputVolume', { inputName: camera });
  if (Math.abs(inputVolumeDb - TURNED_DOWN) > 0.5) wrong.push(`"${camera}" was turned down to ${TURNED_DOWN} dB before the crash and is at ${inputVolumeDb.toFixed(1)} dB after it`);
  await engine.setShown(overlay, true);
  await engine.ask('SetInputVolume', { inputName: camera, inputVolumeDb: 0 });
  return wrong;
}

/**
 * 7c. CTD OBS was killed and started again: what was changed last is still so, its overlays draw, never over the camera
 * (`show.film`: since the kill), and the Studio that was open is back by itself.
 */
export async function afterCrash(show) {
  const [, ...made] = show.sources;
  const wrong = await forgotten(show).catch((err) => [err.message]);
  const drawing = await Promise.allSettled(made.map((source) => draws(show, source, { says: 90_000 })));
  wrong.push(...drawing.filter((d) => d.status === 'rejected').map((d) => d.reason.message));
  const film = show.film ? await covered(show.pages, await show.film()).catch((err) => wrong.push(err.message)) : 'nobody watched the camera';
  await show.pages.fullObs(show.sources);
  await show.pages.at('studio-after-crash');
  if (wrong.length) throw new Error(wrong.join('; '));
  return { summary: `an overlay hidden and the camera turned down just before are still so; ${made.map((s) => `"${s}"`).join(' and ')} draw again; the open Studio lists ${show.sources.length} sources and its Program moves; ${film}` };
}

/** 8. On the whole way no page threw an error or showed a secret. */
export async function noFaults({ pages }) {
  const faults = pages.faults();
  if (faults.length) throw new Error(faults.join('; '));
  return { summary: `${pages.stops.length} stops` };
}
