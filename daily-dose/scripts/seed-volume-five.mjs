import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { project, operatorRequest, firestoreBase, encode } from './firebase-operator.mjs';
import { planVolumeFive, isStandIn, capsIn } from './volume-five.mjs';

// Adds Volume Five (Days 101 to 125) to the running BBC programme, the way
// scripts/seed-volume-four.mjs added Volume Four, all at once or the next few
// days at a time. DRY RUN by default; --apply commits everything in one atomic
// write, for the N days that come next:
//   - 3N new works/{id} (metadata, description, openAt, closeAt), create-only
//   - 3N new private texts/{id}, create-only
//   - the programme's `boundaries` and `dayWorkIds`, N longer, with an update
//     mask on just those two fields and a precondition on the programme's
//     update time, so a roster sync in between aborts it.
// Nothing of the days already stored is written: no existing work, text, read,
// rating, completion or openAt. Any existing new id aborts the whole commit.
// Days in the export that are already stored are left alone; a gap is refused.
// Each new day opens at its own midnight in the programme's timezone (the rules
// refuse its texts before); a day whose midnight has passed is refused.
// Rules first: --apply refuses until the live rules allow 375 texts
// (firestore/daily-dose.rules), and it refuses a stand-in export.
//
//   node scripts/seed-volume-five.mjs                       # dry run
//   node scripts/seed-volume-five.mjs --out FILE.json        # dry run, keep the plan summary
//   node scripts/seed-volume-five.mjs --apply
//
// The export and descriptions are private, from the editorial workspace
// (~/common/projects/daily-dose: webapp/data/volume-5.json from
// bin/export-volume-5.sh, and descriptions.json), never this repository.
// Override with VOLUME5=... and DESCRIPTIONS=...

const club = 'o0CwucZDrZBOea1sNm9g';
const apply = process.argv.includes('--apply');
const outIndex = process.argv.indexOf('--out');
const out = outIndex > 0 ? process.argv[outIndex + 1] : null;
const workspace = path.join(homedir(), 'common/projects/daily-dose');
const volume = JSON.parse(readFileSync(process.env.VOLUME5 || path.join(workspace, 'webapp/data/volume-5.json'), 'utf8'));
const descriptions = JSON.parse(readFileSync(process.env.DESCRIPTIONS || path.join(workspace, 'descriptions.json'), 'utf8'));
const standIn = isStandIn(volume, descriptions, volume.works.map(w => w.id));
if (standIn && apply) throw new Error('This is a stand-in export for tests; it is never stored.');
const rulesBase = 'https://firebaserules.googleapis.com/v1';
const release = await operatorRequest(`${rulesBase}/projects/${project}/releases/cloud.firestore`);
const liveRules = (await operatorRequest(`${rulesBase}/${release.rulesetName}`)).source.files.map(x => x.content).join('\n');
const rulesReady = capsIn(liveRules) >= 3; // 4 with own pace
if (apply && !rulesReady) throw new Error('The live rules still cap at 300 texts. Deploy the rules first (README, Volume Five).');
const programPath = `dailyDose/${club}`;
const docName = rel => `projects/${project}/databases/(default)/documents/${programPath}${rel}`;
const millis = v => Date.parse(v.timestampValue);
const iso = ms => new Date(ms).toISOString();

const program = await operatorRequest(`${firestoreBase}/${programPath}`);
const f = program.fields;
const storedBoundaries = f.boundaries?.arrayValue?.values || [];
const storedDays = f.dayWorkIds?.arrayValue?.values || [];
const programme = {
  startDate: f.startDate?.stringValue, timezone: f.timezone?.stringValue,
  boundaries: storedBoundaries.map(millis),
  dayWorkIds: storedDays.map(d => ({ ids: (d.mapValue.fields.ids.arrayValue.values || []).map(v => v.stringValue) })),
};

const BEFORE = storedDays.length;
const works = [];
let pageToken = '';
do {
  const params = new URLSearchParams({ pageSize: '300' });
  for (const k of ['day', 'openAt']) params.append('mask.fieldPaths', k);
  if (pageToken) params.set('pageToken', pageToken);
  const page = await operatorRequest(`${firestoreBase}/${programPath}/works?${params}`);
  for (const d of page.documents || []) works.push({ id: d.name.split('/').at(-1), day: Number(d.fields.day.integerValue), updateTime: d.updateTime });
  pageToken = page.nextPageToken || '';
} while (pageToken);
if (works.length !== BEFORE * 3 || works.some(w => w.day < 1 || w.day > BEFORE)) throw new Error(`Expected the ${BEFORE * 3} works of Days 1 to ${BEFORE}, found ${works.length}.`);

const plan = planVolumeFive({ volume, descriptions, programme, existingIds: works.map(w => w.id) });
const FIRST = BEFORE + 1, LAST = plan.dayWorkIds.length;
const opened = plan.works.filter(w => w.openAt <= Date.now());
if (opened.length) throw new Error(`Day ${opened[0].day} would be open at once: its midnight has passed. Stop and decide with Sami.`);

// The two programme fields: the stored values verbatim, then the new ones.
const boundaryValues = [...storedBoundaries, ...plan.boundaries.slice(storedBoundaries.length).map(ms => ({ timestampValue: iso(ms) }))];
const dayValues = [...storedDays, ...plan.dayWorkIds.slice(storedDays.length).map(d => encode(d))];
const writes = [{
  update: { name: docName(''), fields: { boundaries: { arrayValue: { values: boundaryValues } }, dayWorkIds: { arrayValue: { values: dayValues } } } },
  updateMask: { fieldPaths: ['boundaries', 'dayWorkIds'] },
  currentDocument: { updateTime: program.updateTime },
}];
for (const w of plan.works) {
  writes.push({ update: { name: docName(`/works/${w.id}`), fields: { ...encode(w.work).mapValue.fields,
    openAt: { timestampValue: iso(w.openAt) }, closeAt: { timestampValue: iso(w.closeAt) }, revealedAt: { nullValue: null } } },
  currentDocument: { exists: false } });
  writes.push({ update: { name: docName(`/texts/${w.id}`), fields: encode(w.text).mapValue.fields }, currentDocument: { exists: false } });
}

// Proof that the stored days stay as they are: every written path is new, and
// the programme's first boundaries and days are the stored values.
const oldPaths = new Set(works.flatMap(w => [docName(`/works/${w.id}`), docName(`/texts/${w.id}`)]));
const touchesOld = writes.filter(w => oldPaths.has(w.update.name)).length;
const keepsPrefix = JSON.stringify(boundaryValues.slice(0, storedBoundaries.length)) === JSON.stringify(storedBoundaries)
  && JSON.stringify(dayValues.slice(0, storedDays.length)) === JSON.stringify(storedDays);
if (touchesOld || !keepsPrefix) throw new Error(`The plan would change Days 1 to ${BEFORE}; stop.`);

const bytes = Buffer.byteLength(JSON.stringify({ writes }));
if (writes.length !== 1 + 6 * (LAST - BEFORE) || bytes > 9 * 1024 * 1024) throw new Error(`Unexpected size: ${writes.length} writes, ${bytes} bytes.`);
const day = n => plan.works.filter(w => w.day === n);
const summary = {
  club, programPath, apply, standIn, liveRules: { ruleset: release.rulesetName, allow375: rulesReady }, startDate: programme.startDate, timezone: programme.timezone,
  existing: { works: works.length, days: storedDays.length, boundaries: storedBoundaries.length, writtenTo: touchesOld, prefixKept: keepsPrefix },
  after: { works: works.length + plan.works.length, days: plan.dayWorkIds.length, boundaries: plan.boundaries.length },
  writes: { total: writes.length, programmeFields: ['boundaries', 'dayWorkIds'], newWorks: plan.works.length, newTexts: plan.works.length, bytes },
  firstNewDay: FIRST, opensAt: iso(plan.works.find(w => w.day === FIRST).openAt), lastNewDay: LAST, closesAt: iso(plan.boundaries.at(-1)),
  days: Array.from({ length: LAST - FIRST + 1 }, (_, i) => FIRST + i).map(n => ({ day: n, opens: iso(day(n)[0].openAt),
    works: day(n).map(w => ({ id: w.id, category: w.work.category, title: w.work.title, author: w.work.author, minutes: w.work.minutes, descriptionCodePoints: [...w.work.description].length })) })),
};
console.log(JSON.stringify(summary, null, 1));
if (out) writeFileSync(out, JSON.stringify(summary, null, 1) + '\n');
if (apply) {
  const result = await operatorRequest(`${firestoreBase}:commit`, { writes });
  console.log(JSON.stringify({ committed: result.writeResults.length, at: result.commitTime }));
}
