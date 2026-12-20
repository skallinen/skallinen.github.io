import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, parseQuery, matches } from '../client/search.mjs';

const w = { day: 12, title: 'The Road Not Taken', author: 'Robert Frost' };
const o = { day: 3, title: 'Én', author: 'Oskar Nyström' };
test('search: by day number, title and author, case and accents ignored, every word must be found', () => {
  assert.equal(fold(' Nyström  ÉN '), 'nystrom en');
  for (const q of ['12', 'day 12', 'Day 012', 'd12']) assert.ok(matches(w, parseQuery(q)), q);
  assert.ok(!matches(w, parseQuery('1')));
  assert.ok(matches(w, parseQuery('frost road')));
  assert.ok(matches(w, parseQuery('ROAD')));
  assert.ok(!matches(w, parseQuery('frost sea')));
  assert.ok(matches(o, parseQuery('nystrom')));
  assert.ok(matches(o, parseQuery('en')));
  assert.ok(matches(w, parseQuery('frost 12')));
  assert.ok(!matches(w, parseQuery('frost 13')));
  assert.equal(parseQuery('   '), null);
  assert.ok(matches(w, null));
});
