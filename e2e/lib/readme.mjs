// The README's pictures (docs/images/), from a run on the real engine: E2E_README=1, see README.md. All of them are
// taken in one step while the show is live. The only thing on them that isn't real is what the camera sees: a stage
// drawn for this (assets/readme-camera.jpg), slowly passing by.

import fs from 'node:fs';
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

/** With the camera in it a PNG has 2 MB; as WebP it is as sharp with a fifth of that. The browser writes it, in an empty page. */
export async function asWebp(file, page) {
  await page.goto('about:blank');
  const data = await page.evaluate(async (src) => {
    const picture = Object.assign(new Image(), { src });
    await picture.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: picture.width, height: picture.height });
    canvas.getContext('2d').drawImage(picture, 0, 0);
    return canvas.toDataURL('image/webp', 0.9);
  }, `data:image/png;base64,${fs.readFileSync(file, 'base64')}`);
  if (!data.startsWith('data:image/webp;')) throw new Error('this browser writes no WebP');
  fs.writeFileSync(file.replace(/\.png$/, '.webp'), Buffer.from(data.split(',')[1], 'base64'));
  fs.rmSync(file);
}

/**
 * 4r. The clock has something to say and the diagnostic overlay is hidden. Every page has a window of its own, twice as
 * sharp, and one is open at a time: without a graphics card each open page costs CTD OBS frames, and the Status page says so.
 */
export async function readme({ pages, admin, engine, sources }) {
  const { overlays } = await admin.get('/api/system/video/overlays');
  const [clock, diagnostic] = ['text-clock', 'diagnostic'].map((name) => overlays.find((o) => o.name === name));
  await pages.page.evaluate(setUp, { id: clock.id, settings: CLOCK });
  const show = async (on) => {
    await pages.button(`${on ? 'Show' : 'Hide'} ${diagnostic.name}`).click();
    await until(async () => (await engine.item(sources[2])).sceneItemEnabled === on, 15_000, `the diagnostic overlay to be ${on ? 'shown' : 'hidden'}`);
  };
  await show(false);

  /** `ready`: what the page has to have before its pictures get a moment to arrive; `last`: what to wait for right before the picture;
   * `camera`: it is on it. */
  const take = async (name, viewport, href, { ready, last, after, camera } = {}) => {
    const page = await pages.window(viewport, 2);
    await pages.visit(href, page);
    await ready?.(page);
    await page.waitForTimeout(2000);
    await last?.(page);
    const file = await pages.at(`readme-${name}`, page);
    await after?.(page);
    if (camera) await asWebp(file, page);
    await page.context().close();
  };
  const previews = (page) => page.getByText('Loading preview…').first().waitFor({ state: 'hidden' });
  const notes = [];

  await take('studio', DESKTOP, '/', {
    camera: true,
    ready: async (page) => {
      await pages.openDock(page);
      await pages.fullObs(sources, page);
    },
  });
  await pages.visit('/settings?tab=about'); // the Studio in the first window asks CTD OBS for pictures all the time
  await take('status', DESKTOP, '/status', {
    camera: true,
    ready: previews,
    // "11 fps drawn, 25 fps sent" is about this machine: a picture without it, if CTD OBS keeps up for a moment.
    last: (page) => page.getByText('fps drawn').first().waitFor({ state: 'hidden', timeout: 45_000 }).catch(() => notes.push('CTD OBS never kept up, and the Status page says so')),
  });
  await take('templates', DESKTOP, '/studio/#/templates');
  await take('settings-video', DESKTOP, '/settings?tab=video');
  await take('phone-studio', PHONE, '/', { ready: (page) => pages.live(page) });
  await take('phone-status', PHONE, '/status', { ready: previews });
  // While the guide is open it stands where the Studio is.
  await take('guide', DESKTOP, '/settings?tab=general', {
    ready: async (page) => {
      await pages.button('Open the set-up guide', page).click();
      await page.getByRole('radio', { name: /^Text & Clock/ }).check();
    },
    after: async (page) => {
      await pages.button('Skip the guide', page).click();
      await page.getByTestId('studio-desk').waitFor();
    },
  });

  await pages.studio();
  await pages.openDock();
  await show(true);
  return { summary: ['pages/*-readme-*: look at them, then copy them to docs/images/ without the number and "readme-"', ...notes].join('; ') };
}
