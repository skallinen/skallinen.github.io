import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, collection, collectionGroup, getDoc, getDocs, setDoc, updateDoc, deleteField, deleteDoc, writeBatch, serverTimestamp, arrayUnion, arrayRemove, Timestamp, query, where } from 'firebase/firestore';
import { scheduleDates } from '../client/calendar.mjs';
import { createFirestoreBackend } from '../client/firestore.mjs';

const projectId = 'demo-daily-dose';
let env;
const base = 'dailyDose/club';
const wrapped = fragment => `rules_version = '2'; service cloud.firestore { match /databases/{database}/documents {
  match /clubs/{club} { allow read: if request.auth != null; match /members/{uid} { allow read: if request.auth != null; } }
  ${fragment}
}}`;
const fullRules = wrapped(readFileSync(new URL('../firestore/daily-dose.rules', import.meta.url), 'utf8'));
// The fragment as it was live from 26.11. to the go-live of own pace (its cap of 375 from 20.12.2026).
const rulesBeforeOwnPace = wrapped(readFileSync(new URL('./before-own-pace.rules', import.meta.url), 'utf8'));
before(async () => { env = await initializeTestEnvironment({ projectId, firestore: { host: '127.0.0.1', port: 8189, rules: fullRules } }); });
after(async () => { await env?.cleanup(); });
const db = uid => uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore();
const rowRef = (d, w, u) => doc(d, `${base}/works/${w}/reads/${u}`);
const workRef = (d, w) => doc(d, `${base}/works/${w}`);
const gateRef = (d, w) => doc(d, `${base}/gates/${w}`);
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore(), now = Date.now();
    await setDoc(doc(d, 'clubs/club'), { name: 'Test club', member_uids: ['alice','bob','cara'] });
    for (const u of ['alice','bob','cara']) await setDoc(doc(d, `clubs/club/members/${u}`), { display_name: u });
    await setDoc(doc(d, base), { organizerUids: ['alice'], participantUids: ['alice','bob','cara'], startDate: '2026-01-01', timezone: 'Europe/Helsinki', boundaries: [Timestamp.fromMillis(now - 86400000)], dayWorkIds: [{ ids: ['today','past','future'] }] });
    for (const [id, open, close] of [['today', now - 3600000, now + 3600000], ['past', now - 86400000, now - 3600000], ['future', now + 86400000, now + 172800000]]) {
      await setDoc(workRef(d, id), { id, day: 1, openAt: Timestamp.fromMillis(open), closeAt: Timestamp.fromMillis(close), revealedAt: null });
      await setDoc(gateRef(d, id), { pending: [], actor: null, updatedAt: null });
      await setDoc(doc(d, `${base}/texts/${id}`), { json: '{"title":"PRIVATE MANUSCRIPT"}' });
    }
  });
});
async function action(uid, work, status, joined = true) {
  const d = db(uid), ref = rowRef(d, work, uid), old = await getDoc(ref);
  let row = old.exists() ? { ...old.data(), status } : { status, startedAt: serverTimestamp(), completedAt: null, joinedOnDay: joined, comment: '', commentAt: null };
  if (status === 'done') row.completedAt = serverTimestamp();
  row.updatedAt = serverTimestamp();
  return setDoc(ref, row);
}
test('unauthenticated and nonmember access denied; future metadata and text stay private', async () => {
  for (const uid of [null, 'outsider']) {
    await assertFails(getDoc(doc(db(uid), base)));
    await assertFails(getDoc(doc(db(uid), `${base}/texts/today`)));
  }
  await assertSucceeds(getDoc(doc(db('alice'), `${base}/texts/today`)));
  await assertFails(getDoc(workRef(db('alice'), 'future')));
  await assertFails(getDoc(doc(db('alice'), `${base}/texts/future`)));
  await assertSucceeds(getDocs(query(collection(db('alice'), `${base}/works`), where('openAt', '>=', Timestamp.fromMillis(0)), where('openAt', '<=', Timestamp.fromMillis(Date.now() - 1000)))));
  await assertFails(getDocs(collection(db('alice'), `${base}/works`)));
});

test('descriptions: a released text\'s description is readable by members, a coming one\'s by nobody, and nobody writes them', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    for (const id of ['today', 'future']) await updateDoc(workRef(ctx.firestore(), id), { description: `PRIVATE DESCRIPTION ${id}` });
  });
  const today = await assertSucceeds(getDoc(workRef(db('bob'), 'today')));
  assert.equal(today.data().description, 'PRIVATE DESCRIPTION today');
  await assertFails(getDoc(workRef(db('bob'), 'future')));
  await assertFails(getDoc(workRef(db('outsider'), 'today')));
  const listed = await getDocs(query(collection(db('bob'), `${base}/works`), where('openAt', '>=', Timestamp.fromMillis(0)), where('openAt', '<=', Timestamp.fromMillis(Date.now() - 1000))));
  assert.ok(!listed.docs.some(d => d.id === 'future'));
  for (const uid of ['alice', 'bob']) {
    await assertFails(updateDoc(workRef(db(uid), 'today'), { description: 'Changed.' }));
    await assertFails(updateDoc(workRef(db(uid), 'future'), { description: 'Changed.' }));
  }
});

const shared = (uid, w='today') => getDocs(query(collection(db(uid),base+'/works/'+w+'/reads'),where('submittedAt','>=',Timestamp.fromMillis(0))));
async function submit(uid, work='today', comment=uid+' finished', rating=4) {
  await action(uid,work,'done',work!=='past');
  return updateDoc(rowRef(db(uid),work,uid),{comment,rating,commentAt:serverTimestamp(),submittedAt:serverTimestamp(),updatedAt:serverTimestamp()});
}
test('retired gates are inaccessible; starting a text needs no shared gate update', async () => {
  for (const uid of ['alice','bob']) {
    await assertFails(getDoc(gateRef(db(uid),'today')));
    await assertFails(updateDoc(gateRef(db(uid),'today'),{pending:[]}));
  }
  await assertSucceeds(action('bob','today','reading'));
  await assertFails(getDoc(rowRef(db('alice'),'today','bob')));
});

test('submission immediately unlocks only submitted peers; checkmarks and complete drafts do not unlock', async () => {
  await submit('bob');
  await action('cara','today','reading');
  await assertFails(shared('alice'));
  await assertFails(getDoc(rowRef(db('alice'),'today','bob')));
  await action('alice','today','done');
  const ref=rowRef(db('alice'),'today','alice');
  await updateDoc(ref,{rating:0,comment:'Private complete draft',commentAt:serverTimestamp(),updatedAt:serverTimestamp()});
  await assertFails(shared('alice'));
  await assertFails(getDoc(rowRef(db('bob'),'today','alice')));
  await updateDoc(ref,{submittedAt:serverTimestamp(),updatedAt:serverTimestamp()});
  assert.deepEqual((await shared('alice')).docs.map(d=>d.id).sort(),['alice','bob']);
  assert.equal((await getDoc(rowRef(db('alice'),'today','bob'))).data().comment,'bob finished');
  await assertFails(getDoc(rowRef(db('alice'),'today','cara')));
  await assertFails(getDocs(collection(db('alice'),base+'/works/today/reads')));
  await assertFails(shared('cara'));
  await assertFails(shared('alice','past'));
  await assertFails(updateDoc(workRef(db('alice'),'today'),{revealedAt:serverTimestamp()}));
});

// Round 2, privacy check: one member shares a response, another then writes a
// private draft on the same text. The sharer (and the organiser) must not be
// able to read that draft by get, by the reveal query or by any other query.
test('a member who has shared cannot read a later member draft by get or by any query', async () => {
  await submit('alice', 'today', "I read this at my mother's funeral. Still true: better to forget and smile.");
  await action('bob', 'today', 'done');
  const ref = rowRef(db('bob'), 'today', 'bob');
  await updateDoc(ref, { rating: 5, comment: "I read this at my mother's funeral. Still true.", commentAt: serverTimestamp(), updatedAt: serverTimestamp() });
  const reads = d => collection(d, `${base}/works/today/reads`);
  for (const reader of ['alice', 'cara']) {
    await assertFails(getDoc(rowRef(db(reader), 'today', 'bob')));
    await assertFails(getDocs(reads(db(reader))));
    await assertFails(getDocs(query(reads(db(reader)), where('status', '==', 'done'))));
    await assertFails(getDocs(query(reads(db(reader)), where('comment', '>=', ''))));
    await assertFails(getDocs(query(reads(db(reader)), where('submittedAt', '==', null))));
  }
  // The sharer's reveal query returns only submitted rows: her own.
  assert.deepEqual((await shared('alice')).docs.map(d => d.id), ['alice']);
  // Bob's own row is readable to him; Alice's shared row is not, until he finishes.
  await assertSucceeds(getDoc(ref));
  await assertFails(getDoc(rowRef(db('bob'), 'today', 'alice')));
});

test('old revealed flags and midnight grant no access; catch-up submission works independently', async () => {
  await env.withSecurityRulesDisabled(ctx=>updateDoc(workRef(ctx.firestore(),'past'),{revealedAt:Timestamp.now()}));
  await assertFails(shared('alice','past'));
  await assertSucceeds(submit('alice','past'));
  assert.equal((await shared('alice','past')).size,1);
  await assertFails(shared('bob','past'));
  await assertFails(action('bob','past','done',true));
  await assertFails(action('bob','future','done',false));
});

test('submission requires valid stars and a nonblank Unicode comment; timestamps and other owners protected', async () => {
  await action('bob','today','done');
  const ref=rowRef(db('bob'),'today','bob');
  const changes={submittedAt:serverTimestamp(),updatedAt:serverTimestamp()};
  await assertFails(updateDoc(ref,changes));
  await updateDoc(ref,{rating:0,updatedAt:serverTimestamp()});
  await assertFails(updateDoc(ref,changes));
  for(const comment of ['','   ','\n\t','🙂'.repeat(141)]) {
    await assertFails(updateDoc(ref,{...changes,comment,commentAt:serverTimestamp()}));
  }
  await assertSucceeds(updateDoc(ref,{...changes,comment:'🙂'.repeat(140),commentAt:serverTimestamp()}));
  await assertFails(updateDoc(ref,{submittedAt:Timestamp.fromMillis(100),updatedAt:serverTimestamp()}));
  await assertFails(updateDoc(ref,{completedAt:Timestamp.fromMillis(100),updatedAt:serverTimestamp()}));
  await assertFails(updateDoc(ref,{uid:'alice',updatedAt:serverTimestamp()}));
  await assertFails(updateDoc(rowRef(db('alice'),'today','bob'),{rating:5,updatedAt:serverTimestamp()}));
  await assertFails(updateDoc(doc(db('alice'),base+'/texts/today'),{json:'altered'}));
});

test('unread revokes access and peer visibility, preserves drafts, and recheck cannot backdate', async () => {
  await submit('alice'); await submit('bob');
  const ref=rowRef(db('bob'),'today','bob'),before=(await getDoc(ref)).data();
  await assertSucceeds(updateDoc(ref,{status:'reading',completedAt:null,submittedAt:null,updatedAt:serverTimestamp()}));
  await assertFails(shared('bob'));
  assert.deepEqual((await shared('alice')).docs.map(d=>d.id),['alice']);
  const unread=(await getDoc(ref)).data();
  assert.equal(unread.comment,before.comment); assert.equal(unread.rating,before.rating);
  await assertFails(updateDoc(ref,{status:'done',completedAt:before.completedAt,updatedAt:serverTimestamp()}));
  await action('bob','today','done');
  await assertFails(shared('bob'));
  await updateDoc(ref,{submittedAt:serverTimestamp(),updatedAt:serverTimestamp()});
  assert.equal((await shared('bob')).size,2);
  await assertFails(action('bob','today','withdrawn'));
});

test('Undo of Mark as unread restores the original checkmark time, only its own and only for five minutes', async () => {
  await action('bob', 'today', 'done');
  const ref = rowRef(db('bob'), 'today', 'bob');
  const original = (await getDoc(ref)).data().completedAt;
  const unread = { status: 'reading', completedAt: null, submittedAt: null, updatedAt: serverTimestamp() };
  // Unread may set aside only the checkmark it clears.
  await assertFails(updateDoc(ref, { ...unread, undoCompletedAt: Timestamp.fromMillis(original.toMillis() - 86400000) }));
  await assertSucceeds(updateDoc(ref, { ...unread, undoCompletedAt: original }));
  // Restore: exactly that time, nothing else.
  const restore = at => ({ status: 'done', completedAt: at, undoCompletedAt: null, updatedAt: serverTimestamp() });
  await assertFails(updateDoc(ref, restore(Timestamp.fromMillis(original.toMillis() - 60000))));
  await assertFails(updateDoc(ref, { ...restore(original), undoCompletedAt: original }));
  await assertSucceeds(updateDoc(ref, restore(original)));
  assert.ok((await getDoc(ref)).data().completedAt.isEqual(original));
  // After five minutes Undo is gone: only a fresh checkmark.
  await assertSucceeds(updateDoc(ref, { ...unread, undoCompletedAt: original }));
  await env.withSecurityRulesDisabled(ctx => updateDoc(rowRef(ctx.firestore(), 'today', 'bob'), { updatedAt: Timestamp.fromMillis(Date.now() - 6 * 60000) }));
  await assertFails(updateDoc(ref, restore(original)));
  await assertSucceeds(updateDoc(ref, { status: 'done', completedAt: serverTimestamp(), undoCompletedAt: null, updatedAt: serverTimestamp() }));
  // A new row cannot bring its own time to restore.
  await assertFails(setDoc(rowRef(db('cara'), 'today', 'cara'), { status: 'reading', startedAt: serverTimestamp(), completedAt: null, joinedOnDay: true,
    comment: '', commentAt: null, undoCompletedAt: Timestamp.fromMillis(Date.now() - 86400000), updatedAt: serverTimestamp() }));
});

test('organiser-only atomic calendar setup; 151-write schedule batch fits rule access limits', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    await updateDoc(doc(d, base), { startDate: null, boundaries: [] });
    for (let i = 0; i < 150; i++) await setDoc(workRef(d, `w${i}`), { day: Math.floor(i / 3) + 1, openAt: null, closeAt: null, revealedAt: null });
  });
  const start = '2027-01-01', boundaries = scheduleDates(start, 'Europe/Helsinki').map(Timestamp.fromMillis);
  const values = { startDate: start, timezone: 'Europe/Helsinki', boundaries, updatedAt: serverTimestamp() };
  await assertFails(updateDoc(doc(db('bob'), base), values));
  const d = db('alice'), b = writeBatch(d);
  b.update(doc(d, base), values);
  for (let i = 0; i < 150; i++) b.update(workRef(d, `w${i}`), { openAt: boundaries[Math.floor(i / 3)], closeAt: boundaries[Math.floor(i / 3) + 1] });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(workRef(db('bob'), 'w0'), { openAt: Timestamp.fromMillis(0) }));
});
test('calendar follows local midnight through both Helsinki DST transitions', () => {
  const spring = scheduleDates('2026-03-28', 'Europe/Helsinki', Date.parse('2026-03-01'));
  const autumn = scheduleDates('2026-10-24', 'Europe/Helsinki', Date.parse('2026-03-01'));
  assert.equal(spring[2] - spring[1], 23 * 3600000);
  assert.equal(autumn[2] - autumn[1], 25 * 3600000);
});


test('ratings allow only 0–5 integers or a private cleared draft; reading/comment times remain unchanged', async () => {
  await action('bob','today','reading');
  await assertFails(updateDoc(rowRef(db('bob'),'today','bob'),{rating:5,updatedAt:serverTimestamp()}));
  await action('bob','today','done');
  const ref=rowRef(db('bob'),'today','bob'),before=(await getDoc(ref)).data();
  for(const rating of [0,5,null]) await assertSucceeds(updateDoc(ref,{rating,updatedAt:serverTimestamp()}));
  for(const rating of [-1,6,2.5,'5',false]) await assertFails(updateDoc(ref,{rating,updatedAt:serverTimestamp()}));
  await updateDoc(ref,{rating:0,comment:'Zero is valid',commentAt:serverTimestamp(),submittedAt:serverTimestamp(),updatedAt:serverTimestamp()});
  assert.ok((await getDoc(ref)).data().completedAt.isEqual(before.completedAt));
  await assertFails(updateDoc(ref,{rating:null,updatedAt:serverTimestamp()}));
  await assertSucceeds(updateDoc(ref,{rating:null,submittedAt:null,updatedAt:serverTimestamp()}));
  await assertFails(shared('bob'));
});

test('real browser adapter uses Firebase for feed, checkmark, comment, catch-up and private disclosure', { timeout: 15000 }, async () => {
  const aliceDb = db('alice'), bobDb = db('bob');
  const alice = createFirestoreBackend(null, () => ({ uid: 'alice', displayName: 'Alice' }), aliceDb._delegate);
  const bob = createFirestoreBackend(null, () => ({ uid: 'bob', displayName: 'Bob' }), bobDb._delegate);
  try {
    const clubs = await alice.request('/clubs');
    assert.equal(clubs.clubs[0].id, 'club');
    // Fixtures use a programme old enough for all three mock days; private read
    // rules still govern their individual actual openAt / closeAt timestamps.
    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore(), now = Date.now();
      await updateDoc(doc(d, base), { startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC', boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)) });
      await updateDoc(workRef(d, 'today'), { category: 'poem', title: 'Test poem', author: 'Author', country: 'Finland', year: '2026', minutes: 1 });
    });
    let f = await alice.request('/clubs/club/feed');
    assert.ok(f.days[0].works.some(w => w.id === 'today'));
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'complete' } });
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'comment', comment: 'PRIVATE ADAPTER THOUGHT' } });
    f = await alice.request('/clubs/club/feed');
    assert.equal(f.days.flatMap(d => d.works).find(w => w.id === 'today').mine.comment, 'PRIVATE ADAPTER THOUGHT');
    const original = (await getDoc(rowRef(aliceDb, 'today', 'alice'))).data();
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'rate', rating: 0 } });
    f = await alice.request('/clubs/club/feed');
    assert.equal(f.days.flatMap(d => d.works).find(w => w.id === 'today').mine.rating, 0);
    const rated = (await getDoc(rowRef(aliceDb, 'today', 'alice'))).data();
    assert.ok(rated.completedAt.isEqual(original.completedAt));
    assert.ok(rated.commentAt.isEqual(original.commentAt));
    const other = await bob.request('/clubs/club/feed');
    assert.equal(JSON.stringify(other).includes('PRIVATE ADAPTER THOUGHT'), false);
    assert.equal('collective' in other.days.flatMap(d => d.works).find(w => w.id === 'today'), false);

    const act = (client, body) => client.request('/clubs/club/works/today',{method:'POST',body});
    const ownWork = feed => feed.days.flatMap(d=>d.works).find(w=>w.id==='today');
    await act(alice,{action:'submit',comment:'PRIVATE ADAPTER THOUGHT'});
    assert.equal(ownWork(await alice.request('/clubs/club/feed')).revealed,true);
    assert.equal(ownWork(await bob.request('/clubs/club/feed')).revealed,false);
    await act(bob,{action:'complete'}); await act(bob,{action:'rate',rating:5});
    await act(bob,{action:'submit',comment:'BOB FINISHED'});
    assert.equal(ownWork(await bob.request('/clubs/club/feed')).collective.readers.length,2);
    await act(bob,{action:'unread'});
    let undone=ownWork(await bob.request('/clubs/club/feed'));
    assert.equal(undone.revealed,false); assert.equal(undone.mine.comment,'BOB FINISHED');
    await act(bob,{action:'complete'}); await act(bob,{action:'submit',comment:'BOB FINISHED'});
    assert.equal(ownWork(await bob.request('/clubs/club/feed')).collective.readers.length,2);
    // A second tab undo must discard a now-forbidden shared listener, then recover.
    await updateDoc(rowRef(bobDb,'today','bob'),{status:'reading',completedAt:null,submittedAt:null,updatedAt:serverTimestamp()});
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(ownWork(await bob.request('/clubs/club/feed')).revealed,false);
    await act(bob,{action:'complete'}); await act(bob,{action:'submit',comment:'BOB FINISHED'});
    assert.equal(ownWork(await bob.request('/clubs/club/feed')).revealed,true);
    await alice.request('/clubs/club/works/past', { method: 'POST', body: { action: 'complete' } });
    const row = (await getDoc(rowRef(aliceDb, 'past', 'alice'))).data();
    assert.equal(row.joinedOnDay, false);
    await assertFails(alice.request('/clubs/club/works/future'));
  } finally { alice.reset(); bob.reset(); }
});

const checksRef = (d, u) => doc(d, `${base}/completions/${u}`);
async function checkOff(uid, work = 'today') {
  const d = db(uid), b = writeBatch(d), old = await getDoc(checksRef(d, uid));
  const row = await getDoc(rowRef(d, work, uid)).catch(() => null);
  if (row?.exists()) b.update(rowRef(d, work, uid), { status: 'done', completedAt: serverTimestamp(), updatedAt: serverTimestamp() });
  else b.set(rowRef(d, work, uid), { status: 'done', startedAt: serverTimestamp(), completedAt: serverTimestamp(), joinedOnDay: work !== 'past', comment: '', commentAt: null, updatedAt: serverTimestamp() });
  b.set(checksRef(d, uid), { works: { ...(old.exists() ? old.data().works : {}), [work]: serverTimestamp() }, last: work });
  return b.commit();
}
test('organiser reads completion records only; members cannot read others; drafts stay with their owner', async () => {
  await assertSucceeds(checkOff('bob'));
  await updateDoc(rowRef(db('bob'), 'today', 'bob'), { rating: 2, comment: 'BOB PRIVATE DRAFT', commentAt: serverTimestamp(), updatedAt: serverTimestamp() });
  const seen = await assertSucceeds(getDoc(checksRef(db('alice'), 'bob')));
  assert.deepEqual(Object.keys(seen.data()).sort(), ['last', 'works']);
  assert.deepEqual(Object.keys(seen.data().works), ['today']);
  assert.equal(JSON.stringify(seen.data()).includes('PRIVATE'), false);
  assert.equal((await assertSucceeds(getDocs(collection(db('alice'), `${base}/completions`)))).size, 1);
  await assertFails(getDoc(checksRef(db('cara'), 'bob')));
  await assertFails(getDocs(collection(db('cara'), `${base}/completions`)));
  await assertFails(getDocs(query(collection(db('cara'), `${base}/completions`), where('last', '==', 'today'))));
  await assertSucceeds(getDoc(checksRef(db('cara'), 'cara')));
  await assertSucceeds(getDoc(checksRef(db('bob'), 'bob')));
  await assertFails(getDoc(checksRef(db('outsider'), 'bob')));
  // Nobody but the owner reads a draft, the organiser included.
  for (const uid of ['alice', 'cara']) {
    await assertFails(getDoc(rowRef(db(uid), 'today', 'bob')));
    await assertFails(getDocs(collection(db(uid), `${base}/works/today/reads`)));
  }
  await assertSucceeds(getDoc(rowRef(db('bob'), 'today', 'bob')));
});

test('completion records cannot be forged: only the owner, only matching their own checkmark', async () => {
  const ts = Timestamp.fromMillis(Date.now() - 60000);
  // Another member's record, in any shape.
  await assertFails(setDoc(checksRef(db('cara'), 'bob'), { works: { today: serverTimestamp() }, last: 'today' }));
  await assertFails(setDoc(checksRef(db('alice'), 'bob'), { works: { today: serverTimestamp() }, last: 'today' }));
  // Own record without a checkmark behind it.
  await assertFails(setDoc(checksRef(db('cara'), 'cara'), { works: { today: serverTimestamp() }, last: 'today' }));
  await action('cara', 'today', 'reading');
  await assertFails(setDoc(checksRef(db('cara'), 'cara'), { works: { today: serverTimestamp() }, last: 'today' }));
  await assertSucceeds(checkOff('cara'));
  const row = (await getDoc(rowRef(db('cara'), 'today', 'cara'))).data();
  // A different time, a second text at once, extra fields, a hidden key: all refused.
  await assertFails(updateDoc(checksRef(db('cara'), 'cara'), { 'works.today': ts, last: 'today' }));
  await assertFails(updateDoc(checksRef(db('cara'), 'cara'), { 'works.past': row.completedAt, last: 'past' }));
  await assertFails(updateDoc(checksRef(db('cara'), 'cara'), { 'works.past': row.completedAt, 'works.future': row.completedAt, last: 'past' }));
  await assertFails(updateDoc(checksRef(db('cara'), 'cara'), { rating: 5 }));
  await assertFails(setDoc(checksRef(db('cara'), 'cara'), { works: {}, last: 'today' }));
  // Rewriting the true value is harmless and allowed (legacy repair).
  await assertSucceeds(setDoc(checksRef(db('cara'), 'cara'), { works: { today: row.completedAt }, last: 'today' }));
  // Mark as unread clears it, together with the private row.
  const d = db('cara'), b = writeBatch(d);
  b.update(rowRef(d, 'today', 'cara'), { status: 'reading', completedAt: null, submittedAt: null, updatedAt: serverTimestamp() });
  b.set(checksRef(d, 'cara'), { works: {}, last: 'today' });
  await assertSucceeds(b.commit());
  await assertFails(setDoc(checksRef(db('cara'), 'cara'), { works: { today: row.completedAt }, last: 'today' }));
  // Records are never deleted, and a future text cannot be claimed.
  await assertFails(deleteDoc(checksRef(db('cara'), 'cara')));
  await assertFails(checkOff('cara', 'future'));
});

test('browser adapter writes and clears the completion record with the checkmark; organiser view is organiser-only', { timeout: 15000 }, async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore(), now = Date.now();
    await updateDoc(doc(d, base), { startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC', boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)) });
    await updateDoc(workRef(d, 'today'), { category: 'poem', title: 'Test poem', author: 'Author', country: 'Finland', year: '2026', minutes: 1 });
  });
  const alice = createFirestoreBackend(null, () => ({ uid: 'alice', displayName: 'Alice' }), db('alice')._delegate);
  const bob = createFirestoreBackend(null, () => ({ uid: 'bob', displayName: 'Bob' }), db('bob')._delegate);
  const act = (client, body) => client.request('/clubs/club/works/today', { method: 'POST', body });
  try {
    await act(bob, { action: 'complete' });
    await act(bob, { action: 'rate', rating: 3 });
    await act(bob, { action: 'comment', comment: 'BOB DRAFT' });
    const view = await alice.request('/clubs/club/organiser');
    assert.ok(view.checks.bob.today.at > 0);
    assert.equal(view.checks.bob.today.onTime, true);
    assert.deepEqual(view.roster.map(r => r.uid), ['alice', 'bob', 'cara']);
    assert.equal(JSON.stringify(view).includes('BOB DRAFT'), false);
    assert.equal(JSON.stringify(view).includes('"rating"'), false);
    await assert.rejects(bob.request('/clubs/club/organiser'));
    const first = (await getDoc(rowRef(db('bob'), 'today', 'bob'))).data().completedAt;
    await act(bob, { action: 'unread' });
    await act(bob, { action: 'restore' });
    const restored = (await getDoc(rowRef(db('bob'), 'today', 'bob'))).data();
    assert.ok(restored.completedAt.isEqual(first));
    assert.equal(restored.status, 'done');
    assert.ok((await getDoc(checksRef(db('alice'), 'bob'))).data().works.today.isEqual(first));
    await act(bob, { action: 'unread' });
    const fresh = createFirestoreBackend(null, () => ({ uid: 'alice', displayName: 'Alice' }), db('alice')._delegate);
    const after = await fresh.request('/clubs/club/organiser');
    fresh.reset();
    assert.equal(after.checks.bob?.today, undefined);
    // A legacy checkmark with no record is repaired when its owner opens the feed.
    await action('cara', 'today', 'done');
    const cara = createFirestoreBackend(null, () => ({ uid: 'cara', displayName: 'Cara' }), db('cara')._delegate);
    await cara.request('/clubs/club/feed');
    await new Promise(resolve => setTimeout(resolve, 500));
    const repaired = (await getDoc(checksRef(db('alice'), 'cara'))).data();
    assert.ok(repaired.works.today.isEqual((await getDoc(rowRef(db('cara'), 'today', 'cara'))).data().completedAt));
    cara.reset();
  } finally { alice.reset(); bob.reset(); }
});

// Reactions: one document per reacting member per text, { on: { author: [keys] }, last, updatedAt }.
const rxRef = (d, u, w = 'today') => doc(d, `${base}/works/${w}/reactions/${u}`);
const rxCol = (d, w = 'today') => collection(d, `${base}/works/${w}/reactions`);
const react = (uid, author, key, on = true, owner = uid, w = 'today') =>
  setDoc(rxRef(db(uid), owner, w), { on: { [author]: on ? arrayUnion(key) : arrayRemove(key) }, last: author, updatedAt: serverTimestamp() }, { merge: true });

test('reactions: a finished reader adds and removes her own, on others\' thoughts and her own', async () => {
  await submit('alice'); await submit('bob');
  await assertSucceeds(react('alice', 'bob', 'heart'));
  await assertSucceeds(react('alice', 'bob', 'think'));
  await assertSucceeds(react('alice', 'alice', 'laugh'));
  assert.deepEqual((await getDoc(rxRef(db('alice'), 'alice'))).data().on, { bob: ['heart', 'think'], alice: ['laugh'] });
  await assertSucceeds(react('alice', 'bob', 'heart', false));
  await assertSucceeds(react('alice', 'bob', 'heart', false));   // removing twice is harmless
  assert.deepEqual((await getDoc(rxRef(db('alice'), 'alice'))).data().on.bob, ['think']);
  // Bob, also finished, sees them.
  const seen = await assertSucceeds(getDocs(rxCol(db('bob'))));
  assert.deepEqual(seen.docs.map(d => d.id), ['alice']);
  await assertSucceeds(react('bob', 'alice', 'moved'));
  assert.equal((await getDocs(rxCol(db('alice')))).size, 2);
});

test('reactions: nobody touches another member\'s reactions', async () => {
  await submit('alice'); await submit('bob'); await submit('cara');
  await react('alice', 'bob', 'heart');
  // Writing into Alice's document, adding or removing, as Bob or the organiser-less Cara.
  await assertFails(react('bob', 'bob', 'heart', true, 'alice'));
  await assertFails(react('cara', 'bob', 'heart', false, 'alice'));
  await assertFails(updateDoc(rxRef(db('bob'), 'alice'), { on: {}, last: 'bob', updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(rxRef(db('bob'), 'alice')));
  await assertFails(deleteDoc(rxRef(db('alice'), 'alice')));
  // Own document, but bad shapes: unknown emoji, two authors at once, duplicates, a wrong `last`, extra fields, a client time.
  await assertFails(react('bob', 'alice', 'fire'));
  await assertFails(setDoc(rxRef(db('bob'), 'bob'), { on: { alice: ['heart'], cara: ['heart'] }, last: 'alice', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(rxRef(db('bob'), 'bob'), { on: { alice: ['heart', 'heart'] }, last: 'alice', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(rxRef(db('bob'), 'bob'), { on: { alice: ['heart'] }, last: 'cara', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(rxRef(db('bob'), 'bob'), { on: { alice: ['heart'] }, last: 'alice', updatedAt: serverTimestamp(), rating: 5 }));
  await assertFails(setDoc(rxRef(db('bob'), 'bob'), { on: { alice: ['heart'] }, last: 'alice', updatedAt: Timestamp.now() }));
  await assertFails(setDoc(rxRef(db('bob'), 'bob'), { on: { alice: 'heart' }, last: 'alice', updatedAt: serverTimestamp() }));
  assert.deepEqual((await getDoc(rxRef(db('bob'), 'alice'))).data().on, { bob: ['heart'] });
});

test('reactions: 👆 this is the seventh key; all seven at once fit, nothing else does', async () => {
  await submit('alice'); await submit('bob');
  await assertSucceeds(react('alice', 'bob', 'this'));
  const all = ['heart', 'like', 'this', 'laugh', 'wow', 'moved', 'think'];
  await assertSucceeds(setDoc(rxRef(db('bob'), 'bob'), { on: { alice: all }, last: 'alice', updatedAt: serverTimestamp() }));
  assert.deepEqual((await getDoc(rxRef(db('bob'), 'bob'))).data().on.alice, all);
  await assertFails(setDoc(rxRef(db('bob'), 'bob'), { on: { alice: [...all, 'fire'] }, last: 'alice', updatedAt: serverTimestamp() }));
  await assertFails(react('bob', 'alice', 'point'));
  await assertSucceeds(react('alice', 'bob', 'this', false));
});

test('reactions: non-members and signed-out visitors are refused', async () => {
  await submit('alice'); await submit('bob');
  await react('alice', 'bob', 'heart');
  for (const uid of [null, 'outsider']) {
    await assertFails(getDocs(rxCol(db(uid))));
    await assertFails(getDoc(rxRef(db(uid), 'alice')));
    await assertFails(react(uid, 'bob', 'heart', true, uid || 'anon'));
  }
  // A departed member (still in the programme roster, no Bookrank member document) too.
  await submit('cara');
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'clubs/club/members/cara')));
  await assertFails(getDocs(rxCol(db('cara'))));
  await assertFails(react('cara', 'bob', 'heart'));
});

test('reactions: a member who cannot see the thoughts yet can neither see nor add reactions', async () => {
  await submit('alice'); await submit('bob');
  await react('alice', 'bob', 'heart');
  // Cara has checked off and written a complete draft, but not submitted.
  await action('cara', 'today', 'done');
  await updateDoc(rowRef(db('cara'), 'today', 'cara'), { rating: 3, comment: 'Draft', commentAt: serverTimestamp(), updatedAt: serverTimestamp() });
  await assertFails(getDocs(rxCol(db('cara'))));
  await assertFails(getDoc(rxRef(db('cara'), 'alice')));
  await assertFails(getDoc(rxRef(db('cara'), 'cara')));
  await assertFails(react('cara', 'bob', 'heart'));
  await assertFails(react('cara', 'cara', 'heart'));
  // Only on a submitted thought, and only on a released text.
  await assertFails(react('alice', 'cara', 'heart'));
  await assertFails(react('alice', 'nobody', 'heart'));
  await assertFails(react('alice', 'alice', 'heart', true, 'alice', 'future'));
  await assertFails(getDocs(rxCol(db('alice'), 'past')));   // Alice has not finished that one
  await assertSucceeds(react('bob', 'alice', 'think'));
  // After Mark as unread the discussion hides again, reactions with it; her own stay in place.
  await updateDoc(rowRef(db('alice'), 'today', 'alice'), { status: 'reading', completedAt: null, submittedAt: null, updatedAt: serverTimestamp() });
  await assertFails(getDocs(rxCol(db('alice'))));
  await assertFails(react('alice', 'bob', 'heart', false));
  await assertSucceeds(getDocs(rxCol(db('bob'))));
  // Bob can take back a reaction on a thought that is no longer shared, but not add one.
  await assertFails(react('bob', 'alice', 'laugh'));
  await assertSucceeds(react('bob', 'alice', 'think', false));
});

test('browser adapter: react, count, un-react, and another finished reader sees it', { timeout: 15000 }, async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore(), now = Date.now();
    await updateDoc(doc(d, base), { startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC', boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)) });
    await updateDoc(workRef(d, 'today'), { category: 'poem', title: 'Test poem', author: 'Author', country: 'Finland', year: '2026', minutes: 1 });
  });
  const alice = createFirestoreBackend(null, () => ({ uid: 'alice', displayName: 'alice' }), db('alice')._delegate);
  const bob = createFirestoreBackend(null, () => ({ uid: 'bob', displayName: 'bob' }), db('bob')._delegate);
  const cara = createFirestoreBackend(null, () => ({ uid: 'cara', displayName: 'cara' }), db('cara')._delegate);
  const act = (client, body) => client.request('/clubs/club/works/today', { method: 'POST', body });
  const rx = (client, body) => client.request('/clubs/club/works/today/reactions', { method: 'POST', body });
  const thought = async (client, author) => (await client.request('/clubs/club/feed')).days.flatMap(d => d.works).find(w => w.id === 'today').collective?.comments.find(c => c.uid === author);
  // Another member's reaction reaches an open listener a moment later, as in the app.
  const eventually = async (client, author, want) => {
    for (let i = 0; i < 40; i++) { const t = await thought(client, author); if (JSON.stringify(t.reactions) === JSON.stringify(want)) return; await new Promise(r => setTimeout(r, 50)); }
    assert.deepEqual((await thought(client, author)).reactions, want);
  };
  try {
    for (const [client, text] of [[alice, 'ALICE THOUGHT'], [bob, 'BOB THOUGHT']]) {
      await act(client, { action: 'complete' }); await act(client, { action: 'rate', rating: 4 }); await act(client, { action: 'submit', comment: text });
    }
    assert.deepEqual((await thought(alice, 'bob')).reactions, []);
    await rx(alice, { author: 'bob', emoji: 'heart', on: true });
    assert.deepEqual((await thought(alice, 'bob')).reactions, [{ key: 'heart', count: 1, mine: true, names: [] }]);
    await rx(bob, { author: 'bob', emoji: 'heart', on: true });
    await eventually(alice, 'bob', [{ key: 'heart', count: 2, mine: true, names: ['bob'] }]);
    await eventually(bob, 'bob', [{ key: 'heart', count: 2, mine: true, names: ['alice'] }]);
    await rx(alice, { author: 'bob', emoji: 'heart', on: false });
    await eventually(bob, 'bob', [{ key: 'heart', count: 1, mine: true, names: [] }]);
    await assert.rejects(rx(alice, { author: 'bob', emoji: 'fire', on: true }), /Unknown reaction/);
    // Cara has not finished: no thoughts, no reactions, and her attempt is refused.
    assert.equal(await thought(cara, 'bob'), undefined);
    await assert.rejects(rx(cara, { author: 'bob', emoji: 'heart', on: true }), /not available/);
  } finally { alice.reset(); bob.reset(); cara.reset(); }
});

test('browser adapter without reaction rules: thoughts still show, reactions are simply absent', { timeout: 15000 }, async () => {
  const old = await initializeTestEnvironment({ projectId: 'demo-daily-dose-old', firestore: { host: '127.0.0.1', port: 8189,
    rules: fullRules.replace(/match \/reactions\/\{uid\} \{[\s\S]*?allow delete: if false;\n        \}/, '') } });
  try {
    assert.doesNotMatch(fullRules.replace(/match \/reactions\/\{uid\} \{[\s\S]*?allow delete: if false;\n        \}/, ''), /reactions\/\{uid\}/);
    await old.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore(), now = Date.now();
      await setDoc(doc(d, 'clubs/club'), { name: 'Test club', member_uids: ['alice'] });
      await setDoc(doc(d, 'clubs/club/members/alice'), { display_name: 'alice' });
      await setDoc(doc(d, base), { organizerUids: ['alice'], participantUids: ['alice'], startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC',
        boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)), dayWorkIds: [{ ids: ['today'] }] });
      await setDoc(doc(d, `${base}/works/today`), { id: 'today', day: 1, category: 'poem', title: 'Test poem', openAt: Timestamp.fromMillis(now - 3600000), closeAt: Timestamp.fromMillis(now + 3600000) });
    });
    const alice = createFirestoreBackend(null, () => ({ uid: 'alice', displayName: 'alice' }), old.authenticatedContext('alice').firestore()._delegate);
    try {
      const act = body => alice.request('/clubs/club/works/today', { method: 'POST', body });
      await act({ action: 'complete' }); await act({ action: 'rate', rating: 2 }); await act({ action: 'submit', comment: 'STILL SHOWN' });
      const w = (await alice.request('/clubs/club/feed')).days[0].works[0];
      assert.equal(w.collective.comments[0].text, 'STILL SHOWN');
      assert.equal(w.collective.reactable, false);
      assert.equal('reactions' in w.collective.comments[0], false);
      await assert.rejects(alice.request('/clubs/club/works/today/reactions', { method: 'POST', body: { author: 'alice', emoji: 'heart', on: true } }), /not available/);
    } finally { alice.reset(); }
  } finally { await old.cleanup(); }
});

// Seen: which reactions to one's own thoughts one has looked at, private to its owner.
const seenRef = (d, u) => doc(d, `${base}/seen/${u}`);
const see = (uid, work, pairs, owner = uid) =>
  setDoc(seenRef(db(uid), owner), { works: { [work]: pairs }, last: work, updatedAt: serverTimestamp() }, { merge: true });

test('seen record: only its owner reads and writes it, one text at a time, in shape', async () => {
  await assertSucceeds(see('alice', 'today', ['bob:heart', 'cara:think']));
  await assertSucceeds(see('alice', 'past', ['bob:laugh']));
  await assertSucceeds(see('alice', 'today', []));                    // everything taken back: an empty list
  assert.deepEqual((await getDoc(seenRef(db('alice'), 'alice'))).data().works, { today: [], past: ['bob:laugh'] });
  // Nobody else, the organiser included, reads, lists or writes it.
  await assertFails(getDoc(seenRef(db('bob'), 'alice')));
  await assertFails(getDocs(collection(db('alice'), `${base}/seen`)));
  await assertFails(see('bob', 'today', [], 'alice'));
  await assertFails(see('alice', 'today', [], 'bob'));                // Alice is the organiser
  await assertFails(deleteDoc(seenRef(db('alice'), 'alice')));
  // Bad shapes: two texts at once, a wrong `last`, not a list, too long, extra fields, a client time.
  await assertFails(setDoc(seenRef(db('bob'), 'bob'), { works: { today: [], past: [] }, last: 'today', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(seenRef(db('bob'), 'bob'), { works: { today: [] }, last: 'past', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(seenRef(db('bob'), 'bob'), { works: { today: 'alice:heart' }, last: 'today', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(seenRef(db('bob'), 'bob'), { works: { today: Array.from({ length: 601 }, (_, i) => `u${i}:heart`) }, last: 'today', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(seenRef(db('bob'), 'bob'), { works: { today: [] }, last: 'today', updatedAt: serverTimestamp(), extra: 1 }));
  await assertFails(setDoc(seenRef(db('bob'), 'bob'), { works: { today: [] }, last: 'today', updatedAt: Timestamp.now() }));
  await assertFails(setDoc(seenRef(db('bob'), 'bob'), { works: { 'no/slash': [] }, last: 'no/slash', updatedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(seenRef(db('bob'), 'bob'), { works: { today: Array.from({ length: 600 }, (_, i) => `u${i}:heart`) }, last: 'today', updatedAt: serverTimestamp() }));
  // Signed out, outsiders and departed members: nothing.
  for (const uid of [null, 'outsider']) {
    await assertFails(getDoc(seenRef(db(uid), 'alice')));
    await assertFails(see(uid, 'today', [], uid || 'anon'));
  }
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'clubs/club/members/bob')));
  await assertFails(getDoc(seenRef(db('bob'), 'bob')));
  await assertFails(see('bob', 'today', []));
});

test('browser adapter: reactions to your thought and what you have seen, across devices', { timeout: 20000 }, async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore(), now = Date.now();
    await updateDoc(doc(d, base), { startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC', boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)) });
    await updateDoc(workRef(d, 'today'), { category: 'poem', title: 'Test poem', author: 'Author', country: 'Finland', year: '2026', minutes: 1 });
  });
  const client = uid => createFirestoreBackend(null, () => ({ uid, displayName: uid }), db(uid)._delegate);
  const alice = client('alice'), bob = client('bob'), cara = client('cara'), alice2 = client('alice');
  const act = (c, body) => c.request('/clubs/club/works/today', { method: 'POST', body });
  const rx = (c, body) => c.request('/clubs/club/works/today/reactions', { method: 'POST', body });
  const today = async c => { const f = await c.request('/clubs/club/feed'); return { seen: f.seen, w: f.days.flatMap(d => d.works).find(w => w.id === 'today') }; };
  const eventually = async (c, test) => {
    for (let i = 0; i < 60; i++) { if (test(await today(c))) return; await new Promise(r => setTimeout(r, 50)); }
    assert.ok(test(await today(c)), JSON.stringify(await today(c)));
  };
  try {
    for (const [c, text] of [[alice, 'ALICE'], [bob, 'BOB'], [cara, 'CARA']]) {
      await act(c, { action: 'complete' }); await act(c, { action: 'rate', rating: 3 }); await act(c, { action: 'submit', comment: text });
    }
    let t = await today(alice);
    assert.deepEqual(t.seen, {}, 'nothing seen yet: an empty record, not "unavailable"');
    assert.deepEqual(t.w.collective.toMe, []);
    await rx(bob, { author: 'alice', emoji: 'heart', on: true });
    await rx(cara, { author: 'alice', emoji: 'think', on: true });
    await rx(alice, { author: 'alice', emoji: 'laugh', on: true });     // her own: not news
    await rx(bob, { author: 'cara', emoji: 'heart', on: true });        // someone else's thought
    await eventually(alice, x => JSON.stringify(x.w.collective.toMe) === '["bob:heart","cara:think"]');
    await alice.request('/clubs/club/seen', { method: 'POST', body: { work: 'today', pairs: ['bob:heart', 'cara:think'] } });
    assert.deepEqual((await today(alice)).seen, { today: ['bob:heart', 'cara:think'] });
    // Her other device knows too.
    await eventually(alice2, x => JSON.stringify(x.seen) === '{"today":["bob:heart","cara:think"]}');
    // Bob takes his back: the pair leaves what is on her thought.
    await rx(bob, { author: 'alice', emoji: 'heart', on: false });
    await eventually(alice, x => JSON.stringify(x.w.collective.toMe) === '["cara:think"]');
    await assert.rejects(alice.request('/clubs/club/seen', { method: 'POST', body: { work: 'today', pairs: ['<b>'] } }), /Unknown reactions/);
    await assert.rejects(alice.request('/clubs/club/seen', { method: 'POST', body: { work: '../x', pairs: [] } }), /Unknown reactions/);
    // Another member never sees her record, through the adapter either.
    assert.deepEqual((await today(bob)).seen, {});
  } finally { alice.reset(); bob.reset(); cara.reset(); alice2.reset(); }
});

test('browser adapter without seen rules: the feed says so (null) and a write is refused', { timeout: 15000 }, async () => {
  const withoutSeen = fullRules.replace(/match \/seen\/\{uid\} \{[\s\S]*?size\(\) <= 600;\n      \}/, '');
  assert.doesNotMatch(withoutSeen, /seen\/\{uid\}/);
  const old = await initializeTestEnvironment({ projectId: 'demo-daily-dose-noseen', firestore: { host: '127.0.0.1', port: 8189, rules: withoutSeen } });
  try {
    await old.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore(), now = Date.now();
      await setDoc(doc(d, 'clubs/club'), { name: 'Test club', member_uids: ['alice'] });
      await setDoc(doc(d, 'clubs/club/members/alice'), { display_name: 'alice' });
      await setDoc(doc(d, base), { organizerUids: ['alice'], participantUids: ['alice'], startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC',
        boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)), dayWorkIds: [{ ids: ['today'] }] });
      await setDoc(doc(d, `${base}/works/today`), { id: 'today', day: 1, category: 'poem', title: 'Test poem', openAt: Timestamp.fromMillis(now - 3600000), closeAt: Timestamp.fromMillis(now + 3600000) });
    });
    const alice = createFirestoreBackend(null, () => ({ uid: 'alice', displayName: 'alice' }), old.authenticatedContext('alice').firestore()._delegate);
    try {
      const act = body => alice.request('/clubs/club/works/today', { method: 'POST', body });
      await act({ action: 'complete' }); await act({ action: 'rate', rating: 2 }); await act({ action: 'submit', comment: 'STILL SHOWN' });
      const feed = await alice.request('/clubs/club/feed');
      assert.equal(feed.seen, null);
      assert.equal(feed.days[0].works[0].collective.comments[0].text, 'STILL SHOWN');
      assert.deepEqual(feed.days[0].works[0].collective.toMe, []);
      await assert.rejects(alice.request('/clubs/club/seen', { method: 'POST', body: { work: 'today', pairs: [] } }), /Not available/);
    } finally { alice.reset(); }
  } finally { await old.cleanup(); }
});

// My ranking: one private order per member, readable and writable only by its owner.
const rankRef = (d, u) => doc(d, `${base}/rankings/${u}`);
const rank = (uid, order, owner = uid) => setDoc(rankRef(db(uid), owner), { order, updatedAt: serverTimestamp() });

test('ranking: only its owner reads and writes it, the organiser included in "nobody else", in shape', async () => {
  await assertSucceeds(rank('bob', ['today', 'past']));
  await assertSucceeds(rank('bob', ['past', 'today']));               // reordered: an update
  await assertSucceeds(rank('bob', []));
  await assertSucceeds(rank('alice', ['today']));                      // the organiser has her own
  assert.deepEqual((await assertSucceeds(getDoc(rankRef(db('bob'), 'bob')))).data().order, []);
  // Nobody else reads, lists or writes it: not another member, not the organiser.
  await assertFails(getDoc(rankRef(db('alice'), 'bob')));
  await assertFails(getDoc(rankRef(db('cara'), 'bob')));
  await assertFails(getDoc(rankRef(db('bob'), 'alice')));
  await assertFails(getDocs(collection(db('alice'), `${base}/rankings`)));
  await assertFails(rank('alice', ['today'], 'bob'));
  await assertFails(rank('cara', ['today'], 'bob'));
  await assertFails(deleteDoc(rankRef(db('bob'), 'bob')));
  // Bad shapes: not a list, repeats, too long, extra fields, a client time, no time.
  await assertFails(setDoc(rankRef(db('bob'), 'bob'), { order: 'today', updatedAt: serverTimestamp() }));
  await assertFails(rank('bob', ['today', 'today']));
  await assertFails(rank('bob', Array.from({ length: 376 }, (_, i) => `w${i}`)));
  await assertSucceeds(rank('bob', Array.from({ length: 375 }, (_, i) => `w${i}`)));
  await assertFails(setDoc(rankRef(db('bob'), 'bob'), { order: [], updatedAt: serverTimestamp(), score: 5 }));
  await assertFails(setDoc(rankRef(db('bob'), 'bob'), { order: [], updatedAt: Timestamp.now() }));
  await assertFails(setDoc(rankRef(db('bob'), 'bob'), { order: [] }));
  // Signed out, outsiders and departed members: nothing.
  for (const uid of [null, 'outsider']) {
    await assertFails(getDoc(rankRef(db(uid), 'bob')));
    await assertFails(rank(uid, [], uid || 'anon'));
  }
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'clubs/club/members/bob')));
  await assertFails(getDoc(rankRef(db('bob'), 'bob')));
  await assertFails(rank('bob', []));
});

test('browser adapter: the organiser saves her ranking, her other device sees it, a member reads none', { timeout: 20000 }, async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore(), now = Date.now();
    await updateDoc(doc(d, base), { startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC', boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)) });
    for (const [id, category] of [['today', 'poem'], ['past', 'story']]) await updateDoc(workRef(d, id), { category, title: `Test ${category}`, author: 'Author', country: 'Finland', year: '2026', minutes: 1 });
  });
  const client = uid => createFirestoreBackend(null, () => ({ uid, displayName: uid }), db(uid)._delegate);
  const alice = client('alice'), alice2 = client('alice'), bob = client('bob');
  const feed = c => c.request('/clubs/club/feed');
  try {
    assert.deepEqual((await feed(alice)).ranking, { order: null }, 'never saved: no order, not "unavailable"');
    assert.equal((await feed(bob)).ranking, null, 'organiser-only for now: a member does not read one');
    await alice.request('/clubs/club/ranking', { method: 'POST', body: { order: ['past', 'today'] } });
    assert.deepEqual((await feed(alice)).ranking, { order: ['past', 'today'] });
    for (let i = 0; i < 60 && JSON.stringify((await feed(alice2)).ranking) !== '{"order":["past","today"]}'; i++) await new Promise(r => setTimeout(r, 50));
    assert.deepEqual((await feed(alice2)).ranking, { order: ['past', 'today'] });
    // The stars the ranking sets go through the ordinary rate write.
    const act = body => alice.request('/clubs/club/works/today', { method: 'POST', body });
    await act({ action: 'complete' }); await act({ action: 'rate', rating: 1 }); await act({ action: 'submit', comment: 'RANKED' });
    await act({ action: 'rate', rating: 4 });
    const t = (await feed(alice)).days.flatMap(d => d.works).find(w => w.id === 'today');
    assert.equal(t.mine.rating, 4);
    assert.equal(t.collective.readers.find(r => r.uid === 'alice').rating, 4);
    await assert.rejects(alice.request('/clubs/club/ranking', { method: 'POST', body: { order: ['today', 'today'] } }), /Unknown ranking/);
    await assert.rejects(alice.request('/clubs/club/ranking', { method: 'POST', body: { order: ['../x'] } }), /Unknown ranking/);
  } finally { alice.reset(); alice2.reset(); bob.reset(); }
});

// Desert island: one private list of pairwise choices per member, readable and
// writable only by its owner; every member may have one, the organiser included.
const islandRef = (d, u) => doc(d, `${base}/desertIsland/${u}`);
const choose = (uid, choices, owner = uid) => setDoc(islandRef(db(uid), owner), { choices, updatedAt: serverTimestamp() });
const pick = (w, l, at = 1) => ({ w, l, at });

test('desert island: only its owner reads and writes it, any member may, in shape', async () => {
  await assertSucceeds(choose('bob', []));
  await assertSucceeds(choose('bob', [pick('today', 'past')]));
  await assertSucceeds(choose('bob', [pick('today', 'past'), pick('past', 'today', Date.now())]));  // an update
  await assertSucceeds(choose('bob', [pick('today', 'past')]));                                     // undo: the newest removed
  await assertSucceeds(choose('cara', [pick('past', 'today')]));                                    // not organiser-only
  await assertSucceeds(choose('alice', [pick('past', 'today')]));                                   // the organiser has her own
  assert.deepEqual((await assertSucceeds(getDoc(islandRef(db('bob'), 'bob')))).data().choices, [pick('today', 'past')]);
  // Nobody else reads, lists or writes it: not another member, not the organiser.
  await assertFails(getDoc(islandRef(db('alice'), 'bob')));
  await assertFails(getDoc(islandRef(db('cara'), 'bob')));
  await assertFails(getDoc(islandRef(db('bob'), 'alice')));
  await assertFails(getDocs(collection(db('alice'), `${base}/desertIsland`)));
  await assertFails(getDocs(collection(db('bob'), `${base}/desertIsland`)));
  await assertFails(choose('alice', [], 'bob'));
  await assertFails(choose('cara', [pick('today', 'past')], 'bob'));
  await assertFails(deleteDoc(islandRef(db('bob'), 'bob')));
  // Bad shapes: not a list, too long, extra fields, a client or no time, a bad newest choice.
  await assertFails(setDoc(islandRef(db('bob'), 'bob'), { choices: 'today>past', updatedAt: serverTimestamp() }));
  await assertFails(choose('bob', Array.from({ length: 5001 }, (_, i) => pick('today', 'past', i))));
  await assertSucceeds(choose('bob', Array.from({ length: 5000 }, (_, i) => pick('today', 'past', i))));
  await assertFails(setDoc(islandRef(db('bob'), 'bob'), { choices: [], updatedAt: serverTimestamp(), stars: { today: 5 } }));
  await assertFails(setDoc(islandRef(db('bob'), 'bob'), { choices: [], updatedAt: Timestamp.now() }));
  await assertFails(setDoc(islandRef(db('bob'), 'bob'), { choices: [] }));
  for (const bad of [pick('today', 'today'), pick('../x', 'past'), pick('today', 'past', 1.5), pick('today', 'past', '1'),
    { w: 'today', l: 'past' }, { ...pick('today', 'past'), rating: 5 }, 'today>past', 7])
    await assertFails(choose('bob', [pick('today', 'past'), bad]), JSON.stringify(bad));
  // Signed out, outsiders and departed members: nothing.
  for (const uid of [null, 'outsider']) {
    await assertFails(getDoc(islandRef(db(uid), 'bob')));
    await assertFails(choose(uid, [], uid || 'anon'));
  }
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'clubs/club/members/bob')));
  await assertFails(getDoc(islandRef(db('bob'), 'bob')));
  await assertFails(choose('bob', []));
});

test('browser adapter: a member saves desert island choices, her other device sees them, nobody else does, no rating changes', { timeout: 20000 }, async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore(), now = Date.now();
    await updateDoc(doc(d, base), { startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC', boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)) });
    for (const [id, category] of [['today', 'poem'], ['past', 'story']]) await updateDoc(workRef(d, id), { category, title: `Test ${category}`, author: 'Author', country: 'Finland', year: '2026', minutes: 1 });
  });
  const client = uid => createFirestoreBackend(null, () => ({ uid, displayName: uid }), db(uid)._delegate);
  const bob = client('bob'), bob2 = client('bob'), alice = client('alice');
  const feed = c => c.request('/clubs/club/feed');
  try {
    const act = body => bob.request('/clubs/club/works/today', { method: 'POST', body });
    await act({ action: 'complete' }); await act({ action: 'rate', rating: 2 });
    assert.deepEqual((await feed(bob)).desertIsland, { choices: null }, 'never saved: no choices, not "unavailable"');
    assert.deepEqual((await feed(alice)).desertIsland, { choices: null }, 'the organiser sees only her own (none)');
    const choices = [pick('today', 'past', 1), pick('past', 'today', 2)];
    await bob.request('/clubs/club/desert-island', { method: 'POST', body: { choices } });
    assert.deepEqual((await feed(bob)).desertIsland, { choices });
    for (let i = 0; i < 60 && (await feed(bob2)).desertIsland?.choices?.length !== 2; i++) await new Promise(r => setTimeout(r, 50));
    assert.deepEqual((await feed(bob2)).desertIsland, { choices });
    assert.deepEqual((await feed(alice)).desertIsland, { choices: null });
    // Choosing never touches the rating.
    assert.equal((await feed(bob)).days.flatMap(d => d.works).find(w => w.id === 'today').mine.rating, 2);
    await bob.request('/clubs/club/desert-island', { method: 'POST', body: { choices: choices.slice(0, 1) } });
    assert.deepEqual((await feed(bob)).desertIsland, { choices: choices.slice(0, 1) });
    await assert.rejects(bob.request('/clubs/club/desert-island', { method: 'POST', body: { choices: [pick('today', 'today')] } }), /Unknown choices/);
    await assert.rejects(bob.request('/clubs/club/desert-island', { method: 'POST', body: { choices: [pick('../x', 'past')] } }), /Unknown choices/);
  } finally { bob.reset(); bob2.reset(); alice.reset(); }
});

test('browser adapter without desert island rules: the feed says so (null) and a save is refused', { timeout: 15000 }, async () => {
  const without = fullRules.replace(/match \/desertIsland\/\{uid\} \{[\s\S]*?newestChoice\(\)\.at is int\)\);\n      \}/, '');
  assert.doesNotMatch(without, /desertIsland/);
  const old = await initializeTestEnvironment({ projectId: 'demo-daily-dose-noisland', firestore: { host: '127.0.0.1', port: 8189, rules: without } });
  try {
    await old.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'clubs/club'), { name: 'Test club', member_uids: ['alice'] });
      await setDoc(doc(d, 'clubs/club/members/alice'), { display_name: 'alice' });
      await setDoc(doc(d, base), { organizerUids: ['alice'], participantUids: ['alice'], startDate: null });
    });
    const alice = createFirestoreBackend(null, () => ({ uid: 'alice', displayName: 'alice' }), old.authenticatedContext('alice').firestore()._delegate);
    try {
      assert.equal((await alice.request('/clubs/club/feed')).desertIsland, null);
      await assert.rejects(alice.request('/clubs/club/desert-island', { method: 'POST', body: { choices: [] } }), /Not available/);
    } finally { alice.reset(); }
  } finally { await old.cleanup(); }
});

// ---------- Fewer live connections (SPEC.md)
// A programme on its third day: `past` is Day 1, `old` Day 2, `today` Day 3.
async function threeDays(d, extra = {}) {
  const now = Date.now(), day = 86400000;
  await updateDoc(doc(d, base), { startDate: new Date(now - 2 * day).toISOString().slice(0, 10), timezone: 'UTC',
    boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 2 * day - 3600000 + i * day)), ...extra });
  for (const [id, n] of [['past', 1], ['old', 2], ['today', 3]])
    await setDoc(workRef(d, id), { id, day: n, category: 'poem', title: `Text ${id}`, author: 'Author', country: 'Finland', year: '2026', minutes: 1,
      openAt: Timestamp.fromMillis(now - (3 - n) * day - 3600000), closeAt: Timestamp.fromMillis(now - (3 - n) * day - 3600000 + day), revealedAt: null });
}
const backendFor = (uid, d = db(uid), options) => createFirestoreBackend(null, () => ({ uid, displayName: uid }), d._delegate, options);
const feedWork = async (client, id, options) => (await client.request('/clubs/club/feed', options)).days.flatMap(d => d.works).find(w => w.id === id);
const thoughtOf = (work, author) => work.collective?.comments.find(c => c.uid === author);
const kinds = (client, kind) => client.stats().listeners.filter(k => k.startsWith(`${kind}:`)).map(k => k.split(':').at(-1)).sort();
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(check, message, tries = 60) {
  for (let i = 0; i < tries; i++) { if (await check()) return; await pause(50); }
  assert.fail(message);
}
const finishAll = async (client, uid) => {
  for (const id of ['past', 'old', 'today']) {
    const act = body => client.request(`/clubs/club/works/${id}`, { method: 'POST', body });
    await act({ action: 'complete' }); await act({ action: 'rate', rating: 4 }); await act({ action: 'submit', comment: `${uid} on ${id}` });
  }
};

test('fewer connections: only today\'s texts and those on screen are listened to; older ones are fetched once and refreshed on open, on Refresh and after a pause', { timeout: 40000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  const alice = backendFor('alice'), bob = backendFor('bob');
  let changes = 0;
  alice.onChange(() => { changes++; });
  try {
    await finishAll(alice, 'alice'); await finishAll(bob, 'bob');
    let w = await feedWork(alice, 'past');
    assert.equal(w.revealed, true);
    assert.equal(thoughtOf(w, 'bob').text, 'bob on past');
    // Live: today's text only. The two older ones were fetched once.
    await alice.request('/clubs/club/feed');
    assert.deepEqual(kinds(alice, 'shared'), ['today']);
    assert.deepEqual(kinds(alice, 'rx'), ['today']);
    assert.deepEqual(alice.stats().fetched, ['rx:club:old', 'rx:club:past', 'shared:club:old', 'shared:club:past']);
    // Today stays live: Bob's reaction to Alice's thought arrives by itself.
    await bob.request('/clubs/club/works/today/reactions', { method: 'POST', body: { author: 'alice', emoji: 'heart', on: true } });
    await until(async () => (await feedWork(alice, 'today')).collective.toMe.length === 1, 'today\'s reaction did not arrive live');
    // An older text does not update by itself: Bob reacts and edits there.
    await bob.request('/clubs/club/works/past/reactions', { method: 'POST', body: { author: 'alice', emoji: 'wow', on: true } });
    await bob.request('/clubs/club/works/past', { method: 'POST', body: { action: 'submit', comment: 'bob changed his mind' } });
    await pause(400);
    w = await feedWork(alice, 'past');
    assert.deepEqual(w.collective.toMe, []);
    assert.equal(thoughtOf(w, 'bob').text, 'bob on past');
    // The card comes on screen: it turns live and shows both.
    assert.equal(alice.attend('club', ['past']), true);
    assert.equal(alice.attend('club', ['past']), false);
    w = await feedWork(alice, 'past');
    assert.deepEqual(w.collective.toMe, ['bob:wow']);
    assert.equal(thoughtOf(w, 'bob').text, 'bob changed his mind');
    assert.deepEqual(kinds(alice, 'shared'), ['past', 'today']);
    assert.deepEqual(kinds(alice, 'rx'), ['past', 'today']);
    // While on screen it is live.
    await bob.request('/clubs/club/works/past/reactions', { method: 'POST', body: { author: 'alice', emoji: 'think', on: true } });
    await until(async () => (await feedWork(alice, 'past')).collective.toMe.length === 2, 'a reaction to a text on screen did not arrive live');
    // Off screen again: the listener closes, what it showed stays.
    alice.attend('club', []);
    w = await feedWork(alice, 'past');
    assert.deepEqual(w.collective.toMe, ['bob:think', 'bob:wow']);
    assert.deepEqual(kinds(alice, 'shared'), ['today']);
    assert.deepEqual(kinds(alice, 'rx'), ['today']);
    // Her own reaction and her own Save changes on a text that is not live show at once.
    await alice.request('/clubs/club/works/old/reactions', { method: 'POST', body: { author: 'bob', emoji: 'like', on: true } });
    w = await feedWork(alice, 'old');
    assert.deepEqual(thoughtOf(w, 'bob').reactions, [{ key: 'like', count: 1, mine: true, names: [] }]);
    await alice.request('/clubs/club/works/old', { method: 'POST', body: { action: 'submit', comment: 'alice, second thoughts' } });
    w = await feedWork(alice, 'old');
    assert.equal(thoughtOf(w, 'alice').text, 'alice, second thoughts');
    assert.deepEqual(kinds(alice, 'shared'), ['today']);
    // Refresh fetches the older texts again.
    await bob.request('/clubs/club/works/old/reactions', { method: 'POST', body: { author: 'alice', emoji: 'laugh', on: true } });
    await pause(300);
    assert.deepEqual((await feedWork(alice, 'old')).collective.toMe, []);
    assert.deepEqual((await feedWork(alice, 'old', { fresh: true })).collective.toMe, ['bob:laugh']);
    // Hidden long enough to close the listeners, then shown: the next feed
    // serves what it has and fetches in the background; the app is told once.
    changes = 0;
    alice.pause();
    assert.deepEqual(alice.stats().listeners, []);
    await bob.request('/clubs/club/works/old/reactions', { method: 'POST', body: { author: 'alice', emoji: 'moved', on: true } });
    alice.resume();
    assert.deepEqual((await feedWork(alice, 'old')).collective.toMe, ['bob:laugh']);
    await until(() => changes === 1, 'the app was not told about the background fetch');
    assert.deepEqual((await feedWork(alice, 'old')).collective.toMe, ['bob:laugh', 'bob:moved']);
    await pause(300);
    assert.equal(changes, 1);
    // Mark as unread on an older text hides the others again, fetched copy and all.
    await alice.request('/clubs/club/works/old', { method: 'POST', body: { action: 'unread' } });
    w = await feedWork(alice, 'old');
    assert.equal(w.revealed, false);
    assert.equal('collective' in w, false);
    assert.equal(alice.stats().fetched.some(k => k.endsWith(':old')), false);
  } finally { alice.reset(); bob.reset(); }
});

test('fewer connections: another tab undoing a response on an older text is noticed on Refresh, and the text recovers', { timeout: 20000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  const alice = backendFor('alice'), bob = backendFor('bob');
  try {
    await finishAll(alice, 'alice'); await finishAll(bob, 'bob');
    assert.equal((await feedWork(bob, 'past')).collective.readers.length, 2);
    // Bob's other tab marks the older text unread while this page is hidden
    // (its listeners closed), so this page still believes he has finished:
    // the fetch is refused, and the page reads his own row again.
    bob.pause();
    await updateDoc(rowRef(db('bob'), 'past', 'bob'), { status: 'reading', completedAt: null, submittedAt: null, updatedAt: serverTimestamp() });
    let w = await feedWork(bob, 'past', { fresh: true });
    bob.resume();
    assert.equal(w.revealed, false);
    assert.equal('collective' in w, false);
    assert.equal(w.mine.comment, 'bob on past');
    const act = body => bob.request('/clubs/club/works/past', { method: 'POST', body });
    await act({ action: 'complete' }); await act({ action: 'submit', comment: 'bob again' });
    w = await feedWork(bob, 'past');
    assert.equal(w.revealed, true);
    assert.equal(w.collective.readers.length, 2);
    // The reactions, refused together with the responses, were not taken for rules without them.
    assert.equal(w.collective.reactable, true);
  } finally { alice.reset(); bob.reset(); }
});

// ---------- Today first (SPEC.md): with no recent days, `past` and `old` are older texts.
test('today first: an older text\'s own row and thoughts are not read at load or on a return; on screen, Refresh, the Stars roster and one\'s own action read them', { timeout: 40000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  const writer = backendFor('alice'), bob = backendFor('bob');
  const pages = [];
  const page = () => { const p = backendFor('alice', db('alice'), { recentDays: 0 }); pages.push(p); return p; };
  try {
    await finishAll(writer, 'alice'); await finishAll(bob, 'bob');
    await bob.request('/clubs/club/works/old/reactions', { method: 'POST', body: { author: 'alice', emoji: 'heart', on: true } });
    // A cold load: one's own row and the club's data for today's text only;
    // the older texts' checkmarks come from the completion record.
    const alice = page();
    let changes = 0;
    alice.onChange(() => { changes++; });
    let feed = await alice.request('/clubs/club/feed');
    const byId = f => Object.fromEntries(f.days.flatMap(d => d.works).map(w => [w.id, w]));
    let w = byId(feed);
    for (const id of ['past', 'old']) {
      assert.equal(w[id].mine.status, 'done', `${id}: the checkmark, from the record`);
      assert.equal(w[id].mine.onTime, false, `${id}: checked off today, catch-up`);
      assert.equal(w[id].mine.rating, null, `${id}: no stars without the row`);
      assert.equal(w[id].partial, true, `${id}: her own row is not read yet`);
      assert.equal('collective' in w[id], false);
    }
    assert.deepEqual(feed.personal, { completed: 3, onTime: 1, catchUp: 2 });
    assert.equal(thoughtOf(w.today, 'bob').text, 'bob on today');
    assert.equal(feed.loading, undefined);
    assert.deepEqual(alice.stats().fetched, []);
    assert.deepEqual(kinds(alice, 'shared'), ['today']);
    assert.deepEqual(kinds(alice, 'rx'), ['today']);
    assert.deepEqual(kinds(alice, 'own'), ['today']);
    assert.deepEqual(kinds(alice, 'cmp'), ['club']);
    assert.deepEqual(alice.stats().rows, []);
    // The card comes on screen: read and live.
    assert.equal(alice.attend('club', ['old']), true);
    w = await feedWork(alice, 'old');
    assert.equal(thoughtOf(w, 'bob').text, 'bob on old');
    assert.deepEqual(w.collective.toMe, ['bob:heart']);
    assert.deepEqual(kinds(alice, 'shared'), ['old', 'today']);
    // Off screen again: it keeps what it showed, without a listener.
    alice.attend('club', []);
    w = await feedWork(alice, 'old');
    assert.equal(thoughtOf(w, 'bob').text, 'bob on old');
    assert.deepEqual(kinds(alice, 'shared'), ['today']);
    assert.deepEqual(alice.stats().fetched, ['rx:club:old', 'shared:club:old']);
    // A return after five minutes reads none of the older texts again.
    alice.pause();
    await bob.request('/clubs/club/works/old/reactions', { method: 'POST', body: { author: 'alice', emoji: 'think', on: true } });
    alice.resume();
    w = byId(await alice.request('/clubs/club/feed'));
    assert.deepEqual(w.old.collective.toMe, ['bob:heart']);
    assert.equal(w.past.partial, true);
    await pause(500);
    assert.equal(changes, 0, 'nothing was fetched in the background');
    // Refresh reads every finished text, the older ones too.
    w = byId(await alice.request('/clubs/club/feed', { fresh: true }));
    assert.deepEqual(w.old.collective.toMe, ['bob:heart', 'bob:think']);
    assert.equal(thoughtOf(w.past, 'bob').text, 'bob on past');
    // The Stars roster (`all`): every finished text not read yet, once; what the page has is enough.
    const organiser = page();
    w = byId(await organiser.request('/clubs/club/feed', { all: true }));
    assert.deepEqual(w.past.collective.readers.map(r => r.uid).sort(), ['alice', 'bob']);
    assert.deepEqual(w.old.collective.readers.map(r => r.uid).sort(), ['alice', 'bob']);
    assert.deepEqual(organiser.stats().fetched, ['rx:club:old', 'rx:club:past', 'shared:club:old', 'shared:club:past']);
    // One's own action on an older card read earlier and off screen now shows
    // at once: a reaction, Save changes (no listener carries them).
    assert.deepEqual(kinds(alice, 'shared'), ['today']);
    await alice.request('/clubs/club/works/past/reactions', { method: 'POST', body: { author: 'bob', emoji: 'like', on: true } });
    w = await feedWork(alice, 'past');
    assert.deepEqual(thoughtOf(w, 'bob').reactions, [{ key: 'like', count: 1, mine: true, names: [] }]);
    await alice.request('/clubs/club/works/old', { method: 'POST', body: { action: 'submit', comment: 'alice, later thoughts' } });
    w = await feedWork(alice, 'old');
    assert.equal(thoughtOf(w, 'alice').text, 'alice, later thoughts');
    assert.equal(thoughtOf(w, 'bob').text, 'bob on old');
    assert.deepEqual(kinds(alice, 'shared'), ['today']);
    // Mark as unread on a text never read locks it, as before.
    const fourth = page();
    await fourth.request('/clubs/club/works/past', { method: 'POST', body: { action: 'unread' } });
    w = await feedWork(fourth, 'past');
    assert.equal(w.revealed, false);
    assert.equal('collective' in w, false);
    assert.equal(w.later, undefined);
    // Finishing it again reads the others, although it is not on screen.
    await fourth.request('/clubs/club/works/past', { method: 'POST', body: { action: 'complete' } });
    await fourth.request('/clubs/club/works/past', { method: 'POST', body: { action: 'submit', comment: 'alice, once more' } });
    w = await feedWork(fourth, 'past');
    assert.equal(w.revealed, true);
    assert.deepEqual(w.collective.readers.map(r => r.uid).sort(), ['alice', 'bob']);
  } finally { writer.reset(); bob.reset(); for (const p of pages) p.reset(); }
});

test('today first: the first feed holds today and the recent days complete, the rest as placeholders; the next feed is complete', { timeout: 20000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  const writer = backendFor('alice'), bob = backendFor('bob');
  const first = backendFor('alice', db('alice'), { recentDays: 1 }), recent = backendFor('alice');
  try {
    await finishAll(writer, 'alice'); await finishAll(bob, 'bob');
    // One recent day: today (Day 3) and `old` (Day 2) complete, `past` (Day 1) a placeholder.
    let feed = await first.request('/clubs/club/feed', { early: true });
    const byId = f => Object.fromEntries(f.days.flatMap(d => d.works).map(x => [x.id, x]));
    let w = byId(feed);
    assert.equal(feed.loading, true);
    assert.deepEqual(feed.days.map(d => d.number), [3, 2, 1]);
    assert.equal(w.past.loading, true);
    assert.equal('mine' in w.past, false);
    assert.equal(w.past.title, 'Text past');
    for (const id of ['today', 'old']) { assert.equal(w[id].loading, undefined); assert.equal(w[id].mine.status, 'done'); assert.ok(w[id].collective, id); }
    // `old` is recent: fetched once, no listener.
    assert.deepEqual(first.stats().fetched, ['rx:club:old', 'shared:club:old']);
    feed = await first.request('/clubs/club/feed');
    w = byId(feed);
    assert.equal(feed.loading, undefined);
    assert.equal(w.past.loading, undefined);
    assert.equal(w.past.mine.status, 'done');
    assert.equal(w.past.partial, true);
    // With the two recent days of the app, every text of a three-day programme is in the first feed.
    feed = await recent.request('/clubs/club/feed', { early: true });
    assert.equal(feed.loading, undefined);
    assert.ok(feed.days.flatMap(d => d.works).every(x => x.collective));
  } finally { writer.reset(); bob.reset(); first.reset(); recent.reset(); }
});

// ---------- Own rows on demand (SPEC.md): counts from the record, rows only where needed
test('own rows on demand: every row once for the views that need them; a row written off screen is kept; another device\'s checkmark drops the kept row; needed texts are live; a legacy checkmark is repaired once its row is read', { timeout: 40000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  const writer = backendFor('alice'), bob = backendFor('bob'), other = backendFor('alice');
  const pages = [];
  const page = () => { const p = backendFor('alice', db('alice'), { recentDays: 0 }); pages.push(p); return p; };
  const byId = f => Object.fromEntries(f.days.flatMap(d => d.works).map(x => [x.id, x]));
  try {
    await finishAll(writer, 'alice'); await finishAll(bob, 'bob');
    const alice = page();
    let w = byId(await alice.request('/clubs/club/feed'));
    assert.equal(w.past.partial, true);
    // My ranking, Desert island, the Stars grid: every row, one fetch each, no listener.
    w = byId(await alice.request('/clubs/club/feed', { own: true }));
    for (const id of ['past', 'old']) { assert.equal(w[id].partial, undefined); assert.equal(w[id].mine.rating, 4); assert.equal(w[id].revealed, true); }
    assert.deepEqual(alice.stats().rows, ['own:club:old', 'own:club:past']);
    assert.deepEqual(kinds(alice, 'own'), ['today']);
    // The next plain feed keeps them.
    w = byId(await alice.request('/clubs/club/feed'));
    assert.equal(w.past.mine.rating, 4);
    // A ranking save rates a text off screen: the page shows the new stars at once.
    await alice.request('/clubs/club/works/past', { method: 'POST', body: { action: 'rate', rating: 5 } });
    w = byId(await alice.request('/clubs/club/feed'));
    assert.equal(w.past.mine.rating, 5);
    assert.deepEqual(kinds(alice, 'own'), ['today']);
    // Another device marks an older text unread: the record says so, the kept row is dropped.
    await other.request('/clubs/club/works/old', { method: 'POST', body: { action: 'unread' } });
    await until(async () => { const x = byId(await alice.request('/clubs/club/feed')).old; return x.partial === true && x.mine == null; }, 'the record did not override the kept row');
    // A text the app needs (an unsent draft on this device) is read live wherever its card is.
    alice.need('club', ['old']);
    w = byId(await alice.request('/clubs/club/feed'));
    assert.equal(w.old.partial, undefined);
    assert.equal(w.old.mine.status, 'reading');
    assert.equal(w.old.mine.comment, 'alice on old');
    assert.deepEqual(kinds(alice, 'own'), ['old', 'today']);
    alice.need('club', []);
    // A legacy checkmark (a done row with no record entry): drawn as not checked
    // off until its row is read; then the record is repaired.
    await env.withSecurityRulesDisabled(ctx => updateDoc(checksRef(ctx.firestore(), 'alice'), { 'works.old': deleteField(), last: 'old' }));
    await other.request('/clubs/club/works/old', { method: 'POST', body: { action: 'restore' } }).catch(() => {});
    await env.withSecurityRulesDisabled(ctx => updateDoc(checksRef(ctx.firestore(), 'alice'), { 'works.old': deleteField(), last: 'old' }));
    assert.equal((await getDoc(rowRef(db('alice'), 'old', 'alice'))).data().status, 'done');
    const cold = page();
    w = byId(await cold.request('/clubs/club/feed'));
    assert.equal(w.old.partial, true);
    assert.equal(w.old.mine, null);
    cold.attend('club', ['old']);
    w = byId(await cold.request('/clubs/club/feed'));
    assert.equal(w.old.mine.status, 'done');
    await until(async () => (await getDoc(checksRef(db('alice'), 'alice'))).data().works.old != null, 'the legacy checkmark was not repaired');
    const healedAt = (await getDoc(checksRef(db('alice'), 'alice'))).data().works.old;
    assert.ok(healedAt.isEqual((await getDoc(rowRef(db('alice'), 'old', 'alice'))).data().completedAt));
  } finally { writer.reset(); bob.reset(); other.reset(); for (const p of pages) p.reset(); }
});

// ---------- One's own rows in one query: the stamp (uid, club), the collection group rule
const stampOf = async (uid, w = 'today') => { const d = (await getDoc(rowRef(db(uid), w, uid))).data(); return [d?.uid, d?.club]; };
const mineQuery = (asker, uid = asker, club = 'club') => query(collectionGroup(db(asker), 'reads'), where('uid', '==', uid), where('club', '==', club));
const stampAll = () => env.withSecurityRulesDisabled(async ctx => {
  const d = ctx.firestore();
  for (const w of ['today', 'past', 'old']) for (const r of (await getDocs(collection(d, `${base}/works/${w}/reads`))).docs) await updateDoc(r.ref, { uid: r.id, club: 'club' });
});

test('stamp: a row may carry its own uid and club, both or neither, never another\'s, and keeps them', async () => {
  const fresh = extra => ({ status: 'reading', startedAt: serverTimestamp(), completedAt: null, joinedOnDay: true, comment: '', commentAt: null, updatedAt: serverTimestamp(), ...extra });
  await assertFails(setDoc(rowRef(db('bob'), 'today', 'bob'), fresh({ uid: 'alice', club: 'club' })));
  await assertFails(setDoc(rowRef(db('bob'), 'today', 'bob'), fresh({ uid: 'bob', club: 'other' })));
  await assertFails(setDoc(rowRef(db('bob'), 'today', 'bob'), fresh({ uid: 'bob' })));
  await assertFails(setDoc(rowRef(db('bob'), 'today', 'bob'), fresh({ club: 'club' })));
  await assertFails(setDoc(rowRef(db('bob'), 'today', 'bob'), fresh({ uid: 7, club: 'club' })));
  await assertSucceeds(setDoc(rowRef(db('bob'), 'today', 'bob'), fresh({ uid: 'bob', club: 'club' })));
  // Without the stamp, as older pages write it: still accepted, and stampable later.
  await assertSucceeds(setDoc(rowRef(db('cara'), 'today', 'cara'), fresh({})));
  const cara = rowRef(db('cara'), 'today', 'cara');
  await assertFails(updateDoc(cara, { status: 'done', completedAt: serverTimestamp(), uid: 'bob', club: 'club', updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(cara, { status: 'done', completedAt: serverTimestamp(), uid: 'cara', club: 'club', updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(cara, { rating: 3, updatedAt: serverTimestamp() }));
  assert.deepEqual(await stampOf('cara'), ['cara', 'club']);
  // Stamped stays stamped, and nobody else can stamp or restamp it.
  await assertFails(setDoc(cara, { status: 'done', startedAt: (await getDoc(cara)).data().startedAt, completedAt: (await getDoc(cara)).data().completedAt, joinedOnDay: true, comment: '', commentAt: null, rating: 3, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(cara, { uid: 'alice', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(rowRef(db('alice'), 'today', 'cara'), { uid: 'alice', club: 'club', updatedAt: serverTimestamp() }));
});

test('own rows in one query: a member lists her own stamped rows, drafts included, and nobody else\'s by any query', async () => {
  await submit('alice'); await submit('bob'); await action('cara', 'today', 'reading'); await action('alice', 'past', 'done', false);
  await stampAll();
  const mine = await assertSucceeds(getDocs(mineQuery('alice')));
  assert.deepEqual(mine.docs.map(d => d.ref.path).sort(), [`${base}/works/past/reads/alice`, `${base}/works/today/reads/alice`]);
  // Cara has not finished anything: her own draft row is hers to list, nothing more.
  assert.deepEqual((await assertSucceeds(getDocs(mineQuery('cara')))).docs.map(d => d.ref.path), [`${base}/works/today/reads/cara`]);
  // Anyone else's rows, by any shape of query on the collection group.
  await assertFails(getDocs(mineQuery('alice', 'bob')));
  await assertFails(getDocs(mineQuery('cara', 'alice')));
  await assertFails(getDocs(collectionGroup(db('alice'), 'reads')));
  await assertFails(getDocs(query(collectionGroup(db('alice'), 'reads'), where('club', '==', 'club'))));
  await assertFails(getDocs(query(collectionGroup(db('alice'), 'reads'), where('uid', '==', 'alice'))));
  await assertFails(getDocs(query(collectionGroup(db('alice'), 'reads'), where('uid', 'in', ['alice', 'bob']), where('club', '==', 'club'))));
  await assertFails(getDocs(query(collectionGroup(db('alice'), 'reads'), where('uid', '>=', 'a'), where('club', '==', 'club'))));
  await assertFails(getDocs(query(collectionGroup(db('alice'), 'reads'), where('status', '==', 'done'))));
  await assertFails(getDocs(query(collectionGroup(db('alice'), 'reads'), where('submittedAt', '>=', Timestamp.fromMillis(0)))));
  // The per-text guarantees are as they were: no listing of a text's rows, drafts never.
  await assertFails(getDocs(collection(db('cara'), `${base}/works/today/reads`)));
  await assertFails(getDocs(query(collection(db('cara'), `${base}/works/today/reads`), where('uid', '==', 'alice'), where('club', '==', 'club'))));
  await assertFails(getDocs(query(collection(db('alice'), `${base}/works/today/reads`), where('uid', '==', 'cara'), where('club', '==', 'club'))));
  await assertFails(getDoc(rowRef(db('alice'), 'today', 'cara')));
  await assertFails(getDoc(rowRef(db('cara'), 'today', 'alice')));
  // Signed out, a stranger, and a member of another club asking for this one.
  await assertFails(getDocs(mineQuery(null, 'alice')));
  await assertFails(getDocs(mineQuery('outsider')));
  await assertFails(getDocs(mineQuery('alice', 'alice', 'no-such-club')));
});

test('own rows in one query: a member who has left the club lists nothing, her own old rows included', async () => {
  await submit('cara'); await stampAll();
  assert.equal((await assertSucceeds(getDocs(mineQuery('cara')))).size, 1);
  // Bookrank removes the membership document: access ends at once.
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'clubs/club/members/cara')));
  await assertFails(getDocs(mineQuery('cara')));
  // Removed from the programme's participants, membership document still there: also nothing.
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'clubs/club/members/cara'), { display_name: 'cara' });
    await updateDoc(doc(ctx.firestore(), base), { participantUids: ['alice', 'bob'] });
  });
  await assertFails(getDocs(mineQuery('cara')));
});

test('own rows in one query: a collection called reads elsewhere in the database is not opened by the rule', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'elsewhere/x/reads/alice'), { uid: 'alice', club: 'club', secret: 'OTHER APP' });
    await setDoc(doc(ctx.firestore(), 'elsewhere/x/reads/bob'), { uid: 'bob', club: 'club', secret: 'OTHER APP' });
  });
  // The rule is about the fields, so Alice's query reaches a foreign row stamped
  // with her own uid and a club she belongs to, and only such a row: nobody
  // but an administrator can have written one. Never another member's.
  await assertFails(getDoc(doc(db('alice'), 'elsewhere/x/reads/alice')));
  await assertFails(getDocs(collection(db('alice'), 'elsewhere/x/reads')));
  await assertFails(getDocs(query(collection(db('alice'), 'elsewhere/x/reads'), where('uid', '==', 'bob'), where('club', '==', 'club'))));
  await assertFails(setDoc(doc(db('alice'), 'elsewhere/x/reads/alice'), { uid: 'alice', club: 'club' }));
});

const run = promisify(execFile);
const backfill = (...args) => run(process.execPath, [fileURLToPath(new URL('../scripts/backfill-read-uids.mjs', import.meta.url)), ...args],
  { env: { ...process.env, EMULATOR: '127.0.0.1:8189', PROJECT: projectId, CLUB: 'club' } });

test('backfill script: a dry run writes nothing; --apply stamps every row and nothing else; --enable and --disable switch the query; --remove undoes it', { timeout: 40000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  await submit('alice'); await submit('bob', 'past'); await action('cara', 'old', 'reading', false);
  const before = (await getDoc(rowRef(db('alice'), 'today', 'alice'))).data();
  let out = JSON.parse((await backfill()).stdout);
  assert.deepEqual([out.rows, out.stamped, out.unstamped, out.plan.stamp, out.apply], [3, 0, 3, 3, false]);
  assert.deepEqual(await stampOf('alice'), [undefined, undefined]);
  assert.equal(JSON.stringify(out).includes('alice finished'), false);
  await backfill('--apply');
  assert.deepEqual(await stampOf('alice'), ['alice', 'club']);
  assert.deepEqual(await stampOf('bob', 'past'), ['bob', 'club']);
  assert.deepEqual(await stampOf('cara', 'old'), ['cara', 'club']);
  const after = (await getDoc(rowRef(db('alice'), 'today', 'alice'))).data();
  const { uid, club, ...rest } = after;
  assert.deepEqual(Object.keys(rest).sort(), Object.keys(before).sort());
  assert.ok(after.updatedAt.isEqual(before.updatedAt));
  assert.equal(after.comment, before.comment);
  assert.equal((await getDoc(doc(db('alice'), base))).data().readsByUid, undefined);
  // A second run finds nothing to do; a row written meanwhile without the stamp is picked up.
  await action('cara', 'today', 'reading');
  out = JSON.parse((await backfill()).stdout);
  assert.deepEqual([out.rows, out.stamped, out.unstamped], [4, 3, 1]);
  await backfill('--enable', '--apply');
  assert.deepEqual(await stampOf('cara'), ['cara', 'club']);
  assert.equal((await getDoc(doc(db('alice'), base))).data().readsByUid, true);
  // Members go on writing their stamped rows under the rules.
  await assertSucceeds(updateDoc(rowRef(db('alice'), 'today', 'alice'), { rating: 2, updatedAt: serverTimestamp() }));
  // Removing needs the switch off first.
  await assert.rejects(backfill('--remove', '--apply'), /--disable first/);
  assert.deepEqual(await stampOf('alice'), ['alice', 'club']);
  // Switching off alone leaves the rows alone.
  await action('bob', 'today', 'reading');
  await backfill('--disable', '--apply');
  assert.equal((await getDoc(doc(db('alice'), base))).data().readsByUid, false);
  assert.deepEqual(await stampOf('bob'), [undefined, undefined]);
  assert.deepEqual(await stampOf('alice'), ['alice', 'club']);
  await backfill('--remove', '--apply');
  assert.equal((await getDoc(doc(db('alice'), base))).data().readsByUid, false);
  for (const [u, w] of [['alice', 'today'], ['bob', 'past'], ['cara', 'old'], ['cara', 'today']]) assert.deepEqual(await stampOf(u, w), [undefined, undefined]);
  assert.equal((await getDoc(rowRef(db('alice'), 'today', 'alice'))).data().comment, before.comment);
});

test('browser adapter, own rows in one query: one listener instead of one per text; unstamped rows are still found; writes carry the stamp', { timeout: 40000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore(), { readsByUid: true }));
  // Rows from before the backfill: Alice has checked off `past` and is reading `old`.
  await action('alice', 'past', 'done', false); await action('alice', 'old', 'reading', false);
  const alice = backendFor('alice'), phone = backendFor('alice'), bob = backendFor('bob');
  try {
    let f = await alice.request('/clubs/club/feed');
    const status = (feed, id) => feed.days.flatMap(d => d.works).find(w => w.id === id).mine?.status ?? null;
    assert.deepEqual(['past', 'old', 'today'].map(id => status(f, id)), ['done', 'reading', null]);
    assert.deepEqual(alice.stats().ownQuery, ['club']);
    // Unstamped rows keep their own listener; a text with no row keeps none.
    assert.deepEqual(kinds(alice, 'own'), ['old', 'past']);
    // Every write stamps the row, which then arrives by the one query.
    await alice.request('/clubs/club/works/old', { method: 'POST', body: { action: 'complete' } });
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'complete' } });
    assert.deepEqual(await stampOf('alice', 'old'), ['alice', 'club']);
    assert.deepEqual(await stampOf('alice', 'today'), ['alice', 'club']);
    f = await alice.request('/clubs/club/feed');
    assert.deepEqual(['past', 'old', 'today'].map(id => status(f, id)), ['done', 'done', 'done']);
    assert.deepEqual(kinds(alice, 'own'), ['past']);
    assert.equal(f.personal.completed, 3);
    // After the backfill no row needs a listener of its own.
    await stampAll();
    await until(async () => { await alice.request('/clubs/club/feed'); return kinds(alice, 'own').length === 0; }, 'the per-text listener stayed after the backfill');
    assert.deepEqual(['past', 'old', 'today'].map(id => status(f, id)), ['done', 'done', 'done']);
    // Her other device sees her writes, drafts included, through its own one query.
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'rate', rating: 5 } });
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'comment', comment: 'ALICE PRIVATE DRAFT' } });
    assert.equal((await feedWork(alice, 'today')).mine.comment, 'ALICE PRIVATE DRAFT');
    assert.equal((await feedWork(phone, 'today')).mine.comment, 'ALICE PRIVATE DRAFT');
    assert.deepEqual(kinds(phone, 'own'), []);
    await phone.request('/clubs/club/works/today', { method: 'POST', body: { action: 'submit', comment: 'ALICE SHARED' } });
    await until(async () => (await feedWork(alice, 'today')).revealed === true, 'the other device\'s submission did not arrive');
    // Bob sees nothing of Alice's drafts, and only his own rows; the reveal gate is as it was.
    await alice.request('/clubs/club/works/past', { method: 'POST', body: { action: 'comment', comment: 'ALICE DRAFT ON PAST' } });
    const b = await bob.request('/clubs/club/feed');
    assert.equal(JSON.stringify(b).includes('ALICE'), false);
    assert.deepEqual(['past', 'old', 'today'].map(id => status(b, id)), [null, null, null]);
    assert.deepEqual(kinds(bob, 'own'), []);
    assert.deepEqual(kinds(bob, 'shared'), []);
    // Mark as unread and Undo go through the stamped row.
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'unread' } });
    let w = await feedWork(alice, 'today');
    assert.deepEqual([w.revealed, w.mine.status, w.mine.comment], [false, 'reading', 'ALICE SHARED']);
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'restore' } });
    assert.equal((await feedWork(alice, 'today')).mine.status, 'done');
    // A row another page wrote without the stamp (older code) is found on Refresh.
    await action('bob', 'old', 'done', false);
    assert.equal(status(await bob.request('/clubs/club/feed'), 'old'), null);
    assert.equal(status(await bob.request('/clubs/club/feed', { fresh: true }), 'old'), 'done');
    assert.deepEqual(kinds(bob, 'own'), ['old']);
  } finally { alice.reset(); phone.reset(); bob.reset(); }
});

// The rules before the stamp: no collection group rule, no stamp.
const rulesBeforeStamp = rulesBeforeOwnPace
  .replace(/match \/\{path=\*\*\}\/reads\/\{uid\} \{[\s\S]*?\n    \}\n/, '')
  .replaceAll(", 'uid', 'club'])", '])')
  .replace(/\n\s*\/\/ The owner's stamp[\s\S]*?d\.get\('club', club\) == club/, '')
  .replace(/\n\s*\/\/ A stamped row stays stamped[^\n]*/, '')
  .replace(/\n\s*&& \(!\('uid' in resource\.data\) \|\| 'uid' in request\.resource\.data\)/, '');

test('browser adapter, deploy order: with the switch on but the old rules, and with the new rules but the switch off, everything works by a listener per text and nothing is stamped', { timeout: 40000 }, async () => {
  for (const marker of ['path=**', "'uid'", "'club'", 'stamped']) assert.equal(rulesBeforeStamp.includes(marker), false, marker);
  // Its own project, so nothing is left in the one the older tests use.
  const old = await initializeTestEnvironment({ projectId: 'demo-daily-dose-before-stamp', firestore: { host: '127.0.0.1', port: 8189, rules: rulesBeforeStamp } });
  const seed = async (e, extra) => {
    await e.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      // What the round before left behind.
      for (const path of ['completions', ...['today', 'past', 'old'].flatMap(w => [`works/${w}/reads`, `works/${w}/reactions`])])
        for (const r of (await getDocs(collection(d, `${base}/${path}`))).docs) await deleteDoc(r.ref);
      await setDoc(doc(d, 'clubs/club'), { name: 'Test club', member_uids: ['alice', 'bob'] });
      for (const u of ['alice', 'bob']) await setDoc(doc(d, `clubs/club/members/${u}`), { display_name: u });
      await setDoc(doc(d, base), { organizerUids: ['alice'], participantUids: ['alice', 'bob'], dayWorkIds: [{ ids: ['today', 'past', 'old'] }] });
      await threeDays(d, extra);
    });
  };
  try {
    for (const [e, extra, label] of [[old, { readsByUid: true }, 'old rules, switch on'], [old, {}, 'old rules, switch off'], [env, {}, 'new rules, switch off'], [env, { readsByUid: false }, 'new rules, switched off again']]) {
      await seed(e, extra);
      const alice = backendFor('alice', e.authenticatedContext('alice').firestore()), bob = backendFor('bob', e.authenticatedContext('bob').firestore());
      try {
        // The old rules refuse a stamped row outright: this is why the switch comes last.
        if (e === old) await assertFails(setDoc(rowRef(e.authenticatedContext('bob').firestore(), 'old', 'bob'), { status: 'reading', startedAt: serverTimestamp(), completedAt: null, joinedOnDay: false, comment: '', commentAt: null, updatedAt: serverTimestamp(), uid: 'bob', club: 'club' }));
        await finishAll(alice, 'alice'); await finishAll(bob, 'bob');
        const f = await alice.request('/clubs/club/feed');
        assert.equal(f.personal.completed, 3, label);
        const w = f.days.flatMap(d => d.works).find(x => x.id === 'past');
        assert.equal(thoughtOf(w, 'bob').text, 'bob on past', label);
        assert.deepEqual(alice.stats().ownQuery, [], label);
        assert.deepEqual(kinds(alice, 'own'), ['old', 'past', 'today'], label);
        assert.deepEqual(kinds(alice, 'shared'), ['today'], label);
        const row = (await getDoc(rowRef(e.authenticatedContext('alice').firestore(), 'today', 'alice'))).data();
        assert.equal('uid' in row || 'club' in row, false, label);
        await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'unread' } });
        assert.equal((await feedWork(alice, 'today')).revealed, false, label);
      } finally { alice.reset(); bob.reset(); }
    }
  } finally { await old.cleanup(); }
});

test('browser adapter: switching the one query on and off under an open page changes the listeners, not what is shown', { timeout: 40000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  const alice = backendFor('alice');
  try {
    await finishAll(alice, 'alice');
    const done = async () => (await alice.request('/clubs/club/feed')).personal.completed;
    assert.equal(await done(), 3);
    assert.deepEqual(kinds(alice, 'own'), ['old', 'past', 'today']);
    await backfill('--enable', '--apply');
    await until(async () => { await done(); return alice.stats().ownQuery.length === 1 && kinds(alice, 'own').length === 0; }, 'the page did not move to the one query');
    assert.equal(await done(), 3);
    await alice.request('/clubs/club/works/past', { method: 'POST', body: { action: 'unread' } });
    assert.equal(await done(), 2);
    await backfill('--disable', '--apply');
    await until(async () => { await done(); return alice.stats().ownQuery.length === 0 && kinds(alice, 'own').length === 3; }, 'the page did not go back to a listener per text');
    assert.equal(await done(), 2);
    await alice.request('/clubs/club/works/past', { method: 'POST', body: { action: 'restore' } });
    assert.equal(await done(), 3);
  } finally { alice.reset(); }
});

// ---------- Outbox for saves (SPEC.md): a draft from the outbox carries where
// it began (`base`) and when it was typed (`at`); a different thought saved
// meanwhile from one's other device is told apart, and the newer typing wins.
test('browser adapter, outbox: a draft meeting a thought from one\'s other device keeps the newer typing and says so; rules unchanged', { timeout: 30000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  const phone = backendFor('alice'), laptop = backendFor('alice');
  const act = (client, body) => client.request('/clubs/club/works/today', { method: 'POST', body });
  const comment = async () => (await getDoc(rowRef(db('alice'), 'today', 'alice'))).data().comment;
  try {
    await act(phone, { action: 'complete' });
    await act(phone, { action: 'comment', comment: 'first' });
    // No conflict: the row still holds the base, or already this text.
    assert.equal(await act(phone, { action: 'comment', comment: 'second', base: 'first', at: Date.now() }), undefined);
    assert.equal(await act(phone, { action: 'comment', comment: 'second', base: 'first', at: Date.now() }), undefined);
    // The phone began from "second" and was typed before the laptop saved: the laptop's stays.
    const typed = Date.now() - 60000;
    await act(laptop, { action: 'comment', comment: 'from the laptop' });
    assert.deepEqual(await act(phone, { action: 'comment', comment: 'from the phone', base: 'second', at: typed }), { conflict: 'theirs', theirs: 'from the laptop' });
    assert.equal(await comment(), 'from the laptop');
    // Typed after the laptop's save: the phone's is written.
    assert.deepEqual(await act(phone, { action: 'comment', comment: 'from the phone', base: 'second', at: Date.now() + 5000 }), { conflict: 'mine', theirs: 'from the laptop' });
    assert.equal(await comment(), 'from the phone');
    // A draft without a base is written as before; base and at belong to drafts only.
    assert.equal(await act(laptop, { action: 'comment', comment: 'plain' }), undefined);
    await assert.rejects(act(phone, { action: 'rate', rating: 3, base: 'x' }), /Unexpected reading fields/);
    await assert.rejects(act(phone, { action: 'submit', comment: 'x', at: 1 }), /Unexpected reading fields/);
    // Finishing still needs stars, and is not a draft: it writes its thought.
    await act(phone, { action: 'rate', rating: 3 });
    await act(phone, { action: 'submit', comment: 'finished' });
    assert.equal(await comment(), 'finished');
  } finally { phone.reset(); laptop.reset(); }
});

// Counted when it was done (SPEC.md): a check off may carry the time it was
// made on the phone (writtenAt), never after the server's time and at most
// 24 hours before it, only on the checkmark itself.
test('counted when it was done: a checkmark may carry its phone time up to 24 hours back, never ahead, and nothing else may carry one', async () => {
  const hour = 3600000, at = ms => Timestamp.fromMillis(Date.now() + ms);
  await action('bob', 'today', 'reading');
  const ref = rowRef(db('bob'), 'today', 'bob');
  const check = writtenAt => ({ status: 'done', completedAt: serverTimestamp(), writtenAt, updatedAt: serverTimestamp() });
  // Ahead of the server, or more than 24 hours back: refused.
  await assertFails(updateDoc(ref, check(at(10 * 60000))));
  await assertFails(updateDoc(ref, check(at(-25 * hour))));
  await assertFails(updateDoc(ref, check('yesterday')));
  // Within the window: accepted, and the server's own time is kept beside it.
  await assertSucceeds(updateDoc(ref, check(at(-23 * hour))));
  const row = (await getDoc(ref)).data();
  assert.ok(row.writtenAt.toMillis() < row.completedAt.toMillis());
  // Once checked off it cannot be moved, added or given to a later write.
  await assertFails(updateDoc(ref, { writtenAt: at(-hour), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { comment: 'a thought', commentAt: serverTimestamp(), writtenAt: at(-2 * hour), updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(ref, { comment: 'a thought', commentAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  // Without a check off there is no phone time: not on a row being read,
  // not on a row that only starts reading, not by Mark as unread keeping it.
  await assertFails(setDoc(rowRef(db('cara'), 'today', 'cara'), { status: 'reading', startedAt: serverTimestamp(), completedAt: null, joinedOnDay: true,
    comment: '', commentAt: null, writtenAt: at(-hour), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { status: 'reading', completedAt: null, submittedAt: null, updatedAt: serverTimestamp() }));
  // A new row checked off at once may carry one, and "joined on the day"
  // follows it: the text closed an hour ago, the check off was made before.
  const fresh = (joinedOnDay, writtenAt) => setDoc(rowRef(db('cara'), 'past', 'cara'), { status: 'done', startedAt: serverTimestamp(), completedAt: serverTimestamp(),
    joinedOnDay, comment: '', commentAt: null, ...(writtenAt ? { writtenAt } : {}), updatedAt: serverTimestamp() });
  await assertFails(fresh(true, null));
  await assertFails(fresh(false, at(-2 * hour)));
  await assertSucceeds(fresh(true, at(-2 * hour)));
});

test('counted when it was done: Mark as unread sets the phone time aside and Undo brings back exactly that; the completion record holds the time it counts at', async () => {
  const hour = 3600000, at = ms => Timestamp.fromMillis(Date.now() + ms);
  await action('bob', 'today', 'reading');
  const d = db('bob'), ref = rowRef(d, 'today', 'bob');
  // The record must hold the phone time when the row has one, not the server's.
  let b = writeBatch(d);
  b.update(ref, { status: 'done', completedAt: serverTimestamp(), writtenAt: at(-2 * hour), updatedAt: serverTimestamp() });
  b.set(checksRef(d, 'bob'), { works: { today: serverTimestamp() }, last: 'today' });
  await assertFails(b.commit());
  const written = at(-2 * hour);
  b = writeBatch(d);
  b.update(ref, { status: 'done', completedAt: serverTimestamp(), writtenAt: written, updatedAt: serverTimestamp() });
  b.set(checksRef(d, 'bob'), { works: { today: written }, last: 'today' });
  await assertSucceeds(b.commit());
  const row = (await getDoc(ref)).data();
  // Unread: the phone time goes, and only it may be set aside.
  const unread = { status: 'reading', completedAt: null, submittedAt: null, undoCompletedAt: row.completedAt, writtenAt: null, updatedAt: serverTimestamp() };
  await assertFails(updateDoc(ref, { ...unread, undoWrittenAt: at(-20 * hour) }));
  await assertSucceeds(updateDoc(ref, { ...unread, undoWrittenAt: row.writtenAt }));
  // Undo: the checkmark time and exactly the phone time set aside.
  const restore = writtenAt => ({ status: 'done', completedAt: row.completedAt, undoCompletedAt: null, undoWrittenAt: null, writtenAt, updatedAt: serverTimestamp() });
  await assertFails(updateDoc(ref, restore(at(-20 * hour))));
  await assertFails(updateDoc(ref, restore(null)));
  await assertSucceeds(updateDoc(ref, restore(row.writtenAt)));
  const back = (await getDoc(ref)).data();
  assert.ok(back.writtenAt.isEqual(row.writtenAt) && back.completedAt.isEqual(row.completedAt));
  // A fresh checkmark after unread may not keep an old set-aside time.
  await assertSucceeds(updateDoc(ref, { ...unread, undoWrittenAt: row.writtenAt }));
  await assertFails(updateDoc(ref, { status: 'done', completedAt: serverTimestamp(), undoCompletedAt: null, updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(ref, { status: 'done', completedAt: serverTimestamp(), undoCompletedAt: null, undoWrittenAt: null, updatedAt: serverTimestamp() }));
});

test('browser adapter, counted when it was done: a check off made before the day closed and sent after counts on the day; too old or ahead counts when it arrives', { timeout: 30000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore()));
  const hour = 3600000;
  const phone = backendFor('alice'), organiser = backendFor('alice');
  const act = (id, body) => phone.request(`/clubs/club/works/${id}`, { method: 'POST', body });
  const row = async id => (await getDoc(rowRef(db('alice'), id, 'alice'))).data();
  try {
    // "old" closed an hour ago: checked off on the phone 90 minutes ago, sent now.
    await act('old', { action: 'complete', writtenAt: Date.now() - 1.5 * hour });
    let r = await row('old');
    assert.ok(r.writtenAt.toMillis() < r.completedAt.toMillis() - hour);
    assert.equal(r.joinedOnDay, true);
    let w = await feedWork(phone, 'old', { fresh: true });
    assert.equal(w.mine.onTime, true);
    assert.equal(w.mine.completedAt, r.writtenAt.toMillis());
    const view = await organiser.request('/clubs/club/organiser');
    assert.equal(view.checks.alice.old.onTime, true);
    assert.equal(view.checks.alice.old.at, r.writtenAt.toMillis());
    // Mark as unread and Undo keep it on the day.
    await act('old', { action: 'unread' });
    assert.equal((await row('old')).writtenAt, undefined);
    await act('old', { action: 'restore' });
    r = await row('old');
    assert.equal(r.writtenAt.toMillis(), view.checks.alice.old.at);
    // More than a day back: sent without the phone time, counts now (catch-up).
    await act('past', { action: 'complete', writtenAt: Date.now() - 30 * hour });
    r = await row('past');
    assert.equal(r.writtenAt, undefined);
    w = await feedWork(phone, 'past', { fresh: true });
    assert.equal(w.mine.onTime, false);
    // A phone clock ahead of the server: the time is held back to now, accepted.
    await act('today', { action: 'complete', writtenAt: Date.now() + hour });
    r = await row('today');
    assert.ok(r.writtenAt.toMillis() <= r.completedAt.toMillis());
    // Only a check off carries one.
    await assert.rejects(act('today', { action: 'rate', rating: 3, writtenAt: Date.now() }), /Unexpected reading fields/);
    await assert.rejects(act('today', { action: 'submit', comment: 'x', writtenAt: Date.now() }), /Unexpected reading fields/);
  } finally { phone.reset(); organiser.reset(); }
});

// ---------- Your earlier thoughts (SPEC.md)
const ownPace = (e, names = { alice: 'Alice', bob: 'Bob' }, earlier = {}) => e.withSecurityRulesDisabled(async ctx => {
  await setDoc(doc(ctx.firestore(), `${base}/shared/roster`), { names, earlier });
  await updateDoc(doc(ctx.firestore(), base), { joinByInvitation: true });
});
const answer = (b, on) => b.request('/clubs/club/earlier', on === undefined ? {} : { method: 'POST', body: { on } }).then(r => r.earlier);

test('earlier thoughts: nothing to ask before the migration or under the rules of before; off until said; one\'s own yes, taken back at will', { timeout: 40000 }, async () => {
  const alice = backendFor('alice'), bob = backendFor('bob'), cara = backendFor('cara'), outsider = backendFor('outsider');
  const before = await initializeTestEnvironment({ projectId: 'demo-daily-dose-before-pace', firestore: { host: '127.0.0.1', port: 8189, rules: rulesBeforeOwnPace } });
  try {
    await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), `${base}/shared/roster`)));
    assert.equal(await answer(alice), null);
    await assert.rejects(answer(alice, true), /Nothing was changed/);
    await ownPace(env);
    const stored = async () => (await getDoc(doc(db('bob'), `${base}/shared/roster`))).data();
    assert.deepEqual([await answer(alice), await answer(bob), (await stored()).earlier], [false, false, {}]);
    assert.equal(await answer(alice, true), true);
    assert.deepEqual(Object.keys((await stored()).earlier), ['alice']);
    assert.ok((await stored()).earlier.alice instanceof Timestamp);
    assert.deepEqual([await answer(alice), await answer(bob)], [true, false]);
    assert.equal(await answer(bob, true), true); assert.equal(await answer(alice, false), false);
    assert.deepEqual(Object.keys((await stored()).earlier), ['bob']);
    assert.deepEqual((await stored()).names, { alice: 'Alice', bob: 'Bob' });
    await assert.rejects(answer(alice, 'yes'), /Unknown answer/);
    // A member the migration did not name is not asked; an outsider is not either.
    assert.deepEqual([await answer(cara), await answer(outsider)], [null, null]);
    await assert.rejects(answer(outsider, true), /Nothing was changed/);
    // Rolled back to the rules of before: the documents are there, the question is not.
    await before.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'clubs/club'), { name: 'Test club', member_uids: ['alice'] }); await setDoc(doc(d, 'clubs/club/members/alice'), { display_name: 'alice' });
      await setDoc(doc(d, base), { organizerUids: ['alice'], participantUids: ['alice'], dayWorkIds: [] });
    });
    await ownPace(before, { alice: 'Alice' }, { alice: Timestamp.now() });
    const back = backendFor('alice', before.authenticatedContext('alice').firestore());
    try { assert.equal(await answer(back), null); await assert.rejects(answer(back, false), /Nothing was changed/); } finally { back.reset(); }
  } finally { for (const b of [alice, bob, cara, outsider]) b.reset(); await before.cleanup(); }
});

test('once people join by invitation every write carries the stamp, with the one query still off', { timeout: 40000 }, async () => {
  await env.withSecurityRulesDisabled(ctx => threeDays(ctx.firestore(), {}));
  const alice = backendFor('alice');
  try {
    await alice.request('/clubs/club/works/past', { method: 'POST', body: { action: 'complete' } });
    await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), base), { joinByInvitation: false }));
    await until(async () => (await getDoc(doc(db('alice'), base))).data().joinByInvitation === false, 'switch');
    await ownPace(env);
    await alice.request('/clubs/club/feed');
    await new Promise(r => setTimeout(r, 500));
    await alice.request('/clubs/club/works/today', { method: 'POST', body: { action: 'complete' } });
    assert.deepEqual(await stampOf('alice', 'today'), ['alice', 'club']);
    // An older row gets it with its next write; nothing is listened to differently.
    await alice.request('/clubs/club/works/past', { method: 'POST', body: { action: 'rate', rating: 3 } });
    assert.deepEqual(await stampOf('alice', 'past'), ['alice', 'club']);
    const w = await feedWork(alice, 'past');
    assert.deepEqual([w.mine.status, w.mine.rating, alice.stats().ownQuery], ['done', 3, []]);
  } finally { alice.reset(); }
});
// 21.12.2026: two feeds asked at once on a new page (the first draw and a
// second refresh) each wrote the session clock; the read of the one then
// held the other's server time still pending, null, and the page counted
// from 1970: "We begin", Day 00, no readings, the Day 1 form. One ask at a
// time per club, and an unread server time is never kept.
test('browser adapter: feeds asked at once on a new page keep the server time', { timeout: 30000 }, async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const now = Date.now();
    await updateDoc(doc(ctx.firestore(), base), { startDate: new Date(now).toISOString().slice(0, 10), timezone: 'UTC', boundaries: Array.from({ length: 51 }, (_, i) => Timestamp.fromMillis(now - 3600000 + i * 86400000)) });
  });
  for (let round = 0; round < 6; round++) {
    const alice = createFirestoreBackend(null, () => ({ uid: 'alice', displayName: 'Alice' }), db('alice')._delegate);
    try {
      const feeds = await Promise.all([alice.request('/clubs/club/feed'), alice.request('/clubs/club/feed', { early: true })]);
      for (const f of feeds) {
        assert.ok(Math.abs(f.now - Date.now()) < 60000, `round ${round}: the feed's time is the server's (${new Date(f.now).toISOString()})`);
        assert.ok(f.campaign.currentDay >= 1 && f.campaign.editable === false, `round ${round}: the programme has started (Day ${f.campaign.currentDay})`);
      }
    } finally { alice.reset(); }
  }
  // Even on a page that counts wrong, a started programme's Day 1 cannot be moved.
  const values = { startDate: '2027-01-01', timezone: 'Europe/Helsinki', boundaries: scheduleDates('2027-01-01', 'Europe/Helsinki').map(Timestamp.fromMillis), updatedAt: serverTimestamp() };
  await assertFails(updateDoc(doc(db('alice'), base), values));
});

// Highlights (SPEC.md "Highlights"): private to their owner, in shape, only on open texts.
const hlRef = (d, owner, id) => doc(d, `${base}/highlights/${owner}/items/${id}`);
const hlDoc = (owner, extra = {}) => ({ v: 1, uid: owner, club: 'club', work: 'today', day: 1, start: 10, end: 20, quote: 'a passage.', prefix: 'before ', suffix: ' after', note: '', at: Date.now(),
  createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...extra });
const highlight = (uid, id = 'abcdefgh0123456789AB', extra = {}, owner = uid) => setDoc(hlRef(db(uid), owner, id), hlDoc(owner, extra));
test('highlights: the owner makes, reads, lists, notes and deletes her own; nobody else, the organiser included, reads, lists or writes them', async () => {
  await assertSucceeds(highlight('bob'));
  await assertSucceeds(highlight('bob', 'second-highlight_01', { work: 'past', start: 0, end: 4, quote: 'Rain' }));
  assert.equal((await assertSucceeds(getDocs(collection(db('bob'), `${base}/highlights/bob/items`)))).size, 2);
  await assertSucceeds(getDoc(hlRef(db('bob'), 'bob', 'abcdefgh0123456789AB')));
  await assertSucceeds(updateDoc(hlRef(db('bob'), 'bob', 'abcdefgh0123456789AB'), { note: 'Mine.', updatedAt: serverTimestamp() }));
  assert.equal((await getDoc(hlRef(db('bob'), 'bob', 'abcdefgh0123456789AB'))).data().note, 'Mine.');
  await assertSucceeds(highlight('alice'));                                // the organiser has her own
  for (const other of ['alice', 'cara', 'outsider', null]) {
    await assertFails(getDoc(hlRef(db(other), 'bob', 'abcdefgh0123456789AB')));
    await assertFails(getDocs(collection(db(other), `${base}/highlights/bob/items`)));
    await assertFails(setDoc(hlRef(db(other), 'bob', 'theirs-in-bobs-list1'), hlDoc('bob')));
    await assertFails(setDoc(hlRef(db(other), 'bob', 'theirs-in-bobs-list2'), hlDoc(other || 'anon')));
    await assertFails(updateDoc(hlRef(db(other), 'bob', 'abcdefgh0123456789AB'), { note: 'Changed.', updatedAt: serverTimestamp() }));
    await assertFails(deleteDoc(hlRef(db(other), 'bob', 'abcdefgh0123456789AB')));
  }
  // No query reaches anybody's highlights but one's own list.
  await assertFails(getDocs(collectionGroup(db('alice'), 'items')));
  await assertFails(getDocs(query(collectionGroup(db('bob'), 'items'), where('uid', '==', 'bob'))));
  await assertSucceeds(deleteDoc(hlRef(db('bob'), 'bob', 'abcdefgh0123456789AB')));
  assert.equal((await getDocs(collection(db('bob'), `${base}/highlights/bob/items`))).size, 1);
});
test('highlights: only on a text open to the owner, with its day, in shape; afterwards only the note changes', async () => {
  await assertFails(highlight('bob', 'abcdefgh0123456789AB', { work: 'future' }));        // not open yet
  await assertFails(highlight('bob', 'abcdefgh0123456789AB', { work: 'nosuchtext' }));
  await assertFails(highlight('bob', 'abcdefgh0123456789AB', { day: 2 }));               // not its day
  await assertFails(highlight('bob', 'short'));                                           // id too short
  for (const bad of [{ v: 2 }, { uid: 'cara' }, { club: 'other' }, { start: -1 }, { end: 10 }, { quote: '' }, { note: 'x'.repeat(2001) },
    { prefix: 'p'.repeat(65) }, { at: 'now' }, { createdAt: Timestamp.now() }, { updatedAt: Timestamp.now() }, { colour: 'yellow' }]) {
    await assertFails(highlight('bob', 'abcdefgh0123456789AB', bad));
  }
  await assertSucceeds(highlight('bob', 'abcdefgh0123456789AB', { note: 'x'.repeat(2000) }));
  const ref = hlRef(db('bob'), 'bob', 'abcdefgh0123456789AB');
  for (const change of [{ quote: 'another passage' }, { start: 11 }, { work: 'past' }, { at: 5 }, { createdAt: serverTimestamp() }]) {
    await assertFails(updateDoc(ref, { ...change, updatedAt: serverTimestamp() }));
  }
  await assertFails(updateDoc(ref, { note: 'no time' }));
  await assertFails(setDoc(ref, hlDoc('bob')));                                           // a create again is an update of createdAt
  await assertSucceeds(updateDoc(ref, { note: '', updatedAt: serverTimestamp() }));
});
test('highlights: a member who has left the club no longer writes; leaving, she still reads and deletes her own', async () => {
  await assertSucceeds(highlight('bob'));
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'clubs/club/members/bob')));
  await assertFails(highlight('bob', 'another-one-of-bob01'));
  await assertFails(getDoc(hlRef(db('bob'), 'bob', 'abcdefgh0123456789AB')));
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), `${base}/members/bob`), { via: 'club', status: 'leaving' }));
  await assertSucceeds(getDocs(collection(db('bob'), `${base}/highlights/bob/items`)));
  await assertFails(highlight('bob', 'another-one-of-bob01'));
  await assertFails(updateDoc(hlRef(db('bob'), 'bob', 'abcdefgh0123456789AB'), { note: 'x', updatedAt: serverTimestamp() }));
  await assertSucceeds(deleteDoc(hlRef(db('bob'), 'bob', 'abcdefgh0123456789AB')));
});
