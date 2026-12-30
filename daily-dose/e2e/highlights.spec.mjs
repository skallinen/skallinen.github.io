import { test, expect } from '@playwright/test';

// Sami, 30.12.2026: a selection whose start lay outside the text (most likely
// a handle dragged up into the sticky toolbar) made a highlight from the
// essay's first character (E96, 0 to 19,974). A point outside the text may only be
// moved to an end of the text that is on screen.
async function openEssay(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('#demo-user').selectOption('demo-morgan');
  await page.getByRole('button', { name: 'Enter demo' }).click();
  await page.getByRole('button', { name: /Read the essay/ }).first().click();
  await expect(page.locator('.reading-text [data-b]').nth(6)).toBeVisible();
}
// Selects from `from` (a function returning [node, offset]) to 80 characters
// into block `block`, then reports whether Highlight is offered.
async function select(page, from, block) {
  await page.evaluate(([from, block]) => {
    const t = document.querySelectorAll('.reading-text [data-b]')[block].firstChild, r = document.createRange();
    r.setStart(...new Function(`return (${from})()`)()); r.setEnd(t, Math.min(80, t.data.length));
    getSelection().removeAllRanges(); getSelection().addRange(r);
  }, [from.toString(), block]);
  await page.waitForTimeout(150);
  return page.locator('.hl-make').evaluate(b => !b.hidden);
}
const stored = page => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('daily-dose-highlights:'))
  .flatMap(([, v]) => Object.values(JSON.parse(v).items)).map(h => [h.start, h.end]));
const scrollDown = async page => { await page.mouse.move(200, 500); await page.mouse.wheel(0, 1200);
  await expect.poll(() => page.locator('#reader').evaluate(r => r.scrollTop)).toBeGreaterThan(1000); };

test('a selection that runs into the toolbar or around the text, far from its start, is not offered', async ({ page }) => {
  await openEssay(page);
  await scrollDown(page);
  expect(await select(page, () => [document.querySelector('.reader-toolbar span').firstChild, 3], 6)).toBe(false);
  expect(await select(page, () => [document.querySelector('.reader-inner'), 1], 6)).toBe(false);
  await page.locator('.hl-make').evaluate(b => b.click());
  expect(await stored(page)).toEqual([]);
});

test('a selection inside the text, or from the title on screen, is highlighted where it is', async ({ page }) => {
  await openEssay(page);
  await scrollDown(page);
  expect(await select(page, () => [document.querySelectorAll('.reading-text [data-b]')[5].firstChild, 5], 6)).toBe(true);
  await page.locator('.hl-make').evaluate(b => b.click());
  const [[start, end]] = await stored(page);
  expect(start).toBeGreaterThan(1000);
  expect(end - start).toBeLessThan(600);
  await page.locator('#reader').evaluate(r => { r.scrollTop = 0; });
  expect(await select(page, () => [document.querySelector('#reader-title').firstChild, 2], 0)).toBe(true);
  await page.locator('.hl-make').evaluate(b => b.click());
  expect((await stored(page)).some(([s, e]) => s === 0 && e < 200)).toBe(true);
});

test('on a touch screen the Highlight button stands at the bottom, clear of the phone\'s own selection toolbar', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await openEssay(page);
  await scrollDown(page);
  expect(await select(page, () => [document.querySelectorAll('.reading-text [data-b]')[5].firstChild, 5], 6)).toBe(true);
  const box = await page.locator('.hl-make').boundingBox();
  expect(box.y + box.height).toBeGreaterThan(844 - 90);
  expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThan(4);
  await context.close();
});
