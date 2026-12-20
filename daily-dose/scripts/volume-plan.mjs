import { createStore } from '../server/store.mjs';
import { createService } from '../server/service.mjs';
import { midnight } from '../client/calendar.mjs';
import { addDays } from '../server/domain.mjs';
import { descriptionProblems } from '../client/description.mjs';

// The plan for adding one later volume (client/volumes.mjs: Volume Three, Days
// 51 to 75; Volume Four, Days 76 to 100; Volume Five, Days 101 to 125) to a
// running programme. Pure (no
// Firestore here), so the operator scripts, the test bed and the unit tests
// share it. Input: the volume, its private export (editorial workspace,
// webapp/data/volume-N.json, from webapp/export_volumeN.py), the descriptions
// (id to description) and the stored programme. Output: the 75 new works and
// private texts, in the shapes of scripts/seed-firestore.mjs, each with its
// description and its openAt/closeAt already set, and the programme's two
// extended fields. The days before the volume are never in the output: their
// boundaries and day lists are kept as stored and only appended to.
//
// boundaries: one midnight per day plus the end of the last (51 for 50 days),
// in epoch milliseconds; a volume of 25 days adds 25.

//
// With `partial` (Volume Five) the volume may come a few days at a time: the
// export holds any of its days, those already stored are left alone, and the
// others must follow the stored programme day by day without a gap, because a
// day's place in `boundaries` and `dayWorkIds` is its number.

const CATEGORIES = ['poem', 'story', 'essay'];
export const daysIn = def => def.lastDay - def.firstDay + 1;

function nextDays(volume, def, stored) {
  if (!(stored >= def.firstDay - 1 && stored <= def.lastDay)) throw new Error(`${def.name} follows Day ${def.firstDay - 1}; the programme has ${stored} days.`);
  const days = [...new Set((volume?.works || []).map(w => w.day))].sort((a, b) => a - b);
  const outside = days.filter(d => !(d >= def.firstDay && d <= def.lastDay));
  if (outside.length) throw new Error(`Not a day of ${def.name}: ${outside.join(', ')}.`);
  const fresh = days.filter(d => d > stored);
  if (!fresh.length) throw new Error(`Nothing to add: the programme already has Days 1 to ${stored}.`);
  if (fresh.some((d, i) => d !== stored + 1 + i)) throw new Error(`Day ${stored + 1} comes next; the export has Days ${fresh.join(', ')}. Add the days in order, without a gap.`);
  return { ...def, firstDay: stored + 1, lastDay: fresh.at(-1) };
}

export function planVolume(whole, { volume: exported, descriptions, programme, existingIds, partial = false }) {
  const { startDate, timezone, boundaries, dayWorkIds } = programme;
  const def = partial ? nextDays(exported, whole, dayWorkIds?.length) : whole;
  const volume = partial ? { ...exported, works: exported.works.filter(w => w.day >= def.firstDay) } : exported;
  const before = def.firstDay - 1, newDays = daysIn(def), name = def.name;
  const problems = [];
  if (!startDate || !timezone) problems.push('The programme has no Day 1 yet.');
  if (boundaries?.length === def.lastDay + 1) problems.push(`The programme already has ${def.lastDay} days: ${name} is stored.`);
  else if (boundaries?.length !== def.firstDay) problems.push(`Expected ${def.firstDay} boundaries (${before} days), found ${boundaries?.length}.`);
  if (dayWorkIds?.length !== before) problems.push(`Expected ${before} programme days, found ${dayWorkIds?.length}.`);
  if (problems.length) throw new Error(problems.join('\n'));
  // The stored midnights must be the ones this calendar computes, so the new
  // days continue the same clock.
  for (let i = 0; i < boundaries.length; i++) {
    if (midnight(addDays(startDate, i), timezone) !== boundaries[i]) throw new Error(`Stored boundary ${i} is not midnight of ${addDays(startDate, i)} ${timezone}.`);
  }

  const works = volume?.works || [];
  const ids = works.map(w => w.id);
  if (works.length !== newDays * 3 || new Set(ids).size !== works.length) throw new Error(`Expected ${newDays * 3} distinct ${name} works, found ${works.length}.`);
  for (let day = def.firstDay; day <= def.lastDay; day++) {
    const cats = works.filter(w => w.day === day).map(w => w.category).sort();
    if (cats.join() !== [...CATEGORIES].sort().join()) throw new Error(`Day ${day} needs one poem, one story and one essay; found ${cats.join(', ') || 'nothing'}.`);
  }
  for (const w of works) {
    const m = /^([PSE])(\d+)$/.exec(w.id), n = m && Number(m[2]);
    if (!m || String(n) !== m[2] || n < def.firstDay || n > def.lastDay || m[1] !== w.category[0].toUpperCase() || n !== w.day) throw new Error(`Unexpected id ${w.id} for day ${w.day} ${w.category}.`);
  }
  const old = new Set([...existingIds, ...dayWorkIds.flatMap(d => d.ids)]);
  const clash = ids.filter(id => old.has(id));
  if (clash.length) throw new Error(`Already in the programme: ${clash.join(', ')}.`);
  const descriptionIssues = descriptionProblems(Object.fromEntries(ids.map(id => [id, descriptions?.[id]])), ids);
  if (descriptionIssues.length) throw new Error(`Descriptions not ready:\n${descriptionIssues.join('\n')}`);

  const extended = [...boundaries];
  for (let i = boundaries.length; i <= def.lastDay; i++) extended.push(midnight(addDays(startDate, i), timezone));
  const added = Array.from({ length: newDays }, (_, i) => def.firstDay + i)
    .map(day => ({ ids: CATEGORIES.map(c => works.find(w => w.day === day && w.category === c).id) }));

  // Sanitised exactly as the first 150 (server/service.mjs read()).
  const store = createStore();
  store.db.prepare('INSERT INTO campaigns VALUES (?,?,?,?,?)').run('plan', '2000-01-01', timezone, 'operator', 0);
  const service = createService(store, volume);
  const planned = [];
  try {
    for (const day of added) for (const id of day.ids) {
      const w = service.read({ uid: 'operator' }, { id: 'plan' }, id);
      const { blocks, sourceNote, editorialHold, ...meta } = w;
      const json = JSON.stringify(w);
      if (Buffer.byteLength(json) > 900000) throw new Error(`Text exceeds safe Firestore document size: ${id}`);
      planned.push({ id, day: w.day, work: { ...meta, description: descriptions[id] },
        openAt: extended[w.day - 1], closeAt: extended[w.day], text: { json } });
    }
  } finally { store.close(); }
  return { boundaries: extended, dayWorkIds: [...dayWorkIds, ...added], works: planned };
}
