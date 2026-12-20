// Highlights (SPEC.md, "Highlights"). Pure helpers, no DOM and no Firebase:
// the one shape and the one way of counting places, shared with the new app
// (daily-dose-app, src/dose/highlights.cljd and docs/data-contract.md).
// Tested in test/highlights.test.mjs.
//
// A place in a text is a pair of character offsets (UTF-16 code units, as in
// JavaScript and Dart) into the text's plain text:
//   plain text of a work = its blocks' plain texts joined with "\n\n";
//   a block with `lines` (verse) = each line's plain text joined with "\n";
//   a table or a space = "" (it still takes its place in the join);
//   any other block = the plain text of its `html`;
//   plain text of html = tags removed, <br> as "\n", entities decoded.
// Next to the offsets a highlight keeps its quote and up to 32 characters
// before and after it, so it can be found again if a text is ever corrected.

export const HIGHLIGHT_V = 1;
export const CONTEXT = 32;
export const NOTE_MAX = 2000;
export const QUOTE_MAX = 20000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
export function unescape(s) {
  return String(s ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e] ?? whole);
}
// Same reading as dose.blocks/runs in the new app: a piece is a tag, a run of
// text, or a lone "<"; br is a line break, every other tag is dropped.
export function plainOf(html) {
  let out = '';
  for (const p of String(html ?? '').match(/<[^>]*>|[^<]+|</g) || []) {
    if (p.startsWith('<') && p.endsWith('>') && p.length > 1) {
      if (p.replace(/[<>/\s]/g, '').toLowerCase().startsWith('br')) out += '\n';
    } else out += unescape(p);
  }
  return out;
}
export function blockText(block) {
  if (!block || block.type === 'table' || block.type === 'space') return '';
  if (Array.isArray(block.lines)) return block.lines.map(l => plainOf(l?.html)).join('\n');
  return plainOf(block.html);
}
// The plain text and where each block starts in it.
export function workText(blocks = []) {
  const starts = [], parts = [];
  let at = 0;
  blocks.forEach((b, i) => {
    if (i) at += 2;
    starts.push(at);
    const t = blockText(b);
    parts.push(t);
    at += t.length;
  });
  return { text: parts.join('\n\n'), starts };
}

// A fresh document id: 20 characters of A-Za-z0-9_- from a secure source.
export function newHighlightId(random = n => crypto.getRandomValues(new Uint8Array(n))) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return [...random(20)].map(b => abc[b & 63]).join('');
}

// Offsets trimmed of white space at both ends and widened to whole words (a
// selection that starts or ends inside a word takes the whole word, as a
// finger rarely lands exactly); null when nothing is left.
const WORD = /[\p{L}\p{N}\p{M}'’-]/u;
export function trimRange(text, start, end) {
  let s = Math.max(0, Math.min(start, end)), e = Math.min(text.length, Math.max(start, end));
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  if (e <= s) return null;
  while (s > 0 && WORD.test(text[s - 1]) && WORD.test(text[s])) s--;
  while (e < text.length && WORD.test(text[e]) && WORD.test(text[e - 1])) e++;
  return { start: s, end: e };
}

// The document to store, without the two server times (createdAt, updatedAt).
export function makeHighlight({ id, uid, club, work, day, text, start, end, at, note = '' }) {
  const r = trimRange(text, start, end);
  if (!r || r.end - r.start > QUOTE_MAX) return null;
  return { id, v: HIGHLIGHT_V, uid, club, work, day, start: r.start, end: r.end,
    quote: text.slice(r.start, r.end), prefix: text.slice(Math.max(0, r.start - CONTEXT), r.start),
    suffix: text.slice(r.end, r.end + CONTEXT), note: String(note).slice(0, NOTE_MAX), at: Math.round(at) };
}
// The fields a highlight document holds (the id is the document's own).
export const HIGHLIGHT_FIELDS = ['v', 'uid', 'club', 'work', 'day', 'start', 'end', 'quote', 'prefix', 'suffix', 'note', 'at'];
export function validHighlight(h) {
  return !!h && typeof h.id === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(h.id) && h.v === HIGHLIGHT_V
    && typeof h.work === 'string' && Number.isInteger(h.day) && Number.isInteger(h.start) && Number.isInteger(h.end)
    && h.start >= 0 && h.end > h.start && typeof h.quote === 'string' && h.quote.length > 0
    && typeof h.note === 'string' && Number.isFinite(h.at);
}

// Where a highlight is in the text as it is now: its own offsets when the
// quote is still there, else the occurrence of the quote whose surroundings
// agree best (then nearest the old place); null when the quote is gone.
export function locate(text, h) {
  if (!h?.quote) return null;
  if (text.slice(h.start, h.end) === h.quote) return { start: h.start, end: h.end };
  const found = [];
  for (let i = text.indexOf(h.quote); i >= 0; i = text.indexOf(h.quote, i + 1)) found.push(i);
  if (!found.length) return null;
  const agree = (a, b, fromEnd) => { let n = 0; while (n < a.length && n < b.length && (fromEnd ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n++; return n; };
  const score = i => agree(text.slice(Math.max(0, i - CONTEXT), i), h.prefix || '', true) + agree(text.slice(i + h.quote.length, i + h.quote.length + CONTEXT), h.suffix || '', false);
  found.sort((a, b) => score(b) - score(a) || Math.abs(a - h.start) - Math.abs(b - h.start));
  return { start: found[0], end: found[0] + h.quote.length };
}

// The highlights of one text, located, in reading order; overlapping ones are
// all kept (each is drawn; the newest is on top).
export function placed(text, list) {
  return list.map(h => ({ h, at: locate(text, h) })).filter(x => x.at).sort((a, b) => a.at.start - b.at.start || a.h.at - b.h.at);
}

// For the Quotes page. `works`: id -> { day, title, author, category }.
const KIND = { poem: 0, story: 1, essay: 2 };
export function byText(list, works = new Map()) {
  const groups = new Map();
  for (const h of list) { if (!groups.has(h.work)) groups.set(h.work, []); groups.get(h.work).push(h); }
  const order = id => { const w = works.get(id); return [w?.day ?? Infinity, KIND[w?.category] ?? 3, id]; };
  return [...groups].sort(([a], [b]) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0); })
    .map(([work, items]) => ({ work, items: items.sort((a, b) => a.start - b.start || a.at - b.at) }));
}
export const byDate = list => [...list].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));

// What Copy puts on the clipboard: the quote, then who wrote it, where.
export function quoteCopy(h, w) {
  const by = [w?.author, w?.title].filter(Boolean).join(', ');
  return `“${h.quote}”${by ? `\n${by}` : ''}${h.note?.trim() ? `\n\nMy note: ${h.note.trim()}` : ''}`;
}

// ---------- the copy on this device and the queue of unsent changes
// Kept in localStorage per member and club: { v: 1, items: { id: highlight },
// queue: [{ op: 'create' | 'note' | 'delete', id }] }. Every change is
// written here first, so a highlight made offline survives a reload and is
// sent when the server can be reached.
export function emptyCopy() { return { v: 1, items: {}, queue: [] }; }
export function usableHighlightCopy(c) {
  return c?.v === 1 && c.items && typeof c.items === 'object' && Array.isArray(c.queue) ? c : emptyCopy();
}
export function addLocal(copy, h) {
  return { ...copy, items: { ...copy.items, [h.id]: h }, queue: [...copy.queue, { op: 'create', id: h.id }] };
}
export function noteLocal(copy, id, note) {
  const h = copy.items[id];
  if (!h) return copy;
  const waiting = copy.queue.some(q => q.id === id && (q.op === 'create' || q.op === 'note'));
  return { ...copy, items: { ...copy.items, [id]: { ...h, note: String(note).slice(0, NOTE_MAX) } },
    queue: waiting ? copy.queue : [...copy.queue, { op: 'note', id }] };
}
export function removeLocal(copy, id) {
  const items = { ...copy.items };
  delete items[id];
  const unsent = copy.queue.some(q => q.id === id && q.op === 'create');
  const queue = copy.queue.filter(q => q.id !== id);
  return { ...copy, items, queue: unsent ? queue : [...queue, { op: 'delete', id }] };
}
// The server's list with this device's unsent changes on top.
export function mergeServer(copy, serverList) {
  const items = Object.fromEntries(serverList.filter(validHighlight).map(h => [h.id, h]));
  for (const q of copy.queue) {
    if (q.op === 'delete') delete items[q.id];
    else if (copy.items[q.id]) items[q.id] = copy.items[q.id];
  }
  return { ...copy, items };
}
export const pendingIds = copy => new Set(copy.queue.map(q => q.id));
