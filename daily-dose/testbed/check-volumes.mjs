// Headless check that every volume is named, spaced apart and coloured alike,
// for programmes of several lengths, on a running bed with all 125 days:
//   VOLUME3=1 VOLUME4=1 VOLUME5=1 DAY1_OFFSET=20 scripts/testbed.sh start && node testbed/seed-finished.mjs
//   node testbed/check-volumes.mjs          # CHECK_SHOTS=dir keeps screenshots, LENGTHS=24,25 and WIDTHS=320 choose
// It cuts the bed's programme to each length that still holds today (emulator
// only, put back at the end). Aino, the organiser, opens the app at 360 and
// 1200 px: on her own grid and on the roster, in both views, every day is one
// cell in its volume's class, each row lies on one line, only the first day of
// a volume after the first stands after a wider gap, each band covers exactly
// its volume's days, the axis labels do not overlap or poke out, the legend and the key
// name every volume, and the page does not scroll sideways. The seal carries
// today's volume. Exit 1 on the first failure or a console error.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { projectId, ports, host } from './config.mjs';
import { club } from './personas.mjs';
import { volumeOf, volumesIn } from '../client/volumes.mjs';

if (!projectId.startsWith('demo-')) throw new Error('Refusing to touch a non-demo project.');
process.env.FIRESTORE_EMULATOR_HOST = `${host}:${ports.firestore}`;
const { initializeApp } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const programme = getFirestore(initializeApp({ projectId }, 'check-volumes')).doc(`dailyDose/${club.id}`);
const { boundaries, dayWorkIds } = (await programme.get()).data();
const today = boundaries.filter(b => b.toMillis() <= Date.now()).length;
const lengths = (process.env.LENGTHS || '24,25,50,75,100,109,125').split(',').map(Number).filter(n => n >= today && n < boundaries.length);
const SHOTS = process.env.CHECK_SHOTS ? resolve(process.env.CHECK_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const errors = [];
const ok = message => console.log(`  ok    ${message}`);
function expect(condition, message) { if (!condition) throw new Error(message); ok(message); }

async function signIn(width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, ...(width < 500 ? { hasTouch: true, isMobile: true } : {}) });
  const page = await context.newPage();
  page.on('console', m => { if (m.type() === 'error' && !m.location()?.url?.includes('/podcast/')) errors.push(`${width} px: ${m.text()}`); });
  page.on('pageerror', e => errors.push(`${width} px: ${e.message}`));
  await page.goto(`http://${host}:${ports.page}/`);
  const popup = context.waitForEvent('page');
  await page.getByRole('button', { name: /Sign in with Google/ }).click();
  const chooser = await popup;
  await chooser.waitForLoadState('domcontentloaded');
  await chooser.getByText('Aino Lehtola', { exact: true }).click();
  await page.getByText(/^OF \d+$/).waitFor({ timeout: 60000 });
  return page;
}

// What a grid area (`.my-grid`, or the page with the roster) shows, measured.
const measure = scope => scope.evaluate(root => {
  const box = e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, width: r.width }; };
  const text = e => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return { left: b.left, right: b.right }; };
  const shown = e => [...e.children].find(c => getComputedStyle(c).display !== 'none');
  return {
    grids: [...root.querySelectorAll('.roster-grid:not(.roster-axis)')].map(g => ({ right: box(g).right,
      labels: [...g.querySelectorAll('.grid-label')].map(box),
      cells: [...g.querySelectorAll('.cell')].map(c => ({ ...box(c), classes: [...c.classList], title: c.title })) })),
    bands: [...root.querySelectorAll('.volume-band .band')].map(b => ({ ...box(b), key: b.classList[1], name: shown(b).textContent, clipped: b.scrollWidth > b.clientWidth })),
    ticks: [...root.querySelectorAll('.roster-axis:not(.volume-band) .tick')].map(t => ({ n: t.textContent, ...text(t) })),
    legend: root.querySelector('.roster-legend').textContent, key: root.querySelector('.roster-key').textContent,
    sideways: document.documentElement.scrollWidth - innerWidth };
});
const near = (a, b) => Math.abs(a - b) < .75;
function checkGrids(m, total, width, where, stars) {
  const volumes = volumesIn(total), at = `${total} days, ${width} px, ${where}`;
  if (!m.grids.length) throw new Error(`${at}: no grid`);
  for (const g of m.grids) {
    if (g.cells.length !== total * 3) throw new Error(`${at}: ${g.cells.length} cells, not ${total * 3}`);
    for (let row = 0; row < 3; row++) {
      const cells = g.cells.slice(row * total, (row + 1) * total);
      if (!cells.every(c => near(c.top, cells[0].top)) || !near(g.labels[row].top, cells[0].top)) throw new Error(`${at}: row ${row + 1} is not on one line`);
      if (cells.at(-1).right > g.right + .75 || cells.some(c => c.width < .5)) throw new Error(`${at}: cells overflow or vanish (${cells[0].width} px wide)`);
      const usual = cells[1].left - cells[0].right;
      cells.forEach((c, i) => {
        const v = volumeOf(i + 1);
        if (!c.classes.includes(v.key) || !c.title.includes(`(${v.name})`)) throw new Error(`${at}: Day ${i + 1} is not drawn as ${v.name}`);
        const wide = i > 0 && c.left - cells[i - 1].right > usual + 3;
        if (wide !== (i > 0 && v.firstDay === i + 1)) throw new Error(`${at}: the space before Day ${i + 1} is wrong`);
      });
      if (!volumes.every((v, i) => near(m.bands[i].left, cells[v.firstDay - 1].left) && near(m.bands[i].right, cells[Math.min(v.lastDay, total) - 1].right))) throw new Error(`${at}: a band does not cover its volume's days`);
    }
  }
  if (m.bands.map(b => b.key).join() !== volumes.map(v => v.key).join()) throw new Error(`${at}: bands ${m.bands.map(b => b.key)}`);
  // A volume stored in part (Days 101 to 109) is too narrow for its name on a phone.
  if (m.bands.some((b, i) => b.clipped && volumes[i].lastDay <= total)) throw new Error(`${at}: a band's name is cut off`);
  if (!m.ticks.every((t, i) => !i || m.ticks[i - 1].right <= t.left)) throw new Error(`${at}: axis labels overlap: ${m.ticks.map(t => t.n).join(' ')}`);
  if (m.ticks.at(-1).right > m.grids[0].right + .75) throw new Error(`${at}: the last axis label pokes out of the grid`);
  if (!volumes.every(v => m.legend.includes(`${v.name}, Days ${v.firstDay} to ${Math.min(v.lastDay, total)}`))) throw new Error(`${at}: legend: ${m.legend}`);
  if (!volumes.every(v => m.key.includes(`${v.name} (Days ${v.firstDay} to ${Math.min(v.lastDay, total)})${stars ? '' : ` in ${v.colour}`}`))) throw new Error(`${at}: key: ${m.key}`);
  if (m.sideways > 1) throw new Error(`${at}: scrolls sideways by ${m.sideways} px`);
  ok(`${at}: ${m.grids.length} grid${m.grids.length > 1 ? 's' : ''}, ${m.bands.map(b => b.name).join(', ')}; axis ${m.ticks.map(t => t.n).join(' ')}; cells ${m.grids[0].cells[0].width.toFixed(1)} px`);
}

try {
  if (!lengths.length) throw new Error(`No length to check: today is Day ${today} of ${boundaries.length - 1}.`);
  for (const width of (process.env.WIDTHS || '360,1200').split(',').map(Number)) {
    const page = await signIn(width);
    for (const total of lengths) {
      await programme.update({ boundaries: boundaries.slice(0, total + 1), dayWorkIds: dayWorkIds.slice(0, total) });
      const shot = async (locator, name) => { if (SHOTS) await locator.screenshot({ path: join(SHOTS, `${name}-day${today}-of${total}-${width}.png`) }); };
      await page.goto(`http://${host}:${ports.page}/`);
      await page.getByText(new RegExp(`^OF ${total}$`)).waitFor({ timeout: 60000 });
      await page.waitForFunction(() => !document.querySelector('.feed-loading, .cell.waiting'), null, { timeout: 120000, polling: 200 });
      const seal = page.locator('.day-seal');
      expect(await seal.evaluate(e => e.classList[1]) === volumeOf(today).key, `${total} days, ${width} px: the seal of Day ${today} is ${volumeOf(today).name}'s`);
      await shot(page.locator('.feed-intro'), 'seal');
      const mine = page.locator('.my-grid');
      for (const view of ['checks', 'stars']) {
        await page.locator(`[data-my-grid-view="${view}"]`).click();
        await page.waitForTimeout(600);
        checkGrids(await measure(mine), total, width, `own grid, ${view}`, view === 'stars');
        await shot(mine, `own-${view}`);
      }
      await page.locator('[data-my-grid-view="checks"]').click();
      await page.locator('[data-nav="organiser"]').first().click();
      await page.locator('.roster .roster-grid').first().waitFor({ timeout: 30000 });
      for (const view of ['checks', 'stars']) {
        await page.locator(`[data-roster-view="${view}"]`).click();
        await page.waitForFunction(() => !document.querySelector('.roster .cell.waiting'), null, { timeout: 60000, polling: 200 });
        checkGrids(await measure(page.locator('#main')), total, width, `roster, ${view}`, view === 'stars');
        if (SHOTS) {
          const top = await page.locator('.roster-switch').boundingBox(), end = await page.locator('.roster li').nth(2).boundingBox();
          await page.screenshot({ fullPage: true, path: join(SHOTS, `roster-${view}-day${today}-of${total}-${width}.png`),
            clip: await page.evaluate(([y, h]) => ({ x: 0, y: y + scrollY, width: innerWidth, height: h }), [top.y - 8, end.y + end.height - top.y + 8]) });
        }
      }
      await page.locator('[data-roster-view="checks"]').click();
    }
    await page.context().close();
  }
  if (errors.length) throw new Error(`Console errors:\n${errors.join('\n')}`);
  ok('no console errors');
} catch (e) {
  console.error(`  FAIL  ${e.message}`);
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await programme.update({ boundaries, dayWorkIds });
  await browser.close();
}
process.exit();
