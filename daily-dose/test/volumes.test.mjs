import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { programmeDays, volumeThree, volumeFour, volumeOf, MAX_TEXTS, VOLUME_THREE, VOLUME_FOUR, VOLUME_FIVE } from '../client/volumes.mjs';
import { planVolumeThree } from '../scripts/volume-three.mjs';
import { planVolumeFour } from '../scripts/volume-four.mjs';
import { planVolumeFive, isStandIn, capsIn } from '../scripts/volume-five.mjs';
import { midnight } from '../client/calendar.mjs';
import { addDays } from '../server/domain.mjs';

test('the programme length comes from its boundaries: 50 days, 75 with Volume Three, 100 with Volume Four, 125 with Volume Five', () => {
  assert.equal(programmeDays({ boundaries: new Array(51) }), 50);
  assert.equal(programmeDays({ boundaries: new Array(76) }), 75);
  assert.equal(programmeDays({ boundaries: new Array(101) }), 100);
  assert.equal(programmeDays({ boundaries: new Array(126) }), 125);
  assert.equal(programmeDays({}), 50);
  assert.equal(volumeThree(50), false);
  assert.equal(volumeThree(51), true);
  assert.equal(volumeThree(75), true);
  assert.equal(volumeThree(76), false);
  assert.equal(volumeFour(75), false);
  assert.equal(volumeFour(76), true);
  assert.equal(volumeFour(101), false);
  assert.equal(volumeOf(101), VOLUME_FIVE);
  assert.equal(volumeOf(126), null);
  assert.equal(volumeOf(50), null);
  assert.equal(volumeOf(60), VOLUME_THREE);
  assert.equal(volumeOf(100), VOLUME_FOUR);
  assert.deepEqual(VOLUME_THREE, { name: 'Volume Three', firstDay: 51, lastDay: 75, key: 'v3', short: 'Vol. 3' });
  assert.deepEqual(VOLUME_FOUR, { name: 'Volume Four', firstDay: 76, lastDay: 100, key: 'v4', short: 'Vol. 4' });
  assert.deepEqual(VOLUME_FIVE, { name: 'Volume Five', firstDay: 101, lastDay: 125, key: 'v5', short: 'Vol. 5' });
});

test('the rules cap completions, seen and rankings at the same 375 texts as the client', () => {
  const rules = readFileSync(new URL('../firestore/daily-dose.rules', import.meta.url), 'utf8');
  assert.equal(MAX_TEXTS, 375);
  assert.equal(rules.match(new RegExp(`size\\(\\) <= ${MAX_TEXTS}\\n`, 'g')).length, 3);
  assert.doesNotMatch(rules, /<= (150|225|300)\b/);
  assert.equal(capsIn(rules), 3);
  assert.equal(capsIn(rules.replaceAll('<= 375', '<= 300')), 0);
});

// A synthetic programme and volume (no private texts in tests).
const startDate = '2026-09-26', timezone = 'Europe/Helsinki';
const programme = () => ({ startDate, timezone,
  boundaries: Array.from({ length: 51 }, (_, i) => midnight(addDays(startDate, i), timezone)),
  dayWorkIds: Array.from({ length: 50 }, (_, i) => ({ ids: [`P${i + 1}`, `S${i + 1}`, `E${i + 1}`] })) });
const volume = () => ({ edition: 'test', works: Array.from({ length: 25 }, (_, i) => i + 51).flatMap(day => ['poem', 'story', 'essay'].map(category => ({
  id: `${category[0].toUpperCase()}${day}`, day, category, title: `${category} ${day}`, author: 'A. Writer', country: 'Finland', year: '2020', minutes: 3,
  blocks: [{ type: 'paragraph', html: 'Text <script>x</script><i>here</i>.' }], sourceNote: 'Test.', editorialHold: null }))) });
const descriptions = () => Object.fromEntries(volume().works.map(w => [w.id, `What happens in ${w.title}.`]));
const existingIds = Array.from({ length: 50 }, (_, i) => ['P', 'S', 'E'].map(k => `${k}${String(i + 1).padStart(2, '0')}`)).flat();

test('Volume Three plan: 75 new texts on Days 51 to 75, Days 1 to 50 kept as stored', () => {
  const before = programme();
  const plan = planVolumeThree({ volume: volume(), descriptions: descriptions(), programme: before, existingIds });
  assert.equal(plan.works.length, 75);
  assert.equal(plan.boundaries.length, 76);
  assert.deepEqual(plan.boundaries.slice(0, 51), before.boundaries);
  assert.deepEqual(plan.dayWorkIds.slice(0, 50), before.dayWorkIds);
  assert.deepEqual(plan.dayWorkIds[50], { ids: ['P51', 'S51', 'E51'] });
  // Day 51 opens at midnight 15 November 2026 in Helsinki (22:00 UTC the day before).
  const p51 = plan.works.find(w => w.id === 'P51');
  assert.equal(new Date(p51.openAt).toISOString(), '2026-11-14T22:00:00.000Z');
  assert.equal(new Date(plan.works.find(w => w.id === 'E75').closeAt).toISOString(), '2026-12-09T22:00:00.000Z');
  assert.equal(p51.work.description, 'What happens in poem 51.');
  assert.deepEqual(Object.keys(p51.work).sort(), ['author', 'category', 'country', 'day', 'description', 'id', 'minutes', 'title', 'year']);
  // Sanitised as the first 150: no script tag in the private text.
  assert.doesNotMatch(p51.text.json, /<script>/);
  assert.match(p51.text.json, /<i>here<\/i>/);
});

test('Volume Three plan refuses a second run, a clash, a missing description and a broken day', () => {
  const run = over => () => planVolumeThree({ volume: volume(), descriptions: descriptions(), programme: programme(), existingIds, ...over });
  const stored = planVolumeThree({ volume: volume(), descriptions: descriptions(), programme: programme(), existingIds });
  assert.throws(run({ programme: { ...programme(), boundaries: stored.boundaries, dayWorkIds: stored.dayWorkIds } }), /already has 75 days/);
  assert.throws(run({ existingIds: [...existingIds, 'S60'] }), /Already in the programme: S60/);
  const missing = descriptions(); delete missing.E70;
  assert.throws(run({ descriptions: missing }), /E70: missing/);
  const dashed = descriptions(); dashed.P52 = 'One — two.';
  assert.throws(run({ descriptions: dashed }), /P52: em dash/);
  const broken = volume(); broken.works = broken.works.filter(w => w.id !== 'S53');
  assert.throws(run({ volume: broken }), /Expected 75/);
  const moved = programme(); moved.boundaries[10] += 3600000;
  assert.throws(run({ programme: moved }), /Stored boundary 10/);
});

// Volume Four on top of a stored Volume Three: a synthetic programme of 75 days.
const volumeFourWorks = () => ({ edition: 'test', works: Array.from({ length: 25 }, (_, i) => i + 76).flatMap(day => ['poem', 'story', 'essay'].map(category => ({
  id: `${category[0].toUpperCase()}${day}`, day, category, title: `${category} ${day}`, author: 'A. Writer', country: 'Finland', year: '2020', minutes: 3,
  blocks: [{ type: 'paragraph', html: 'Text <script>x</script><sup>1</sup>.' }], sourceNote: 'Test.', editorialHold: null }))) });
const volumeFourDescriptions = () => Object.fromEntries(volumeFourWorks().works.map(w => [w.id, `What happens in ${w.title}.`]));
const seventyFive = () => planVolumeThree({ volume: volume(), descriptions: descriptions(), programme: programme(), existingIds });
const seventyFiveIds = () => [...existingIds, ...volume().works.map(w => w.id)];

test('Volume Four plan: 75 new texts on Days 76 to 100, Days 1 to 75 kept as stored', () => {
  const stored = seventyFive();
  const before = { startDate, timezone, boundaries: stored.boundaries, dayWorkIds: stored.dayWorkIds };
  const plan = planVolumeFour({ volume: volumeFourWorks(), descriptions: volumeFourDescriptions(), programme: before, existingIds: seventyFiveIds() });
  assert.equal(plan.works.length, 75);
  assert.equal(plan.boundaries.length, 101);
  assert.deepEqual(plan.boundaries.slice(0, 76), before.boundaries);
  assert.deepEqual(plan.dayWorkIds.slice(0, 75), before.dayWorkIds);
  assert.deepEqual(plan.dayWorkIds[75], { ids: ['P76', 'S76', 'E76'] });
  assert.deepEqual(plan.dayWorkIds[99], { ids: ['P100', 'S100', 'E100'] });
  // Day 76 opens at midnight 10 December 2026 in Helsinki (22:00 UTC the day before);
  // Day 100 is 3 January 2027 and closes at the midnight after it.
  const p76 = plan.works.find(w => w.id === 'P76');
  assert.equal(new Date(p76.openAt).toISOString(), '2026-12-09T22:00:00.000Z');
  assert.equal(new Date(plan.works.find(w => w.id === 'E100').closeAt).toISOString(), '2027-01-03T22:00:00.000Z');
  assert.equal(p76.work.description, 'What happens in poem 76.');
  assert.deepEqual(Object.keys(p76.work).sort(), ['author', 'category', 'country', 'day', 'description', 'id', 'minutes', 'title', 'year']);
  assert.doesNotMatch(p76.text.json, /<script>/);
  assert.match(p76.text.json, /<sup>1<\/sup>/);
});

test('Volume Four plan refuses a programme without Volume Three, a second run, a clash and Volume Three ids', () => {
  const stored = seventyFive();
  const before = () => ({ startDate, timezone, boundaries: [...stored.boundaries], dayWorkIds: [...stored.dayWorkIds] });
  const run = over => () => planVolumeFour({ volume: volumeFourWorks(), descriptions: volumeFourDescriptions(), programme: before(), existingIds: seventyFiveIds(), ...over });
  assert.throws(run({ programme: programme() }), /Expected 76 boundaries \(75 days\), found 51/);
  const four = planVolumeFour({ volume: volumeFourWorks(), descriptions: volumeFourDescriptions(), programme: before(), existingIds: seventyFiveIds() });
  assert.throws(run({ programme: { ...before(), boundaries: four.boundaries, dayWorkIds: four.dayWorkIds } }), /already has 100 days: Volume Four is stored/);
  assert.throws(run({ existingIds: [...seventyFiveIds(), 'S80'] }), /Already in the programme: S80/);
  assert.throws(run({ volume: volume(), descriptions: descriptions() }), /Day 76 needs one poem, one story and one essay; found nothing/);
  const missing = volumeFourDescriptions(); delete missing.E100;
  assert.throws(run({ descriptions: missing }), /E100: missing/);
});

// Volume Five on top of a stored Volume Four, a few days at a time.
const fiveWorks = days => ({ edition: 'test', works: days.flatMap(day => ['poem', 'story', 'essay'].map(category => ({
  id: `${category[0].toUpperCase()}${day}`, day, category, title: `${category} ${day}`, author: 'A. Writer', country: 'Finland', year: '2020', minutes: 3,
  blocks: [{ type: 'paragraph', html: 'Text <script>x</script>.' }], sourceNote: 'Test.', editorialHold: null }))) });
const fiveDescriptions = () => Object.fromEntries(fiveWorks(range(101, 125)).works.map(w => [w.id, `What happens in ${w.title}.`]));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const hundred = () => {
  const three = seventyFive();
  const four = planVolumeFour({ volume: volumeFourWorks(), descriptions: volumeFourDescriptions(), existingIds: seventyFiveIds(),
    programme: { startDate, timezone, boundaries: three.boundaries, dayWorkIds: three.dayWorkIds } });
  return { startDate, timezone, boundaries: four.boundaries, dayWorkIds: four.dayWorkIds };
};
const hundredIds = () => [...seventyFiveIds(), ...volumeFourWorks().works.map(w => w.id)];
const five = (days, over = {}) => planVolumeFive({ volume: fiveWorks(days), descriptions: fiveDescriptions(), programme: hundred(), existingIds: hundredIds(), ...over });

test('Volume Five plan: all 25 days at once, each opening at its own Helsinki midnight', () => {
  const before = hundred(), plan = five(range(101, 125));
  assert.equal(plan.works.length, 75);
  assert.equal(plan.boundaries.length, 126);
  assert.deepEqual(plan.boundaries.slice(0, 101), before.boundaries);
  assert.deepEqual(plan.dayWorkIds.slice(0, 100), before.dayWorkIds);
  assert.deepEqual(plan.dayWorkIds[124], { ids: ['P125', 'S125', 'E125'] });
  // Day 101 is 4 January 2027, Day 125 is 28 January (Helsinki is UTC+2 then).
  for (const w of plan.works) {
    assert.equal(new Date(w.openAt).toISOString(), new Date(Date.parse('2027-01-03T22:00:00Z') + (w.day - 101) * 86400000).toISOString());
    assert.equal(w.closeAt - w.openAt, 86400000);
  }
  assert.doesNotMatch(plan.works[0].text.json, /<script>/);
});

test('Volume Five plan: in parts, the same programme as at once; days already stored are left alone', () => {
  const whole = five(range(101, 125)), first = five(range(101, 109));
  assert.equal(first.works.length, 27);
  assert.equal(first.boundaries.length, 110);
  const programme = { startDate, timezone, boundaries: first.boundaries, dayWorkIds: first.dayWorkIds };
  const existingIds = [...hundredIds(), ...first.works.map(w => w.id)];
  // The next export may hold only the new days, or every day so far.
  for (const days of [range(110, 125), range(101, 125)]) {
    const rest = five(days, { programme, existingIds });
    assert.deepEqual(rest.works.map(w => w.day), range(110, 125).flatMap(d => [d, d, d]));
    assert.deepEqual([rest.boundaries, rest.dayWorkIds], [whole.boundaries, whole.dayWorkIds]);
    assert.deepEqual([...first.works, ...rest.works], whole.works);
  }
  assert.throws(() => five(range(101, 109), { programme, existingIds }), /Nothing to add: the programme already has Days 1 to 109/);
  assert.throws(() => five(range(111, 125), { programme, existingIds }), /Day 110 comes next/);
});

test('Volume Five plan refuses a gap, a foreign day, a short day, a missing description and a programme without Volume Four', () => {
  assert.throws(() => five(range(110, 117)), /Day 101 comes next/);
  assert.throws(() => five([101, 102, 104]), /Day 101 comes next; the export has Days 101, 102, 104/);
  assert.throws(() => five([100, 101]), /Not a day of Volume Five: 100/);
  const short = fiveWorks([101, 102]); short.works.pop();
  assert.throws(() => five([], { volume: short }), /Expected 6 distinct Volume Five works, found 5/);
  const missing = fiveDescriptions(); delete missing.E102;
  assert.throws(() => five([101, 102], { descriptions: missing }), /E102: missing/);
  assert.throws(() => five([101], { existingIds: [...hundredIds(), 'P101'] }), /Already in the programme: P101/);
  const three = seventyFive();
  assert.throws(() => five([101], { programme: { startDate, timezone, boundaries: three.boundaries, dayWorkIds: three.dayWorkIds } }), /follows Day 100; the programme has 75 days/);
});

test('a stand-in export is recognised by its mark or by any one of its descriptions', () => {
  assert.equal(isStandIn({ standIn: true, works: [] }, {}, []), true);
  assert.equal(isStandIn({ works: [] }, { P101: 'STAND-IN description for 101-poem, for tests only.' }, ['P101']), true);
  assert.equal(isStandIn({ works: [] }, { P101: 'A spider, a moth and a flower.' }, ['P101']), false);
});
