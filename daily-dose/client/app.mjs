import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { esc, tableHtml, linkify } from './text.mjs';
import { firebaseConfig } from './firebase-config.mjs';
import { createFirestoreBackend } from './firestore.mjs';
import { ratingControl, sharedRatings } from './ratings.mjs';
import { addDays } from './calendar.mjs';
import { ratingSummary } from '../server/domain.mjs';
import { episodeFor, chapterAt, clock, SPEEDS, SPEED_KEY, speedOf, speedLabel } from './podcast.mjs';
import { reactionBar, setReaction, newReactions, meMarker } from './reactions.mjs';
import { rankOrder, rankScores, starChanges, rankLine, rankItem } from './ranking.mjs';
import { descriptionHtml } from './description.mjs';
import { results, nextPair, pairKey, addChoice, validChoice, drawSeed, islandCard, islandRow } from './desert-island.mjs';
import { startDrag, step } from './drag.mjs';
import { volumeOf, volumesIn, startsAfterGap, gridColumn, gridTracks } from './volumes.mjs';
import { COPY_KEY, paintCopy, usableCopy, OUTBOX_ACTIONS, outboxEntries, notConnected, retryDelay } from './outbox.mjs';
import { workText, makeHighlight, placed, byText, byDate, quoteCopy, newHighlightId, validHighlight, trimRange, NOTE_MAX,
  emptyCopy, usableHighlightCopy, addLocal, noteLocal, removeLocal, mergeServer, pendingIds } from './highlights.mjs';
import { parseQuery, matches } from './search.mjs';
// The server clock as last measured, kept for a page that starts offline (SPEC.md, "Counted when it was done").
const CLOCK_KEY = 'daily-dose-clock';

const root = document.querySelector('#app');
const reader = document.querySelector('#reader');
const toast = document.querySelector('#toast');
const firestoreMode = document.querySelector('meta[name="daily-dose-backend"]')?.content === 'firestore';
let backend;
const FILTERS = ['all', 'unread', 'poem', 'story', 'essay'];
const state = { config: null, auth: null, user: null, demoToken: null, clubs: [], clubId: null,
  feed: null, organiser: null, view: 'feed', filter: 'all', drafts: new Map(), ratingDrafts: new Map(), generation: 0,
  // Texts whose "Finish & reveal" / "Save changes" is on its way to the server.
  pending: new Set(),
  // The checkmark "Mark as unread" cleared, per text, for the optimistic Undo.
  undone: new Map(), clockOffset: 0,
  // Cards kept in the Unread view after check-off, until the filter changes.
  sticky: new Set(), openDetails: new Set(), confirmUnread: null,
  // The thought whose seven reaction choices are open (`work|author`), one at a time.
  reactOpen: null,
  // The roster shows checkmarks or, for texts the viewer has finished, the stars given.
  rosterView: null,
  // The member's own grid shows their checkmarks or the stars they gave.
  myGridView: null,
  // My ranking (organiser-only for now): an order moved here and not saved yet,
  // what the save line says, whether a drag is under way, and the text whose
  // description a tap has opened.
  rankPending: null, rankStatus: '', dragging: false, rankTip: null,
  // Desert island: the pair on screen, the pair shown just before (never twice
  // in a row), choices not yet saved to the account, the save line, the tab.
  islandPair: null, islandLast: null, islandPending: null, islandStatus: '', islandTab: 'choose',
  // The text whose description a tap on its ⓘ has opened in Desert island.
  islandTip: null,
  // The copy on this phone is on screen and sign-in has not answered yet
  // (SPEC.md, "The box at first paint"): { uid, displayName } of its member.
  paint: null,
  // Texts with a write waiting on this phone (the outbox), and texts whose
  // draft met a different thought from one's other device ('mine' or 'theirs').
  unsent: new Set(), conflicts: new Map(),
  // May people who join later read one's earlier thoughts: true, false, or
  // null when there is nothing to ask (SPEC.md, "Your earlier thoughts").
  earlier: null,
  // My quotes: by text or by date (SPEC.md "Highlights").
  quotesSort: (() => { try { return localStorage.getItem('daily-dose-quote-sort') === 'date' ? 'date' : 'text'; } catch { return 'text'; } })(),
  // Search (SPEC.md "Search"): { q, scroll } while its field is open; the
  // scroll place to return to after reading a result.
  search: null, searchReturn: null };
// Whoever the page is for: the signed-in member, or the member of the copy.
const who = () => state.user || state.paint;
const dateLabel = date => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
const timeLabel = (ms, zone) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short', timeZone: zone }).format(new Date(ms));
const category = { poem: 'Poem', story: 'Story', essay: 'Essay' };
const icons = { poem: '✳', story: '⌑', essay: '≋' };
const idNumber = n => String(n).padStart(2, '0');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// The texts whose own row is in (Today first: a first feed holds placeholders,
// `loading`, for the older days until the complete one arrives), kept per feed.
let worksOf = { feed: null, list: [], byId: new Map() };
function loadedWorks() {
  if (worksOf.feed !== state.feed) {
    const list = (state.feed?.days.flatMap(d => d.works) || []).filter(w => !w.loading);
    worksOf = { feed: state.feed, list, byId: new Map(list.map(w => [w.id, w])) };
  }
  return worksOf;
}
const allWorks = () => loadedWorks().list;
const currentWork = id => loadedWorks().byId.get(id);
// Still waiting for one's own rows on the older days (Today first, SPEC.md).
const loadingFeed = () => !!state.feed?.loading;
// Own rows on demand (SPEC.md): a card whose own row the page has not read is
// drawn from the completion record (`partial`: its checkmark only). Views that
// need every text's stars (My ranking, Desert island, the Stars grids) read
// them all once, showing "Loading" until then.
const ownMissing = () => allWorks().some(w => w.partial);
let ownLoad = null;
function loadOwnRows() {
  if (ownLoad || !state.feed || (!ownMissing() && !loadingFeed())) return;
  const generation = state.generation;
  ownLoad = (async () => {
    if (loadingFeed()) await refresh({ render: false });
    if (ownMissing()) await refresh({ render: false, own: true });
  })().then(() => {
    ownLoad = null;
    if (generation !== state.generation) return;
    if (state.view === 'feed') paintFeed(); else if (state.view !== 'organiser') render();
  }, e => { notify(e.message, true); setTimeout(() => { ownLoad = null; }, 30000); });
}
// The texts whose own row the page needs wherever their card is: an unsent
// thought or stars kept on this device, and the text open in the reader.
function neededRows() {
  const prefixes = ['draft', 'rating'].map(k => `daily-dose-${k}:${state.user?.uid}:${state.clubId}:`), ids = new Set();
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i), p = prefixes.find(x => k?.startsWith(x)); if (p) ids.add(k.slice(p.length)); } } catch { /* storage unavailable */ }
  for (const id of state.drafts.keys()) ids.add(id);
  if (readerId) ids.add(readerId);
  const open = history.state?.reader;
  if (typeof open === 'string') ids.add(open);
  return [...ids];
}
// "Europe/Helsinki" -> "Helsinki time"; one friendly label for the club clock.
export const zoneLabel = zone => !zone || zone === 'UTC' || zone === 'Etc/UTC' ? 'UTC' : `${zone.split('/').pop().replace(/_/g, ' ')} time`;
const timing = onTime => onTime ? 'on the day' : 'catch-up';

// Browser storage is a convenience: every access may throw (private mode, blocked data).
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
  json(k) { try { return JSON.parse(localStorage.getItem(k)) || null; } catch { return null; } },
};
const localKey = (kind, id) => `daily-dose-${kind}:${who()?.uid}:${state.clubId}:${id}`;

// ---------- toasts: dark, readable, always at the bottom above the safe area,
// so they never cover the header buttons (Sign out, Organiser) or the Refresh link.
function notify(message, options = {}) {
  const { error = false, action = null } = typeof options === 'boolean' ? { error: options } : options;
  // A modal dialog is in the top layer; the toast must live inside the topmost one to be seen.
  const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body;
  if (toast.parentElement !== host) host.append(toast);
  toast.innerHTML = `<span>${esc(message)}</span>${action ? `<button type="button" class="toast-action">${esc(action.label)}</button>` : ''}`;
  toast.className = `show${error ? ' error' : ''}`;
  toast.setAttribute('role', error ? 'alert' : 'status');
  if (action) toast.querySelector('.toast-action').onclick = () => { hideToast(); action.run(); };
  clearTimeout(notify.timer);
  // Slow readers first: at least 7 s, longer messages longer, 12 s when there is an Undo.
  notify.timer = setTimeout(hideToast, action ? 12000 : Math.max(7000, message.length * 110));
}
function hideToast() { toast.className = toast.className.replace('show', '').trim(); }

async function api(url, options = {}) {
  if (backend) return backend.request(url, options);
  const token = state.demoToken || await state.user?.getIdToken();
  const response = await fetch(`/api${url}`, { ...options, headers: {
    ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json',
  }, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not save. Please try again.');
  return result;
}

// ---------- in-app confirmation (replaces window.confirm)
// The dialog gets its own history entry, so the phone's Back button closes it
// (as "Cancel" would) instead of changing the page behind it.
function confirmDialog({ title, message, ok, cancel = 'Cancel' }) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'confirm';
    d.setAttribute('aria-labelledby', 'confirm-title');
    d.setAttribute('aria-describedby', 'confirm-message');
    d.innerHTML = `<h2 id="confirm-title">${esc(title)}</h2><p id="confirm-message">${esc(message)}</p>
      <div class="confirm-actions"><button type="button" class="secondary" value="cancel">${esc(cancel)}</button><button type="button" class="primary" value="ok">${esc(ok)}</button></div>`;
    document.body.append(d);
    let answer = false;
    d.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) { answer = b.value === 'ok'; d.close(); } else if (e.target === d) d.close();
    });
    d.addEventListener('close', () => {
      d.remove();
      if (!history.state?.confirm) { resolve(answer); return; }
      // Remove our history entry first, so whatever the answer does next
      // (a new route, a sign-out) happens on the page's own entry.
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(answer); } };
      ignorePop = true;
      addEventListener('popstate', () => setTimeout(finish), { once: true });
      setTimeout(finish, 600);
      history.back();
    });
    history.pushState({ ...(history.state || {}), confirm: true }, '', location.href);
    d.showModal();
    d.querySelector('button[value="cancel"]').focus();
  });
}

// ---------- drafts: saved privately as you type, restored on load
const saveTimers = new Map(), saving = new Map();
const serverComment = id => currentWork(id)?.mine?.comment ?? '';
const draftText = work => state.drafts.get(work.id) ?? work.mine?.comment ?? '';
const unsavedShared = id => currentWork(id)?.revealed && ((state.drafts.has(id) && state.drafts.get(id).trim() !== serverComment(id)) || ratingChanged(id));

function restoreDrafts() {
  for (const w of allWorks()) {
    if (w.partial) continue;
    const saved = store.get(localKey('draft', w.id));
    if (saved == null) continue;
    if (saved.trim() === (w.mine?.comment ?? '')) { store.del(localKey('draft', w.id)); continue; }
    if (!state.drafts.has(w.id)) state.drafts.set(w.id, saved);
    if (!w.revealed && w.mine?.status === 'done') queueDraftSave(w.id, 0);
  }
  // Stars chosen after finishing but not yet saved.
  for (const w of allWorks()) {
    if (w.partial) continue;
    const raw = store.get(localKey('rating', w.id));
    if (raw == null) continue;
    let value = null;
    try { value = JSON.parse(raw); } catch { /* unreadable: dropped below */ }
    if (!w.revealed || value === (w.mine?.rating ?? null) || !(Number.isInteger(value) && value >= 0 && value <= 5)) store.del(localKey('rating', w.id));
    else state.ratingDrafts.set(w.id, value);
  }
}
function queueDraftSave(id, delay = 1200) {
  clearTimeout(saveTimers.get(id));
  saveTimers.set(id, setTimeout(() => saveDraft(id), delay));
}
// Before submission the private row holds the draft (it roams across devices).
// After submission the row is shared, so unsent edits stay on this device only.
async function saveDraft(id) {
  clearTimeout(saveTimers.get(id)); saveTimers.delete(id);
  const work = currentWork(id), text = state.drafts.get(id);
  if (!work || text == null) return;
  heldDrafts.delete(id);
  // Finished, or Finish & reveal on its way: the thought goes with it, never as a draft.
  if (work.revealed || work.mine?.status !== 'done' || work.mine.submittedAt != null || state.pending.has(id)) { draftStatus(id); return; }
  if (Array.from(text).length > 140) { draftStatus(id, 'Too long to save to your account. It is kept on this device.'); return; }
  if (text.trim() === serverComment(id)) { store.del(localKey('draft', id)); store.del(localKey('draftmeta', id)); draftStatus(id, 'Draft saved privately.'); return; }
  // Not connected (still signing in, or no network): the draft waits in its
  // device copy and is sent when the page is connected (the outbox).
  if (!connected()) { holdDraft(id); return; }
  // After the check-off or stars still on their way for this text.
  const ahead = queuedOps(id);
  if (ahead.length) { await Promise.allSettled(ahead.map(op => op.done)); return saveDraft(id); }
  // One draft save per text at a time: the next one starts from what the
  // last one left on the server (its `base`), so it is never taken for a
  // thought from another device.
  if (saving.has(id)) { await saving.get(id); return saveDraft(id); }
  const clubId = state.clubId, metaKey = localKey('draftmeta', id), meta = store.json(metaKey);
  // Where this draft began (the thought the server had then) and when it was
  // last typed: the backend tells a thought saved from another device apart.
  const body = { action: 'comment', comment: text, ...(backend && typeof meta?.base === 'string' && Number.isFinite(meta.at) ? { base: meta.base, at: meta.at } : {}) };
  const run = api(`/clubs/${clubId}/works/${id}`, { method: 'POST', body })
    .then(result => {
      if (clubId !== state.clubId) return;
      draftTries = 0; heldDrafts.delete(id);
      const w = currentWork(id);
      if (result?.conflict === 'theirs') { takeTheirs(id, result.theirs); return; }
      if (result?.conflict) noteConflict(id, 'mine');
      if (w?.mine) w.mine.comment = text.trim();
      if (state.drafts.get(id) === text) { store.del(localKey('draft', id)); store.del(metaKey); }
      // Typed on meanwhile: the server now has this text, the rest follows.
      else { const m = store.json(metaKey); if (m) store.set(metaKey, JSON.stringify({ ...m, base: text.trim() })); }
      draftStatus(id, 'Draft saved privately.');
    })
    .catch(error => {
      if (notConnected(error, { signedIn: !!state.user, online: navigator.onLine !== false })) holdDraft(id);
      else draftStatus(id, 'Not saved to your account yet. It is kept on this device.');
    })
    .finally(() => { clearTimeout(slow); if (saving.get(id) === run) saving.delete(id); });
  saving.set(id, run);
  draftStatus(id, 'Saving draft…');
  // A save still under way after a few seconds is waiting for the network
  // (Firestore keeps it until it can send): the line says so.
  const slow = setTimeout(() => { if (saving.get(id) === run) { heldDrafts.add(id); draftStatus(id, OUTBOX_LINE); } }, SLOW_SAVE_MS);
  return run;
}
async function flushDrafts() {
  for (const id of [...saveTimers.keys()]) saveDraft(id);
  await Promise.allSettled([...saving.values()]);
}
// What the line under the thought box says when nothing is happening.
const OUTBOX_LINE = 'Saved on this phone, sending when connected.', SLOW_SAVE_MS = 5000;
function statusLine(id) {
  if (heldDrafts.has(id) || state.unsent.has(id)) return OUTBOX_LINE;
  return unsavedShared(id) ? 'Unsaved changes. Choose Save changes to share them.' : '';
}
function draftStatus(id, text) {
  const el = document.querySelector(`#draft-status-${CSS.escape(id)}`);
  if (!el) return;
  el.textContent = text ?? statusLine(id);
}

// ---------- the outbox (SPEC.md, "Outbox for saves")
// Connected: signed in (not only drawn from the copy on this phone) and online.
const connected = () => !!state.user && navigator.onLine !== false;
// Drafts that could not be sent: tried again after a wait, at once when the
// network comes back or sign-in answers.
const heldDrafts = new Set();
let draftTimer = 0, draftTries = 0;
function holdDraft(id) {
  heldDrafts.add(id);
  draftStatus(id, OUTBOX_LINE);
  if (!draftTimer) draftTimer = setTimeout(() => { draftTimer = 0; draftTries++; retryDrafts(); }, retryDelay(draftTries));
}
function retryDrafts() {
  clearTimeout(draftTimer); draftTimer = 0;
  const ids = [...heldDrafts];
  heldDrafts.clear();
  for (const id of ids) saveDraft(id);
}
// Every write waiting for a try, woken at once (see waitToRetry).
const wakers = new Set();
function waitToRetry(attempt) {
  return new Promise(resolve => {
    const done = () => { clearTimeout(t); wakers.delete(done); resolve(); };
    const t = setTimeout(done, retryDelay(attempt));
    wakers.add(done);
  });
}
function wake() {
  if (!connected()) return;
  for (const w of [...wakers]) w();
  retryDrafts();
}
addEventListener('online', () => wake());
// One's other device saved a different thought: the newer typing wins. This
// one ('mine', it was written) or theirs ('theirs', it stays and is shown).
function noteConflict(id, which) {
  state.conflicts.set(id, which);
  redrawCard(id);
}
function takeTheirs(id, text) {
  const w = currentWork(id);
  if (w?.mine) w.mine.comment = text;
  const box = document.querySelector(`textarea[data-draft="${CSS.escape(id)}"]`);
  // Being typed in right now: the text in the box is the newer one after all.
  if (box && box === document.activeElement) {
    store.set(localKey('draftmeta', id), JSON.stringify({ base: text, at: serverNow() }));
    noteConflict(id, 'mine');
    queueDraftSave(id);
    return;
  }
  state.drafts.delete(id); store.del(localKey('draft', id)); store.del(localKey('draftmeta', id));
  noteConflict(id, 'theirs');
}
const CONFLICT_NOTE = { mine: 'Your other device saved a different thought. The one here is newer, so it is kept.',
  theirs: 'Your other device saved a different thought later. It is shown here instead.' };
// The writes kept across a reload (OUTBOX_ACTIONS in client/outbox.mjs), from
// the queues below and those of texts not drawn yet (`heldOps`), in order.
let heldOps = [], outboxFor = null;
const outboxKey = () => `daily-dose-outbox:${who()?.uid}:${state.clubId}`;
function saveOutbox() {
  if (!who()?.uid || !state.clubId) return;
  const list = [...heldOps];
  for (const [id, q] of queues) for (const op of [q.running, ...q.waiting]) {
    if (op && OUTBOX_ACTIONS.includes(op.payload.action) && op.generation === state.generation && op.clubId === state.clubId) list.push({ id, k: op.k, payload: op.payload });
  }
  if (list.length) store.set(outboxKey(), JSON.stringify(list)); else store.del(outboxKey());
}
// The writes left in the outbox by an earlier page go into the queues again,
// each once, as soon as its text is on the page.
function resumeOutbox() {
  const key = outboxKey();
  if (outboxFor !== key) { outboxFor = key; heldOps = outboxEntries(store.json(key)); }
  const now = heldOps.filter(e => currentWork(e.id));
  // Once every text is in, a write for a text that is not there is dropped.
  heldOps = state.user && !loadingFeed() ? [] : heldOps.filter(e => !currentWork(e.id));
  for (const e of now) act(e.id, e.payload, { resumed: true, k: e.k }).catch(error => notify(error.message, true));
  saveOutbox();
}

// ---------- the copy on this phone (SPEC.md, "The box at first paint")
// Today's three cards, kept after every load and every change, drawn at the
// next load before sign-in and the network answer. Cleared on sign-out.
function savePaint() {
  const me = who();
  if (!backend || !me || !state.feed) return;
  const copy = paintCopy(state.feed, { uid: me.uid, name: me.displayName || '', clubId: state.clubId, clubs: state.clubs });
  if (copy) store.set(COPY_KEY, JSON.stringify(copy));
}
function paintFromCopy() {
  const copy = store.json(COPY_KEY);
  if (!usableCopy(copy) || history.state?.reader || routeFromUrl().view !== 'feed') return;
  state.paint = { uid: copy.uid, displayName: copy.name };
  state.clubs = copy.clubs || []; state.clubId = copy.clubId; state.feed = copy.feed;
  restoreDrafts();
  applyRoute();
  resumeOutbox();
}

// ---------- routing: the filter and the organiser page live in the URL
function routeFromUrl() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h === 'organiser') return { view: 'organiser', filter: 'all' };
  if (h === 'ranking') return { view: 'ranking', filter: 'all' };
  if (h === 'desert-island') return { view: 'island', filter: 'all' };
  if (h === 'quotes') return { view: 'quotes', filter: 'all' };
  return { view: 'feed', filter: FILTERS.includes(h) ? h : 'all' };
}
// Filters replace the current history entry (Back does not walk through them);
// moving between the readings and the organiser page adds one.
function navigate(hash, { replace = false } = {}) {
  const url = hash ? `#${hash}` : location.pathname + location.search;
  if ((location.hash.slice(1) || '') === (hash || '')) return applyRoute();
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  applyRoute();
}
function applyRoute() {
  const route = routeFromUrl();
  if (state.search && route.view !== 'feed') closeSearch({ keep: true });
  if (route.filter !== state.filter || route.view !== state.view) state.sticky.clear();
  state.filter = route.filter; state.view = route.view;
  if (state.view === 'organiser') {
    if (state.feed?.organizer) return loadOrganiser();
    state.view = 'feed';
    history.replaceState(null, '', location.pathname + location.search);
  }
  if (state.view === 'ranking' && !rankingAllowed()) {
    state.view = 'feed';
    history.replaceState(null, '', location.pathname + location.search);
  }
  render();
}

const brand = `<a href="${firestoreMode ? './' : '/'}" class="brand" aria-label="Daily Dose home"><span class="brand-mark">d.</span><span>Daily Dose<small>BETTER BOOK CLUB</small></span></a>`;

function shell(content) {
  // Organisers get two fixed tabs; the labels never swap. Sign out sits apart,
  // next to the name of whoever is signed in.
  const views = firestoreMode && state.feed?.organizer
    ? `<div class="nav-views">${[['', 'Readings', 'feed'], ['organiser', 'Organiser', 'organiser']].map(([hash, label, view]) =>
      `<button class="nav-button ${state.view === view ? 'active' : ''}" data-nav="${hash}" ${state.view === view ? 'aria-current="page"' : ''}>${label}</button>`).join('')}</div>` : '';
  const me = who(), name = me ? esc(me.displayName || me.name || 'you') : '';
  root.innerHTML = `${state.config?.demo ? '<div class="demo-banner">LOCAL DEMO · fictional participants · no real club data</div>' : ''}
    <header class="site-header">${brand}${me && searchable() ? searchButton() : ''}${me ? `<nav aria-label="Account">
    ${state.clubs.length > 1 ? `<label class="sr-only" for="club-select">Book club</label><select id="club-select">${state.clubs.map(c => `<option value="${esc(c.id)}" ${c.id === state.clubId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>` : ''}
    ${views}<div class="account"><span class="me">${meMarker(me.displayName || me.name || 'you', newsCount())}<span class="user-name"><span class="signed-in-as">Signed in as </span><strong>${name}</strong></span></span><button class="nav-button sign-out" data-action="logout">Sign out</button></div></nav>` : ''}</header>
    <main id="main">${content}</main><footer class="site-footer"><span>One poem. One story. One essay.</span><span>Read at your own pace. Come back tomorrow.</span></footer>`;
  fitTextareas();
  watchNews();
  watchCards();
  watchHeader();
}

// ---------- the cards on screen (SPEC.md, "Fewer live connections")
// The club's thoughts and reactions under an older text are kept up to date
// only while its card is on screen or its text is open in the reader; the
// app tells the backend which those are. A card that has just come on screen
// is brought up to date and redrawn in place if anything on it changed.
let cardObserver = null, attendTimer = 0;
const onScreen = new Set();
// A card that has no thoughts yet (Today first) is asked for sooner.
function queueAttend(ms = 700) { clearTimeout(attendTimer); attendTimer = setTimeout(attendCards, ms); }
function watchCards() {
  if (!backend?.attend || !('IntersectionObserver' in window)) return;
  cardObserver ||= new IntersectionObserver(entries => {
    for (const e of entries) { if (e.isIntersecting) onScreen.add(e.target.dataset.work); else onScreen.delete(e.target.dataset.work); }
    queueAttend(entries.some(e => e.isIntersecting && e.target.querySelector('.loading-thoughts')) ? 200 : 700);
  }, { rootMargin: '200px 0px' });
  cardObserver.disconnect();
  onScreen.clear();
  for (const el of root.querySelectorAll('article.reading-card[data-work]')) cardObserver.observe(el);
  queueAttend();
}
async function attendCards() {
  const clubId = state.clubId;
  if (!clubId || !state.feed || !backend?.attend || !state.user) return;
  const ids = [...onScreen];
  if (reader.open && readerId && !ids.includes(readerId)) ids.push(readerId);
  if (!backend.attend(clubId, ids)) return;
  // The feed again (the new cards are live now); only what changed is redrawn.
  await refresh({ quiet: true }).catch(() => {});
}

// ---------- the count on your name: new reactions to your own thoughts
// (see client/reactions.mjs and SPEC.md). What you have seen is kept per text
// in your account (seen/{uid}, when the rules allow it) and on this device;
// a reaction seen in either is not new. Looking means your thought on that
// text was on screen for a second, or the count took you there.
let seenHere = { key: null, works: {} };
function deviceSeen() {
  const key = who() && state.clubId ? `daily-dose-seen:${who().uid}:${state.clubId}` : null;
  if (seenHere.key !== key) seenHere = { key, works: (key && store.json(key)) || {} };
  return seenHere.works;
}
const news = () => state.feed ? newReactions(allWorks(), state.feed.seen, deviceSeen()) : [];
const newsCount = () => news().reduce((n, x) => n + x.count, 0);
const newsFor = id => news().find(x => x.id === id)?.count || 0;
function paintMe() {
  const el = root.querySelector('.me-marker'), name = who() ? who().displayName || who().name || 'you' : '';
  if (el) morph(el, fragment(meMarker(name, newsCount())));
}
function markSeen(id) {
  const pairs = currentWork(id)?.collective?.toMe;
  if (!Array.isArray(pairs) || !newsFor(id)) return;
  const works = deviceSeen();
  works[id] = [...pairs];
  if (seenHere.key) store.set(seenHere.key, JSON.stringify(works));
  // Your account's copy, so your other devices know too; if it fails, this device still knows.
  if (state.feed?.seen) api(`/clubs/${state.clubId}/seen`, { method: 'POST', body: { work: id, pairs: [...pairs] } }).catch(() => {});
  paintMe();
}
// Your thought with new reactions, on screen for a second, counts as seen.
let newsObserver = null;
const newsTimers = new Map();
function watchNews() {
  if (!('IntersectionObserver' in window)) return;
  newsObserver ||= new IntersectionObserver(entries => {
    for (const e of entries) {
      const id = e.target.dataset.ownThought;
      clearTimeout(newsTimers.get(id)); newsTimers.delete(id);
      if (e.isIntersecting && e.intersectionRatio >= 0.6) newsTimers.set(id, setTimeout(() => {
        newsTimers.delete(id);
        if (!document.hidden && !reader.open) markSeen(id);
      }, 1000));
    }
  }, { threshold: [0, 0.6, 1] });
  newsObserver.disconnect();
  for (const t of newsTimers.values()) clearTimeout(t);
  newsTimers.clear();
  for (const el of root.querySelectorAll('.tweet.has-new[data-own-thought]')) newsObserver.observe(el);
}
// The count takes you to the newest text with news: your thought there, in view.
function showNews() {
  const next = news()[0];
  if (!next) { paintMe(); return; }
  const work = currentWork(next.id);
  if (state.view !== 'feed' || !shown(work)) navigate('', { replace: state.view === 'feed' });
  const el = root.querySelector(`[data-own-thought="${CSS.escape(next.id)}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  el.focus({ preventScroll: true });
  markSeen(next.id);
  notify(`${next.count === 1 ? 'A new reaction' : `${next.count} new reactions`} to your thought on “${work.title}”.`);
}

function login() {
  shell(`<section class="welcome"><p class="eyebrow">A BETTER BOOK CLUB ANTHOLOGY</p>
    <h1>A little,<br><em>every day.</em></h1><p class="welcome-copy">A hundred and twenty-five days of poems, stories and essays.<br>A quiet place to read, reflect, and hear each other.</p>
    <button class="primary google" data-action="login"><span aria-hidden="true">G</span>Sign in with Google</button>
    <p class="fine-print">Sign in with the Google account you use for the book club.</p>
    ${state.config.demo ? `<div class="demo-picker"><label for="demo-user">Try the local demo as</label><select id="demo-user">${state.config.demoUsers.map(u => `<option value="${u.uid}">${u.name}${u === state.config.demoUsers[0] ? ' · organiser' : ''}</option>`).join('')}</select><button class="secondary" data-action="demo-login">Enter demo →</button></div>` : ''}
    <div class="welcome-rule"><span><strong>125</strong> days</span><span><strong>375</strong> readings</span><span><strong>140</strong> characters per thought</span></div></section>`);
}

let signInTimer = 0;
async function signedIn(user, demoToken = null) {
  clearTimeout(signInTimer);
  // The copy on this phone is on screen and this is its member (SPEC.md, "The
  // box at first paint"): the page stays as it is (the box being typed in,
  // the writes waiting) and is brought up to date when the feed arrives.
  const adopt = !!user && !demoToken && state.paint?.uid === user.uid;
  backend?.reset();
  if (adopt) state.user = user;
  else {
    // Signed out, or someone else: the copy goes (descriptions are members-only).
    if (state.paint || !user) store.del(COPY_KEY);
    state.paint = null; outboxFor = null; hlFor = null; hlOff = false; state.search = null; state.searchReturn = null; searchBar?.classList.remove("open"); document.documentElement.classList.remove("searching"); heldOps = []; heldDrafts.clear(); state.unsent.clear(); state.conflicts.clear();
    if (reader.open) reader.close();
    stopPlayer(); seatPlayer(document.body);
    reader.innerHTML = '';
    state.generation++; state.user = user; state.demoToken = demoToken; state.feed = null; state.organiser = null; state.earlier = null;
    state.drafts.clear(); state.ratingDrafts.clear(); state.sticky.clear(); state.openDetails.clear(); state.confirmUnread = null;
    queues.clear(); state.pending.clear(); state.undone.clear(); reacting.clear(); state.reactOpen = null;
    state.rankPending = null; state.rankStatus = ''; clearTimeout(rankTimer); rankTimer = 0;
    state.islandPending = null; state.islandStatus = ''; state.islandPair = null; state.islandLast = null; state.islandTip = null; clearTimeout(islandTimer); islandTimer = 0;
  }
  if (!user) { state.clubs = []; state.clubId = null; login(); return; }
  if (!adopt) shell('<section class="loading">Finding your book club…</section>');
  try {
    const generation = state.generation;
    const data = await api('/clubs');
    if (generation !== state.generation) return;
    state.clubs = data.clubs;
    const stored = store.get(`daily-dose-club:${user.uid}`);
    const clubId = data.clubs.find(c => c.id === stored)?.id || data.clubs[0]?.id;
    // The copy was of another club: start as without it.
    if (adopt && clubId !== state.clubId) { state.paint = null; return signedIn(user); }
    state.clubId = clubId;
    if (!state.clubId) {
      shell(`<section class="empty"><p class="eyebrow">YOUR READING ROOM</p><h1>No club yet.</h1><p>Join your book club in Bookrank, then come back here.</p><button class="secondary" data-action="retry">Check membership again</button></section>`);
    } else {
      // Today first (SPEC.md): the readings are drawn once today's texts and
      // the recent days are in, the earlier days follow. A reload while
      // reading, and the other views, wait for every text.
      const open = history.state?.reader;
      const early = !!backend && routeFromUrl().view === 'feed' && !open;
      await refresh({ render: false, early });
      if (generation !== state.generation) return;
      restoreDrafts();
      if (adopt && state.paint) {
        // From the copy to the live page: only what changed is drawn again,
        // never the box being typed in.
        state.paint = null;
        resumeOutbox();
        if (state.view === 'feed') paintFeed(); else applyRoute();
        queueAttend();
      } else { resumeOutbox(); applyRoute(); }
      savePaint();
      wake();
      loadEarlier();
      loadHighlights();
      if (state.feed?.loading) refresh({ quiet: true }).catch(() => {});
      // A reload while reading reopens the text at the same place.
      if (open && state.view === 'feed' && currentWork(open)) await openReading(open, { push: false });
    }
  } catch (error) {
    // Not connected yet: the copy stays on screen and the page tries again
    // (at once when the network comes back).
    if (adopt && state.paint && state.user === user) {
      const again = () => { removeEventListener('online', again); clearTimeout(signInTimer); if (state.paint && state.user === user) signedIn(user); };
      addEventListener('online', again);
      signInTimer = setTimeout(again, 5000);
      return;
    }
    shell(`<section class="empty"><h1>We couldn’t open your club.</h1><p>${esc(error.message)}</p><button class="secondary" data-action="retry">Try again</button></section>`);
  }
}

function scheduleForm(campaign) {
  const min = campaign?.today || new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Helsinki' }).format(new Date());
  return `<form id="schedule" class="schedule-form"><h2>When is Day 1?</h2><p>Set the date once for everyone in this club. Dates lock when the programme starts.</p>
    <div class="form-row"><label>Day 1<input name="startDate" type="date" required min="${min}" value="${esc(campaign?.startDate || '')}"></label>
    <label>Club timezone<input name="timezone" required value="${esc(campaign?.timezone || 'Europe/Helsinki')}" placeholder="Europe/Helsinki"></label></div>
    <button class="primary" type="submit">Set Day 1</button></form>`;
}

// ---------- Your earlier thoughts (SPEC.md): one tap says that people who join
// later may read what one wrote before they came. Off until tapped. The
// question stands on the reading page until it is answered or put aside on
// this device; the answer can always be changed under "How it works".
const earlierKey = () => `daily-dose-earlier-asked:${who()?.uid}:${state.clubId}`;
const EARLIER = `<p>New members can join now. Each of them starts from Day 1 and reads at their own pace.</p>
    <p>What you write after they have joined, they can read once they have finished the same text, as everyone here can. What you wrote <strong>before they joined</strong>, your stars and your thoughts with your name, stays closed to them unless you say yes.</p>`;
const askEarlier = () => state.earlier === false && !store.get(earlierKey());
const earlierCard = () => !askEarlier() ? '' : `<section class="ask-earlier" aria-labelledby="ask-earlier-title"><h2 id="ask-earlier-title">May new members read your earlier thoughts?</h2>
    ${EARLIER}
    <p>You can take a yes back at any time, under “How it works”.</p>
    <div class="ask-actions"><button type="button" class="primary" data-earlier="yes">Yes, they may</button><button type="button" class="secondary" data-earlier="later">Not now</button></div></section>`;
const earlierHelp = () => state.earlier === null ? '' : `<div class="help-earlier"><h3>New members and your earlier thoughts</h3>
    ${EARLIER}
    <p>${state.earlier ? '<strong>You have said yes.</strong> If you take it back, your earlier thoughts close to them at once. What somebody has already read cannot be unread.' : '<strong>You have not said yes</strong>, so they are closed.'}</p>
    <p><button type="button" class="secondary" data-earlier="${state.earlier ? 'no' : 'yes'}">${state.earlier ? 'Take it back' : 'Yes, they may read them'}</button></p></div>`;
async function loadEarlier() {
  if (!backend || !state.clubId || !state.user) return;
  const generation = state.generation;
  const { earlier } = await api(`/clubs/${state.clubId}/earlier`).catch(() => ({ earlier: null }));
  if (generation !== state.generation || earlier === state.earlier) return;
  state.earlier = earlier;
  paintEarlier();
}
// Only the two places that show it are drawn again; what is on screen stays where it is.
function paintEarlier() {
  const help = root.querySelector('details.help[data-details="help"]');
  if (state.view !== 'feed' || !help) return;
  const a = anchor(scrollY > 0 ? [...root.querySelectorAll('article.reading-card[data-work]')].find(c => c.getBoundingClientRect().bottom > 0)?.dataset.work : null);
  root.querySelector('.ask-earlier')?.remove();
  root.querySelector('.help-earlier')?.remove();
  help.insertAdjacentHTML('beforebegin', earlierCard());
  help.insertAdjacentHTML('beforeend', earlierHelp());
  settle(a);
}
async function answerEarlier(answer) {
  if (answer === 'later') {
    store.set(earlierKey(), 'later'); paintEarlier();
    notify('Nothing has changed: your earlier thoughts stay closed to new members. You can answer later under “How it works”.');
    return;
  }
  const on = answer === 'yes', inHelp = !!document.activeElement?.closest('.help-earlier');
  for (const b of root.querySelectorAll('[data-earlier]')) b.disabled = true;
  try { state.earlier = (await api(`/clubs/${state.clubId}/earlier`, { method: 'POST', body: { on } })).earlier; }
  catch (e) { paintEarlier(); throw e; }
  store.set(earlierKey(), answer);
  paintEarlier();
  if (inHelp) root.querySelector('.help-earlier button')?.focus({ preventScroll: true });
  notify(on ? 'Thank you. People who join later can read your earlier thoughts. You can take it back under “How it works”.' : 'Taken back: your earlier thoughts are closed to new members again.');
}

function howItWorks(zone) {
  const open = state.openDetails.has('help') ? 'open' : '';
  return `<details class="help" data-details="help" ${open}><summary>How it works</summary>
    <ol class="help-steps"><li>Read the text.</li><li>Check it off.</li><li>Give it 0 to 5 stars.</li><li>Write one thought (up to 140 characters).</li><li>Choose “Finish & reveal” to see what the others wrote.</li></ol>
    <h3>Good to know</h3>
    <p>Three new texts open every day at midnight, ${esc(zone)}. Earlier days stay open. Nobody waits for anybody.</p>
    <p><strong>On the day</strong> means you checked a text off on its own date; <strong>catch-up</strong> means later. Both count.</p>
    <p>Before you finish, your stars and thought are private and saved as you go. After you finish, changes are shared only when you choose “Save changes”.</p>
    <p>“Mark as unread” corrects a checkmark. After you have finished, your response becomes a private draft again and the others’ responses hide. What you have seen cannot be unseen.</p>
    <p>After you finish, you can react to the thoughts (your own too) with one of seven emojis. Tap an emoji again to take yours back. Only readers who have finished the text see reactions; hold a finger on one (or point at it) to see who reacted. When others react to your thought, a number appears on your initial at the top; tap it to go to that thought.</p>
    <p>Select a passage while reading and choose “Highlight” to keep it under My quotes. Tap a highlight to copy it, add a note or remove it. Only you see them.</p>
    <p>The magnifier at the top finds a text by its day number, title or author.</p>
    <p>The organiser can see who has checked each text off, and when. The organiser cannot see your ratings, thoughts or drafts.</p>${earlierHelp()}</details>`;
}

// Two plain lines: today, and what is waiting from earlier days.
function progressLines(feed) {
  const today = feed.days.find(d => d.today);
  const older = feed.days.filter(d => !d.today).flatMap(d => d.works).filter(w => w.mine?.status !== 'done').length;
  const lines = [];
  if (today) lines.push(`<strong>Today:</strong> ${today.works.filter(w => w.mine?.status === 'done').length} of ${today.works.length} read.`);
  // Never a count from part of the texts (Today first).
  lines.push(feed.loading ? 'Loading your earlier days…' : older ? `${plural(older, 'older text')} waiting.` : 'No older texts waiting.');
  return lines.map(l => `<p>${l}</p>`).join('');
}

// What the feed on the page was drawn from (Redraw only what changed, SPEC.md):
// its outline (see feedOutline), each card's HTML by text id, the progress
// strip and the filter bar. Null when the page shows no feed.
let drawn = null;
const drawCard = work => { const html = workCard(work); drawn?.cards.set(work.id, html); return html; };
// The days and cards the filter shows, older days still loading left out.
const shownDays = feed => feed.days.map(d => ({ ...d, works: d.works.filter(w => !w.loading && shown(w)) })).filter(d => d.works.length);
// Everything that, when it changes, needs the whole page drawn again (or, for
// the earlier days arriving, more cards added below): the day, the filter,
// the parts above the cards, and which cards are shown in which order.
function feedOutline(feed) {
  const c = feed.campaign;
  const head = JSON.stringify([state.view, state.filter, c?.currentDay, c?.totalDays, c?.editable, c?.today, c?.startDate, feed.organizer, feed.podcast?.feed ?? null]);
  const ids = shownDays(feed).flatMap(d => [`day:${d.number}`, ...d.works.map(w => w.id)]);
  return { head, ids, loading: !!feed.loading, key: `${head}|${ids.join(',')}|${!!feed.loading}` };
}
function feedHtml(feed, days = shownDays(feed)) {
  const campaign = feed.campaign, zone = zoneLabel(campaign.timezone), total = campaign.totalDays ?? 50;
  const next = !state.search && campaign.currentDay >= 1 && campaign.currentDay < total && ['all', 'unread'].includes(state.filter)
    ? `<section class="day-group upcoming" aria-labelledby="day-next"><div class="day-heading"><h2 id="day-next">Day ${idNumber(campaign.currentDay + 1)} <span>${dateLabel(addDays(campaign.today, 1))}</span></h2>
      <span><span aria-hidden="true">◷ </span>Opens tomorrow at 00:00, ${esc(zone)}</span></div></section>` : '';
  const empty = feed.loading ? '' : state.search ? `<section class="empty compact"><h2>No reading matches “${esc(state.search.q.trim())}”.</h2><p>Search by day number, title or author. Coming days are not searched.</p></section>` : `<section class="empty compact"><h2>${campaign.currentDay < 1 ? 'Your reading room is ready.' : state.filter === 'unread' ? 'Nothing left to read.' : 'Nothing here yet.'}</h2><p>${campaign.currentDay < 1 ? `Day 1 opens on ${dateLabel(campaign.startDate)}, ${esc(zone)}.` : state.filter === 'unread' ? 'You have checked off every open text. Choose All readings to revisit one.' : 'Choose another filter.'}</p></section>`;
  return `${next}${days.map(daySection).join('') || empty}${feed.loading ? feedLoading : ''}`;
}
const feedLoading = '<section class="feed-loading" aria-live="polite"><p>Loading earlier days…</p></section>';

function render() {
  const feed = state.feed;
  drawn = null;
  if (!feed) return;
  if (state.view === 'organiser' && state.organiser) return renderOrganiser();
  if (state.view === 'ranking' && feed.campaign) return renderRanking();
  if (state.view === 'island' && feed.campaign) return renderIsland();
  if (state.view === 'quotes' && feed.campaign) { if (loadingFeed()) loadOwnRows(); return renderQuotes(); }
  if (!feed.campaign) {
    shell(`<section class="empty"><p class="eyebrow">${esc(feed.club.name)}</p><h1>Every story has<br>a beginning.</h1>
      ${feed.organizer ? scheduleForm(null) : '<p>Your organiser will set Day 1. Nothing is open yet.</p>'}
      ${firestoreMode ? '<p class="fine-print">Uses your existing Bookrank club membership.</p>' : `<details class="help"><summary>Organiser setup</summary><p>The server operator can enable scheduling for your Firebase UID:</p><code>${esc(feed.me.uid)}</code></details>`}</section>`);
    return;
  }
  const campaign = feed.campaign, zone = zoneLabel(campaign.timezone);
  const total = campaign.totalDays ?? 50;
  const activeDay = Math.max(0, Math.min(total, campaign.currentDay));
  const hero = campaign.currentDay < 1 ? `We begin ${dateLabel(campaign.startDate)}.` : campaign.currentDay > total ? 'The pages stay open.' : 'Make a little room.';
  drawn = { cards: new Map(), outline: feedOutline(feed), cached: !!feed.cached };
  const strip = drawn.strip = personalStrip(feed), filters = drawn.filters = filterBar();
  shell(`<section class="feed-intro"><div><p class="eyebrow">${esc(feed.club.name)}</p><h1>${hero}</h1>
    <p class="intro-sub">${campaign.currentDay < 1 ? 'Your first three readings will open at midnight.' : campaign.currentDay > total ? 'Catch up, revisit a favourite, and keep the conversation going.' : 'Three readings. A moment to yourself. A thought to share.'}</p></div>
    <div class="day-seal${volumeOf(activeDay) ? ` ${volumeOf(activeDay).key}` : ''}" aria-label="Day ${activeDay} of ${total}"><span>DAY</span><strong>${idNumber(activeDay)}</strong><small>OF ${total}</small></div></section>
    ${strip}
    ${podcastLine(feed)}
    ${earlierCard()}
    ${howItWorks(zone)}
    ${feed.organizer && campaign.editable ? scheduleForm(campaign) : ''}
    ${state.config.demo ? `<div class="demo-tools"><span>Preview the reveal with another participant.</span><button class="text-button" data-action="logout">Switch person</button>${feed.organizer ? '<button class="text-button" data-action="advance">Advance demo one day →</button>' : ''}</div>` : ''}
    <div class="feed-toolbar">${filters}<button class="text-button refresh" data-action="refresh">Refresh</button></div>
    <div class="feed">${feedHtml(feed)}</div>`);
}

// Which cards the current filter shows. Checked-off cards stay in Unread
// until the filter changes (state.sticky).
const shown = w => state.search ? matches(w, searchQuery()) : state.filter === 'all' ||
  (state.filter === 'unread' ? w.mine?.status !== 'done' || state.sticky.has(w.id) : w.category === state.filter);
function personalStrip(feed) {
  return `<section class="personal-strip" aria-label="Your progress">${feed.campaign.currentDay >= 1 ? progressLines(feed) + rankingLink() + islandLink() + quotesLink() + myGrid(feed) : ''}<p class="timezone">Days change at midnight, ${esc(zoneLabel(feed.campaign.timezone))}.</p></section>`;
}
function filterBar() {
  const unreadCount = allWorks().filter(w => w.mine?.status !== 'done').length;
  const labels = { all: 'All readings', unread: loadingFeed() ? 'Unread' : `Unread (${unreadCount})`, poem: 'Poems', story: 'Stories', essay: 'Essays' };
  return `<div class="filters" role="group" aria-label="Filter readings">${FILTERS.map(key => `<button data-filter="${key}" class="filter ${state.filter === key ? 'active' : ''}" aria-pressed="${state.filter === key}">${labels[key]}</button>`).join('')}</div>`;
}

function daySection(day) {
  return `<section class="day-group" aria-labelledby="day-${day.number}"><div class="day-heading"><h2 id="day-${day.number}">Day ${idNumber(day.number)} <span>${day.today ? 'Today' : dateLabel(day.date)}</span></h2><span>${day.today ? 'On the day until midnight' : 'Catch-up'}</span></div>${listenBar(day.number)}${day.works.map(drawCard).join('')}</section>`;
}

// "Read again" only for a text that is checked off; a text read to its end but
// not (or no longer) checked off simply offers to read it.
function readLabel(work) {
  const p = store.json(localKey('progress', work.id));
  if (p?.finished) return work.mine?.status === 'done' ? 'Read again' : `Read the ${category[work.category].toLowerCase()}`;
  if (p?.opened) return 'Continue reading';
  return `Read the ${category[work.category].toLowerCase()}`;
}
function timeLeft(work) {
  const p = store.json(localKey('progress', work.id));
  if (!p?.opened || p.finished || p.frac == null) return '';
  return `<span class="time-left">About ${Math.max(1, Math.ceil(work.minutes * (1 - p.frac)))} min left</span>`;
}

// Stars chosen after finishing wait for "Save changes", like the thought.
const ratingDraft = id => state.ratingDrafts.has(id) ? state.ratingDrafts.get(id) : undefined;
const ratingChanged = id => state.ratingDrafts.has(id) && state.ratingDrafts.get(id) !== (currentWork(id)?.mine?.rating ?? null);
const thoughtChanged = (work, draft) => draft.trim() !== (work.mine?.comment ?? '');

// What still stands between the reader and "Finish & reveal" / "Save changes".
function missing(work, draft) {
  const count = Array.from(draft).length, reasons = [];
  const rating = ratingDraft(work.id) !== undefined ? ratingDraft(work.id) : work.mine?.rating ?? null;
  if (rating == null) reasons.push('Choose a rating (0 to 5 stars).');
  if (!draft.trim()) reasons.push('Write a thought.');
  if (count > 140) reasons.push(`Shorten by ${plural(count - 140, 'character')}.`);
  if (!reasons.length && work.revealed && !thoughtChanged(work, draft) && !ratingChanged(work.id)) reasons.push('No changes to save.');
  return reasons;
}

// The reason sits right above the button, so it is on screen when the button is.
function commentForm(work) {
  const draft = draftText(work), count = Array.from(draft).length, reasons = missing(work, draft);
  const pending = state.pending.has(work.id);
  return `<form class="comment-form" data-comment-form="${work.id}"><label for="comment-${work.id}">Your thought <span>${work.revealed ? 'Shared with finished readers' : 'Private until you finish'}</span></label>
    <textarea id="comment-${work.id}" data-draft="${work.id}" rows="4" placeholder="What stayed with you?" aria-describedby="count-${work.id} hint-${work.id}">${esc(draft)}</textarea>
    <p id="hint-${work.id}" class="form-hint" aria-live="polite">${reasons.join(' ')}</p>
    <div class="comment-controls"><span id="count-${work.id}" class="char-count ${count > 140 ? 'over' : ''}">${count} / 140</span>
    <button class="save-button primary" type="submit" aria-disabled="${reasons.length > 0}" ${pending ? 'disabled' : ''}>${work.revealed ? 'Save changes' : 'Finish & reveal'}</button></div>
    <p id="draft-status-${work.id}" class="draft-status" aria-live="polite">${statusLine(work.id)}</p>${state.conflicts.has(work.id) ? `<p id="draft-note-${work.id}" class="draft-status draft-note" role="status">${CONFLICT_NOTE[state.conflicts.get(work.id)]}</p>` : ''}</form>`;
}

// The hint under an unfinished card names only the steps still to do.
function lockedHint(work) {
  const steps = [];
  if (work.mine?.status !== 'done') steps.push('check it off');
  if (work.mine?.rating == null) steps.push('choose your stars');
  const draft = draftText(work);
  if (!draft.trim()) steps.push('write a thought');
  else if (Array.from(draft).length > 140) steps.push('shorten your thought to 140 characters');
  if (!steps.length) return 'Ready. Choose “Finish & reveal” above to share your response and see the others.';
  const list = steps.length > 1 ? `${steps.slice(0, -1).join(', ')} and ${steps.at(-1)}` : steps[0];
  return `To see the others, ${list}, then choose “Finish & reveal”.`;
}

function reveal(work) {
  const collective = work.collective;
  if (!work.revealed) return `<p class="locked" id="locked-${work.id}"><span aria-hidden="true">◇</span><span class="locked-text">${esc(state.pending.has(work.id) ? 'Sharing your response…' : lockedHint(work))}</span></p>`;
  // Today first: an older text whose thoughts the page has not read yet. They
  // are read when the card comes on screen (or on Refresh).
  if (!collective) return '<p class="locked loading-thoughts"><span aria-hidden="true">◇</span><span class="locked-text">Loading the club’s thoughts…</span></p>';
  const others = collective.readers.filter(r => r.uid !== state.feed.me.uid).length;
  const detailsKey = `readers:${work.id}`;
  // "Finished" here, "checked off" on the organiser page: different measures, different words.
  return `<div class="reveal-heading"><span class="eyebrow">THE CLUB’S THOUGHTS</span><span><strong>Finished:</strong> ${collective.onTime} on the day, ${collective.catchUp} catch-up</span></div>
    ${sharedRatings(collective)}
    ${collective.readers.length ? `<details class="reader-stats" data-details="${detailsKey}" ${state.openDetails.has(detailsKey) ? 'open' : ''}><summary>Finished readers (${collective.readers.length})</summary><ul>${collective.readers.map(r => `<li><span class="reader-name">${esc(r.name)}</span><span class="reader-rating">${r.rating == null ? 'Not rated' : `${r.rating} / 5 ★`}</span><span class="reader-timing">${timing(r.onTime)}</span></li>`).join('')}</ul></details>` : ''}
    ${others ? '' : '<p class="empty-thoughts">Nobody else has finished this yet. Their responses appear here when they do.</p>'}
    ${collective.comments.map(c => {
      // Your own thought carries what is new on it; the count on your name leads here.
      const own = c.uid === state.feed.me.uid, fresh = own ? newsFor(work.id) : 0;
      return `<div class="tweet${fresh ? ' has-new' : ''}"${own ? ` data-own-thought="${esc(work.id)}" tabindex="-1"` : ''}><span class="avatar" aria-hidden="true">${esc(c.name.slice(0, 1))}</span><div><div class="tweet-meta"><strong>${esc(c.name)}</strong><span>${timing(c.onTime)}${c.edited ? ' · edited' : ''}</span>${fresh ? `<span class="new-reactions">${plural(fresh, 'new reaction')}</span>` : ''}</div><p>${esc(c.text)}</p>${collective.reactable ? reactionBar(work.id, c, { open: state.reactOpen === `${work.id}|${c.uid}`, me: state.feed.me.uid }) : ''}</div></div>`;
    }).join('')}`;
}

function workCard(work) {
  if (work.partial) return partialCard(work);
  const done = work.mine?.status === 'done';
  const reading = work.mine?.status === 'reading';
  const keptDraft = reading && (work.mine.rating != null || (work.mine.comment ?? '').trim());
  return `<article class="reading-card ${done ? 'is-done' : ''}${playingWork() === work.id ? ' is-playing' : ''}" data-work="${work.id}" tabindex="-1">
    <div class="work-top"><span class="genre ${work.category}"><span aria-hidden="true">${icons[work.category]}</span>${category[work.category]}</span><span class="reading-time">${work.minutes} min read</span></div>
    <h3><button class="title-button" data-read="${work.id}">${esc(work.title)}</button></h3>
    <p class="byline">${esc(work.author)} <span>${esc(work.country)} · ${esc(work.year)}</span></p>
    ${descriptionHtml(work)}
    <div class="work-actions"><div class="read-group"><button class="read-button" data-read="${work.id}">${readLabel(work)}</button>${timeLeft(work)}</div>
      ${done ? `<span class="completion"><span aria-hidden="true">✓</span> Checked off ${work.mine.onTime ? 'on the day' : 'as catch-up'}</span><button class="unread-button" data-unread="${work.id}">Mark as unread</button>`
        : `<button class="check-button" data-complete="${work.id}"><span class="checkbox" aria-hidden="true"></span>Check off as read</button>`}
    </div>
    ${keptDraft ? '<p class="reading-status">Your rating and thought are kept as a private draft. Check the text off again to finish.</p>' : ''}
    ${done ? ratingControl(work, false, ratingDraft(work.id)) : ''}
    ${done && rankingAllowed() && !ownMissing() ? rankLine(currentScores().get(work.id)) : ''}
    ${done ? commentForm(work) : ''}
    <div class="reveal-section">${reveal(work)}</div>
  </article>`;
}

// A card whose own row is not in yet (Own rows on demand): the text and its
// checkmark from the record; the stars, the thought and the club's thoughts
// load when the card comes on screen (about a second).
function partialCard(work) {
  const done = work.mine?.status === 'done';
  return `<article class="reading-card ${done ? 'is-done' : ''}${playingWork() === work.id ? ' is-playing' : ''}" data-work="${work.id}" tabindex="-1">
    <div class="work-top"><span class="genre ${work.category}"><span aria-hidden="true">${icons[work.category]}</span>${category[work.category]}</span><span class="reading-time">${work.minutes} min read</span></div>
    <h3><button class="title-button" data-read="${work.id}">${esc(work.title)}</button></h3>
    <p class="byline">${esc(work.author)} <span>${esc(work.country)} · ${esc(work.year)}</span></p>
    ${descriptionHtml(work)}
    <div class="work-actions"><div class="read-group"><button class="read-button" data-read="${work.id}">${readLabel(work)}</button>${timeLeft(work)}</div>
      ${done ? `<span class="completion"><span aria-hidden="true">✓</span> Checked off ${work.mine.onTime ? 'on the day' : 'as catch-up'}</span>` : ''}
    </div>
    <div class="reveal-section"><p class="locked loading-thoughts"><span aria-hidden="true">◇</span><span class="locked-text">Loading your response…</span></p></div>
  </article>`;
}

// ---------- organiser page: roster and who has checked what off, never what they wrote
async function loadOrganiser() {
  state.rosterView ??= store.get('daily-dose-roster-view') === 'stars' ? 'stars' : 'checks';
  if (!state.organiser) shell('<section class="loading">Loading club progress…</section>');
  try {
    const generation = state.generation, clubId = state.clubId;
    const data = await api(`/clubs/${clubId}/organiser`);
    if (generation !== state.generation || clubId !== state.clubId || state.view !== 'organiser') return;
    state.organiser = data;
    renderOrganiser();
  } catch (error) { notify(error.message, true); state.view = 'feed'; render(); }
}

// One mark per text, 22 px, drawn in CSS so it is never a speck of dust:
// filled = on the day, ring = catch-up, dashed = not yet.
const orgMark = x => x
  ? `<span class="mark ${x.onTime ? 'on' : 'late'}" aria-hidden="true">✓</span><span class="sr-only">${x.onTime ? 'on the day' : 'catch-up'}</span>`
  : '<span class="mark none" aria-hidden="true"></span><span class="sr-only">not yet</span>';

// The roster as a contribution grid, like GitHub's: one column per day (Day 1 to
// 50, 75 with Volume Three, 100 with Volume Four, 125 with Volume Five), one row per text (P poem, S story, E essay). A cell is "on" (checked off
// on the day), "late" (catch-up), "none" (released, not checked off; today too)
// or "coming" (a later day). On the day and catch-up are the checkmark times the
// organiser page already reads (server time against the day's local midnight).
const GRID_ROWS = [['poem', 'P'], ['story', 'S'], ['essay', 'E']];
const CELL_WORDS = { on: 'on the day', late: 'catch-up', none: 'not checked off', coming: 'coming', waiting: 'loading' };
// The roster's Stars view: the same grid, a cell per text coloured by the stars
// the member gave (0 to 5). Only texts the viewer has finished themselves show
// stars, because only those reveal the others' ratings in the feed; the
// organiser sees nothing a member would not. "locked" = you have not finished it.
const STAR_WORDS = { s0: '0 stars', s1: '1 star', s2: '2 stars', s3: '3 stars', s4: '4 stars', s5: '5 stars',
  none: 'not finished', locked: 'you have not finished it', coming: 'coming', waiting: 'loading' };
const checkKind = checks => work => { const x = checks[work.id]; return x ? (x.onTime ? 'on' : 'late') : 'none'; };
// The ratings the viewer can see, uid -> work id -> stars, from the feed's revealed texts.
function visibleStars(feed) {
  const seen = new Map(), stars = {}, later = new Set();
  for (const w of feed.days.flatMap(d => d.works)) {
    // Not read yet (Today first): the Stars view reads them, loading until then.
    if (w.loading || w.partial || (w.revealed && !w.collective)) { later.add(w.id); continue; }
    if (!w.revealed) continue;
    seen.set(w.id, true);
    for (const r of w.collective.readers) if (r.rating != null) (stars[r.uid] ??= {})[w.id] = r.rating;
  }
  return { seen, stars, later };
}
const starKind = (vis, uid) => work => vis.later.has(work.id) ? 'waiting' : !vis.seen.has(work.id) ? 'locked'
  : vis.stars[uid]?.[work.id] != null ? `s${vis.stars[uid][work.id]}` : 'none';
// The roster's Stars view needs the others' stars on every text one has
// finished: those the page has not read yet are read once, then it is drawn again.
let starsLoad = null;
function loadStars() {
  if (starsLoad || !state.feed || !visibleStars(state.feed).later.size) return;
  const generation = state.generation;
  starsLoad = (async () => {
    if (loadingFeed()) await refresh({ render: false });
    await refresh({ render: false, all: true });
  })().then(() => {
    starsLoad = null;
    if (generation === state.generation && state.view === 'organiser' && state.organiser && state.rosterView === 'stars') renderOrganiser();
  }, e => { notify(e.message, true); setTimeout(() => { starsLoad = null; }, 30000); });
}
// The member's own Stars view: their own rating on each text they have finished.
// Their own stars are never hidden from them, so there is no locked cell.
const MY_STAR_WORDS = { s0: '0 stars', s1: '1 star', s2: '2 stars', s3: '3 stars', s4: '4 stars', s5: '5 stars',
  none: 'no stars yet', coming: 'coming', waiting: 'loading' };
const myStarKind = work => work.partial ? 'waiting' : work.mine?.status === 'done' && work.mine.rating != null ? `s${work.mine.rating}` : 'none';
// The "Checked off" / "Stars" switch, shared by the roster and the member's own
// grid; `attr` is the data attribute the click handler reads.
const gridSwitch = (attr, stars) => `<div class="filters roster-switch" role="group" aria-label="${attr === 'roster-view' ? 'Roster shows' : 'Your grid shows'}">${[['checks', 'Checked off'], ['stars', 'Stars']].map(([key, label]) =>
  `<button data-${attr}="${key}" class="filter ${(stars ? 'stars' : 'checks') === key ? 'active' : ''}" aria-pressed="${(stars ? 'stars' : 'checks') === key}">${label}</button>`).join('')}</div>`;
// One member's grid, shared by the organiser's roster and the member's own page:
// `days` are the released days, `kindOf` gives a released text's cell kind. The
// tooltip names the text and its author. One column per programme day (50, 75
// once Volume Three is stored, 100 once Volume Four is, 125 once Volume Five is),
// each volume's columns in its own colour (client/volumes.mjs) after a narrow gap.
const gridDays = c => c.totalDays ?? 50;
// A grid's class says which volumes it holds (with-v1, with-v2 ...), its style
// gives the columns and the gaps between the volumes.
const gridAttrs = (c, extra = '') => `class="roster-grid${volumesIn(gridDays(c)).map(v => ` with-${v.key}`).join('')}${extra}" style="grid-template-columns: ${gridTracks(gridDays(c))}"`;
function gridCells(c, days, kindOf) {
  const byDay = new Map(days.map(d => [d.number, d]));
  return GRID_ROWS.map(([cat]) => Array.from({ length: gridDays(c) }, (_, i) => {
    const n = i + 1;
    if (!(c.currentDay >= n)) return { n, cat, kind: 'coming' };
    const work = byDay.get(n)?.works.find(w => w.category === cat);
    // A text whose own row is not in yet (Today first) draws as loading.
    return { n, cat, work, kind: !work ? 'none' : work.loading ? 'waiting' : kindOf(work) };
  }));
}
function progressGrid(c, days, kindOf, label, words = CELL_WORDS) {
  const rows = gridCells(c, days, kindOf);
  const count = kind => rows.flat().filter(x => x.kind === kind).length;
  const summary = Object.keys(words).filter(k => count(k)).map(k => `${count(k)} ${words[k]}`).join(', ');
  const gap = n => startsAfterGap(n) ? '<span class="volume-gap" aria-hidden="true"></span>' : '';
  return `<div ${gridAttrs(c)} role="img" aria-label="${esc(label)}, texts by day: ${summary}">${rows.map((row, i) =>
    `<span class="grid-label" aria-hidden="true">${GRID_ROWS[i][1]}</span>${row.map(x =>
      `${gap(x.n)}<span class="cell ${x.kind}${volumeOf(x.n) ? ` ${volumeOf(x.n).key}` : ''}" title="Day ${idNumber(x.n)}${volumeOf(x.n) ? ` (${volumeOf(x.n).name})` : ''}, ${dateLabel(addDays(c.startDate, x.n - 1))}, ${category[x.cat]}${x.work ? `, “${esc(x.work.title)}”${x.work.author ? ` by ${esc(x.work.author)}` : ''}` : ''}: ${words[x.kind]}"></span>`).join('')}`).join('')}</div>`;
}
const rosterGrid = (o, r, vis) => vis
  ? progressGrid(o.campaign, o.days, starKind(vis, r.uid), r.name, STAR_WORDS)
  : progressGrid(o.campaign, o.days, checkKind(o.checks[r.uid] || {}), r.name);
// The member's own grid on the reading page, from the feed it already has: the
// same on the day test (completedAt before the day's closeAt), no extra reads.
function myGrid(feed) {
  state.myGridView ??= store.get('daily-dose-my-grid-view') === 'stars' ? 'stars' : 'checks';
  const stars = state.myGridView === 'stars';
  if (stars && ownMissing()) queueMicrotask(loadOwnRows);
  const checks = Object.fromEntries(feed.days.flatMap(d => d.works).filter(w => w.mine?.status === 'done').map(w => [w.id, { onTime: w.mine.onTime }]));
  const grid = stars ? progressGrid(feed.campaign, feed.days, myStarKind, 'You', MY_STAR_WORDS)
    : progressGrid(feed.campaign, feed.days, checkKind(checks), 'You');
  return `<div class="my-grid">${gridSwitch('my-grid-view', stars)}${rosterLegend(feed.campaign, stars, true)}${grid}</div>`;
}
// The day axis (1, 10, 20 ... 50, or to 75, 100 or 125; every 20 past 100) sits once above the roster,
// on the same columns; above it a band in each volume's colour names its days
// (Volume One green, 1 to 25; Volume Two ochre, 26 to 50; Volume Three blue, 51 to
// 75; Volume Four plum, 76 to 100; Volume Five teal, 101 to 125).
// `own` is the member's own grid: their own stars, no locked cells.
function rosterLegend(c, stars = false, own = false) {
  const total = gridDays(c), volumes = volumesIn(total);
  const daysOf = v => `Days ${v.firstDay} to ${Math.min(v.lastDay, total)}`;
  const step = total > 100 ? 20 : 10;
  const marks = [1, ...Array.from({ length: Math.floor((total - 1) / step) }, (_, i) => (i + 1) * step).filter(n => n <= total - (total > 75 ? 15 : 10)), total];
  const ticks = marks.map(n => `<span class="tick${n === total ? ' end' : ''}${volumeOf(n) ? ` ${volumeOf(n).key}` : ''}" style="grid-column: ${n === total ? `${gridColumn(n) - (total > 50 ? 5 : 3)} / ${gridColumn(n) + 1}` : `${gridColumn(n)} / span 4`}">${n}</span>`).join('');
  const band = `<div ${gridAttrs(c, ' roster-axis volume-band')} aria-hidden="true"><span class="grid-label"></span>${volumes.map(v =>
    `<span class="band ${v.key}" style="grid-column: ${gridColumn(v.firstDay)} / ${gridColumn(Math.min(v.lastDay, total)) + 1}"><span class="band-long">${v.name}</span><span class="band-short">${v.short}</span></span>`).join('')}</div>`;
  const volumeLegend = volumes.map(v => `<span class="legend-item"><span class="cell ${stars ? 'coming' : 'on'} ${v.key}" aria-hidden="true"></span>${stars ? '' : `<span class="cell late ${v.key}" aria-hidden="true"></span>`} ${v.name}, ${daysOf(v)}</span>`).join('');
  // In the Stars view only the blank cells carry a volume's tint, so no colour is named.
  const volumeKey = volumes.map(v => `, ${v.name} (${daysOf(v)})${stars ? '' : ` in ${v.colour}`}`).join('');
  const words = stars ? (own ? MY_STAR_WORDS : STAR_WORDS) : CELL_WORDS;
  const starNote = own ? ' Stars are the ones you gave, on texts you have finished.' : ' Stars show only on texts you have finished yourself: the same ratings you see under each text.';
  const legend = stars
    ? `<span class="legend-item legend-scale">0 ${['s0', 's1', 's2', 's3', 's4', 's5'].map(k => `<span class="cell ${k}" aria-hidden="true"></span>`).join('')} 5 stars</span>${(own ? ['none', 'coming'] : ['none', 'locked', 'coming']).map(k =>
      `<span class="legend-item"><span class="cell ${k}" aria-hidden="true"></span> ${words[k]}</span>`).join('')}`
    : ['on', 'late', 'none', 'coming'].map(k => `<span class="legend-item"><span class="cell ${k}" aria-hidden="true"></span> ${words[k]}</span>`).join('');
  return `<p class="org-legend roster-legend">${legend}${volumeLegend}</p>
    <p class="fine-print roster-key">One column per day, Day 1 to ${total}${volumeKey}. Rows: P poem, S story, E essay.${c.currentDay >= 1 && c.currentDay <= total ? ` Today is Day ${idNumber(c.currentDay)}.` : ''}${stars ? starNote : ''}</p>
    ${band}<div ${gridAttrs(c, ' roster-axis')} aria-hidden="true"><span class="grid-label"></span>${ticks}</div>`;
}

function renderOrganiser() {
  const o = state.organiser, c = o.campaign, zone = zoneLabel(c?.timezone);
  const members = o.roster.filter(r => r.admitted);
  const mark = (uid, id) => o.checks[uid]?.[id];
  const today = o.days.find(d => d.today);
  const past = o.days.filter(d => !d.today);
  const released = o.days.flatMap(d => d.works).length;
  const todayTable = today ? `<h2>Today, Day ${idNumber(today.number)}</h2>
    ${today.works.map(w => {
      const list = members.map(m => { const x = mark(m.uid, w.id);
        return `<li><span class="reader-name">${esc(m.name)}</span><span class="${x ? 'checked' : 'not-yet'}">${x ? `✓ ${esc(timeLabel(x.at, c.timezone))}, ${timing(x.onTime)}` : 'Not yet'}</span></li>`; }).join('');
      const count = members.filter(m => mark(m.uid, w.id)).length;
      return `<section class="org-work"><h3>${category[w.category]}: ${esc(w.title)}</h3><p class="org-count">${count} of ${members.length} checked off</p><ul class="org-list">${list}</ul></section>`;
    }).join('')}` : '';
  // Earlier days as rows of their own (newest first, the newest open): the table
  // is always Member + Poem, Story, Essay, so it fits a 360 px phone without sideways scrolling.
  const dayTable = (d, i) => {
    const key = `org-day:${d.number}`, open = state.openDetails.has(key) || (i === 0 && !state.openDetails.has(`${key}:closed`));
    const total = members.length * d.works.length, checked = members.reduce((n, m) => n + d.works.filter(w => mark(m.uid, w.id)).length, 0);
    return `<details class="org-day" data-details="${key}" ${open ? 'open' : ''}><summary><span>Day ${idNumber(d.number)}, ${dateLabel(d.date)}</span><span class="org-day-count">${checked} of ${total} checked off</span></summary>
      <table class="org-grid"><thead><tr><th scope="col">Member</th>${d.works.map(w => `<th scope="col">${category[w.category]}<span class="sr-only">: ${esc(w.title)}</span></th>`).join('')}</tr></thead>
      <tbody>${members.map(m => `<tr><th scope="row">${esc(m.name)}</th>${d.works.map(w => `<td>${orgMark(mark(m.uid, w.id))}</td>`).join('')}</tr>`).join('')}</tbody></table></details>`;
  };
  const grid = past.length ? `<h2>Earlier days</h2><p class="org-legend"><span class="legend-item"><span class="mark on" aria-hidden="true">✓</span> checked off on the day</span>
      <span class="legend-item"><span class="mark late" aria-hidden="true">✓</span> checked off as catch-up</span><span class="legend-item"><span class="mark none" aria-hidden="true"></span> not yet</span></p>
    ${past.map(dayTable).join('')}` : '';
  const vis = state.rosterView === 'stars' && state.feed ? visibleStars(state.feed) : null;
  if (vis?.later.size) loadStars();
  const starCount = uid => {
    if (vis.later.size) return 'Loading the stars you can see…';
    const given = Object.values(vis.stars[uid] || {});
    return given.length ? `${plural(given.length, 'rating')} you can see, average ${(given.reduce((a, b) => a + b, 0) / given.length).toFixed(1)}` : 'No ratings you can see';
  };
  const viewSwitch = c ? gridSwitch('roster-view', !!vis) : '';
  const roster = `<h2>Roster</h2>${viewSwitch}${c ? rosterLegend(c, !!vis) : ''}<ul class="org-list roster">${o.roster.map(r => {
    const total = Object.keys(o.checks[r.uid] || {}).length;
    const count = vis ? starCount(r.uid) : `${total} of ${released} checked off`;
    return `<li><span class="reader-name">${esc(r.name)}${r.organizer ? ' (organiser)' : ''}</span><span class="roster-count">${r.admitted ? `${count}${r.justAdmitted ? ' · added just now' : ''}` : 'In the book club, not added yet'}</span>${c && r.admitted ? rosterGrid(o, r, vis) : ''}</li>`; }).join('')}</ul>
    <p class="fine-print">${o.byInvitation ? 'New members join with an invitation, in the new app, and are not shown on this page. Someone who only joins the book club is no longer added here.' : 'The members are the people in your book club. Someone who joins the book club is added here the next time you open this app.'}</p>`;
  shell(`<section class="feed-intro organiser"><div><p class="eyebrow">Organiser · ${esc(o.club.name)}</p><h1>Club progress</h1>
    <p class="intro-sub">You can see who has checked each text off, and when. You cannot see ratings, thoughts, drafts or reading progress; members are told this in “How it works”. The roster’s Stars view shows only the ratings you already see as a member, on texts you have finished.</p></div></section>
    <dl class="org-facts"><div><dt>Day 01</dt><dd>${c ? dateLabel(c.startDate) : 'Not set yet'}</dd></div><div><dt>Club timezone</dt><dd>${c ? `${esc(zone)} (${esc(c.timezone)})` : 'Not set yet'}</dd></div>
      <div><dt>Today</dt><dd>${c && c.currentDay >= 1 ? `Day ${idNumber(Math.min(c.currentDay, gridDays(c)))} of ${gridDays(c)}` : 'Not started'}</dd></div><div><dt>Members</dt><dd>${members.length}</dd></div></dl>
    ${c && !c.editable ? '<p class="fine-print">The start date and timezone are fixed now that the programme has started.</p>' : ''}
    ${!c || c.editable ? scheduleForm(c) : ''}
    ${todayTable}${grid}${roster}
    <p><button class="secondary" data-nav="">Back to readings</button></p>`);
}

// ---------- My ranking, as in Bookrank (client/ranking.mjs, SPEC.md "My
// ranking"). Organiser-only for now. A private order of the texts one has
// checked off and rated; each place gives a score from 2.0 to 5.0. Saving the
// order (after a drag, a keyboard move or "Save ranking", never on opening)
// sets each text's whole stars to its score rounded, with the same "rate"
// write as a star change, only for texts whose stars change.
const rankingAllowed = () => !!state.feed?.organizer;
const rankable = () => allWorks().filter(w => w.mine?.status === 'done' && w.mine.rating != null).map(w => ({ id: w.id, rating: w.mine.rating }));
// The order as last saved: in the account when the rules allow it, else on this device.
function savedRanking() {
  if (state.rankPending) return state.rankPending;
  if (Array.isArray(state.feed?.ranking?.order)) return state.feed.ranking.order;
  const local = store.json(localKey('ranking', 'order'));
  return Array.isArray(local) ? local : null;
}
const currentRanking = () => rankOrder(rankable(), savedRanking(), state.feed?.me?.uid || '');
// The scores each card shows, computed once for the same texts, stars and saved order
// (every card asked for the whole ranking again).
let scoresOf = { key: null, scores: null };
function currentScores() {
  const items = rankable(), saved = savedRanking(), uid = state.feed?.me?.uid || '';
  const key = `${uid}|${items.map(x => `${x.id}:${x.rating}`).join(',')}|${saved ? saved.join(',') : '-'}`;
  if (scoresOf.key !== key) scoresOf = { key, scores: rankScores(rankOrder(items, saved, uid)) };
  return scoresOf.scores;
}
const ratingOf = id => currentWork(id)?.mine?.rating ?? null;
function rankingLink() {
  if (!rankingAllowed()) return '';
  if (loadingFeed()) return '<p class="rank-link"><button class="text-button" data-nav="ranking">My ranking</button> <span>Loading your texts…</span></p>';
  if (ownMissing()) return '<p class="rank-link"><button class="text-button" data-nav="ranking">My ranking</button> <span>Your rated texts, in your order</span></p>';
  const n = rankable().length;
  return `<p class="rank-link"><button class="text-button" data-nav="ranking">My ranking</button> <span>${n ? `${plural(n, 'rated text')}, in your order` : 'Rate texts to rank them'}</span></p>`;
}
function rankingContent() {
  const order = currentRanking(), scores = rankScores(order), changes = starChanges(order, ratingOf);
  const items = order.map(id => rankItem(currentWork(id), scores.get(id), category[currentWork(id).category], state.rankTip === id)).join('');
  return `<section class="feed-intro ranking-intro"><div><p class="eyebrow">My ranking · only you see this list</p><h1>Your ranking</h1>
    <p class="intro-sub">Drag the texts into your order, best at the top. Each place gives a score: the top is 5.0, the bottom 2.0, and the average is always 3.5.</p></div></section>
    <p class="rank-note">Saving the list sets each text’s stars to its score rounded (3.5 becomes 4), so every text gets 2 to 5 stars: a 0 or 1-star text becomes at least 2. The other readers see those stars.</p>
    <p id="rank-help" class="sr-only">Drag the handle up or down, or focus it and use the arrow keys. The list saves itself.</p>
    <div class="rank-bar"><span class="rank-status" aria-live="polite">${esc(state.rankStatus)}</span>${changes.length && !state.rankPending ? `<button class="secondary" data-action="save-ranking">Save ranking (${plural(changes.length, 'rating')} change)</button>` : ''}</div>
    ${order.length ? `<ol class="rank-list">${items}</ol>` : '<section class="empty compact"><h2>Nothing rated yet.</h2><p>Check a text off and give it stars; it appears here.</p></section>'}
    <p><button class="secondary" data-nav="">Back to readings</button></p>`;
}
// Never drawn from part of the texts (Today first): the complete feed draws it.
const loadingView = () => shell(`<section class="loading">Loading your texts…</section>`);
function renderRanking() { if (loadingFeed() || ownMissing()) { loadOwnRows(); return loadingView(); } shell(rankingContent()); }
// Redraw the list in place (the handle being moved keeps its focus).
function paintRanking() {
  const main = root.querySelector('#main');
  if (state.view !== 'ranking' || !main || state.dragging) return;
  morph(main, fragment(`<main id="main">${rankingContent()}</main>`));
}
// While a text is moved: the order on the page, its places and scores, at once.
const domRanking = () => [...root.querySelectorAll('.rank-list > [data-rank-id]')].map(li => li.dataset.rankId);
function paintPlaces() {
  const order = domRanking(), scores = rankScores(order);
  for (const li of root.querySelectorAll('.rank-list > [data-rank-id]')) {
    const id = li.dataset.rankId, dragging = li.classList.contains('is-dragging');
    morph(li, fragment(rankItem(currentWork(id), scores.get(id), category[currentWork(id).category], state.rankTip === id)));
    li.classList.toggle('is-dragging', dragging);
  }
}
let rankTimer = 0, rankSeq = 0;
function rankMoved() {
  // A save still on its way must not put the older order back when it ends.
  rankSeq++;
  state.rankPending = domRanking();
  state.rankStatus = 'Saving…';
  const status = root.querySelector('.rank-status');
  if (status) status.textContent = state.rankStatus;
  root.querySelector('[data-action="save-ranking"]')?.remove();
  clearTimeout(rankTimer);
  rankTimer = setTimeout(() => saveRanking().catch(e => notify(e.message, true)), 500);
}
async function saveRanking() {
  clearTimeout(rankTimer); rankTimer = 0;
  const order = state.rankPending || currentRanking(), seq = ++rankSeq, clubId = state.clubId, generation = state.generation;
  state.rankPending = order;
  state.rankStatus = 'Saving…'; paintRanking();
  store.set(localKey('ranking', 'order'), JSON.stringify(order));
  // The stars: the same write as a star change, only where they change. A star
  // choice waiting for "Save changes" on such a text gives way to the ranking.
  const changes = starChanges(order, ratingOf);
  const writes = changes.map(x => {
    state.ratingDrafts.delete(x.id); store.del(localKey('rating', x.id));
    return act(x.id, { action: 'rate', rating: x.rating }, { quiet: true });
  });
  let onDevice = !state.feed?.ranking;
  const account = onDevice ? Promise.resolve() : api(`/clubs/${clubId}/ranking`, { method: 'POST', body: { order } })
    .then(() => { if (state.feed?.ranking && clubId === state.clubId) state.feed.ranking = { order }; })
    .catch(e => { if (!/Not available/.test(e.message)) throw e; onDevice = true; if (state.feed) state.feed.ranking = null; });
  const results = await Promise.allSettled([account, ...writes]);
  if (generation !== state.generation || seq !== rankSeq) return;
  state.rankPending = null;
  const failed = results.find(r => r.status === 'rejected');
  state.rankStatus = failed ? 'Not all saved. Move a text to try again.' : onDevice ? 'Saved on this device.' : 'Saved.';
  paintRanking();
  if (failed) notify(failed.reason?.message || 'Could not save. Please try again.', true);
  else notify(`Ranking saved${changes.length ? `; ${plural(changes.length, 'rating')} changed` : ''}.`);
}
// A tapped title shows its description until it is tapped again, another is
// tapped, Escape, a tap elsewhere or a drag. Toggled in place, kept in
// state.rankTip so a redraw keeps it.
function setRankTip(id) {
  state.rankTip = id;
  for (const li of root.querySelectorAll('.rank-list > [data-rank-id]')) {
    const open = li.dataset.rankId === id;
    li.classList.toggle('tip-open', open);
    li.classList.remove('tip-closed');
    li.querySelector('[data-rank-tip]')?.setAttribute('aria-expanded', String(open));
  }
}
document.addEventListener('click', event => {
  if (!state.rankTip || event.target.closest?.('[data-rank-tip]')) return;
  setRankTip(null);
});
// Escape also hides a tooltip shown by hover or focus (`tip-closed`) until the
// title is entered or focused again.
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || state.view !== 'ranking') return;
  if (state.rankTip) setRankTip(null);
  for (const t of root.querySelectorAll('.rank-list [data-rank-tip]:hover, .rank-list [data-rank-tip]:focus')) t.closest('li').classList.add('tip-closed');
});
const reopenTip = event => {
  const t = event.target.closest?.('.rank-list [data-rank-tip]');
  if (t && !t.contains(event.relatedTarget)) t.closest('li').classList.remove('tip-closed');
};
document.addEventListener('focusin', reopenTip);
document.addEventListener('pointerover', reopenTip);
// A finger, a pen or a mouse on the handle drags; the arrow keys move one place.
document.addEventListener('pointerdown', event => {
  const handle = event.target.closest?.('.rank-list [data-drag]');
  if (!handle || state.view !== 'ranking' || (event.pointerType === 'mouse' && event.button !== 0)) return;
  if (state.rankTip) setRankTip(null);
  state.dragging = true;
  startDrag(event, handle.closest('[data-rank-id]'), { onMove: paintPlaces, onDrop: moved => { state.dragging = false; if (moved) rankMoved(); } });
});
document.addEventListener('keydown', event => {
  const handle = event.target.closest?.('.rank-list [data-drag]');
  if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  if (step(handle.closest('[data-rank-id]'), event.key === 'ArrowUp' ? -1 : 1)) { paintPlaces(); handle.focus(); rankMoved(); }
});

// ---------- Desert island (client/desert-island.mjs, SPEC.md "Desert
// island"). For every member: of two texts they have checked off, which one
// would they take to a desert island? The choices build a Bayesian ranking
// that suggests stars from 1 to 5 next to their own. Nothing here writes a
// rating. The choices are kept in the account (desertIsland/{uid}) when the
// rules allow it, and always on this device.
const islandPool = () => allWorks().filter(w => w.mine?.status === 'done');
function savedChoices() {
  if (state.islandPending) return state.islandPending;
  const account = state.feed?.desertIsland?.choices;
  if (Array.isArray(account)) return account.filter(validChoice);
  const local = store.json(localKey('island', 'choices'));
  return Array.isArray(local) ? local.filter(validChoice) : [];
}
// The fit and its draws take a few to tens of milliseconds: once per history.
let islandMemo = { key: null, value: null };
function islandModel() {
  const pool = islandPool().map(w => w.id), choices = savedChoices(), last = choices.at(-1);
  const key = `${pool.join(',')}|${choices.length}|${last ? `${last.w}>${last.l}@${last.at}` : ''}`;
  if (islandMemo.key !== key) islandMemo = { key, value: results(pool, choices, { seed: drawSeed(state.feed?.me?.uid, choices, pool) }) };
  return { pool, choices, ...islandMemo.value };
}
// The pair on screen stays until it is answered or skipped.
function islandPair(m) {
  const [a, b] = state.islandPair || [];
  if (a && b && a !== b && m.pool.includes(a) && m.pool.includes(b)) return state.islandPair;
  state.islandPair = nextPair(m.pool, m.choices, { last: state.islandLast, posterior: m.posterior });
  return state.islandPair;
}
function islandLink() {
  if (!state.feed?.campaign) return '';
  if (loadingFeed()) return '<p class="island-link"><button class="text-button" data-nav="desert-island">Desert island</button> <span>Loading your texts…</span></p>';
  const n = islandPool().length, made = savedChoices().length;
  return `<p class="island-link"><button class="text-button" data-nav="desert-island">Desert island</button> <span>${n < 2 ? 'Check off two texts to play' : made ? `${plural(made, 'choice')} so far` : 'Which text would you keep?'}</span></p>`;
}
function islandContent() {
  const m = islandModel(), tab = state.islandTab;
  const tabs = `<div class="filters island-tabs" role="group" aria-label="Desert island shows">${[['choose', 'Choose'], ['results', 'Results']].map(([key, label]) =>
    `<button data-island-tab="${key}" class="filter ${tab === key ? 'active' : ''}" aria-pressed="${tab === key}">${label}</button>`).join('')}</div>`;
  const status = `<span class="rank-status" aria-live="polite">${esc(state.islandStatus)}</span>`;
  const count = `${plural(m.used, 'choice')}${m.choices.length > m.used ? ` (${m.choices.length - m.used} more set aside: a text in them is no longer checked off)` : ''}`;
  let body;
  if (m.pool.length < 2) body = '<section class="empty compact"><h2>Check off two texts first.</h2><p>The game compares texts you have read. Check off at least two and come back.</p></section>';
  else if (tab === 'results') {
    const settled = `${m.single} of ${plural(m.rows.length, 'text')} ${m.single === 1 ? 'has' : 'have'} one likely star; on average a text’s likely range spans ${m.width.toFixed(1)} stars.`;
    body = `<p class="rank-note">${m.used ? `From ${count}. ${settled}` : 'No choices yet, so every text sits in the middle (3 ★) and could land anywhere.'}</p>
      <ol class="rank-list island-results">${m.rows.map(r => islandRow(currentWork(r.id), r, state.islandTip === r.id)).join('')}</ol>`;
  } else {
    const [a, b] = islandPair(m);
    body = `<h2 class="island-question">Which one would you take to a desert island?</h2>
      <div class="island-pair">${islandCard(currentWork(a), b)}<span class="island-or" aria-hidden="true">or</span>${islandCard(currentWork(b), a)}</div>
      <div class="rank-bar island-bar"><span class="island-count">${count}</span>${status}</div>
      <div class="island-actions"><button class="secondary" data-action="island-skip">Skip, I cannot decide</button><button class="secondary" data-action="island-undo" ${m.choices.length ? '' : 'disabled'}>Undo last choice</button></div>`;
  }
  return `<section class="feed-intro ranking-intro"><div><p class="eyebrow">Desert island · only you see your choices</p><h1>Desert island</h1>
    <p class="intro-sub">Two texts you have read. Keep one. After enough choices a ranking appears, with suggested stars and how sure it is.</p></div></section>
    ${islandHelp()}${tabs}${body}
    <p><button class="secondary" data-nav="">Back to readings</button></p>`;
}
// "How this works", closed until opened (kept open across redraws, like "How it works").
function islandHelp() {
  const open = state.openDetails.has('island-help') ? 'open' : '';
  return `<details class="help island-help" data-details="island-help" ${open}><summary>How this works</summary>
    <p>You see two texts you have checked off. Tap the one you would take to a desert island. Each choice is one more piece of evidence about which texts you value most. Not sure? Skip records nothing. Undo takes your last choice back.</p>
    <p>Every text starts equal: your stars play no part. The ranking is worked out afresh from all your choices together (Bayesian inference), so their order does not matter, and it says how sure it is: the ± after a text’s strength is its uncertainty, which shrinks as you choose more.</p>
    <p>The suggested stars follow the ranking on a bell curve: the top gets 5, the bottom 1, the middle 3. “Likely 2 to 4 ★” means the text lands there 8 times in 10, given your choices so far. The next pair is one your answer will tell the most about.</p>
    <p>Desert island never changes your stars; they stay as you set them. Only you see your choices and results: not the other members, not the organiser.</p></details>`;
}
function renderIsland() { if (loadingFeed() || ownMissing()) { loadOwnRows(); return loadingView(); } shell(islandContent()); }
function paintIsland() {
  const main = root.querySelector('#main');
  if (state.view !== 'island' || !main) return;
  if (loadingFeed() || ownMissing()) { loadOwnRows(); return loadingView(); }
  morph(main, fragment(`<main id="main">${islandContent()}</main>`));
}
let islandTimer = 0, islandSeq = 0;
// A choice, a skip or an undo: the new history is kept on the device at once
// and written to the account half a second after the last one.
function setChoices(choices) {
  state.islandPending = choices;
  store.set(localKey('island', 'choices'), JSON.stringify(choices));
  state.islandStatus = 'Saving…';
  clearTimeout(islandTimer);
  islandTimer = setTimeout(() => saveIsland().catch(e => notify(e.message, true)), 500);
}
async function saveIsland() {
  clearTimeout(islandTimer); islandTimer = 0;
  const choices = state.islandPending || savedChoices(), seq = ++islandSeq, clubId = state.clubId, generation = state.generation;
  let onDevice = !state.feed?.desertIsland, failed = null;
  if (!onDevice) {
    try { await api(`/clubs/${clubId}/desert-island`, { method: 'POST', body: { choices } }); if (state.feed?.desertIsland && clubId === state.clubId) state.feed.desertIsland = { choices }; }
    catch (e) { if (/Not available/.test(e.message)) { onDevice = true; if (state.feed) state.feed.desertIsland = null; } else failed = e; }
  }
  if (generation !== state.generation || seq !== islandSeq) return;
  if (!failed) state.islandPending = null;
  state.islandStatus = failed ? 'Not saved to your account yet; kept on this device.' : onDevice ? 'Saved on this device.' : 'Saved.';
  const s = root.querySelector('.island-bar .rank-status');
  if (s) s.textContent = state.islandStatus;
  if (failed) notify(failed.message || 'Could not save. Please try again.', true);
}
function chooseIsland(winner, loser) {
  if (!currentWork(winner) || !currentWork(loser)) return;
  setChoices(addChoice(savedChoices(), winner, loser, Date.now()));
  state.islandLast = pairKey(winner, loser); state.islandPair = null; state.islandTip = null;
  paintIsland();
  root.querySelector('.island-choose')?.focus();
}
function skipIsland() {
  const [a, b] = state.islandPair || [];
  if (a && b) state.islandLast = pairKey(a, b);
  state.islandPair = null; state.islandStatus = ''; state.islandTip = null;
  paintIsland();
  root.querySelector('.island-choose')?.focus();
  notify('Skipped. Nothing recorded.');
}
// Undo takes the newest choice back and shows that pair again.
// A tapped ⓘ shows its description until it is tapped again, another is
// tapped, Escape, a tap elsewhere or a choice. Toggled in place, kept in
// state.islandTip so a redraw keeps it. It never chooses the card.
function setIslandTip(id) {
  state.islandTip = id;
  for (const box of root.querySelectorAll('[data-island-tipbox]')) {
    const open = box.dataset.islandTipbox === id;
    box.classList.toggle('tip-open', open);
    box.classList.remove('tip-closed');
    box.querySelector('[data-island-tip]')?.setAttribute('aria-expanded', String(open));
  }
}
document.addEventListener('click', event => {
  if (!state.islandTip || event.target.closest?.('[data-island-tip]')) return;
  setIslandTip(null);
});
// Escape also hides a description shown by hover or focus until the ⓘ is
// entered or focused again.
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || state.view !== 'island') return;
  if (state.islandTip) setIslandTip(null);
  for (const t of root.querySelectorAll('[data-island-tip]:hover, [data-island-tip]:focus')) t.closest('[data-island-tipbox]').classList.add('tip-closed');
});
const reopenIslandTip = event => {
  const t = event.target.closest?.('[data-island-tip]');
  if (t && !t.contains(event.relatedTarget)) t.closest('[data-island-tipbox]')?.classList.remove('tip-closed');
};
document.addEventListener('focusin', reopenIslandTip);
document.addEventListener('pointerover', reopenIslandTip);
function undoIsland() {
  const choices = savedChoices(), last = choices.at(-1);
  if (!last) return;
  setChoices(choices.slice(0, -1));
  state.islandPair = currentWork(last.w) && currentWork(last.l) ? [last.w, last.l] : null;
  state.islandLast = null; state.islandTip = null;
  paintIsland();
  notify(`Last choice undone: ${currentWork(last.w)?.title ?? 'a text'} over ${currentWork(last.l)?.title ?? 'a text'}.`);
}

// ---------- refresh and actions, keeping the page steady around the card in use
function anchor(id) {
  const el = id ? document.querySelector(`[data-work="${CSS.escape(id)}"]`) : null;
  return { el: id, top: el?.getBoundingClientRect().top };
}
function settle(a) {
  if (a.top == null) return;
  const el = document.querySelector(`[data-work="${CSS.escape(a.el)}"]`);
  if (el) window.scrollBy(0, el.getBoundingClientRect().top - a.top);
}

// A refresh that started earlier never overwrites the result of a later one.
let refreshSeq = 0, refreshShown = 0;
// `fresh` (the Refresh button) also fetches again what is fetched only once;
// `early` (the first draw) returns once today's texts and the recent days are
// in; `all` (the roster's Stars view) reads every finished text not read yet.
// On the feed, only what changed is drawn again (paintFeed); `quiet` is kept
// for the other views, which are drawn again only when nobody is typing.
async function refresh({ quiet = false, render: draw = true, fresh = false, early = false, all = false, own = false } = {}) {
  if (!state.clubId) return;
  const generation = state.generation;
  const clubId = state.clubId, seq = ++refreshSeq;
  backend?.need?.(clubId, neededRows());
  const feed = await api(`/clubs/${clubId}/feed`, fresh ? { fresh: true } : all ? { all: true } : own ? { own: true } : early ? { early: true } : {});
  if (generation !== state.generation || clubId !== state.clubId || seq < refreshShown) return;
  // A first feed never replaces a complete one.
  if (feed.loading && state.feed && !state.feed.loading) return;
  refreshShown = seq;
  const wasLoading = loadingFeed(), wasPartial = new Set(allWorks().filter(w => w.partial).map(w => w.id));
  state.feed = feed;
  if (Number.isFinite(feed.now)) { state.clockOffset = feed.now - Date.now(); store.set(CLOCK_KEY, String(Math.round(state.clockOffset))); }
  // Writes still on their way stay visible over the server's older state.
  for (const w of allWorks()) for (const op of queuedOps(w.id)) op.apply(w);
  for (const w of allWorks()) applyReactions(w);
  // The older days have arrived: their unsent drafts come back too, and the
  // outbox's writes for them. Likewise a card whose own row has just come in
  // (Own rows on demand).
  if ((wasLoading && !feed.loading) || allWorks().some(w => wasPartial.has(w.id) && !w.partial)) restoreDrafts();
  if (wasLoading && !feed.loading && outboxFor) resumeOutbox();
  // My ranking (organiser only) ranks every rated text, and each card shows
  // its place: the organiser's page reads every own row once, in the background.
  if (feed.organizer && !feed.loading && ownMissing()) queueMicrotask(loadOwnRows);
  savePaint();
  if (!draw || state.view === 'organiser' || (state.view === 'ranking' && state.dragging)) return;
  if (state.view === 'feed') { paintFeed(); return; }
  if (!quiet || !typing()) render();
}
const typing = () => !!document.activeElement?.matches?.('textarea,input,select');

// ---------- Redraw only what changed (SPEC.md)
// The feed on the page is compared with the feed in hand: a card whose HTML
// differs from what it was drawn with is redrawn in place (morph), and
// nothing else is touched. The card being typed in waits for a later
// refresh. A changed outline (a new day, a filter, a card shown or hidden)
// draws the page again, unless someone is typing; the earlier days arriving
// after the first draw are added below instead (growFeed).
function paintFeed() {
  const feed = state.feed, list = root.querySelector('.feed');
  if (!feed?.campaign || !drawn || !list) { if (!typing()) { const a = anchor(document.activeElement?.closest('[data-work]')?.dataset.work); render(); settle(a); } return; }
  if (drawn.growing) return;
  const outline = feedOutline(feed);
  if (outline.key !== drawn.outline.key) {
    const old = drawn.outline;
    if (old.loading && outline.head === old.head && old.ids.every((id, i) => outline.ids[i] === id)) { growFeed(list, outline); return; }
    if (typing()) return;
    const a = anchor(document.activeElement?.closest('[data-work]')?.dataset.work);
    render(); settle(a);
    return;
  }
  const busy = typing() ? document.activeElement.closest('[data-work]')?.dataset.work : null;
  // The cards drawn from the copy on this phone are compared now (see growFeed).
  drawn.cached = false;
  const changed = [];
  for (const d of shownDays(feed)) for (const w of d.works) {
    if (w.id === busy) continue;
    const html = workCard(w);
    if (html !== drawn.cards.get(w.id)) changed.push([w.id, html]);
  }
  redrawCards(changed);
}
// Morph the given cards ([id, html]), keeping the card in use where it is on
// screen, then the strip, the filters and the count on one's name.
function redrawCards(list, { keep = null } = {}) {
  const el = id => root.querySelector(`[data-work="${CSS.escape(id)}"]`);
  // The card to hold still: the one in use, else the first one on screen.
  const hold = keep || document.activeElement?.closest?.('[data-work]')?.dataset.work
    || (list.length ? [...root.querySelectorAll('article.reading-card[data-work]')].find(c => c.getBoundingClientRect().bottom > 0)?.dataset.work : null);
  const a = anchor(hold);
  const boxes = [];
  for (const [id, html] of list) {
    const card = el(id);
    if (!card) continue;
    morph(card, fragment(html));
    drawn?.cards.set(id, html);
    boxes.push(...card.querySelectorAll('textarea[data-draft]'));
  }
  fitTextareas(boxes);
  if (list.length) settle(a);
  paintChrome(list.length > 0);
}
// The progress strip and the filter bar, only when they differ; the count on
// one's name; and, when anything was redrawn (`cards`: some card was), the
// watch on one's own thoughts with news.
function paintChrome(cards = true) {
  const feed = state.feed;
  if (!feed?.campaign) return;
  const strip = personalStrip(feed), filters = filterBar();
  const s = root.querySelector('.personal-strip'), f = root.querySelector('.feed-toolbar .filters');
  let changed = cards;
  if (s && (!drawn || drawn.strip !== strip)) { morph(s, fragment(strip)); if (drawn) drawn.strip = strip; changed = true; }
  if (f && (!drawn || drawn.filters !== filters)) { morph(f, fragment(filters)); if (drawn) drawn.filters = filters; changed = true; }
  paintMe();
  if (changed) watchNews();
}
// Today first: the earlier days, added below the cards already on the page a
// few days at a time (so the page never freezes for long), then the
// placeholder goes. Nothing above is touched.
async function growFeed(list, outline) {
  const feed = state.feed, mark = drawn;
  mark.growing = true;
  try {
    const have = new Set(mark.outline.ids.filter(k => k.startsWith('day:')));
    const days = shownDays(feed).filter(d => !have.has(`day:${d.number}`));
    const placeholder = () => list.querySelector('.feed-loading');
    for (let i = 0; i < days.length; i += 6) {
      if (drawn !== mark || !list.isConnected) return;
      const html = days.slice(i, i + 6).map(daySection).join('');
      const at = placeholder();
      if (at) at.insertAdjacentHTML('beforebegin', html); else list.insertAdjacentHTML('beforeend', html);
      const added = days.slice(i, i + 6).flatMap(d => d.works.map(w => list.querySelector(`[data-work="${CSS.escape(w.id)}"]`))).filter(Boolean);
      fitTextareas(added.flatMap(c => [...c.querySelectorAll('textarea[data-draft]')]));
      for (const c of added) cardObserver?.observe(c);
      await new Promise(r => setTimeout(r, 0));
    }
    if (drawn !== mark || !list.isConnected) return;
    placeholder()?.remove();
    mark.outline = outline;
  } finally { mark.growing = false; }
  // Nothing at all to show (Unread, everything read): the page says so.
  if (!outline.ids.length && !typing()) { render(); return; }
  paintChrome();
  // Whatever changed on the earlier cards meanwhile, and the cards drawn from
  // the copy on this phone, now that the live data is in. `cached` stays set
  // until paintFeed has compared the cards: the complete feed may arrive while
  // the early one is being added and need a second growFeed first.
  if (state.feed !== feed || mark.cached) paintFeed();
}

function focusAfter(id, selector) {
  const card = document.querySelector(`[data-work="${CSS.escape(id)}"]`);
  (card?.querySelector(selector) || card)?.focus({ preventScroll: true });
}

// ---------- redrawing one card in place
// Patch `from` to match `to`, keeping every element that is still there, so
// focus, the caret in the thought box and open <details> survive a redraw.
function morph(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) { from.replaceWith(to); return; }
  if (from.nodeType === Node.TEXT_NODE) { if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue; return; }
  if (from.nodeType !== Node.ELEMENT_NODE) { from.replaceWith(to); return; }
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  // The text being typed is never touched; state.drafts already holds it.
  if (from.tagName === 'TEXTAREA') { if (from !== document.activeElement && from.value !== to.value) from.value = to.value; return; }
  const a = [...from.childNodes], b = [...to.childNodes];
  b.forEach((node, i) => { if (i < a.length) morph(a[i], node); else from.append(node); });
  for (const node of a.slice(b.length)) node.remove();
}
const fragment = html => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };

// Redraw one card and the counts in the header, not the whole feed. When the
// filter now shows or hides the card, fall back to a full render.
function redrawCard(id, { focus } = {}) {
  if (state.view !== 'feed' || !state.feed?.campaign || !root.querySelector('.feed')) return;
  const work = currentWork(id), card = root.querySelector(`[data-work="${CSS.escape(id)}"]`);
  if (!work || !card !== !shown(work)) {
    const a = anchor(id); render(); settle(a);
    if (focus) focusAfter(id, focus);
    return;
  }
  if (card) {
    const top = card.getBoundingClientRect().top;
    const html = workCard(work);
    morph(card, fragment(html));
    drawn?.cards.set(id, html);
    fitTextareas(card.querySelectorAll('textarea[data-draft]'));
    const moved = card.getBoundingClientRect().top - top;
    if (moved) window.scrollBy(0, moved);
    if (focus) focusAfter(id, focus);
  }
  paintChrome();
}

// ---------- saving: a tap shows its result at once, the write follows
// One queue per text, so its writes reach the server one at a time, in tap
// order. A rating still waiting behind another write is replaced by a newer
// one: the last choice wins and nothing is reordered. Each write carries
// `apply`, which puts its expected result on a work; it is applied again after
// every refresh until the server has confirmed it. When a write fails, it and
// everything queued after it are dropped, the card goes back to the server's
// state, and the error is shown.
const queues = new Map();
const queuedOps = id => { const q = queues.get(id); return q ? [q.running, ...q.waiting].filter(Boolean) : []; };

// The outbox (SPEC.md, "Outbox for saves"): a write that cannot reach the
// server (no network, or the page drawn from the copy on this phone and not
// signed in yet) stays at the head of its queue and is tried again, at once
// when the network comes back; check-off, stars, Finish & reveal, Mark as
// unread and its Undo are also kept on this phone (saveOutbox), so a reload
// sends them too.
function enqueue(id, payload, apply, k = null) {
  let q = queues.get(id);
  if (!q) queues.set(id, q = { running: null, waiting: [] });
  const tail = q.waiting.at(-1);
  if (payload.action === 'rate' && tail?.payload.action === 'rate') { tail.payload = payload; tail.apply = apply; saveOutbox(); return tail.done; }
  const op = { payload, apply, clubId: state.clubId, generation: state.generation, k: k || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` };
  op.done = new Promise((resolve, reject) => { op.resolve = resolve; op.reject = reject; });
  q.waiting.push(op);
  saveOutbox();
  if (!q.running) drain(id, q);
  return op.done;
}
function markUnsent(id, on) {
  if (state.unsent.has(id) === on) return;
  if (on) state.unsent.add(id); else state.unsent.delete(id);
  redrawCard(id);
}

async function drain(id, q) {
  while (q.waiting.length) {
    const op = q.running = q.waiting.shift();
    const current = () => op.generation === state.generation && op.clubId === state.clubId;
    for (let attempt = 0; ; attempt++) {
      let failure = null;
      try {
        if (!connected()) throw Object.assign(new Error('Not connected.'), { code: 'unavailable' });
        // Still under way after a few seconds: waiting for the network (see saveDraft).
        const slow = setTimeout(() => { if (current()) markUnsent(id, true); }, SLOW_SAVE_MS);
        try { await api(`/clubs/${op.clubId}/works/${id}`, { method: 'POST', body: op.payload }); } finally { clearTimeout(slow); }
      } catch (error) { failure = error; }
      if (failure && current() && notConnected(failure, { signedIn: !!state.user, online: navigator.onLine !== false })) {
        markUnsent(id, true);
        await waitToRetry(attempt);
        if (current()) continue;
      }
      if (!failure) {
        // The last write in the queue brings the server's view back: the real
        // checkmark time, the club's responses after Finish & reveal.
        if (!q.waiting.length && current()) {
          state.unsent.delete(id);
          await refresh({ render: false }).catch(() => {});
          if (!q.waiting.length) { q.running = null; redrawCard(id); }
        }
        q.running = null;
        if (current()) saveOutbox();
        op.resolve();
      } else {
        const dropped = q.waiting.splice(0);
        if (current()) { state.unsent.delete(id); await refresh({ render: false }).catch(() => {}); q.running = null; redrawCard(id); saveOutbox(); }
        q.running = null;
        op.reject(failure);
        for (const d of dropped) d.reject(failure);
      }
      break;
    }
  }
  if (queues.get(id) === q) queues.delete(id);
}

// The server clock as the backend last measured it: only for the expected
// "on the day" / "catch-up" of a checkmark, which the server then confirms.
const serverNow = () => Date.now() + state.clockOffset;
const expectOnTime = (w, at = serverNow()) => w.closeAt != null ? at < w.closeAt : !!state.feed?.days.find(d => d.works.some(x => x.id === w.id))?.today;
function hideShared(w) { w.revealed = false; w.revealReason = 'submit-your-response'; delete w.collective; }
// After finishing, one's own entry in the club's view changes with one's own
// rating and thought; everybody else's stays as the server sent it.
function patchShared(w) {
  const c = w.collective, me = state.feed?.me?.uid;
  if (!c || !me) return;
  const readers = c.readers.map(r => r.uid === me ? { ...r, rating: w.mine.rating } : r);
  const comments = c.comments.map(x => x.uid === me ? { ...x, text: w.mine.comment, edited: x.edited || x.text !== w.mine.comment } : x);
  w.collective = { ...c, readers, comments, ratings: ratingSummary(readers) };
}

// What a reading action will do to a work, as the server's transaction does it.
function expectation(id, payload) {
  const w0 = currentWork(id);
  switch (payload.action) {
    case 'start':
      return w => { if (w.mine == null) w.mine = { status: 'reading', onTime: false, completedAt: null, comment: '', rating: null, submittedAt: null }; };
    case 'complete':
    case 'restore': {
      const back = payload.action === 'restore' ? state.undone.get(id) : null;
      const completedAt = back?.completedAt ?? payload.writtenAt ?? serverNow(), onTime = back ? back.onTime : w0 ? expectOnTime(w0, completedAt) : false;
      return w => {
        if (w.mine?.status === 'done') return;
        const kept = w.mine?.status === 'reading' ? w.mine : { comment: '', rating: null };
        w.mine = { ...kept, status: 'done', completedAt, onTime, submittedAt: null };
      };
    }
    case 'unread':
      return w => {
        if (w.mine?.status !== 'done') return;
        w.mine = { ...w.mine, status: 'reading', completedAt: null, onTime: false, submittedAt: null };
        hideShared(w);
      };
    case 'rate':
      return w => {
        if (w.mine?.status !== 'done') return;
        w.mine = { ...w.mine, rating: payload.rating };
        if (payload.rating == null) { w.mine.submittedAt = null; hideShared(w); } else patchShared(w);
      };
    case 'submit': {
      const comment = String(payload.comment ?? '').trim(), at = serverNow();
      return w => {
        if (w.mine?.status !== 'done') return;
        w.mine = { ...w.mine, comment, submittedAt: w.mine.submittedAt ?? at };
        patchShared(w);
      };
    }
    default: return () => {};
  }
}

const hasDraft = id => { const m = currentWork(id)?.mine; return m?.status !== 'done' && (m?.rating != null || !!(m?.comment ?? '').trim()); };
const draftNote = id => hasDraft(id) ? ' Your rating and thought are kept as a private draft.' : '';

// The card changes at once; the returned promise settles when the server has
// the write (and rejects after the card has gone back, so callers show the error).
// `undo: false` for actions that are themselves an Undo (no Undo of the Undo);
// `quiet` for a step of "Save changes", which has its own message;
// `resumed` for a write an earlier page left in the outbox (`k` its key there).
function act(id, payload, { focus, undo = true, message, quiet = false, resumed = false, k = null } = {}) {
  // A check off records when it was made here, by the server clock as last
  // known; it counts at that time even if it is sent later (Firestore only).
  if (payload.action === 'complete' && backend && !('writtenAt' in payload)) payload = { ...payload, writtenAt: Math.round(serverNow()) };
  const before = currentWork(id), generation = state.generation;
  const wasRevealed = before?.revealed, oldRating = before?.mine?.rating ?? null, wasDone = before?.mine?.status === 'done';
  if (['complete', 'restore'].includes(payload.action) && state.filter === 'unread') state.sticky.add(id);
  if (payload.action === 'unread' && wasDone) state.undone.set(id, { ...before.mine });
  const apply = expectation(id, payload);
  if (payload.action === 'submit') state.pending.add(id);
  const saved = enqueue(id, payload, apply, k);
  if (before) apply(before);
  redrawCard(id, { focus });
  savePaint();

  const undoWith = (label, next, text) => undo ? { action: { label, run: () => act(id, next, { undo: false, message: text }).catch(e => notify(e.message, true)) } } : {};
  if (quiet || resumed) { /* the caller speaks, or it was said on the earlier page */ }
  else if (message) notify(typeof message === 'function' ? message() : message);
  else if (payload.action === 'complete' && !wasDone) {
    notify(`Checked off ${currentWork(id)?.mine?.onTime ? 'on the day' : 'as catch-up'}.`, undoWith('Undo', { action: 'unread' }, () => `Undone. Not checked off.${draftNote(id)}`));
  } else if (payload.action === 'rate') {
    const text = payload.rating === null ? 'Rating removed.' : `Rating saved: ${plural(payload.rating, 'star')}.`;
    notify(text, undoWith('Undo', { action: 'rate', rating: oldRating }, oldRating === null ? 'Undone. Not rated.' : `Undone. Back to ${plural(oldRating, 'star')}.`));
  } else if (payload.action === 'unread' && wasDone) {
    // After finishing, the dialog was the question; before finishing, Undo is enough.
    notify(`Marked as unread.${draftNote(id)}`, wasRevealed ? {} : { action: { label: 'Undo', run: () => restoreCheck(id) } });
  }

  return saved.then(() => {
    if (generation !== state.generation || payload.action !== 'submit') return;
    state.pending.delete(id); state.conflicts.delete(id);
    // A thought typed while this one was being sent stays as the newer draft.
    if (state.drafts.get(id) === payload.comment) { state.drafts.delete(id); store.del(localKey('draft', id)); store.del(localKey('draftmeta', id)); }
    redrawCard(id);
    if (!quiet) notify(wasRevealed ? 'Changes saved and shared.' : 'Response shared. Other finished readers’ responses are now visible.');
  }, error => {
    if (payload.action === 'submit' && generation === state.generation) { state.pending.delete(id); redrawCard(id); }
    throw error;
  });
}

// Undo of "Mark as unread" puts back the original checkmark, time and all, so a
// text checked off on the day stays on the day. The legacy Node demo has no
// "restore"; there Undo checks the text off again with a fresh time.
async function restoreCheck(id) {
  const back = () => `Undone. Checked off ${currentWork(id)?.mine?.onTime ? 'on the day' : 'as catch-up'} again.`;
  try { await act(id, { action: 'restore' }, { undo: false, message: back }); }
  catch (e) {
    if (!/Unknown reading action/.test(e.message)) { notify(e.message, true); return; }
    await act(id, { action: 'complete' }, { undo: false, message: back }).catch(err => notify(err.message, true));
  }
}

// After finishing, a new star choice waits for "Save changes" together with
// the thought. It is kept on this device until then.
function chooseRatingDraft(id, value) {
  const saved = currentWork(id)?.mine?.rating ?? null;
  if (value === saved) { state.ratingDrafts.delete(id); store.del(localKey('rating', id)); }
  else { state.ratingDrafts.set(id, value); store.set(localKey('rating', id), JSON.stringify(value)); }
  redrawCard(id, { focus: `[data-rate][data-rating="${value}"]` });
  notify(value === saved ? `Back to ${plural(saved, 'star')}, as shared.` : `${plural(value, 'star')} chosen. Choose Save changes to share it.`);
}

// "Save changes" after finishing: the rating, then the thought, queued
// together. Both show as saved at once; the unsaved choices stay on this
// device until the server has them, so a failed save loses nothing.
async function saveChanges(id) {
  const work = currentWork(id);
  const rating = ratingChanged(id) ? state.ratingDrafts.get(id) : undefined;
  const steps = [];
  if (rating !== undefined) steps.push(act(id, { action: 'rate', rating }, { quiet: true }));
  steps.push(act(id, { action: 'submit', comment: state.drafts.get(id) ?? work.mine.comment }));
  await Promise.all(steps);
  if (rating !== undefined && state.ratingDrafts.get(id) === rating) { state.ratingDrafts.delete(id); store.del(localKey('rating', id)); redrawCard(id); }
}

// ---------- reactions to the club's thoughts (see client/reactions.mjs)
// A tap shows at once; the write follows, one at a time per thought and emoji,
// and the choice stays on top of every refresh until the server has it.
const reacting = new Map();
let reactSeq = 0;
function applyReactions(w) {
  if (!w.collective?.reactable) return;
  for (const [key, p] of reacting) {
    const [id, author, emoji] = key.split('|');
    const c = id === w.id && w.collective.comments.find(x => x.uid === author);
    if (c) c.reactions = setReaction(c.reactions || [], emoji, p.on);
  }
}
function toggleReaction(id, author, emoji) {
  const work = currentWork(id), c = work?.collective?.reactable && work.collective.comments.find(x => x.uid === author);
  if (!c) return;
  const on = !c.reactions?.find(r => r.key === emoji)?.mine;
  const key = `${id}|${author}|${emoji}`, token = ++reactSeq, clubId = state.clubId, generation = state.generation;
  const chain = (reacting.get(key)?.chain || Promise.resolve()).catch(() => {})
    .then(() => api(`/clubs/${clubId}/works/${id}/reactions`, { method: 'POST', body: { author, emoji, on } }));
  reacting.set(key, { on, token, chain });
  c.reactions = setReaction(c.reactions || [], emoji, on);
  state.reactOpen = null;
  const who = `[data-author="${CSS.escape(author)}"]`;
  redrawCard(id, { focus: `.reaction${who}[data-emoji="${emoji}"], .reaction-add${who}` });
  const settleWith = async error => {
    if (generation !== state.generation || reacting.get(key)?.token !== token) return;
    reacting.delete(key);
    await refresh({ render: false }).catch(() => {});
    redrawCard(id);
    if (error) notify(error.message, true);
  };
  chain.then(() => settleWith(null), settleWith);
}
// On a phone there is no hover: a long press on a reaction says who reacted.
let pressTimer = 0, pressEl = null, pressShown = null;
document.addEventListener('pointerdown', event => {
  const b = event.target.closest?.('button.reaction');
  clearTimeout(pressTimer); pressShown = null; pressEl = b;
  if (b) pressTimer = setTimeout(() => { pressShown = b; notify(b.title); }, 500);
});
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => clearTimeout(pressTimer));
document.addEventListener('pointerleave', event => { if (event.target === pressEl) clearTimeout(pressTimer); }, true);
document.addEventListener('contextmenu', event => { if (event.target.closest?.('button.reaction')) event.preventDefault(); });
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !state.reactOpen) return;
  const [id, author] = state.reactOpen.split('|');
  state.reactOpen = null;
  redrawCard(id, { focus: `.reaction-add[data-author="${CSS.escape(author)}"]` });
});

// ---------- the podcast: each day read aloud (see client/podcast.mjs)
// One <audio> for the whole app, outside #app, so a re-render never stops it.
// The feed and audio addresses are private: they come from the programme
// document (members only), never from this public bundle.
const probes = new Map();
// `cued`: loaded for the open text but never played (see readerPlayer).
const player = { el: null, audio: null, episode: null, work: undefined, paused: true, speed: 1, cued: false };
const podcastEpisode = day => episodeFor(state.feed?.podcast, day);
// A day's episode shows only once it is known to exist: synced, or confirmed
// by the browser loading the file's metadata. A missing file shows nothing.
function availableEpisode(day) {
  const ep = podcastEpisode(day);
  if (!ep) return null;
  if (ep.confirmed) return ep;
  const p = probes.get(ep.url);
  if (!p) probe(ep.url);
  return p?.ok ? { ...ep, duration: p.duration } : null;
}
function probe(url) {
  probes.set(url, { ok: false });
  const a = new Audio();
  a.preload = 'metadata';
  const done = ok => {
    probes.set(url, { ok, duration: ok && Number.isFinite(a.duration) ? a.duration : null });
    a.removeAttribute('src'); a.load();
    if (ok) paintListen();
  };
  a.addEventListener('loadedmetadata', () => done(true), { once: true });
  a.addEventListener('error', () => done(false), { once: true });
  a.src = url;
}
const loaded = ep => !!ep && player.episode?.url === ep.url;
const playingWork = () => player.episode && !player.paused ? player.work : null;
const minutesLabel = s => s ? `${Math.max(1, Math.round(s / 60))} min` : '';

function listenBar(day) {
  const ep = availableEpisode(day);
  if (!ep) return `<div class="listen" data-listen-day="${day}" hidden></div>`;
  const here = loaded(ep), playing = here && !player.paused;
  const label = playing ? 'Pause' : here && player.audio.currentTime > 0 ? 'Resume' : 'Listen';
  const works = state.feed?.days.find(d => d.number === day)?.works || [];
  const chapters = ep.chapters.map(c => ({ ...c, w: works.find(w => w.id === c.work) })).filter(c => c.w);
  return `<div class="listen" data-listen-day="${day}"><button class="listen-button" data-play-day="${day}"><span aria-hidden="true">${playing ? '❚❚' : '▶'}</span>${label}</button>
    <span class="listen-length">Read aloud${ep.duration ? `, ${minutesLabel(ep.duration)}` : ''}</span>
    ${chapters.length ? `<span class="chapters" role="group" aria-label="Jump to a text">${chapters.map(c => {
      const now = here && player.work === c.work;
      return `<button class="chapter${now ? ' current' : ''}" data-play-day="${day}" data-play-work="${esc(c.work)}" aria-pressed="${now && playing}" aria-label="Play from ${esc(c.w.title)}, at ${clock(c.at)}">${category[c.w.category]} <span>${clock(c.at)}</span></button>`;
    }).join('')}</span>` : ''}</div>`;
}

// Inside the reader: listen to this text, from where its reading starts.
function readerListen(work) {
  const ep = availableEpisode(work.day), c = ep?.chapters.find(x => x.work === work.id);
  if (!c) return '<span data-reader-listen hidden></span>';
  const playing = loaded(ep) && !player.paused && player.work === work.id;
  return `<button class="nav-button listen-inline" data-reader-listen data-play-day="${work.day}" data-play-work="${esc(work.id)}"><span aria-hidden="true">${playing ? '❚❚' : '▶'}</span> ${playing ? 'Pause' : 'Listen'}</button>`;
}

function ensurePlayer() {
  if (player.el) return;
  const el = document.createElement('section');
  el.className = 'player'; el.hidden = true; el.setAttribute('aria-label', 'Reading aloud');
  const speed = speedOf(store.get(SPEED_KEY));
  el.innerHTML = `<div class="player-row"><p class="player-now" aria-live="polite"></p><select class="player-speed" data-player-speed aria-label="Playback speed">${SPEEDS.map(s => `<option value="${s}"${s === speed ? ' selected' : ''}>${speedLabel(s)}</option>`).join('')}</select><button type="button" class="text-button player-close" data-player-close aria-label="Close player">Close</button></div><audio controls preload="none"></audio>`;
  document.body.append(el);
  const audio = el.querySelector('audio');
  Object.assign(player, { el, audio, speed });
  applySpeed();
  // A new src resets the rate in some browsers, so set it again whenever a file loads or plays.
  for (const type of ['loadedmetadata', 'play']) audio.addEventListener(type, applySpeed);
  el.querySelector('[data-player-speed]').addEventListener('change', event => {
    player.speed = speedOf(event.target.value);
    store.set(SPEED_KEY, String(player.speed));
    applySpeed();
  });
  const sync = () => {
    const work = chapterAt(player.episode, audio.currentTime);
    if (work === player.work && audio.paused === player.paused) return;
    player.work = work; player.paused = audio.paused;
    paintListen();
  };
  audio.addEventListener('play', () => { if (player.cued) { player.cued = false; mediaInfo(player.episode.day); paintListen(); } });
  for (const type of ['play', 'pause', 'ended', 'seeked', 'timeupdate']) audio.addEventListener(type, sync);
  audio.addEventListener('error', () => { if (player.cued) stopPlayer(); else if (player.episode) notify('The reading could not be played. Try again later.', true); });
}

// The chosen speed, kept per device (localStorage), at the same pitch.
function applySpeed() {
  const { audio, speed } = player;
  if (!audio) return;
  audio.defaultPlaybackRate = speed;
  if (audio.playbackRate !== speed) audio.playbackRate = speed;
  audio.preservesPitch = true;
  if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
}

function listen(day, workId) {
  const ep = availableEpisode(day);
  if (!ep) return;
  ensurePlayer();
  const { audio } = player, at = workId ? ep.chapters.find(c => c.work === workId)?.at : null;
  if (loaded(ep) && (workId ? player.work === workId : true) && (!workId || !audio.paused || audio.currentTime > 0)) {
    // The same button again: pause, or carry on from where it stopped.
    if (audio.paused) audio.play().catch(() => {}); else audio.pause();
    return;
  }
  loadEpisode(ep, at);
  audio.play().catch(error => { if (error.name !== 'AbortError') notify('The reading could not be played. Try again later.', true); });
  mediaInfo(day);
  paintListen();
}

// Load a day's file if it is not the one loaded, go to `at`, show the bar.
function loadEpisode(ep, at) {
  const { audio } = player;
  if (!loaded(ep)) { player.episode = ep; player.work = undefined; audio.src = ep.url; }
  const seek = () => { if (!loaded(ep)) return; if (at != null) audio.currentTime = at; applySpeed(); };
  if (audio.readyState >= 1) seek(); else audio.addEventListener('loadedmetadata', seek, { once: true });
  applySpeed();
  player.el.hidden = false;
  document.documentElement.classList.add('has-player');
  seatPlayer(reader.open ? reader : document.body);
}
function mediaInfo(day) {
  if (!('mediaSession' in navigator) || !globalThis.MediaMetadata) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: `Day ${idNumber(day)}`, artist: 'Daily Dose', album: state.feed?.club?.name || 'Daily Dose' });
}

// The one bar sits at the bottom of the page, or inside the reader while a
// text is open: everything outside a modal dialog is covered and cannot be
// reached. Moving an element within the page in one step does not stop its audio.
function seatPlayer(host) {
  if (!player.el) return;
  if (player.el.parentElement !== host) host.append(player.el);
  reader.classList.toggle('has-player', host === reader && !player.el.hidden);
}
// A text was opened. What is playing carries on. With nothing loaded, the bar
// waits at the start of this text, silent. A text that is not read aloud gets
// the bar only while something is playing.
function readerPlayer(work) {
  const ep = availableEpisode(work.day), c = ep?.chapters.find(x => x.work === work.id);
  if (c && (!player.episode || player.audio.ended)) {
    ensurePlayer();
    player.cued = true;
    player.audio.preload = 'metadata';
    loadEpisode(ep, c.at);
    player.work = work.id;
    paintListen();
  } else if (player.episode && (c || !player.audio.paused)) seatPlayer(reader);
}

function stopPlayer() {
  if (!player.audio) return;
  player.audio.pause(); player.audio.removeAttribute('src'); player.audio.load();
  Object.assign(player, { episode: null, work: undefined, paused: true, cued: false });
  player.el.hidden = true;
  reader.classList.remove('has-player');
  document.documentElement.classList.remove('has-player');
  paintListen();
}

// Redraw only the listening controls and the highlighted card.
function paintListen() {
  for (const el of document.querySelectorAll('[data-listen-day]')) morph(el, fragment(listenBar(Number(el.dataset.listenDay))));
  const inReader = reader.querySelector('[data-reader-listen]'), work = readerId && currentWork(readerId);
  if (inReader && work) morph(inReader, fragment(readerListen(work)));
  for (const card of document.querySelectorAll('.reading-card')) card.classList.toggle('is-playing', card.dataset.work === playingWork());
  if (player.el && player.episode) {
    const w = player.work && currentWork(player.work);
    player.el.querySelector('.player-now').innerHTML = `<strong>Day ${idNumber(player.episode.day)}</strong>${w ? ` · ${category[w.category]}: ${esc(w.title)}` : ''}`;
    if (w && 'mediaSession' in navigator && navigator.mediaSession.metadata) navigator.mediaSession.metadata.title = `${w.title} (Day ${idNumber(player.episode.day)})`;
  }
}

// The subscribe link copies the private feed address for a podcast app. It is
// a real link too: long-press or right-click shows and copies the address.
function podcastLine(feed) {
  if (!feed.podcast?.feed || !/^https?:\/\//.test(feed.podcast.feed)) return '';
  return `<p class="podcast-line">Every day is also read aloud as a private podcast. <a class="subscribe" href="${esc(feed.podcast.feed)}" data-subscribe rel="noreferrer">Subscribe</a><span class="subscribe-hint">copies the link for your podcast app</span></p>`;
}
async function copyText(text) {
  try { if (window.isSecureContext && navigator.clipboard) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall through */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}
document.addEventListener('click', async event => {
  const link = event.target.closest?.('a[data-subscribe]');
  if (!link) return;
  event.preventDefault();
  const url = link.href;
  if (await copyText(url)) {
    link.textContent = 'Copied';
    clearTimeout(link.timer);
    link.timer = setTimeout(() => { link.textContent = 'Subscribe'; }, 2000);
    notify('Podcast link copied. In your podcast app, choose to add a show by URL and paste it.');
  } else window.prompt('Copy this podcast link into your podcast app:', url);
});

// ---------- the reader
// data-b: the block's place in the text, for highlights (client/highlights.mjs).
function blockHtml(block, i) {
  if (block.type === 'table') return tableHtml(block.rows, block.spans).replace('<div class="table-scroll"', `<div class="table-scroll" data-b="${i}"`);
  if (block.type === 'space') return `<div class="reading-space" data-b="${i}"></div>`;
  if (block.lines) return `<div class="stanza" data-b="${i}">${block.lines.map(l => `<div class="verse-line" style="--indent:${l.indentEm}em;--spaces:${l.indentSpaces}ch">${l.html}</div>`).join('')}</div>`;
  const tag = block.type === 'heading' ? 'h3' : 'p';
  return `<${tag} class="text-${esc(block.type)}" data-b="${i}">${block.html}</${tag}>`;
}

let readerId = null, ignorePop = false;
// Where the reader is, as a share of the text (robust to a rotated phone or a
// changed text size) and in pixels. A closed dialog has no layout and reports
// scrollTop 0, so progress is only ever measured while the reader is open:
// every close path saves first (closeReader, Escape, Back), never after.
function readerFraction() {
  const max = reader.scrollHeight - reader.clientHeight;
  return max > 0 ? Math.min(1, Math.max(0, reader.scrollTop / max)) : 1;
}
function saveProgress(extra = {}) {
  if (!readerId || !reader.open) return;
  const k = localKey('progress', readerId), old = store.json(k) || {};
  // Finished means the end of the text (the end-of-text action) came into view.
  const end = reader.querySelector('.reader-end')?.getBoundingClientRect();
  // The player, when it is in the reader, covers the bottom edge.
  const bottom = reader.classList.contains('has-player') ? player.el.getBoundingClientRect().top : reader.getBoundingClientRect().bottom;
  const atEnd = !!end && end.height > 0 && end.top < bottom;
  const frac = readerFraction();
  store.set(k, JSON.stringify({ ...old, opened: true, top: reader.scrollTop, frac, finished: old.finished || atEnd, at: Date.now(), ...extra }));
  const bar = reader.querySelector('.reader-progress');
  if (bar) { bar.style.setProperty('--done', `${Math.round(frac * 100)}%`); bar.setAttribute('aria-valuenow', Math.round(frac * 100)); }
}
function closeReader() { saveProgress(); if (reader.open) reader.close(); }

async function openReading(id, { push = true, mark = null } = {}) {
  const generation = state.generation;
  const clubId = state.clubId;
  // Opening records only private progress, never a completed read or submission.
  if (currentWork(id)?.mine == null) act(id, { action: 'start' }).catch(e => notify(e.message, true));
  const work = await api(`/clubs/${clubId}/works/${id}`);
  if (generation !== state.generation || clubId !== state.clubId) return;
  const done = currentWork(id)?.mine?.status === 'done';
  const minutes = plural(work.minutes, 'MINUTE', 'MINUTES');
  seatPlayer(document.body);
  reader.innerHTML = `<div class="reader-toolbar"><span>${category[work.category]} · Day ${idNumber(work.day)}</span><div class="reader-tools">${readerListen(work)}<button class="nav-button" data-close>Close ×</button></div>
      <div class="reader-progress" role="progressbar" aria-label="How far you have read" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"></div></div>
    <div class="reader-inner"><p class="eyebrow">${category[work.category]} · ${minutes}</p><h2 id="reader-title">${esc(work.title)}</h2><p class="reader-byline">${esc(work.author)}<span>${esc(work.country)} · ${esc(work.year)}</span></p>
    ${work.editorialHold ? `<p class="editorial-warning">Review note: ${linkify(work.editorialHold)}</p>` : ''}
    <div class="reading-text ${work.category === 'poem' ? 'poetry' : 'prose'}">${work.blocks.map(blockHtml).join('')}</div>
    <div class="reader-end"><span>The end. Let it sit for a moment.</span><button class="primary" data-reader-complete="${id}">${done ? 'Back to its card' : '✓ I’ve read this, check it off'}</button></div>
    ${work.sourceNote ? `<details class="source-note"><summary>About this edition</summary><p>${linkify(work.sourceNote)}</p></details>` : ''}</div>`;
  readerId = id;
  readerDay = work.day;
  readerIndex(work.blocks);
  paintMarks();
  const progress = store.json(localKey('progress', id));
  if (!reader.open) {
    document.documentElement.classList.add('reader-open');
    reader.showModal();
    queueAttend();
    if (push) history.pushState({ reader: id }, '', location.href);
    else history.replaceState({ ...(history.state || {}), reader: id }, '', location.href);
  }
  readerPlayer(work);
  // Continue where the reader left off; a text read to its end starts again from the top.
  const resume = progress && !progress.finished;
  const place = () => {
    if (mark && showMark(mark)) return;
    const max = reader.scrollHeight - reader.clientHeight;
    reader.scrollTop = !resume ? 0 : progress.frac != null && max > 0 ? Math.round(progress.frac * max) : progress.top || 0;
  };
  place();
  requestAnimationFrame(() => { if (readerId === id) { place(); saveProgress(); } });
  reader.querySelector('[data-close]').focus({ preventScroll: true });
}

function readerClosed() {
  const id = readerId;
  readerId = null; readerText = null; readerSegs = []; lastPlace = null;
  document.documentElement.classList.remove('reader-open');
  if (player.cued) stopPlayer();
  seatPlayer(document.body);
  if (history.state?.reader) { ignorePop = true; history.back(); }
  if (toast.parentElement !== document.body) document.body.append(toast);
  if (state.view === 'feed' && id) {
    // Only the cards that changed (the one just read, at least) are drawn again.
    paintFeed();
    const card = document.querySelector(`[data-work="${CSS.escape(id)}"]`);
    // A result opened from the search: back to where the page was before searching.
    if (state.searchReturn != null) { const y = state.searchReturn; state.searchReturn = null; scrollTo(0, y); requestAnimationFrame(() => scrollTo(0, y)); }
    else card?.scrollIntoView({ block: 'center' });
    card?.focus({ preventScroll: true });
  } else if (state.view === 'quotes') paintQuotes();
}
reader.addEventListener('close', readerClosed);
// Escape closes the dialog natively: save while it still has its layout.
reader.addEventListener('cancel', () => saveProgress());
let scrollFrame = 0;
reader.addEventListener('scroll', () => { cancelAnimationFrame(scrollFrame); scrollFrame = requestAnimationFrame(() => saveProgress()); }, { passive: true });
reader.addEventListener('click', e => { if (e.target === reader) closeReader(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) saveProgress(); });
addEventListener('pagehide', () => saveProgress());
setInterval(() => { if (reader.open) saveProgress(); }, 5000);

window.addEventListener('popstate', event => {
  if (ignorePop) { ignorePop = false; return; }
  // Back while a question is open answers it with "Cancel" and changes nothing else.
  const question = document.querySelector('dialog.confirm[open]');
  if (question) { question.close(); return; }
  if (reader.open) { closeReader(); return; }
  if (state.search) { closeSearch({ pop: true }); return; }
  if (event.state?.reader && currentWork(event.state.reader)) { openReading(event.state.reader, { push: false }).catch(e => notify(e.message, true)); return; }
  if (state.feed) applyRoute();
});

// ---------- highlights (SPEC.md "Highlights"; the shape and the places are
// client/highlights.mjs, shared with the new app). Private to the reader.
// Every change goes to the copy on this device first, then to the server in
// order; without a network it waits and is sent when the page is online.
const hlKey = () => `daily-dose-highlights:${who()?.uid}:${state.clubId}`;
let hlCopy = emptyCopy(), hlFor = null, hlFlushing = false, hlTry = 0, hlTimer = 0, hlOff = false;
function highlightCopy() {
  const k = hlKey();
  if (hlFor !== k) { hlCopy = usableHighlightCopy(store.json(k)); hlFor = k; }
  return hlCopy;
}
function keepHighlights(next) { hlCopy = next; hlFor = hlKey(); store.set(hlFor, JSON.stringify(next)); }
const highlightList = () => Object.values(highlightCopy().items).filter(validHighlight);
const highlightsOf = id => highlightList().filter(h => h.work === id);
const unsentHighlights = () => pendingIds(highlightCopy());
async function loadHighlights() {
  if (!state.user || !state.clubId) return;
  const k = hlKey();
  highlightCopy();
  if (backend?.highlights) {
    try {
      const list = await backend.highlights.list(state.clubId);
      if (k !== hlKey()) return;
      hlOff = false;
      keepHighlights(mergeServer(highlightCopy(), list));
    } catch (e) {
      // Rules older than this page refuse them: kept on this device only.
      if (e?.code === 'permission-denied') hlOff = true;
    }
  }
  highlightsChanged();
  flushHighlights();
}
function retryHighlights() { clearTimeout(hlTimer); hlTimer = setTimeout(flushHighlights, retryDelay(hlTry++)); }
async function flushHighlights() {
  if (hlFlushing || hlOff || !backend?.highlights || !state.user || !state.clubId) return;
  hlFlushing = true;
  const k = hlKey(), c = state.clubId;
  try {
    while (k === hlKey()) {
      const q = highlightCopy().queue[0];
      if (!q) break;
      const h = highlightCopy().items[q.id];
      let sentNote = null;
      try {
        if (q.op === 'create' && h) { sentNote = h.note; await backend.highlights.create(c, h); }
        else if (q.op === 'note' && h) await backend.highlights.note(c, q.id, h.note);
        else if (q.op === 'delete') await backend.highlights.remove(c, q.id);
      } catch (e) {
        if (notConnected(e, { signedIn: !!state.user, online: navigator.onLine !== false })) { retryHighlights(); break; }
        if (e?.code === 'permission-denied' && q.op === 'create') hlOff = true;
        else if (e?.code !== 'not-found') notify(`A highlight could not be saved: ${e.message}`, true);
        if (hlOff) break;
      }
      hlTry = 0;
      const now = highlightCopy(), i = now.queue.findIndex(x => x.op === q.op && x.id === q.id);
      let queue = i >= 0 ? now.queue.filter((_, j) => j !== i) : now.queue;
      // A note typed while its highlight was on its way goes after it.
      if (sentNote != null && now.items[q.id] && now.items[q.id].note !== sentNote && !queue.some(x => x.id === q.id)) queue = [...queue, { op: 'note', id: q.id }];
      keepHighlights({ ...now, queue });
    }
  } finally { hlFlushing = false; }
  if (k === hlKey()) highlightsChanged();
}
addEventListener('online', () => { hlTry = 0; flushHighlights(); });
// After any change: the marks in the reader, the Quotes page, the count in the strip.
function highlightsChanged() {
  if (reader.open && readerId) paintMarks();
  if (state.view === 'quotes' && !document.querySelector('dialog.confirm[open]')) paintQuotes();
  else if (state.view === 'feed' && drawn) paintChrome(false);
}

// The reader's text as the shared plain text, and its DOM text nodes in that
// order with their offsets (`segs`). A text whose page does not read the same
// as its plain text is never highlighted (it would put marks in the wrong place).
let readerText = null, readerSegs = [], readerDay = null, readerOk = false;
function textIndex(host) {
  const segs = [];
  for (const el of host.querySelectorAll(':scope > [data-b]')) {
    if (el.matches('.table-scroll, .reading-space')) continue;
    let at = readerText.starts[Number(el.dataset.b)];
    const lines = el.classList.contains('stanza') ? [...el.querySelectorAll(':scope > .verse-line')] : [el];
    lines.forEach((line, i) => {
      if (i) at += 1;
      const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (n.nodeType === Node.TEXT_NODE) { segs.push({ node: n, at }); at += n.data.length; }
        else if (n.tagName === 'BR') at += 1;
      }
    });
  }
  return segs;
}
function readerIndex(blocks) {
  readerText = workText(blocks);
  const host = reader.querySelector('.reading-text');
  readerSegs = host ? textIndex(host) : [];
  readerOk = !!host && readerSegs.every(s => readerText.text.slice(s.at, s.at + s.node.data.length) === s.node.data);
  if (!readerOk) console.warn('Daily Dose: this text cannot be highlighted (its page and its plain text differ).');
}
function paintMarks() {
  const host = reader.querySelector('.reading-text');
  if (!host || !readerText || !readerOk) return;
  for (const m of host.querySelectorAll('mark.hl')) m.replaceWith(...m.childNodes);
  host.normalize();
  readerSegs = textIndex(host);
  const items = placed(readerText.text, highlightsOf(readerId)), unsent = unsentHighlights();
  for (const seg of readerSegs) {
    const len = seg.node.data.length, cover = [], cuts = new Set([0, len]);
    for (const { h, at } of items) {
      const a = Math.max(at.start, seg.at) - seg.at, b = Math.min(at.end, seg.at + len) - seg.at;
      if (a < b) { cover.push([a, b, h]); cuts.add(a); cuts.add(b); }
    }
    if (!cover.length) continue;
    const points = [...cuts].sort((x, y) => x - y), pieces = [];
    let node = seg.node;
    for (let i = points.length - 2; i >= 0; i--) {
      const piece = points[i] > 0 ? node.splitText(points[i]) : node;
      pieces.push([points[i], points[i + 1], piece]);
    }
    for (const [a, b, piece] of pieces) {
      const on = cover.filter(([x, y]) => x <= a && y >= b).map(c => c[2]);
      if (!on.length) continue;
      const m = document.createElement('mark');
      m.className = `hl${on.some(h => unsent.has(h.id)) ? ' unsent' : ''}${on.length > 1 ? ' twice' : ''}`;
      m.dataset.h = on.sort((x, y) => x.at - y.at).map(h => h.id).join(' ');
      piece.replaceWith(m); m.append(piece);
    }
  }
  readerSegs = textIndex(host);
}
// A point of the selection as an offset in the plain text, or null.
// A point outside the text (a handle dragged up into the sticky toolbar, the
// title, the end of the reader) is moved to the nearer end of the text, but
// only when that end is on screen: otherwise the selection would quietly take
// everything above or below the screen. Sami, 30.12.2026: of two quotes from E96
// one was stored as the first 19,974 characters of the essay.
function pointOffset(container, offset, host) {
  if (!host.contains(container)) {
    const all = document.createRange();
    all.selectNodeContents(host);
    const before = all.comparePoint(container, offset) < 0;
    return endOnScreen(before) ? (before ? 0 : readerText.text.length) : null;
  }
  const seg = readerSegs.find(s => s.node === container);
  if (seg) return seg.at + Math.min(offset, seg.node.data.length);
  const probe = document.createRange();
  probe.setStart(container, offset);
  const next = readerSegs.find(s => probe.comparePoint(s.node, 0) >= 0);
  return next ? next.at : readerText.text.length;
}
function selectedPlace() {
  const sel = getSelection(), host = reader.querySelector('.reading-text');
  if (!reader.open || !readerOk || !host || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!r.intersectsNode(host)) return null;
  const start = pointOffset(r.startContainer, r.startOffset, host), end = pointOffset(r.endContainer, r.endOffset, host);
  const place = start != null && end != null && trimRange(readerText.text, start, end);
  return place && { ...place, rect: r.getBoundingClientRect() };
}
// Is the first (or last) character of the text visible below the toolbar?
function endOnScreen(first) {
  const seg = first ? readerSegs.find(s => s.node.data.length) : readerSegs.findLast(s => s.node.data.length);
  if (!seg) return false;
  const r = document.createRange(), n = seg.node.data.length;
  r.setStart(seg.node, first ? 0 : n - 1); r.setEnd(seg.node, first ? 1 : n);
  const box = r.getBoundingClientRect(), view = reader.getBoundingClientRect();
  const top = Math.max(view.top, reader.querySelector('.reader-toolbar')?.getBoundingClientRect().bottom ?? view.top);
  return box.bottom > top && box.top < Math.min(view.bottom, innerHeight);
}
// The Highlight button under the selection (the phone's own menu is above it).
let lastPlace = null, lastPlaceAt = 0, selFrame = 0;
function hlButton() {
  let b = reader.querySelector('.hl-make');
  if (!b) {
    b = document.createElement('button');
    b.type = 'button'; b.className = 'hl-make'; b.dataset.hlMake = ''; b.hidden = true;
    b.innerHTML = '<span aria-hidden="true">▍</span>Highlight';
    // Pressing it must not drop the selection first.
    b.addEventListener('pointerdown', e => e.preventDefault());
    b.addEventListener('mousedown', e => e.preventDefault());
    reader.append(b);
  }
  return b;
}
function placeFloating(el, rect, below = true) {
  el.hidden = false;
  const w = el.offsetWidth, h = el.offsetHeight, gap = 10;
  let top = below ? rect.bottom + gap : rect.top - h - gap;
  if (top + h > innerHeight - 8) top = rect.top - h - gap;
  if (top < 8) top = Math.min(innerHeight - h - 8, rect.bottom + gap);
  const left = Math.max(8, Math.min(innerWidth - w - 8, rect.left + rect.width / 2 - w / 2));
  el.style.top = `${Math.round(top)}px`; el.style.left = `${Math.round(left)}px`;
}
// On a touch screen the phone's own selection toolbar sits next to the
// selection and partly hid the button (Sami, 30.12.2026), so there it stands
// at the bottom of the screen, above the player when it is there.
function placeMake(b, rect) {
  if (!matchMedia('(pointer: coarse)').matches) { b.classList.remove('docked'); b.style.bottom = ''; placeFloating(b, rect); return; }
  b.hidden = false;
  b.classList.add('docked');
  const floor = reader.classList.contains('has-player') ? player.el.getBoundingClientRect().top : innerHeight;
  b.style.top = 'auto'; b.style.left = '';
  b.style.bottom = `${Math.round(innerHeight - floor + 20)}px`;
}
document.addEventListener('selectionchange', () => {
  cancelAnimationFrame(selFrame);
  selFrame = requestAnimationFrame(() => {
    if (!reader.open) return;
    const p = selectedPlace(), b = hlButton();
    if (p) { lastPlace = p; lastPlaceAt = Date.now(); closeHlMenu(); placeMake(b, p.rect); }
    else {
      b.hidden = true;
      // A selection that is there but cannot be highlighted must not leave an
      // earlier place behind for the button (a collapsed one may: a tap on the
      // button can drop the selection on a phone).
      if (getSelection()?.isCollapsed === false) lastPlace = null;
    }
  });
});
function createHighlight() {
  const p = selectedPlace() || (Date.now() - lastPlaceAt < 2000 ? lastPlace : null);
  hlButton().hidden = true;
  if (!p || !readerId || !state.user) return;
  const h = makeHighlight({ id: newHighlightId(), uid: state.user.uid, club: state.clubId, work: readerId, day: readerDay,
    text: readerText.text, start: p.start, end: p.end, at: Date.now() });
  if (!h) return;
  keepHighlights(addLocal(highlightCopy(), h));
  getSelection()?.removeAllRanges();
  lastPlace = null;
  highlightsChanged();
  flushHighlights();
  if (!connected() || hlOff) notify('Highlighted. Kept on this device until it can be saved.');
}
// Tapping a mark: Copy, Note, Remove, for the newest highlight under the finger.
function hlMenu() {
  let m = reader.querySelector('.hl-menu');
  if (!m) { m = document.createElement('div'); m.className = 'hl-menu'; m.setAttribute('role', 'group'); m.setAttribute('aria-label', 'Highlight'); m.hidden = true; reader.append(m); }
  return m;
}
function closeHlMenu() { const m = reader.querySelector('.hl-menu'); if (m) { m.hidden = true; m.dataset.for = ''; } }
function openHlMenu(mark) {
  const id = mark.dataset.h.split(' ').pop(), m = hlMenu();
  m.dataset.for = id;
  m.innerHTML = ['copy', 'note', 'remove'].map(a => `<button type="button" data-hl-${a}="${esc(id)}">${{ copy: 'Copy', note: highlightCopy().items[id]?.note ? 'Edit note' : 'Note', remove: 'Remove' }[a]}</button>`).join('');
  placeFloating(m, mark.getBoundingClientRect());
  m.querySelector('button').focus({ preventScroll: true });
}
reader.addEventListener('click', e => {
  const mark = e.target.closest?.('mark.hl');
  if (mark && getSelection()?.isCollapsed !== false) { openHlMenu(mark); return; }
  if (!e.target.closest?.('.hl-menu')) closeHlMenu();
});
reader.addEventListener('scroll', () => { closeHlMenu(); if (!getSelection()?.isCollapsed) { const p = selectedPlace(); if (p) placeMake(hlButton(), p.rect); } }, { passive: true });
reader.addEventListener('keydown', e => { if (e.key === 'Escape' && reader.querySelector('.hl-menu:not([hidden])')) { e.preventDefault(); closeHlMenu(); } });
function workOf(id) { return currentWork(id) || state.feed?.days.flatMap(d => d.works).find(w => w.id === id) || null; }
async function copyHighlight(id) {
  const h = highlightCopy().items[id];
  if (!h) return;
  notify(await copyText(quoteCopy(h, workOf(h.work))) ? 'Copied.' : 'Could not copy. Select the text and copy it instead.', !1);
}
function noteDialog(h) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'confirm note-dialog';
    d.setAttribute('aria-labelledby', 'note-title');
    d.innerHTML = `<h2 id="note-title">${h.note ? 'Your note' : 'Add a note'}</h2><blockquote class="note-quote">${esc(h.quote.length > 280 ? `${h.quote.slice(0, 280)}…` : h.quote)}</blockquote>
      <label class="sr-only" for="note-text">Note</label><textarea id="note-text" maxlength="${NOTE_MAX}" rows="4" placeholder="Only you see this note.">${esc(h.note)}</textarea>
      <div class="confirm-actions"><button type="button" class="secondary" value="cancel">Cancel</button><button type="button" class="primary" value="ok">Save note</button></div>`;
    (reader.open ? reader : document.body).append(d);
    let answer = null;
    d.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) { if (b.value === 'ok') answer = d.querySelector('textarea').value.trim(); d.close(); } else if (e.target === d) d.close();
    });
    d.addEventListener('close', () => {
      d.remove();
      if (!history.state?.confirm) { resolve(answer); return; }
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(answer); } };
      ignorePop = true;
      addEventListener('popstate', () => setTimeout(finish), { once: true });
      setTimeout(finish, 600);
      history.back();
    });
    history.pushState({ ...(history.state || {}), confirm: true }, '', location.href);
    d.showModal();
    d.querySelector('textarea').focus();
  });
}
async function noteHighlight(id) {
  closeHlMenu();
  const h = highlightCopy().items[id];
  if (!h) return;
  const note = await noteDialog(h);
  if (note == null || note === h.note) return;
  keepHighlights(noteLocal(highlightCopy(), id, note));
  highlightsChanged();
  flushHighlights();
}
function removeHighlight(id) {
  closeHlMenu();
  const h = highlightCopy().items[id];
  if (!h) return;
  keepHighlights(removeLocal(highlightCopy(), id));
  highlightsChanged();
  flushHighlights();
  notify('Highlight removed.', { action: { label: 'Undo', run: () => { keepHighlights(addLocal(highlightCopy(), h)); highlightsChanged(); flushHighlights(); } } });
}
// After opening a text from the Quotes page: its mark in view, flashing.
function showMark(id) {
  const m = reader.querySelector(`mark.hl[data-h~="${CSS.escape(id)}"]`);
  if (!m) return false;
  const top = m.getBoundingClientRect().top - reader.getBoundingClientRect().top + reader.scrollTop;
  reader.scrollTop = Math.max(0, top - reader.clientHeight / 3);
  for (const x of reader.querySelectorAll(`mark.hl[data-h~="${CSS.escape(id)}"]`)) { x.classList.remove('flash'); void x.offsetWidth; x.classList.add('flash'); }
  return true;
}

// ---------- the Quotes page (#quotes): one's own highlights, by text or by date
const QUOTE_SORTS = [['text', 'By text'], ['date', 'By date']];
function quotesLink() {
  if (!state.feed?.campaign) return '';
  const n = highlightList().length;
  return `<p class="quotes-link"><button class="text-button" data-nav="quotes">My quotes</button> <span>${n ? `${plural(n, 'passage')} highlighted` : 'Select a passage in a reading to keep it'}</span></p>`;
}
const dayLabel = h => `Day ${idNumber(h.day)}`;
const madeLabel = at => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(at));
function quoteItem(h, { withWork }) {
  const w = workOf(h.work), unsent = unsentHighlights().has(h.id);
  const where = withWork ? `<p class="quote-work"><strong>${esc(w?.title || h.work)}</strong>${w ? ` <span>${esc(w.author)}</span>` : ''}</p>` : '';
  return `<li class="quote" data-quote="${esc(h.id)}">${where}<blockquote>${esc(h.quote)}</blockquote>
    ${h.note ? `<p class="quote-note"><span class="sr-only">Your note: </span>${esc(h.note)}</p>` : ''}
    <p class="quote-meta">${withWork ? `${dayLabel(h)} · ${category[w?.category] || ''} · ` : ''}${madeLabel(h.at)}${unsent ? ' · <span class="unsent-line">Waiting to be saved</span>' : ''}</p>
    <div class="quote-actions"><button type="button" class="text-button" data-quote-open="${esc(h.id)}" ${w ? '' : 'disabled'}>Open</button><button type="button" class="text-button" data-hl-copy="${esc(h.id)}">Copy</button><button type="button" class="text-button" data-hl-note="${esc(h.id)}">${h.note ? 'Edit note' : 'Note'}</button><button type="button" class="text-button" data-hl-remove="${esc(h.id)}">Remove</button></div></li>`;
}
function quotesContent() {
  const list = highlightList(), sort = state.quotesSort, works = new Map(allWorks().map(w => [w.id, w]));
  const tabs = `<div class="filters quote-sort" role="group" aria-label="Order of the quotes">${QUOTE_SORTS.map(([k, label]) =>
    `<button class="filter ${sort === k ? 'active' : ''}" data-quote-sort="${k}" aria-pressed="${sort === k}">${label}</button>`).join('')}</div>`;
  const body = !list.length
    ? '<section class="empty compact"><h2>No quotes yet.</h2><p>Open a reading, select a passage and choose Highlight. It is kept here, only for you.</p></section>'
    : sort === 'date' ? `<ol class="quote-list">${byDate(list).map(h => quoteItem(h, { withWork: true })).join('')}</ol>`
      : byText(list, works).map(g => { const w = works.get(g.work); return `<section class="quote-group"><h2>${esc(w?.title || g.work)} <span>${esc(w?.author || '')}</span></h2><p class="quote-group-meta">${dayLabel(g.items[0])}${w ? ` · ${category[w.category]}` : ''} · ${plural(g.items.length, 'passage')}</p><ol class="quote-list">${g.items.map(h => quoteItem(h, { withWork: false })).join('')}</ol></section>`; }).join('');
  return `<section class="feed-intro quotes-intro"><div><p class="eyebrow">My quotes · only you see these</p><h1>Your quotes</h1>
    <p class="intro-sub">${list.length ? `${plural(list.length, 'passage')} you have highlighted.` : 'Passages you highlight in the readings.'}${hlOff ? ' Kept on this device for now.' : ''}</p></div></section>
    <div class="feed-toolbar">${tabs}<button class="text-button" data-nav="">Back to the readings</button></div><div class="quotes">${body}</div>`;
}
function renderQuotes() { shell(quotesContent()); }
function paintQuotes() {
  const box = root.querySelector('.quotes');
  if (!box) return renderQuotes();
  const y = scrollY;
  shell(quotesContent());
  scrollTo(0, y);
}
async function openQuote(id) {
  const h = highlightCopy().items[id];
  if (!h || !workOf(h.work)) return;
  await openReading(h.work, { mark: id });
}

// ---------- search (SPEC.md "Search"; client/search.mjs): filters the readings
// by day number, title and author while its field is open.
let searchBar = null, headerWatch = null;
const searchQuery = () => state.search ? parseQuery(state.search.q) : null;
const searchButton = () => `<button type="button" class="search-open" data-search-open aria-label="Search the readings" title="Search by day, title or author"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M15.5 15.5 21 21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button>`;
const searchable = () => state.view === 'feed' && !!state.feed?.campaign && state.feed.campaign.currentDay >= 1;
// Once the header has scrolled away the magnifier stays in the top right corner.
function watchHeader() {
  headerWatch?.disconnect();
  const header = root.querySelector('.site-header'), button = header?.querySelector('.search-open');
  if (!header || !button || !('IntersectionObserver' in window)) return;
  headerWatch = new IntersectionObserver(([e]) => button.classList.toggle('floating', !e.isIntersecting), { threshold: 0 });
  headerWatch.observe(header);
}
function openSearch(initial = '') {
  if (!searchable()) return;
  if (state.search) { searchBar?.querySelector('input')?.focus(); return; }
  state.search = { q: initial, scroll: scrollY };
  history.pushState({ ...(history.state || {}), search: true }, '', location.href);
  if (!searchBar) {
    searchBar = document.createElement('div');
    searchBar.className = 'search-bar';
    searchBar.setAttribute('role', 'search');
    searchBar.innerHTML = `<div class="search-inner"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M15.5 15.5 21 21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
      <label class="sr-only" for="search-q">Search by day, title or author</label><input id="search-q" type="search" placeholder="Day, title or author" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
      <button type="button" class="search-close" data-search-close aria-label="Close search">×</button></div><p class="search-count" aria-live="polite"></p>`;
    searchBar.querySelector('input').addEventListener('input', e => { if (state.search) { state.search.q = e.target.value; paintSearch(); } });
    searchBar.querySelector('input').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
    document.body.append(searchBar);
  }
  const input = searchBar.querySelector('input');
  input.value = initial;
  document.documentElement.classList.add('searching');
  searchBar.classList.remove('open'); void searchBar.offsetWidth; searchBar.classList.add('open');
  input.focus({ preventScroll: true });
  paintSearch();
}
function paintSearch() {
  const list = root.querySelector('.feed'), feed = state.feed;
  if (!list || !feed?.campaign) return;
  list.innerHTML = feedHtml(feed);
  if (drawn) drawn.outline = feedOutline(feed);
  fitTextareas(list.querySelectorAll('textarea[data-draft]'));
  scrollTo(0, 0);
  const n = shownDays(feed).reduce((s, d) => s + d.works.length, 0), q = searchQuery();
  const count = searchBar?.querySelector('.search-count');
  if (count) count.textContent = !q ? 'Type a day number, a title or an author.' : n ? `${plural(n, 'reading')} found` : '';
  queueAttend();
}
// Closing clears the filter and returns to where the page was. `pop`: the
// phone's Back did it (its history entry is gone already); `keep`: a result is
// opening and takes over the entry.
function closeSearch({ pop = false, keep = false } = {}) {
  if (!state.search) return;
  const y = state.search.scroll;
  state.search = null;
  searchBar?.classList.remove('open');
  searchBar?.querySelector('input')?.blur();
  document.documentElement.classList.remove('searching');
  if (!pop && !keep && history.state?.search) { ignorePop = true; history.back(); }
  const list = root.querySelector('.feed');
  if (list && state.feed?.campaign) { list.innerHTML = feedHtml(state.feed); if (drawn) drawn.outline = feedOutline(state.feed); fitTextareas(list.querySelectorAll('textarea[data-draft]')); }
  scrollTo(0, y);
  requestAnimationFrame(() => scrollTo(0, y));
  queueAttend();
  return y;
}
// On a computer: "/" or simply starting to type opens it, never while a text
// field, a dialog or a selection is in use; Esc closes it.
document.addEventListener('keydown', event => {
  if (state.search && event.key === 'Escape') { event.preventDefault(); closeSearch(); return; }
  if (state.search || reader.open || !searchable() || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (typing() || document.querySelector('dialog[open]') || getSelection()?.isCollapsed === false) return;
  if (event.target?.closest?.('[contenteditable]')) return;
  if (event.key === '/') { event.preventDefault(); openSearch(''); return; }
  if (event.key.length === 1 && /[\p{L}\p{N}]/u.test(event.key)) { event.preventDefault(); openSearch(event.key); }
});

// ---------- events
async function run(event) {
  const button = event.target.closest('button');
  if (!button || button.disabled || button.closest('dialog.confirm') || button.classList.contains('toast-action')) return;
  if (button.dataset.close !== undefined) { closeReader(); return; }
  // Drawn from the copy on this phone, not signed in yet: texts, Refresh and
  // the Organiser page need the server.
  if (!state.user && state.paint && (button.dataset.read || button.dataset.nav === 'organiser' || button.dataset.action === 'refresh')) { notify('Still connecting. Try again in a moment.'); return; }
  if (button.dataset.searchOpen !== undefined) { openSearch(''); return; }
  if (button.dataset.searchClose !== undefined) { closeSearch(); return; }
  if (button.dataset.hlMake !== undefined) { createHighlight(); return; }
  if (button.dataset.hlCopy) return copyHighlight(button.dataset.hlCopy);
  if (button.dataset.hlNote) return noteHighlight(button.dataset.hlNote);
  if (button.dataset.hlRemove) { removeHighlight(button.dataset.hlRemove); return; }
  if (button.dataset.quoteOpen) return openQuote(button.dataset.quoteOpen);
  if (button.dataset.quoteSort) { state.quotesSort = button.dataset.quoteSort === 'date' ? 'date' : 'text'; store.set('daily-dose-quote-sort', state.quotesSort); paintQuotes(); return; }
  if (button.dataset.read && state.search) { const y = closeSearch({ keep: true }); state.searchReturn = y; return openReading(button.dataset.read, { push: false }); }
  if (button.dataset.read) return openReading(button.dataset.read);
  if (button.dataset.playDay) return listen(Number(button.dataset.playDay), button.dataset.playWork || null);
  if (button.dataset.playerClose !== undefined) { stopPlayer(); if (reader.open) reader.querySelector('button[data-reader-listen], [data-close]').focus({ preventScroll: true }); return; }
  if (button.dataset.news !== undefined) { showNews(); return; }
  if (button.dataset.earlier) return answerEarlier(button.dataset.earlier);
  if (button.dataset.islandPick) return chooseIsland(button.dataset.islandPick, button.dataset.islandOther);
  if (button.dataset.islandTip) { setIslandTip(state.islandTip === button.dataset.islandTip ? null : button.dataset.islandTip); return; }
  if (button.dataset.islandTab) { state.islandTab = button.dataset.islandTab; state.islandTip = null; paintIsland(); return; }
  if (button.dataset.rankTip) { setRankTip(state.rankTip === button.dataset.rankTip ? null : button.dataset.rankTip); return; }
  if (button.dataset.reactOpen) {
    const id = button.dataset.reactOpen, author = button.dataset.author, key = `${id}|${author}`;
    state.reactOpen = state.reactOpen === key ? null : key;
    redrawCard(id, { focus: `${state.reactOpen ? '.reaction-choice' : '.reaction-add'}[data-author="${CSS.escape(author)}"]` });
    return;
  }
  if (button.dataset.react) {
    // The press that just showed who reacted is not also a tap.
    if (pressShown === button) { pressShown = null; return; }
    return toggleReaction(button.dataset.react, button.dataset.author, button.dataset.emoji);
  }
  if (button.dataset.complete) return act(button.dataset.complete, { action: 'complete' }, { focus: '.rating-button' });
  if (button.dataset.unread) {
    const id = button.dataset.unread;
    if (currentWork(id)?.revealed && !await confirmDialog({ title: 'Mark as unread?', ok: 'Mark as unread', cancel: 'Keep it checked off',
      message: 'Your response will become a private draft and the others’ responses will be hidden again. Other readers may already have seen your response.' })) return;
    return act(id, { action: 'unread' }, { focus: '.check-button' });
  }
  if (button.dataset.rate) {
    const id = button.dataset.rate, value = button.dataset.rating;
    if (currentWork(id)?.revealed) { if (value !== 'clear') chooseRatingDraft(id, Number(value)); return; }
    return act(id, { action: 'rate', rating: value === 'clear' ? null : Number(value) }, { focus: `[data-rating="${value === 'clear' ? '1' : value}"]` });
  }
  if (button.dataset.readerComplete) {
    const id = button.dataset.readerComplete;
    saveProgress({ finished: true });
    if (currentWork(id)?.mine?.status !== 'done') {
      if (state.filter === 'unread') state.sticky.add(id);
      const saved = act(id, { action: 'complete' });
      closeReader();
      return saved;
    }
    closeReader(); return;
  }
  if (button.dataset.filter) { navigate(button.dataset.filter === 'all' ? '' : button.dataset.filter, { replace: true }); return; }
  if (button.dataset.rosterView) {
    state.rosterView = button.dataset.rosterView; store.set('daily-dose-roster-view', state.rosterView);
    renderOrganiser(); return;
  }
  if (button.dataset.myGridView) {
    state.myGridView = button.dataset.myGridView; store.set('daily-dose-my-grid-view', state.myGridView);
    const strip = root.querySelector('.personal-strip');
    if (strip) morph(strip, fragment(personalStrip(state.feed)));
    return;
  }
  if (button.dataset.nav !== undefined) {
    if (button.dataset.nav === 'organiser') state.organiser = null;
    navigate(button.dataset.nav); window.scrollTo(0, 0); return;
  }
  switch (button.dataset.action) {
    case 'login':
      if (state.config.demo) { notify('This is a local demo. Choose a participant below.'); return; }
      return signInWithPopup(state.auth, new GoogleAuthProvider());
    case 'demo-login': {
      const uid = document.querySelector('#demo-user').value;
      return signedIn(state.config.demoUsers.find(u => u.uid === uid), `demo:${uid}`);
    }
    case 'logout': {
      await flushDrafts();
      const unsaved = allWorks().filter(w => unsavedShared(w.id) || (state.drafts.has(w.id) && store.get(localKey('draft', w.id)) != null && !w.revealed));
      if (unsaved.length && !await confirmDialog({ title: 'Sign out?', ok: 'Sign out', cancel: 'Stay signed in',
        message: `${plural(unsaved.length, 'thought')} not saved to your account yet. ${unsaved.length === 1 ? 'It stays' : 'They stay'} on this device and will be here when you sign in again on it.` })) return;
      closeReader();
      // The copy of today's cards goes with the account (descriptions are members-only).
      store.del(COPY_KEY);
      state.drafts.clear(); state.ratingDrafts.clear();
      history.replaceState(null, '', location.pathname + location.search);
      state.filter = 'all'; state.view = 'feed';
      if (state.config.demo) return signedIn(null);
      return signOut(state.auth);
    }
    case 'retry': return signedIn(state.user, state.demoToken);
    case 'save-ranking': return saveRanking();
    case 'island-skip': return skipIsland();
    case 'island-undo': return undoIsland();
    case 'refresh': { const a = anchor(null); await refresh({ fresh: true }); settle(a); notify('Up to date: the latest responses are shown.'); return; }
    case 'advance': await api('/demo/advance', { method: 'POST' }); await refresh(); notify('Demo moved forward one day.'); return;
  }
}

document.addEventListener('click', event => { run(event).catch(error => notify(error.message, true)); });
document.addEventListener('toggle', event => {
  const key = event.target.dataset?.details;
  if (!key) return;
  if (event.target.open) { state.openDetails.add(key); state.openDetails.delete(`${key}:closed`); }
  else { state.openDetails.delete(key); state.openDetails.add(`${key}:closed`); }
}, true);
document.addEventListener('input', event => {
  const id = event.target.dataset.draft;
  if (!id) return;
  const value = event.target.value;
  state.drafts.set(id, value);
  // The device copy, and where and when it was typed (the outbox's conflict test).
  const metaKey = localKey('draftmeta', id);
  if (value.trim() === serverComment(id)) { store.del(localKey('draft', id)); store.del(metaKey); }
  else { store.set(localKey('draft', id), value); store.set(metaKey, JSON.stringify({ base: store.json(metaKey)?.base ?? serverComment(id), at: serverNow() })); }
  const work = currentWork(id), form = event.target.closest('form');
  const count = Array.from(value).length, reasons = work ? missing(work, value) : [];
  form.querySelector('.char-count').textContent = `${count} / 140`;
  form.querySelector('.char-count').classList.toggle('over', count > 140);
  form.querySelector('.form-hint').textContent = reasons.join(' ');
  form.querySelector('button[type="submit"]').setAttribute('aria-disabled', String(reasons.length > 0));
  fitTextarea(event.target);
  const locked = document.querySelector(`#locked-${CSS.escape(id)} .locked-text`);
  if (locked && work) locked.textContent = lockedHint(work);
  if (work && !work.revealed) queueDraftSave(id); else draftStatus(id);
});
document.addEventListener('focusout', event => {
  const id = event.target.dataset?.draft;
  // Leaving for the form's own submit button: the submission carries the text.
  if (!id || !saveTimers.has(id) || event.relatedTarget?.closest?.(`[data-comment-form="${CSS.escape(id)}"]`)) return;
  saveDraft(id);
});
document.addEventListener('change', event => {
  if (event.target.id !== 'club-select') return;
  flushDrafts().finally(() => {
    state.generation++; state.clubId = event.target.value; state.islandPending = null; state.islandPair = null; state.islandLast = null; state.drafts.clear(); state.ratingDrafts.clear(); state.organiser = null; state.earlier = null; closeReader();
    queues.clear(); state.pending.clear(); state.undone.clear(); reacting.clear(); state.reactOpen = null;
    state.rankPending = null; state.rankStatus = ''; clearTimeout(rankTimer); rankTimer = 0;
    store.set(`daily-dose-club:${state.user.uid}`, state.clubId);
    refresh({ render: false }).then(() => { restoreDrafts(); applyRoute(); loadEarlier(); }).catch(error => notify(error.message, true));
  });
});
document.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    if (event.target.dataset.commentForm) {
      const id = event.target.dataset.commentForm, work = currentWork(id);
      // The button is only aria-disabled, so a tap on it says why, right where the finger is.
      const reasons = work ? missing(work, draftText(work)) : [];
      if (reasons.length) {
        const hint = event.target.querySelector('.form-hint');
        hint.textContent = reasons.join(' '); hint.classList.remove('flash'); void hint.offsetWidth; hint.classList.add('flash');
        return;
      }
      clearTimeout(saveTimers.get(id)); saveTimers.delete(id);
      await saving.get(id);
      if (work.revealed) await saveChanges(id);
      else await act(id, { action: 'submit', comment: state.drafts.get(id) ?? work.mine.comment });
    } else if (event.target.id === 'schedule') {
      const form = new FormData(event.target);
      await api(`/clubs/${state.clubId}/schedule`, { method: 'PUT', body: { startDate: form.get('startDate'), timezone: form.get('timezone') } });
      state.organiser = null;
      await refresh({ render: false }); applyRoute(); notify('Day 1 is set for your club.');
    }
  } catch (error) { notify(error.message, true); }
});
// Warn before leaving while a save is under way (a draft or a reading action), or with changes to a shared
// response (thought or stars) that are not saved, or a thought too long to save.
window.addEventListener('beforeunload', event => {
  saveProgress();
  const unsent = allWorks().some(w => unsavedShared(w.id) || (!w.revealed && Array.from(state.drafts.get(w.id) ?? '').length > 140));
  // Writes in the outbox are kept on this phone and sent by the next page; others are not.
  const leaving = [...queues.values()].some(q => [q.running, ...q.waiting].some(op => op && !OUTBOX_ACTIONS.includes(op.payload.action)));
  if (!saveTimers.size && !saving.size && !leaving && !reacting.size && !unsent && !rankTimer) return;
  for (const id of [...saveTimers.keys()]) saveDraft(id);
  event.preventDefault(); event.returnValue = '';
});

// ---------- the thought box grows with its text: all 140 characters stay visible, no inner scrolling
function fitTextarea(el) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}
// Many boxes at once: every height is read in one layout, then all are set
// (one layout per box, as fitTextarea alone does, froze a phone for a while).
function fitTextareas(list = document.querySelectorAll('textarea[data-draft]')) {
  const boxes = [...list];
  if (!boxes.length) return;
  for (const el of boxes) el.style.height = 'auto';
  const heights = boxes.map(el => el.scrollHeight + el.offsetHeight - el.clientHeight);
  boxes.forEach((el, i) => { el.style.height = `${heights[i]}px`; });
}
addEventListener('resize', () => { cancelAnimationFrame(fitTextareas.frame); fitTextareas.frame = requestAnimationFrame(() => fitTextareas()); });
try {
  state.config = firestoreMode ? { demo: false, firebase: firebaseConfig } : await api('/config');
  if (state.config.demo) login();
  else {
    const app = initializeApp(state.config.firebase);
    state.auth = getAuth(app);
    if (firestoreMode) {
      backend = createFirestoreBackend(app, () => state.user);
      { const kept = Number(store.get(CLOCK_KEY)); if (Number.isFinite(kept) && Math.abs(kept) < 7 * 86400000) state.clockOffset = kept; }
      // Older texts fetched again in the background (after the page was hidden a while) brought something new.
      backend.onChange(() => { if (state.user && state.clubId && !document.hidden && !reader.open && state.view === 'feed') refresh({ quiet: true }).catch(() => {}); });
      // Today's cards from the copy on this phone, before sign-in answers.
      paintFromCopy();
    }
    onAuthStateChanged(state.auth, user => signedIn(user));
  }
} catch (error) { root.innerHTML = `<main class="empty"><h1>We couldn’t open the reading room.</h1><p>${esc(error.message)}</p><a href="./">Try again</a></main>`; }
// Every 30 s: what changed is redrawn, nothing else (SPEC.md, "Redraw only
// what changed"). A page still waiting for its earlier days tries again here too.
setInterval(() => { if (state.user && state.clubId && !document.hidden && !reader.open && (state.view === 'feed' || loadingFeed())) refresh({ quiet: true }).catch(() => {}); }, 30000);
// A page hidden for five minutes closes its Firestore listeners, and showing
// it reopens them; the feed keeps what it has meanwhile. Short tab switches
// keep them open, because reopening costs at least a read per listener.
let pauseTimer = 0;
document.addEventListener('visibilitychange', () => {
  clearTimeout(pauseTimer);
  if (document.hidden) pauseTimer = setTimeout(() => backend?.pause?.(), 5 * 60 * 1000);
  else { backend?.resume?.(); wake(); }
});
