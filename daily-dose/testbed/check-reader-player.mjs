// Headless, muted check of the podcast player inside the reader ("Read now"),
// against a freshly started test bed (scripts/testbed.sh start): opening a
// text that is read aloud shows the one player, silent, at the start of that
// text; play, pause and speed work there by pointer and by keyboard; going in
// and out of the reader neither stops nor jumps the audio; a text without
// audio shows no player unless something is playing; the end of the text is
// clear of the bar. Exit 1 on the first failure. CHECK_SHOTS=dir keeps
// screenshots; CHECK_WIDTH (default 390) sets the width.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const URL = process.env.TOUR_URL || 'http://127.0.0.1:5178/';
const WIDTH = Number(process.env.CHECK_WIDTH || 390), PHONE = WIDTH < 640;
const SHOTS = process.env.CHECK_SHOTS ? resolve(process.env.CHECK_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'], ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const errors = [];
let step = 0;
const ok = message => console.log(`  ok    ${message}`);
const shot = async (page, name) => { if (SHOTS) await page.waitForTimeout(600), await page.screenshot({ path: join(SHOTS, `${WIDTH}-${String(++step).padStart(2, '0')}-${name}.png`) }); };
function expect(condition, message) { if (!condition) throw new Error(message); ok(message); }

try {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 844 }, hasTouch: PHONE, isMobile: PHONE, deviceScaleFactor: PHONE ? 2 : 1 });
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
  await page.locator('.reading-card').first().waitFor();
  ok(`Mikko signed in at ${WIDTH} px`);

  const day = n => page.locator('section.day-group').filter({ has: page.getByRole('heading', { name: new RegExp(`Day 0${n}`) }) });
  const reader = page.locator('#reader'), bar = reader.locator('.player');
  const open = async (n, i) => { await day(n).locator('.read-button').nth(i).click(); await reader.locator('.reading-text').waitFor(); await page.waitForTimeout(500); };
  const close = async () => { await reader.locator('[data-close]').click(); await reader.waitFor({ state: 'hidden' }); await page.waitForTimeout(300); };
  const audio = () => page.evaluate(() => { const a = document.querySelector('.player audio'); return { paused: a.paused, rate: a.playbackRate, t: a.currentTime, src: a.getAttribute('src'), count: document.querySelectorAll('audio').length }; });
  const speed = reader.getByRole('combobox', { name: 'Playback speed' });
  const listen = reader.locator('[data-reader-listen]');

  // A story of Day 1, nothing playing.
  await day(1).scrollIntoViewIfNeeded();
  await open(1, 1);
  await bar.waitFor();
  let a = await audio();
  expect(a.paused && Math.abs(a.t - 20) < .5, `the player waits, silent, at the start of the story (${a.t.toFixed(1)} s)`);
  expect(/Day 01 · Story/.test(await bar.locator('.player-now').textContent()), 'it names the text');
  await shot(page, 'story-waiting');
  await close();
  expect(await page.locator('.player').isHidden() && !(await audio()).src, 'never played: gone again on the readings');

  await open(1, 1);
  await listen.click();
  await page.waitForTimeout(700);
  a = await audio();
  expect(!a.paused && a.t > 20 && a.t < 23, 'Listen in the toolbar plays from the start of the story');
  await speed.selectOption('1.5');
  expect((await audio()).rate === 1.5 && await page.evaluate(() => localStorage.getItem('daily-dose-speed')) === '1.5', 'speed 1.5x set in the reader, and stored');
  await shot(page, 'story-playing');

  // In and out: no pause, no seek, no reload, one audio element.
  await page.evaluate(() => { const el = document.querySelector('.player audio'); window.heard = []; for (const t of ['pause', 'seeking', 'emptied', 'waiting', 'play']) el.addEventListener(t, () => window.heard.push(t)); window.same = el; });
  const trip = async (what, go) => {
    const t0 = await page.evaluate(() => [performance.now(), window.same.currentTime]);
    await go();
    const r = await page.evaluate(([p, t]) => ({ drift: window.same.currentTime - t - 1.5 * (performance.now() - p) / 1000, heard: window.heard, same: window.same === document.querySelector('.player audio'), count: document.querySelectorAll('audio').length, paused: window.same.paused }), t0);
    expect(!r.paused && r.same && r.count === 1 && !r.heard.length && Math.abs(r.drift) < .25, `${what}: plays on, no jump (${r.drift.toFixed(2)} s off)${r.heard.length ? ' events ' + r.heard : ''}`);
  };
  await trip('out to the readings', close);
  expect(await page.locator('body > .player').isVisible() && await page.locator('body > .player select').inputValue() === '1.5', 'the same bar, at 1.5x, on the readings');
  await shot(page, 'readings-playing');
  await trip('in again', () => open(1, 1));
  await trip('out with Back', async () => { await page.goBack(); await reader.waitFor({ state: 'hidden' }); await page.waitForTimeout(300); });

  // A day without a synced reading (Day 4) or any file (Day 5).
  await trip('into a text without audio', () => open(5, 0));
  expect(await bar.isVisible() && await listen.isHidden(), 'the playing bar comes along, no Listen button');
  await page.evaluate(() => { window.heard = []; window.same.pause(); });
  await page.waitForTimeout(200);
  expect(await bar.isVisible(), 'paused there, it stays and can be resumed');
  await close();
  await open(5, 0);
  expect(await bar.count() === 0 && await page.locator('.player').evaluate(e => !e.closest('dialog')), 'paused: a text without audio shows no player');
  await shot(page, 'no-audio');
  await close();

  // Keyboard only, in the reader.
  await open(1, 1);
  a = await audio();
  expect(a.paused && await bar.isVisible(), 'a paused reading keeps its place and its bar');
  await speed.focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(200);
  expect((await audio()).rate === 1.75, 'speed by arrow key: 1.75x');
  await bar.locator('audio').focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(400);
  const playing = !(await audio()).paused;
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  expect(playing && (await audio()).paused, 'Space on the player plays and pauses');
  const tree = await reader.ariaSnapshot();
  expect(/region "Reading aloud"/.test(tree) && /combobox "Playback speed"/.test(tree) && /button "Close player"/.test(tree), 'named for screen readers: region, speed, Close player');
  const tab = [];
  await reader.locator('[data-close]').focus();
  for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); tab.push(await page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName)); if (tab.at(-1) === 'AUDIO') break; }
  expect(tab.includes('player-speed') && tab.includes('AUDIO'), 'Tab reaches the speed and the play controls');

  // The bar never covers the end of the text; "finished" waits for it to be seen.
  const fit = () => page.evaluate(() => { const r = document.querySelector('#reader'), p = r.querySelector('.player').getBoundingClientRect(), last = r.querySelector('.reader-inner').getBoundingClientRect(), box = r.getBoundingClientRect(); return { clear: last.bottom <= p.top + 1, atBottom: Math.abs(p.bottom - box.bottom) < 2, height: p.height, side: r.scrollWidth <= r.clientWidth }; });
  await reader.evaluate(r => { r.scrollTop = r.scrollHeight; });
  await page.waitForTimeout(200);
  let f = await fit();
  expect(f.clear && f.atBottom && f.side, `the end of the story is clear of the bar (${Math.round(f.height)} px high), no sideways scrolling`);
  await shot(page, 'story-end');
  await bar.locator('[data-player-close]').click();
  expect(await bar.isHidden() && await listen.evaluate(e => e === document.activeElement), 'Close puts the bar away, focus goes to Listen');
  await shot(page, 'bar-closed');
  await close();
  for (const n of [1, 2, 3]) { await open(n, 0); f = await fit(); expect(f.atBottom && f.side, `Day ${n} poem: the bar is at the bottom edge`); await shot(page, `poem-${n}`); await close(); }

  // Reload while reading: the bar waits again, at the kept speed.
  await open(1, 1);
  await page.reload();
  await bar.waitFor({ timeout: 45000 });
  await page.waitForTimeout(500);
  a = await audio();
  expect(a.paused && a.rate === 1.75 && await speed.inputValue() === '1.75', 'after a reload in the reader: silent, 1.75x kept');
  expect(!errors.length, `no console errors${errors.length ? ': ' + errors.join('; ') : ''}`);
} catch (e) { console.error(`  FAIL  ${e.message}`); process.exitCode = 1; }
await browser.close();
