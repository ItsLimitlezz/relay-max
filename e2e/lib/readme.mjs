// The README's pictures (docs/images/), from a run on the real engine: E2E_README=1, see README.md. All of them are
// taken in one step while the show is live. The only thing on them that isn't real is what the camera sees: a stage
// drawn for this (assets/readme-camera.jpg), slowly passing by.

import { fileURLToPath } from 'node:url';
import { until } from './util.mjs';

export const README = process.env.E2E_README === '1';

/** The camera's picture then, for FFmpeg: what goes in, and what is done with it. */
export const CAMERA = {
  input: ['-loop', '1', '-framerate', '30', '-i', fileURLToPath(new URL('../assets/readme-camera.jpg', import.meta.url))],
  filter: ['-vf', 'crop=1280:720:160+150*sin(t/7):90+60*sin(t/11)'],
};

const CLOCK = { line1: 'Friday Night Live', line2: 'Main stage', seconds: false };

const DESKTOP = { width: 1600, height: 1000 };
const PHONE = { width: 390, height: 844 };

/** In a page: an overlay's settings, changed the way its editor changes them. */
export const setUp = async ({ id, settings }) => {
  const at = `/studio/api/v1/overlays/${id}`;
  const { csrf } = await (await fetch('/studio/api/v1/auth/session')).json();
  const was = await fetch(at);
  const overlay = await was.json();
  const res = await fetch(at, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-skp-csrf': csrf, 'if-match': was.headers.get('etag') },
    body: JSON.stringify({ settings: { ...overlay.settings, ...settings } }),
  });
  if (!res.ok) throw new Error(`the overlay's settings were not saved: ${res.status} ${(await res.text()).slice(0, 200)}`);
};

/** 4r. The clock has something to say and the diagnostic overlay is hidden; each page has a window of its own, twice as sharp. */
export async function readme({ pages, admin, engine, sources }) {
  const { overlays } = await admin.get('/api/system/video/overlays');
  const [clock, diagnostic] = ['text-clock', 'diagnostic'].map((name) => overlays.find((o) => o.name === name));
  await pages.page.evaluate(setUp, { id: clock.id, settings: CLOCK });
  const show = async (on) => {
    await pages.button(`${on ? 'Show' : 'Hide'} ${diagnostic.name}`).click();
    await until(async () => (await engine.item(sources[2])).sceneItemEnabled === on, 15_000, `the diagnostic overlay to be ${on ? 'shown' : 'hidden'}`);
  };
  await show(false);

  const take = async (name, viewport, href, ready) => {
    const page = await pages.window(viewport, 2);
    await pages.visit(href, page);
    await ready?.(page);
    await page.waitForTimeout(2000); // the pictures in it arrive
    await pages.at(`readme-${name}`, page);
    return page;
  };
  const studio = await take('studio', DESKTOP, '/', async (page) => {
    await pages.openDock(page);
    await pages.fullObs(sources, page);
  });
  await studio.context().close();
  const previews = (page) => page.getByText('Loading preview…').first().waitFor({ state: 'hidden' });
  const others = await Promise.all([
    take('status', DESKTOP, '/status', previews),
    take('templates', DESKTOP, '/studio/#/templates'),
    take('settings-video', DESKTOP, '/settings?tab=video'),
    take('phone-studio', PHONE, '/'),
    take('phone-status', PHONE, '/status', previews),
  ]);
  await Promise.all(others.map((page) => page.context().close()));
  // Last: while the guide is open it stands where the Studio is.
  const guide = await take('guide', DESKTOP, '/settings?tab=general', async (page) => {
    await pages.button('Open the set-up guide', page).click();
    await page.getByRole('radio', { name: /^Text & Clock/ }).check();
  });
  await pages.button('Skip the guide', guide).click();
  await guide.getByTestId('studio-desk').waitFor();
  await guide.context().close();

  await show(true);
  return { summary: 'pages/*-readme-*.png: look at them, then copy them to docs/images/ without the number and "readme-"' };
}
