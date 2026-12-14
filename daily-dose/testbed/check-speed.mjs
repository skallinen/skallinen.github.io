// Headless check of the playback speed on the podcast player, against a
// freshly started test bed (scripts/testbed.sh start): Mikko plays Day 1, the
// player opens at 1x with the choices 0.75x to 3x, 2.5x plays at 2.5 with the
// pitch kept, a chapter jump and another day's episode (a new src) keep 2.5,
// and the choice survives a reload. No sideways scrolling.
// Exit 1 on the first failure. CHECK_SHOTS=dir keeps screenshots;
// CHECK_WIDTH (default 390) sets the width.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const URL = process.env.TOUR_URL || 'http://127.0.0.1:5178/';
const WIDTH = Number(process.env.CHECK_WIDTH || 390);
const SHOTS = process.env.CHECK_SHOTS ? resolve(process.env.CHECK_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const errors = [];
let step = 0;
const ok = message => console.log(`  ok    ${message}`);
const shot = async (page, name) => { if (SHOTS) await page.waitForTimeout(600), await page.evaluate(() => document.querySelector('#toast')?.style.setProperty('display', 'none')), await page.screenshot({ path: join(SHOTS, `${String(++step).padStart(2, '0')}-${name}.png`) }); };
function expect(condition, message) { if (!condition) throw new Error(message); ok(message); }

try {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on('console', m => { if (m.type() === 'error' && !m.location()?.url?.includes('/podcast/')) errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL);
  const popup = context.waitForEvent('page');
  await page.getByRole('button', { name: /Sign in with Google/ }).click();
  const chooser = await popup;
  await chooser.waitForLoadState('domcontentloaded');
  await chooser.getByText('Mikko Saarinen', { exact: true }).click();
  await page.getByText(/^OF 50$/).waitFor({ timeout: 45000 });
  ok(`Mikko signed in at ${WIDTH} px`);

  const day = n => page.locator('section.day-group').filter({ has: page.getByRole('heading', { name: new RegExp(`Day 0${n}`) }) });
  const audio = () => page.evaluate(() => { const a = document.querySelector('.player audio'); return { rate: a.playbackRate, pitch: a.preservesPitch, src: a.src, t: a.currentTime }; });
  const speed = page.getByRole('combobox', { name: 'Playback speed' });

  await day(1).locator('.listen-button').click();
  await speed.waitFor();
  expect(await speed.inputValue() === '1', 'player opens at 1x');
  const options = await speed.locator('option').allTextContents();
  expect(options.join(' ') === '0.75× 1× 1.25× 1.5× 1.75× 2× 2.5× 3×', `choices ${options.join(' ')}`);
  await speed.selectOption('2.5');
  await page.waitForTimeout(300);
  let a = await audio();
  expect(a.rate === 2.5 && a.pitch === true, 'plays at 2.5x, pitch kept');
  expect(await page.evaluate(() => localStorage.getItem('daily-dose-speed')) === '2.5', 'choice stored on the device');
  await shot(page, 'player-2.5x');

  await day(1).locator('.chapter').nth(1).click();
  await page.waitForTimeout(800);
  a = await audio();
  expect(a.rate === 2.5 && a.t >= 19, `chapter jump (to ${a.t.toFixed(1)} s) keeps 2.5x`);

  const before = a.src;
  await day(2).scrollIntoViewIfNeeded();
  await day(2).locator('.listen-button').click();
  await page.waitForTimeout(800);
  a = await audio();
  expect(a.src !== before && a.rate === 2.5, 'another day (new file) plays at 2.5x');

  await speed.selectOption('3');
  await page.waitForTimeout(200);
  expect((await audio()).rate === 3, '3x is the top speed');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');

  await page.reload();
  await page.getByText(/^OF 50$/).waitFor({ timeout: 30000 });
  await day(1).locator('.listen-button').click();
  await speed.waitFor();
  await page.waitForTimeout(500);
  expect(await speed.inputValue() === '3' && (await audio()).rate === 3, '3x kept after a reload');
  await shot(page, 'player-after-reload');
  expect(!errors.length, `no console errors${errors.length ? ': ' + errors.join('; ') : ''}`);
} catch (e) { console.error(`  FAIL  ${e.message}`); process.exitCode = 1; }
await browser.close();
