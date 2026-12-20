// The programme's length and its volumes, 25 days each: Volumes One and Two are
// the first fifty days, Volume Three adds days 51 to 75 (November 2026), Volume
// Four days 76 to 100 (December 2026) and Volume Five days 101 to 125 (January
// 2027). The length comes from the programme document:
// `boundaries` holds one midnight per day plus the end of the last day, so 51
// boundaries make 50 days, 76 make 75, 101 make 100 and 126 make 125. Until a
// volume is stored (scripts/seed-volume-three.mjs, -four.mjs, -five.mjs), the
// app shows the days before it; Volume Five can be stored a few days at a time.
// `colour` is the colour in words; the shades are in public/style.css (--v2 to
// --v5; Volume One keeps the original green).
export const VOLUME_ONE = { name: 'Volume One', firstDay: 1, lastDay: 25, key: 'v1', short: 'Vol. 1', colour: 'green' };
export const VOLUME_TWO = { name: 'Volume Two', firstDay: 26, lastDay: 50, key: 'v2', short: 'Vol. 2', colour: 'ochre' };
export const VOLUME_THREE = { name: 'Volume Three', firstDay: 51, lastDay: 75, key: 'v3', short: 'Vol. 3', colour: 'blue' };
export const VOLUME_FOUR = { name: 'Volume Four', firstDay: 76, lastDay: 100, key: 'v4', short: 'Vol. 4', colour: 'plum' };
export const VOLUME_FIVE = { name: 'Volume Five', firstDay: 101, lastDay: 125, key: 'v5', short: 'Vol. 5', colour: 'teal' };
// Every volume, in order: the one list the seal, the grids, the axis and the legend are drawn from.
export const VOLUMES = [VOLUME_ONE, VOLUME_TWO, VOLUME_THREE, VOLUME_FOUR, VOLUME_FIVE];
// The most texts a member can check off, react to or rank: 125 days of three.
// firestore/daily-dose.rules repeats it (completions, seen, rankings).
export const MAX_TEXTS = 375;
export const programmeDays = p => Array.isArray(p?.boundaries) && p.boundaries.length > 1 ? p.boundaries.length - 1 : 50;
export const volumeOf = day => VOLUMES.find(v => day >= v.firstDay && day <= v.lastDay) ?? null;
// The volumes a programme of `days` days reaches, in order.
export const volumesIn = days => VOLUMES.filter(v => days >= v.firstDay);
// The grids have a column for the row's letter, then one per day, with a narrow
// empty track between two volumes. `startsAfterGap` says before which days that
// track stands; `gridColumn` is a day's grid column; `gridTracks` is the CSS
// grid-template-columns of a programme of `days` days.
export const startsAfterGap = day => VOLUMES.some((v, i) => i > 0 && v.firstDay === day);
export const gridColumn = day => day + 1 + VOLUMES.filter((v, i) => i > 0 && day >= v.firstDay).length;
export const gridTracks = days => `1.1rem ${volumesIn(days).map(v =>
  `repeat(${Math.min(v.lastDay, days) - v.firstDay + 1}, minmax(0, 1fr))`).join(' .25rem ')}`;
