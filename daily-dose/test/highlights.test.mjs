import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainOf, blockText, workText, makeHighlight, locate, placed, byText, byDate, quoteCopy, newHighlightId, validHighlight,
  emptyCopy, addLocal, noteLocal, removeLocal, mergeServer, pendingIds, trimRange } from '../client/highlights.mjs';

const blocks = [
  { type: 'paragraph', html: 'It was a <i>dark</i> &amp; stormy night.<br>Rain fell.' },
  { type: 'space' },
  { lines: [{ html: 'Whose woods these are' }, { html: 'I think I&#39;m sure.' }] },
  { type: 'table', rows: [['a', 'b']] },
  { type: 'heading', html: 'II' },
];

test('plain text: tags dropped, br a line break, entities decoded, verse lines joined by a line break', () => {
  assert.equal(plainOf('a <b>b</b> &lt;c&gt; &#x41;&#66; &nbsp;x<br/>y < z'), 'a b <c> AB \u00a0x\ny < z');
  assert.equal(blockText(blocks[2]), "Whose woods these are\nI think I'm sure.");
  assert.equal(blockText(blocks[3]), '');
  assert.equal(plainOf('&#x1F600;!'), '\u{1F600}!');   // an astral entity is one character, two code units, as on the page and in Dart
  const { text, starts } = workText(blocks);
  assert.equal(text, "It was a dark & stormy night.\nRain fell.\n\n\n\nWhose woods these are\nI think I'm sure.\n\n\n\nII");
  assert.deepEqual(starts.map(s => text.slice(s, s + 2)), ['It', '\n\n', 'Wh', '\n\n', 'II']);
});

test('a highlight: trimmed, with quote and context, valid, found again', () => {
  const { text } = workText(blocks);
  const s = text.indexOf('dark') - 1, e = text.indexOf('night') + 5;
  const h = makeHighlight({ id: 'abcdefgh12', uid: 'u', club: 'c', work: 'P01', day: 1, text, start: s, end: e, at: 1000 });
  assert.equal(h.quote, 'dark & stormy night');
  assert.equal(h.prefix, 'It was a ');
  assert.ok(h.suffix.startsWith('.\nRain'));
  assert.ok(validHighlight(h));
  assert.deepEqual(locate(text, h), { start: h.start, end: h.end });
  assert.equal(makeHighlight({ id: 'x', text, start: 3, end: 3, at: 0 }), null);
  assert.equal(trimRange(' a ', 0, 3).start, 1);
  assert.deepEqual(trimRange('the quick brown fox', 6, 12), { start: 4, end: 15 });   // "ick br" -> "quick brown"
  assert.deepEqual(trimRange('don’t stop', 2, 4), { start: 0, end: 5 });
  assert.deepEqual(trimRange('a, b', 0, 2), { start: 0, end: 2 });
});

test('locate: a corrected text moves the highlight to its quote, the best surroundings win, a lost quote is null', () => {
  const text = 'the sea, the sea, and the sea again';
  const h = makeHighlight({ id: 'abcdefgh12', uid: 'u', club: 'c', work: 'P01', day: 1, text, start: 18, end: 33, at: 1 });
  assert.equal(h.quote, 'and the sea again');   // widened to the whole word
  const moved = 'Oh, ' + text;
  assert.deepEqual(locate(moved, h), { start: 22, end: 39 });
  const second = makeHighlight({ id: 'abcdefgh13', uid: 'u', club: 'c', work: 'P01', day: 1, text, start: 9, end: 16, at: 2 });
  assert.equal(second.quote, 'the sea');
  assert.deepEqual(locate('XX' + text, second), { start: 11, end: 18 });
  assert.equal(locate('nothing here', h), null);
  assert.deepEqual(placed(text, [h, second]).map(x => x.h.id), ['abcdefgh13', 'abcdefgh12']);
});

test('quotes page: by text in reading order, by date newest first, copy carries author and title', () => {
  const works = new Map([['P02', { day: 2, category: 'poem' }], ['S01', { day: 1, category: 'story', author: 'A. Writer', title: 'Tale' }], ['P01', { day: 1, category: 'poem' }]]);
  const hs = [{ id: '1', work: 'P02', start: 5, at: 3 }, { id: '2', work: 'S01', start: 9, at: 1 }, { id: '3', work: 'S01', start: 2, at: 5 }, { id: '4', work: 'P01', start: 0, at: 2 }];
  assert.deepEqual(byText(hs, works).map(g => [g.work, g.items.map(h => h.id)]), [['P01', ['4']], ['S01', ['3', '2']], ['P02', ['1']]]);
  assert.deepEqual(byDate(hs).map(h => h.id), ['3', '1', '4', '2']);
  assert.equal(quoteCopy({ quote: 'Hello', note: '' }, works.get('S01')), '“Hello”\nA. Writer, Tale');
  assert.equal(quoteCopy({ quote: 'Hello', note: ' mine ' }, {}), '“Hello”\n\nMy note: mine');
  assert.match(newHighlightId(), /^[A-Za-z0-9_-]{20}$/);
});

test('the copy on this device: unsent changes survive the server list; a removed unsent one never reaches it', () => {
  const h = { id: 'abcdefgh12', v: 1, work: 'P01', day: 1, start: 0, end: 4, quote: 'Rain', note: '', at: 1 };
  let c = addLocal(emptyCopy(), h);
  c = noteLocal(c, h.id, 'wet');
  assert.deepEqual(c.queue, [{ op: 'create', id: h.id }]);
  assert.equal(c.items[h.id].note, 'wet');
  assert.deepEqual(Object.keys(mergeServer(c, []).items), [h.id]);
  assert.deepEqual(removeLocal(c, h.id).queue, []);
  const sent = { ...c, queue: [] };
  assert.deepEqual(noteLocal(sent, h.id, 'x').queue, [{ op: 'note', id: h.id }]);
  const gone = removeLocal(sent, h.id);
  assert.deepEqual(gone.queue, [{ op: 'delete', id: h.id }]);
  assert.deepEqual(mergeServer(gone, [h]).items, {});
  assert.deepEqual([...pendingIds(gone)], [h.id]);
  const other = { ...h, id: 'zzzzzzzz99' };
  assert.deepEqual(Object.keys(mergeServer(sent, [other]).items), ['zzzzzzzz99']);
});
