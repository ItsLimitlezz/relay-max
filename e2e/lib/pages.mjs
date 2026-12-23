// Relay Max's own pages in a real browser, worked the way a person works them: by the names of the buttons. Mode 2
// only (mode 1 serves no pages). Every stop leaves a picture in <artifacts>/pages/, so a run also shows how the pages
// look with the real CTD OBS behind them.
//
// No page may throw an error or show one of the run's secrets. That is collected on the whole way and judged once, at
// the end (faults()). What a person has to judge goes into the report (notes): errors in the console, answers of 500
// and up, words Relay Max doesn't use, a page that is wider than its window.
//
// The browser is this machine's Google Chrome (GitHub's runners have it); E2E_BROWSER names another Chromium.

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { redact, until } from './util.mjs';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** Windows the tour uses at once. */
const TOURISTS = 3;

/** Words nobody should meet in Relay Max. The whole rule is relay-pro's: relay/scripts/max-words-scan.ts. */
const WORDS = /\bctd-(?:relay|overlay|obs)\b|\brelay-pro\b|\bCTD (?:Relay|Overlay|OBS)\b|\bRelay Pro\b|\bAitum\b|\bobs-websocket\b|(?<!Scene )\bSwitcher\b|\b[Pp]lug-?ins?\b|(?<!\b(?:Kick|Cloudflare|Meta's) |\.com\/)\b[Dd]ashboard\b/;

/**
 * In the page: its text, what is in its fields (not in a password's), and what a pointer or a screen reader is told.
 * `seen`: only of what is on the screen now, without a log's lines: those are the programs' own words, paths and ids.
 */
const read = (seen) => {
  const all = (selector) => [...document.querySelectorAll(selector)].filter((e) => !seen || e.checkVisibility());
  const logs = seen ? all('.log-view').map((e) => e.innerText) : [];
  return [
    document.title,
    logs.reduce((text, log) => text.replace(log, ''), document.body?.innerText ?? ''),
    ...all('input:not([type="password"]), textarea').map((e) => e.value),
    ...all('[title], [aria-label], [placeholder]').flatMap((e) => ['title', 'aria-label', 'placeholder'].map((a) => e.getAttribute(a) ?? '')),
  ].join('\n');
};

/**
 * In the page: what is in a picture. `drawn`: how much of it, 0 (all transparent) to 1. `flat`: how much of it has the
 * one colour that most of it has, and which (`#rgb`).
 */
const lookAt = async (src) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
  const g = canvas.getContext('2d');
  g.drawImage(img, 0, 0);
  const { data } = g.getImageData(0, 0, canvas.width, canvas.height);
  const all = data.length / 4;
  const colours = new Map();
  let drawn = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] <= 16) continue;
    drawn++;
    const colour = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    colours.set(colour, (colours.get(colour) ?? 0) + 1);
  }
  const [colour, most] = [...colours].reduce((a, b) => (b[1] > a[1] ? b : a), [0, 0]);
  return { drawn: drawn / all, flat: most / all, colour: `#${colour.toString(16).padStart(3, '0')}` };
};

/** "/studio/#/overlays" → "overlays", "/settings?tab=video" → "settings-video": what its picture is called. */
const nameOf = (href) =>
  href
    .replace('/studio/#/settings', 'settings-overlays')
    .replace(/^\/studio\/#\//, '')
    .replace('?tab=', '-')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '');

export class Pages {
  errors = []; // what a page threw
  shown = []; // where a secret was readable
  notes = { console: [], answers: [], words: [], wide: [] };
  stops = [];

  /** A browser with an admin signed in (`cookie`: Relay's session). `secrets` is live: one learnt later counts too. */
  static async open({ base, cookie, dir, secrets }) {
    fs.mkdirSync(dir, { recursive: true });
    const browser = await chromium.launch(process.env.E2E_BROWSER ? { executablePath: process.env.E2E_BROWSER } : { channel: 'chrome' });
    const pages = Object.assign(new Pages(), { browser, base, cookie, dir, secrets });
    pages.page = await pages.window(DESKTOP);
    pages.blank = await (await browser.newContext()).newPage(); // to look at pictures in: no page's rules apply there
    return pages;
  }

  async window(viewport, deviceScaleFactor = 1) {
    const context = await this.browser.newContext({ viewport, deviceScaleFactor, colorScheme: 'dark', hasTouch: viewport.width < 600 });
    context.setDefaultTimeout(20_000);
    await context.addCookies([{ name: 'ctd_session', value: this.cookie, url: this.base }]);
    const page = await context.newPage();
    const where = () => {
      const u = new URL(page.url());
      return u.pathname + u.hash;
    };
    page.on('pageerror', (err) => this.note(this.errors, `${where()}: ${err.message}`));
    page.on('console', (m) => m.type() === 'error' && this.note(this.notes.console, `${where()}: ${m.text()}`));
    page.on('response', (r) => r.status() >= 500 && this.note(this.notes.answers, `${where()}: ${r.status()} ${new URL(r.url()).pathname}`));
    return page;
  }

  /** Once each, short, and without a secret. */
  note(list, text) {
    const line = redact(text, this.secrets).replace(/\s+/g, ' ').trim().slice(0, 300);
    if (list.length < 80 && !list.includes(line)) list.push(line);
  }

  /** Where the next picture goes: they are numbered in the order they were taken. */
  file(name, type = 'png') {
    this.stops.push(name);
    return path.join(this.dir, `${String(this.stops.length).padStart(2, '0')}-${name}.${type}`);
  }

  /** A picture from somewhere else (a data: address), kept with the others. */
  keep(name, dataUrl) {
    fs.writeFileSync(this.file(name, dataUrl.startsWith('data:image/jpeg') ? 'jpg' : 'png'), Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
  }

  /** One stop: its picture, and what no page may show. */
  async at(name, page = this.page) {
    const file = this.file(name);
    await page.screenshot({ path: file });
    const told = async (seen) => (await Promise.all(page.frames().map((f) => f.evaluate(read, seen).catch(() => '')))).join('\n');
    const text = await told(false);
    if (this.secrets.some((s) => typeof s === 'string' && s.length >= 8 && text.includes(s))) this.shown.push(name);
    for (const line of (await told(true)).split('\n')) if (WORDS.test(line)) this.note(this.notes.words, `${name}: ${line}`);
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) this.note(this.notes.wide, name);
    return file;
  }

  /** A step went wrong here: what the page looked like, and what it said. */
  async failed(step) {
    try {
      await this.page.screenshot({ path: path.join(this.dir, `failed-${step}.png`) });
      const texts = await Promise.all(this.page.frames().map(async (f) => `== ${new URL(f.url()).pathname}\n${await f.evaluate(read)}`));
      fs.writeFileSync(path.join(this.dir, `failed-${step}.txt`), redact(texts.join('\n\n'), this.secrets));
    } catch {
      // the browser is gone: the step's own error says enough
    }
  }

  /** What is in a picture (a data: address): { drawn, flat, colour }. */
  look(dataUrl) {
    return this.blank.evaluate(lookAt, dataUrl);
  }

  button(name, within = this.page) {
    return within.getByRole('button', { name, exact: typeof name === 'string' });
  }

  // ---- the set-up guide ----------------------------------------------------------------------------------------------

  /** Through the guide as it opens by itself on a new server, to the Studio. `address`: what the camera connected with. */
  async guide({ look, camera, address }) {
    const { page } = this;
    const step = (name) => page.getByRole('heading', { name, exact: true }).waitFor();
    await page.goto(`${this.base}/`);
    await step('Set up your show');
    await page.getByRole('radio', { name: new RegExp(`^${look}`) }).check();
    await page.waitForFunction(() => [...document.querySelectorAll('.start-template-picture img')].some((i) => i.naturalWidth > 0));
    await this.at('guide-look');
    await this.button('Next').click();
    await step('Add a camera');
    await this.button(`Use ${camera}`).click();
    await page.getByText('Camera connected').waitFor();
    await page.getByLabel('Stream ID', { exact: true }).waitFor();
    await this.at('guide-camera');
    // What a person copies into the camera's app is the address that works. RTMP is a port this product opens to nobody.
    const line = page.locator('.field', { has: page.getByText('Address in one line', { exact: true }) });
    await this.button('Show', line).click();
    const given = await line.getByRole('textbox').inputValue();
    await this.button('Hide', line).click();
    if (given !== address) throw new Error('the guide gives another address than the one the camera connected with');
    if (/rtmp/i.test(await page.getByRole('main').innerText())) throw new Error('the guide speaks of RTMP, which nothing outside the server can reach');
    await this.button('Next').click();
    await step('Where does the show go?');
    await this.at('guide-destination');
    await this.button('Skip this step').click();
    await step("That's everything");
    await this.at('guide-ready');
    await this.button('Open the Studio').click();
    await page.getByTestId('studio-desk').waitFor();
  }

  // ---- the Studio ------------------------------------------------------------------------------------------------------

  async studio() {
    await this.page.goto(`${this.base}/`);
    await this.page.getByTestId('studio-desk').waitFor();
  }

  /** The full OBS inside the Studio: its page is there, lists these sources, and its Program moves (it is connected). */
  async fullObs(sources, page = this.page) {
    await page.locator('[data-testid="desk-switcher"][data-holds="switcher"]').waitFor({ timeout: 60_000 });
    const obs = page.frameLocator('.desk-switcher-frame');
    for (const name of sources) await obs.locator(`#sources li[data-source=${JSON.stringify(name)}]`).waitFor({ timeout: 60_000 });
    const picture = () => obs.locator('#program-img').getAttribute('src');
    const first = await until(picture, 30_000, "a picture in OBS's Program");
    await until(async () => (await picture()) !== first, 30_000, "a second picture in OBS's Program");
  }

  /** The simple view's Program is the stream itself, played back: it plays. */
  async live(page = this.page) {
    const video = page.locator('.live-frame video');
    const at = () => video.evaluate((v) => v.currentTime);
    const first = await until(at, 60_000, 'the live picture to start');
    await until(async () => (await at()) > first, 30_000, 'the live picture to move');
    await page.locator('.live-frame .live-overlay').waitFor({ state: 'hidden' });
  }

  async view(name) {
    await this.button(name).click();
    await this.page.locator(`[data-testid="studio-desk"][data-view="${name === 'Simple view' ? 'simple' : 'full'}"]`).waitFor();
  }

  async openDock(page = this.page) {
    const toggle = page.locator('.desk-dock-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await page.getByTestId('desk-side').waitFor();
  }

  /** "Overlay from a template", from the dock: made and shown. */
  async newOverlay(template) {
    await this.button('Overlay from a template').click();
    const dialog = this.page.getByRole('dialog');
    await dialog.getByRole('radio', { name: new RegExp(`^${template}`) }).check();
    await this.at('studio-new-overlay');
    await this.button(/^Make it/, dialog).click();
    await dialog.waitFor({ state: 'hidden' });
  }

  // ---- every other page ------------------------------------------------------------------------------------------------

  async visit(href, page = this.page) {
    await page.goto(this.base + href);
    await page.waitForFunction(() => (document.querySelector('main') ?? document.body).innerText.trim().length > 20);
    await page.waitForTimeout(1000); // what it asks for arrives
  }

  /** Settings › Video: CTD OBS's vertical canvas on, or off, which is asked first while its picture is sent. */
  async verticalCanvas(on) {
    await this.visit('/settings?tab=video');
    await this.page.getByRole('switch', { name: 'Vertical canvas', checked: !on }).click();
    if (!on) await this.button('Turn off').click();
    await this.page.getByRole('switch', { name: 'Vertical canvas', checked: on }).waitFor();
  }

  /** Every page of the menu, of the Library and of Settings, as Relay itself lists them (GET /api/pro/shell), and some of them on a phone. */
  async tour(shell) {
    const all = [...shell.nav, ...shell.files, ...shell.settings].flatMap((item) => [item.href, ...(item.covers ?? [])]);
    const desktop = [...new Set(all)].filter((href) => href !== '/' && href !== '/obs'); // the Studio, and OBS in it
    const go = async (viewport, hrefs, prefix = '') => {
      const page = await this.window(viewport);
      for (let href = hrefs.shift(); href; href = hrefs.shift()) {
        await this.visit(href, page);
        await this.at(prefix + (nameOf(href) || 'studio'), page);
      }
      await page.context().close();
    };
    await Promise.all([...Array.from({ length: TOURISTS }, () => go(DESKTOP, desktop)), go(PHONE, ['/', '/status', '/library', '/settings'], 'phone-')]);
  }

  /** What must not have happened on the whole way. */
  faults() {
    return [
      ...(this.errors.length ? [`a page threw an error: ${this.errors.slice(0, 5).join(' | ')}`] : []),
      ...(this.shown.length ? [`a page shows a secret of this run in the clear: ${this.shown.join(', ')}`] : []),
    ];
  }

  report() {
    return { stops: this.stops, errors: this.errors, secretsShown: this.shown, notes: this.notes };
  }

  close() {
    return this.browser.close();
  }
}
