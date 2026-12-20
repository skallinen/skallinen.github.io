// Headless check of highlights and search (SPEC.md "Highlights", "Search")
// against a running test bed (scripts/practice.sh, or scripts/testbed.sh start
// with VOLUME3=1 VOLUME4=1 VOLUME5=1 DAY1=2026-09-26). Mikko, at phone width:
// selects a passage over two paragraphs of today's story, "Highlight" marks
// it and its quote is exactly the selection; tapping the mark offers Copy,
// Note and Remove; a note is saved; Remove takes it away and Undo brings it
// back. Offline, a second highlight is marked as waiting, kept on the device,
// and sent when the page is online again. The Quotes page lists them by text
// and by date; Open shows the reader at the place. His other device sees the
// same quotes; Grace sees none of his. Search: the magnifier opens a field
// over the bar, "87" and an author's name filter the readings, a coming day
// is never listed, Back, Esc and the × close it and the page returns to the
// same scroll place, also after a result was opened and read. At desktop
// width "/" and simply typing open it, never while a thought box is in use.
// CHECK_ALL=1 also opens every open text and proves each page reads the same
// as its plain text (otherwise highlights would land in the wrong place).
// CHECK_SHOTS=dir keeps screenshots; CHROME a browser to launch. Exit 1 on
// the first failure.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const URL = process.env.TOUR_URL || 'http://127.0.0.1:5178/';
const SHOTS = process.env.CHECK_SHOTS ? resolve(process.env.CHECK_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const errors = [];
const ok = message => console.log(`  ok    ${message}`);
const shot = async (page, name, fullPage = false) => { if (SHOTS) { await page.waitForTimeout(350); await page.evaluate(() => document.querySelector('#toast')?.classList.remove('show')); await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage }); } };
function expect(condition, message) { if (!condition) throw new Error(message); ok(message); }

async function signIn(context, name) {
  const page = await context.newPage();
  page.on('console', m => { if ((m.type() === 'error' && !m.location()?.url?.includes('/podcast/') && !/INTERNET_DISCONNECTED/.test(m.text())) || /cannot be highlighted/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  await page.goto(URL);
  const popup = context.waitForEvent('page');
  await page.getByRole('button', { name: /Sign in with Google/ }).click();
  const chooser = await popup;
  await chooser.waitForLoadState('domcontentloaded');
  await chooser.getByText(name, { exact: true }).click();
  await page.locator('.day-seal').waitFor({ timeout: 45000 });
  await page.locator('.feed-loading').waitFor({ state: 'detached', timeout: 45000 }).catch(() => {});
  ok(`${name} signed in`);
  return page;
}
const phone = () => browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
const desktop = () => browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
const stored = page => page.evaluate(() => { const k = Object.keys(localStorage).find(x => x.startsWith('daily-dose-highlights:')); return k ? JSON.parse(localStorage.getItem(k)) : null; });
// Selects from `from` characters into block a to `to` characters into block b (text nodes only).
async function select(page, a, from, b, to) {
  return page.evaluate(([a, from, b, to]) => {
    const point = (el, n) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) { if (n <= t.data.length) return [t, n]; n -= t.data.length; }
      throw new Error('too far');
    };
    const blocks = [...document.querySelectorAll('#reader .reading-text > [data-b]')].filter(e => e.textContent.trim().length > 40);
    const r = document.createRange();
    r.setStart(...point(blocks[a], from)); r.setEnd(...point(blocks[b], to));
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    return s.toString();
  }, [a, from, b, to]);
}
const marks = page => page.locator('#reader mark.hl');
const markText = page => page.evaluate(() => [...document.querySelectorAll('#reader mark.hl')].map(m => m.textContent).join(''));
const squash = s => s.replace(/\s+/g, '');

try {
  const ctx = await phone();
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new globalThis.URL(URL).origin });
  const page = await signIn(ctx, 'Mikko Saarinen');
  expect(/Select a passage/.test(await page.locator('.quotes-link').textContent()), 'the strip offers "My quotes": "Select a passage in a reading to keep it"');
  expect(await page.locator('.site-header .search-open').isVisible(), 'the magnifier is in the top bar');
  await shot(page, 'web-legacy-01-feed-magnifier');

  // ---------- highlight
  const today = page.locator('section.day-group:not(.upcoming)').first();
  const story = today.locator('article').filter({ has: page.locator('.genre.story') });
  const storyId = await story.getAttribute('data-work');
  await story.getByRole('button', { name: /Read/ }).first().click();
  await page.locator('#reader .reading-text').waitFor();
  const selected = await select(page, 0, 20, 1, 30);
  await page.locator('.hl-make').waitFor({ state: 'visible' });
  expect(true, 'selecting over two paragraphs brings up "Highlight" under the selection');
  await shot(page, 'web-legacy-02-select-highlight');
  await page.locator('.hl-make').click();
  await marks(page).first().waitFor();
  let copy = await stored(page);
  const first = Object.values(copy.items)[0];
  expect(squash(first.quote).includes(squash(selected)) && first.quote.length - selected.trim().length < 30 && !/^\p{L}/u.test(first.prefix.slice(-1)), `the quote is the selection widened to whole words (${first.quote.length} characters: "${first.quote.slice(0, 30)}…")`);
  expect(squash(await markText(page)) === squash(first.quote), 'the marks cover exactly the quote, over two paragraphs');
  expect(first.work === storyId && first.day === 87 && first.v === 1 && first.prefix.length > 0, 'the highlight holds the text, its day, the version and its context');
  await page.waitForFunction(() => { const k = Object.keys(localStorage).find(x => x.startsWith('daily-dose-highlights:')); return JSON.parse(localStorage.getItem(k)).queue.length === 0; });
  ok('it is sent to the server (the queue on the device is empty)');
  await shot(page, 'web-legacy-03-marked');

  await marks(page).first().click();
  await page.locator('.hl-menu').waitFor({ state: 'visible' });
  expect((await page.locator('.hl-menu button').allTextContents()).join('|') === 'Copy|Note|Remove', 'tapping the mark offers Copy, Note, Remove');
  await shot(page, 'web-legacy-04-mark-menu');
  await page.locator('.hl-menu button', { hasText: 'Copy' }).click();
  await page.locator('#toast.show', { hasText: 'Copied.' }).waitFor();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip.startsWith('“') && clip.includes(first.quote.slice(0, 20)) && clip.includes('\n'), 'Copy puts the quote, then author and title, on the clipboard');
  await marks(page).first().click();
  await page.locator('.hl-menu button', { hasText: 'Note' }).click();
  await page.locator('dialog.note-dialog textarea').fill('Read this aloud to Maria.');
  await shot(page, 'web-legacy-05-note');
  await page.locator('dialog.note-dialog button', { hasText: 'Save note' }).click();
  await page.waitForFunction(() => { const k = Object.keys(localStorage).find(x => x.startsWith('daily-dose-highlights:')); const c = JSON.parse(localStorage.getItem(k)); return Object.values(c.items)[0]?.note === 'Read this aloud to Maria.' && c.queue.length === 0; });
  ok('a note is saved and sent');
  await marks(page).first().click();
  await page.locator('.hl-menu button', { hasText: 'Remove' }).click();
  expect(await marks(page).count() === 0, 'Remove takes the mark away');
  await page.locator('#toast .toast-action', { hasText: 'Undo' }).click();
  await marks(page).first().waitFor();
  copy = await stored(page);
  expect(Object.keys(copy.items).length === 1 && Object.values(copy.items)[0].note === 'Read this aloud to Maria.', 'Undo brings it back with its note');

  // ---------- offline
  await ctx.setOffline(true);
  await page.evaluate(() => dispatchEvent(new Event('offline')));
  await select(page, 2, 5, 2, 60);
  await page.locator('.hl-make').waitFor({ state: 'visible' });
  await page.locator('.hl-make').click();
  await page.locator('#reader mark.hl.unsent').first().waitFor();
  await page.waitForTimeout(1500);
  copy = await stored(page);
  expect(copy.queue.length >= 1 && Object.keys(copy.items).length === 2, 'offline: the second highlight is marked and kept on the device, waiting');
  await shot(page, 'web-legacy-06-offline-waiting');
  await ctx.setOffline(false);
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.waitForFunction(() => { const k = Object.keys(localStorage).find(x => x.startsWith('daily-dose-highlights:')); return JSON.parse(localStorage.getItem(k)).queue.length === 0; }, null, { timeout: 60000 });
  await page.locator('#reader mark.hl.unsent').first().waitFor({ state: 'detached' });
  ok('back online, it is sent and no longer marked as waiting');
  await page.getByRole('button', { name: 'Close' }).first().click();

  // ---------- a highlight in a poem, for the Quotes page by text
  const poem = today.locator('article').filter({ has: page.locator('.genre.poem') });
  await poem.getByRole('button', { name: /Read/ }).first().click();
  await page.locator('#reader .reading-text').waitFor();
  await page.evaluate(() => {
    const line = [...document.querySelectorAll('#reader .verse-line, #reader .reading-text > p')].find(l => l.textContent.trim().length > 15);
    const t = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode();
    const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, Math.min(t.data.length, 25));
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await page.locator('.hl-make').waitFor({ state: 'visible' });
  await page.locator('.hl-make').click();
  await marks(page).first().waitFor();
  await page.getByRole('button', { name: 'Close' }).first().click();

  // ---------- Quotes page
  await page.locator('.quotes-link button').click();
  await page.locator('.quotes-intro').waitFor();
  expect(await page.locator('.quote').count() === 3, 'the Quotes page lists the three highlights');
  const groups = await page.locator('.quote-group h2').allTextContents();
  expect(groups.length === 2, `by text: grouped by text in reading order (${groups.map(g => g.split('  ')[0]).join(' / ')})`);
  expect(await page.locator('.quote-note', { hasText: 'Read this aloud to Maria.' }).count() === 1, 'the note shows under its quote');
  await shot(page, 'web-legacy-07-quotes-by-text', true);
  await page.locator('[data-quote-sort="date"]').click();
  const dates = await page.locator('.quote blockquote').allTextContents();
  expect(squash(dates[2]) === squash(first.quote), 'by date: newest first, the first highlight last');
  await shot(page, 'web-legacy-08-quotes-by-date', true);
  await page.locator(`.quote:last-child [data-quote-open]`).click();
  await page.locator('#reader mark.hl.flash').first().waitFor();
  const inView = await page.evaluate(() => { const m = document.querySelector('#reader mark.hl.flash'); const r = m.getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; });
  expect(inView, 'Open shows the reader at that place, the mark flashing');
  await shot(page, 'web-legacy-09-open-at-place');
  await page.getByRole('button', { name: 'Close' }).first().click();
  await page.locator('.quotes-intro').waitFor();
  ok('closing the reader returns to the Quotes page');

  // ---------- the other device; another reader
  const ctx2 = await phone();
  const other = await signIn(ctx2, 'Mikko Saarinen');
  await other.locator('.quotes-link button').click();
  await other.locator('.quote').nth(2).waitFor();
  expect(await other.locator('.quote').count() === 3, 'his other device lists the same three quotes from the server');
  await ctx2.close();
  const ctx3 = await phone();
  const grace = await signIn(ctx3, 'Grace Okafor');
  await grace.locator('.quotes-link button').click();
  await grace.locator('.quotes-intro').waitFor();
  expect(await grace.locator('.quote').count() === 0, 'Grace sees none of his quotes');
  await ctx3.close();

  // ---------- search
  await page.locator('[data-nav=""]').first().click();
  await page.locator('.day-seal').waitFor();
  await page.mouse.wheel(0, 2500); await page.evaluate(() => scrollTo(0, 2500));
  await page.waitForTimeout(300);
  const y0 = await page.evaluate(() => scrollY);
  expect(await page.locator('.search-open.floating').isVisible(), 'scrolled down, the magnifier stays in the top right corner');
  await shot(page, 'web-legacy-10-magnifier-floating');
  const authorWord = (await page.locator('article.reading-card .byline').nth(7).evaluate(b => b.firstChild.textContent.trim())).split(' ').pop();
  await page.locator('.search-open').click();
  await page.locator('.search-bar.open input:focus').waitFor();
  ok('the field slides in over the bar, focused (keyboard up)');
  await page.keyboard.type('87');
  await page.waitForTimeout(200);
  const days87 = await page.locator('section.day-group:not(.upcoming) h2').allTextContents();
  expect(days87.length === 1 && /Day 87/.test(days87[0]) && await page.locator('article.reading-card').count() === 3, '"87" leaves the three texts of Day 87');
  await shot(page, 'web-legacy-11-search-day');
  await page.locator('.search-bar input').fill('88');
  await page.waitForTimeout(200);
  expect(await page.locator('article.reading-card').count() === 0 && await page.getByText(/No reading matches/).isVisible(), 'a coming day ("88") is not listed');
  const fold = x => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  await page.locator('.search-bar input').fill(fold(authorWord));
  await page.waitForTimeout(200);
  const found = await page.locator('article.reading-card .byline').allTextContents();
  expect(found.length > 0 && found.every(b => fold(b).includes(fold(authorWord))), `an author's name, typed without capitals or accents, finds that author's texts (${found.length} for "${fold(authorWord)}")`);
  await shot(page, 'web-legacy-12-search-author');
  await page.goBack();
  await page.waitForTimeout(400);
  expect(!(await page.locator('.search-bar.open').count()) && Math.abs(await page.evaluate(() => scrollY) - y0) < 5, 'Back closes it, the filter is cleared and the page is where it was');
  await page.locator('.search-open').click();
  await page.locator('.search-bar.open input:focus').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  expect(!(await page.locator('.search-bar.open').count()) && Math.abs(await page.evaluate(() => scrollY) - y0) < 5, 'Esc closes it the same way');
  await page.locator('.search-open').click();
  await page.locator('.search-bar.open input').fill('1');
  await page.waitForTimeout(200);
  await page.locator('article.reading-card').first().getByRole('button', { name: /Read/ }).first().click();
  await page.locator('#reader .reading-text').waitFor();
  expect(!(await page.locator('.search-bar.open').count()), 'opening a result closes the search');
  await page.getByRole('button', { name: 'Close' }).first().click();
  await page.waitForTimeout(500);
  expect(Math.abs(await page.evaluate(() => scrollY) - y0) < 5 && await page.locator('section.day-group').count() > 3, 'after reading the result the full readings are back at the same scroll place');
  await ctx.close();

  // ---------- desktop: "/" and typing
  const dctx = await desktop();
  const d = await signIn(dctx, 'Priya Raman');
  await d.keyboard.press('/');
  await d.locator('.search-bar.open input:focus').waitFor();
  ok('desktop: "/" opens the search');
  await d.keyboard.press('Escape');
  await d.waitForTimeout(300);
  await d.keyboard.type('fro');
  await d.locator('.search-bar.open').waitFor();
  expect(await d.locator('.search-bar input').inputValue() === 'fro', 'desktop: simply typing opens it with the letters typed');
  await shot(d, 'web-legacy-13-desktop-typing');
  await d.keyboard.press('Escape');
  await d.waitForTimeout(300);
  await d.locator('article.reading-card .check-button').first().click();
  const box = d.locator('textarea[data-draft]').first();
  await box.waitFor();
  {
    await box.focus(); await d.keyboard.type('x');
    expect(!(await d.locator('.search-bar.open').count()), 'never while a thought box is in use');
  }

  if (process.env.CHECK_ALL === '1') {
    const ids = await d.evaluate(() => [...document.querySelectorAll('article.reading-card[data-work]')].map(a => a.dataset.work));
    let n = 0;
    for (const id of ids) {
      await d.evaluate(id => document.querySelector(`[data-read="${id}"]`).click(), id);
      await d.locator('#reader .reading-text').waitFor();
      await d.waitForTimeout(150);
      await d.keyboard.press('Escape');
      await d.locator('#reader[open]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      n++;
    }
    expect(!errors.some(e => /cannot be highlighted/.test(e)), `every one of the ${n} open texts reads the same on the page as its plain text`);
  }
  await dctx.close();
  expect(errors.length === 0, `no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  console.log('All highlight and search checks passed.');
} catch (e) {
  console.error(`FAIL: ${e.message}`);
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally { await browser.close(); }
