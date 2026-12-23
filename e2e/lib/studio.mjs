// The steps that need the built image: the set-up guide, an overlay in the picture, the pages. A person's side of them
// is in the browser (pages.mjs); whether it is so is asked of CTD OBS itself (Engine), not of the page.
//
// `show` is what they share: { pages, engine, admin (RelayClient), base, camera (its name), slot, sources (the names of
// the camera and the overlays in CTD OBS: set by the guide, added to by overlays()) }.

import { obsSession } from './obsws.mjs';
import { until } from './util.mjs';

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

  /** A source's own picture, with what is transparent in it. */
  async picture(sourceName) {
    return (await this.ask('GetSourceScreenshot', { sourceName, imageFormat: 'png', imageWidth: 640 })).imageData;
  }

  /** What the viewers get: the scene on Program, as large as it is. */
  async programPicture() {
    return (await this.ask('GetSourceScreenshot', { sourceUuid: (await this.program()).ref.sceneUuid, imageFormat: 'png' })).imageData;
  }
}

const named = (items) => items.map((i) => `${i.sourceName} (${i.inputKind})`).join(', ') || 'nothing';

/** An overlay draws: CTD OBS says so, and there is something in its picture. Resolves with how much of it is drawn. */
async function draws({ pages, engine }, sourceName, ms = 60_000) {
  let said = null;
  await until(async () => {
    said = await engine.ctd('GetOverlayState', { sourceName });
    return said.state === 'drawing';
  }, ms, `"${sourceName}" to draw`).catch((err) => {
    throw new Error(`${err.message}; CTD OBS says of it: ${JSON.stringify(said && { ok: said.ok, state: said.state, text: said.text })}`);
  });
  return until(async () => pages.drawn(await engine.picture(sourceName)), 20_000, `something to see in "${sourceName}" (CTD OBS says it draws, but its picture is empty)`);
}

const percent = (share) => `${(share * 100).toFixed(1)} %`;

/** 3g. A new server opens with the guide; at its end the camera and one overlay are in the first scene. */
export async function guide(show) {
  const { pages, engine, admin, base, camera, slot } = show;
  const first = await admin.get('/api/system/first-start');
  if (first.show !== true) throw new Error(`a new server doesn't show its guide: ${JSON.stringify(first)}`);
  await until(async () => (await (await fetch(`${base}/healthz`)).json()).studio === 'running', 60_000, 'the overlays to run');
  await pages.guide({ look: 'Text & Clock', camera });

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
  return { summary: `"${(await engine.program()).name}" has ${named(items)}` };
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

  await pages.newOverlay('Diagnostic');
  const second = await until(async () => (await engine.items()).find((i) => i.inputKind === OVERLAY_KIND && i.sourceName !== source), 15_000, 'the second overlay in the scene');
  const secondShare = await drawn(second.sourceName);
  show.sources.push(second.sourceName);
  await pages.fullObs(show.sources);
  await pages.at('studio-dock');
  pages.keep('program', await engine.programPicture());

  await pages.view('Simple view');
  await pages.page.getByRole('region', { name: 'Program', exact: true }).waitFor();
  await pages.page.waitForTimeout(2000); // its pictures arrive
  await pages.at('studio-simple');
  await pages.view('Full OBS');
  if (wrong.length) throw new Error(wrong.join('; '));
  return { summary: `"${source}" draws ${share} of its picture, was hidden and shown from the Studio; "${second.sourceName}", made there, draws ${secondShare}` };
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

/** 7c. CTD OBS was killed and started again: its overlays draw, and the Studio that was open is back by itself. */
export async function afterCrash(show) {
  const [, ...made] = show.sources;
  const drawing = await Promise.allSettled(made.map((source) => draws(show, source, 90_000)));
  await show.pages.fullObs(show.sources);
  await show.pages.at('studio-after-crash');
  const wrong = drawing.filter((d) => d.status === 'rejected').map((d) => d.reason.message);
  if (wrong.length) throw new Error(wrong.join('; '));
  return { summary: `${made.map((s) => `"${s}"`).join(' and ')} draw again; the open Studio lists ${show.sources.length} sources and its Program moves` };
}

/** 8. On the whole way no page threw an error or showed a secret. */
export async function noFaults({ pages }) {
  const faults = pages.faults();
  if (faults.length) throw new Error(faults.join('; '));
  return { summary: `${pages.stops.length} stops` };
}
