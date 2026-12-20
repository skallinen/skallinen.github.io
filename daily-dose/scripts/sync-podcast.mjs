import { operatorRequest, firestoreBase, encode } from './firebase-operator.mjs';
import { podcastRecord, mergePodcast } from '../client/podcast.mjs';

// Stores the club's private podcast on the programme document, where only
// members can read it (see client/podcast.mjs). DRY RUN by default; --apply
// writes the one field `podcast` and nothing else.
//
// The new feed is MERGED into the stored record (Sami, 10.12.2026): a day
// already stored keeps its original episode untouched (the Firestore value is
// written back as it was read, byte for byte), only days missing from the
// stored record are added, and `feed` and `pattern` become the new feed's.
// Days 1 to 75 thus keep the old host's audio while Day 76 on comes from ours.
//
//   node scripts/sync-podcast.mjs FEED_URL            # first time: dry run
//   node scripts/sync-podcast.mjs FEED_URL --apply
//   node scripts/sync-podcast.mjs --apply             # later: re-read the stored feed
//
// The feed address carries a private token: pass it on the command line (or
// DAILY_DOSE_PODCAST_FEED), never commit it. The browser cannot read the feed
// (its host sends no CORS headers), so re-run this after new episodes to give
// them chapter jumps; until then the app plays a new day whole, once the
// browser has confirmed the file exists.

const club = 'o0CwucZDrZBOea1sNm9g';
const apply = process.argv.includes('--apply');
const programPath = `dailyDose/${club}`;
const program = await operatorRequest(`${firestoreBase}/${programPath}`);
const storedFields = program.fields.podcast?.mapValue?.fields || {};
const stored = storedFields.feed?.stringValue;
const feedUrl = process.argv.slice(2).find(a => /^https:\/\//.test(a)) || process.env.DAILY_DOSE_PODCAST_FEED || stored;
if (!feedUrl) throw new Error('Pass the feed URL (https://.../feed.xml).');

const works = [];
let pageToken = '';
do {
  const params = new URLSearchParams({ pageSize: '300' });
  for (const f of ['day', 'category', 'title']) params.append('mask.fieldPaths', f);
  if (pageToken) params.set('pageToken', pageToken);
  const page = await operatorRequest(`${firestoreBase}/${programPath}/works?${params}`);
  for (const d of page.documents || []) works.push({ id: d.name.split('/').at(-1), day: Number(d.fields.day.integerValue), category: d.fields.category.stringValue, title: d.fields.title.stringValue });
  pageToken = page.nextPageToken || '';
} while (pageToken);
// 150 texts for Days 1 to 50, 225 once Volume Three (Days 51 to 75) is stored,
// 300 once Volume Four (Days 76 to 100) is, then three more for each day of
// Volume Five (Days 101 to 125, stored a few days at a time) up to 375.
if (![150, 225].includes(works.length) && !(works.length >= 300 && works.length <= 375 && works.length % 3 === 0)) throw new Error(`Expected 150, 225 or 300 to 375 works, found ${works.length}.`);

const response = await fetch(feedUrl, { signal: AbortSignal.timeout(60000) });
if (!response.ok) throw new Error(`Feed: HTTP ${response.status}`);
const { record, report } = podcastRecord(feedUrl, await response.text(), works);
if (!record.episodes.length) throw new Error('The feed has no episodes that match programme days.');
// Stored episodes stay as raw Firestore values, so a kept day is written back
// exactly as it was read; only the day number is decoded, to merge by.
const storedRaw = storedFields.episodes?.arrayValue?.values || [];
const rawByDay = new Map(storedRaw.map(v => [Number(v.mapValue.fields.day.integerValue), v]));
if (rawByDay.size !== storedRaw.length) throw new Error('The stored record has a day twice; stopping.');
const merged = mergePodcast({ episodes: [...rawByDay.keys()].map(day => ({ day })) }, record);
const values = merged.record.episodes.map(e => rawByDay.get(e.day) ?? encode(e));
const { pattern: _oldPattern, ...otherFields } = storedFields;
const podcastValue = { mapValue: { fields: { ...otherFields, feed: encode(merged.record.feed),
  ...(merged.record.pattern ? { pattern: encode(merged.record.pattern) } : {}),
  episodes: { arrayValue: { values } }, syncedAt: encode(merged.record.syncedAt) } } };
// Proof, not assumption: every stored episode is in the write, serialised the same.
const written = new Set(values.map(v => JSON.stringify(v)));
const unchanged = storedRaw.every(v => written.has(JSON.stringify(v))) && values.length === storedRaw.length + merged.added.length;

// Secret path segments (a private token, a long random directory) never print.
const redact = s => s.replace(/\/f\/[^/]+\//, '/f/…/').replace(/\/[A-Za-z0-9_-]{20,}(?=\/)/g, '/…');
const byDay = new Map(report.map(r => [r.day, r]));
console.log(JSON.stringify({ feed: redact(feedUrl), pattern: merged.record.pattern ? redact(merged.record.pattern) : null,
  kept: merged.kept.length ? `${merged.kept.length} days (${Math.min(...merged.kept)} to ${Math.max(...merged.kept)}), unchanged: ${unchanged}` : 'none',
  added: merged.added.map(day => ({ ...byDay.get(day), url: redact(merged.record.episodes.find(e => e.day === day).url) })),
  ignored: merged.ignored, apply }, null, 1));
if (merged.added.some(d => byDay.get(d)?.unmatched.length)) console.warn('Some added texts have no chapter; they get no jump button.');
if (!unchanged) throw new Error('A stored episode would change; stopping.');
if (apply) {
  if (!merged.added.length) { console.log('Nothing to add.'); process.exit(0); }
  await operatorRequest(`${firestoreBase}/${programPath}?updateMask.fieldPaths=podcast&currentDocument.exists=true`, { fields: { podcast: podcastValue } }, 'PATCH');
  console.log(`Stored ${merged.record.episodes.length} episodes on ${programPath}.podcast (${merged.added.length} added).`);
}
