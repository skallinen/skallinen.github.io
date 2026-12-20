// Search (SPEC.md, "Search"): which texts a typed query keeps. Pure; the
// new app has the same rules (daily-dose-app, src/dose/search.cljd).
// Tested in test/search.test.mjs.
//
// By day number, title and author, never inside the texts. Case and accents
// do not matter ("nystrom" finds Nyström). "12" or "day 12" keeps Day 12;
// otherwise every word must be found in the title or the author, and a word
// that is a number may instead be the day. Only texts the reader can open
// are ever searched: the app passes no others.

export const fold = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/ß/g, 'ss').replace(/[’‘`´]/g, "'").replace(/\s+/g, ' ').trim();

export function parseQuery(q) {
  const f = fold(q);
  if (!f) return null;
  const day = f.match(/^(?:day|d)\s*0*(\d{1,3})$/) || f.match(/^0*(\d{1,3})$/);
  if (day) return { day: Number(day[1]) };
  return { words: f.split(' ') };
}

export function matches(w, query) {
  if (!query) return true;
  if (query.day != null) return w.day === query.day;
  const hay = fold(`${w.title ?? ''} ${w.author ?? ''}`);
  return query.words.every(x => hay.includes(x) || (/^\d+$/.test(x) && Number(x) === w.day));
}
