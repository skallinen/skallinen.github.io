// The programme's length and its volumes. Days 1 to 50 are Volumes One and
// Two; Volume Three adds days 51 to 75 (November 2026), Volume Four days 76 to
// 100 (December 2026) and Volume Five days 101 to 125 (January 2027). The length comes from the programme document:
// `boundaries` holds one midnight per day plus the end of the last day, so 51
// boundaries make 50 days, 76 make 75, 101 make 100 and 126 make 125. Until a
// volume is stored (scripts/seed-volume-three.mjs, -four.mjs, -five.mjs), the
// app shows the days before it; Volume Five can be stored a few days at a time.
export const VOLUME_THREE = { name: 'Volume Three', firstDay: 51, lastDay: 75, key: 'v3', short: 'Vol. 3' };
export const VOLUME_FOUR = { name: 'Volume Four', firstDay: 76, lastDay: 100, key: 'v4', short: 'Vol. 4' };
export const VOLUME_FIVE = { name: 'Volume Five', firstDay: 101, lastDay: 125, key: 'v5', short: 'Vol. 5' };
// The volumes after the first fifty days, each drawn in its own colour.
export const LATER_VOLUMES = [VOLUME_THREE, VOLUME_FOUR, VOLUME_FIVE];
// The most texts a member can check off, react to or rank: 125 days of three.
// firestore/daily-dose.rules repeats it (completions, seen, rankings).
export const MAX_TEXTS = 375;
export const programmeDays = p => Array.isArray(p?.boundaries) && p.boundaries.length > 1 ? p.boundaries.length - 1 : 50;
export const volumeOf = day => LATER_VOLUMES.find(v => day >= v.firstDay && day <= v.lastDay) ?? null;
export const volumeThree = day => day >= VOLUME_THREE.firstDay && day <= VOLUME_THREE.lastDay;
export const volumeFour = day => day >= VOLUME_FOUR.firstDay && day <= VOLUME_FOUR.lastDay;
