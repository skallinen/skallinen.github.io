// Headless check of Volume Four on a busy test bed, today Day 78:
//   VOLUME3=1 VOLUME4=1 DAY1_OFFSET=77 scripts/testbed.sh start && node testbed/seed-finished.mjs
//   node testbed/check-volume-four.mjs          # CHECK_SHOTS=dir keeps screenshots
// Priya, who has finished all 231 texts of Days 1 to 77 (seed-finished), signs
// in at phone width: the seal reads DAY 78 OF 100 in plum, her grid has 300
// cells with three narrow gaps between four volumes, each under a band in its
// colour, and the page does not scroll sideways. She checks off today's
// poem, her 232nd text: the completion record passes the rules only with the
// 300 cap (it was 225). Aino's organiser roster draws the same columns at
// desktop width. Exit 1 on the first failure or a console error.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';

const URL = process.env.TOUR_URL || 'http://127.0.0.1:5178/';
const SHOTS = process.env.CHECK_SHOTS ? resolve(process.env.CHECK_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const anthologyPath = process.env.ANTHOLOGY || join(homedir(), 'common/projects/daily-dose/webapp/data/anthology.json');
const volumeFour = JSON.parse(readFileSync(process.env.VOLUME4_FILE || join(dirname(anthologyPath), 'volume-4.json'), 'utf8'));
const P78 = volumeFour.works.find(w => w.id === 'P78');
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const errors = [];
const ok = message => console.log(`  ok    ${message}`);
function expect(condition, message) { if (!condition) throw new Error(message); ok(message); }
let step = 0;
const shot = async (locator, name) => { if (SHOTS) await locator.screenshot({ path: join(SHOTS, `${String(++step).padStart(2, '0')}-${name}.png`) }); };

async function signIn(name, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, ...(width < 500 ? { hasTouch: true, isMobile: true } : {}) });
  const page = await context.newPage();
  page.on('console', m => { if (m.type() === 'error' && !m.location()?.url?.includes('/podcast/')) errors.push(`${name}: ${m.text()}`); });
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  await page.goto(URL);
  const popup = context.waitForEvent('page');
  await page.getByRole('button', { name: /Sign in with Google/ }).click();
  const chooser = await popup;
  await chooser.waitForLoadState('domcontentloaded');
  await chooser.getByText(name, { exact: true }).click();
  await page.getByText(/^OF 100$/).waitFor({ timeout: 60000 });
  ok(`${name} signed in at ${width} px: the seal says OF 100`);
  return page;
}

try {
  const priya = await signIn('Priya Raman', 360);
  const seal = priya.locator('.day-seal');
  expect(await seal.evaluate(e => e.classList.contains('v4')) && /78/.test(await seal.textContent()), 'the day seal is Day 78, drawn in the Volume Four colour');
  await priya.waitForTimeout(1500);
  const grid = priya.locator('.my-grid .roster-grid:not(.roster-axis)');
  expect(await grid.evaluate(e => ['with-v1', 'with-v2', 'with-v3', 'with-v4'].every(k => e.classList.contains(k))), 'her grid holds Volumes One to Four');
  expect(await grid.locator('.cell').count() === 300, 'her grid has 300 cells (100 days of three)');
  expect((await Promise.all([1, 2, 3, 4].map(n => grid.locator(`.cell.v${n}`).count()))).every(n => n === 75), '75 cells in each of the four volumes');
  expect(await grid.locator('.volume-gap').count() === 9, 'three gaps on each of the three rows');
  const bands = await priya.locator('.my-grid .volume-band .band').evaluateAll(els => els.map(e => e.innerText.trim()));
  expect(bands.join('|') === 'Vol. 1|Vol. 2|Vol. 3|Vol. 4', `bands at phone width: ${bands.join(', ')}`);
  expect(/Volume Four \(Days 76 to 100\) in plum/.test(await priya.locator('.my-grid .roster-key').textContent()), 'the key names Volume Four in plum');
  expect(await priya.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll at 360 px');
  const ticks = await priya.locator('.my-grid .roster-axis:not(.volume-band) .tick').evaluateAll(els => els.map(e => { const r = e.getBoundingClientRange ? null : e.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(e); const t = range.getBoundingClientRect(); return { n: e.textContent, left: t.left, right: t.right }; }));
  expect(ticks.every((t, i) => !i || ticks[i - 1].right <= t.left), `axis labels do not overlap: ${ticks.map(t => t.n).join(' ')}`);
  await shot(priya.locator('.personal-strip'), 'priya-strip-360');

  const day78 = priya.locator('section.day-group').filter({ has: priya.getByRole('heading', { name: /Day 78/ }) });
  const poem = day78.locator('article').filter({ has: priya.locator('.genre.poem') });
  expect((await poem.textContent()).includes(P78.title), `today's poem is ${P78.title}`);
  await poem.scrollIntoViewIfNeeded();
  await poem.getByRole('button', { name: /Check off as read/ }).click();
  await poem.getByRole('button', { name: /Check off as read/ }).waitFor({ state: 'detached', timeout: 15000 });
  await priya.waitForTimeout(3000);
  await priya.reload();
  await priya.getByText(/^OF 100$/).waitFor({ timeout: 60000 });
  const poemAgain = priya.locator('section.day-group').filter({ has: priya.getByRole('heading', { name: /Day 78/ }) })
    .locator('article').filter({ has: priya.locator('.genre.poem') });
  await poemAgain.waitFor();
  expect(await poemAgain.getByRole('button', { name: /Check off as read/ }).count() === 0, 'her 232nd check off is stored and survives a reload');

  const aino = await signIn('Aino Lehtola', 1200);
  await aino.locator('[data-nav="organiser"]').first().click();
  await aino.locator('.roster-grid.with-v4').first().waitFor({ timeout: 30000 });
  const rows = aino.locator('.roster .roster-grid.with-v4:not(.roster-axis)');
  expect(await rows.count() >= 5, `the roster draws ${await rows.count()} member grids with Volume Four`);
  const desk = await aino.locator('.volume-band .band').first().locator('..').locator('.band').evaluateAll(els => els.map(e => e.innerText.trim()));
  expect(desk.join('|') === 'Volume One|Volume Two|Volume Three|Volume Four', `bands at desktop width: ${desk.join(', ')}`);
  await aino.waitForTimeout(1500);
  await shot(aino.locator('.roster').first(), 'aino-roster-1200');
  if (errors.length) throw new Error(`Console errors:\n${errors.join('\n')}`);
  ok('no console errors');
} catch (e) {
  console.error(`  FAIL  ${e.message}`);
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
