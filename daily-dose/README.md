# Daily Dose · Better Book Club

Live at **https://1-bit-wonder.net/daily-dose/**.

The deployed app follows Bookrank and Family Agenda: **GitHub Pages serves the
browser app; Firebase Authentication and Firestore provide login, storage and
access enforcement. No Node server, Cloud Run or billing upgrade is needed.**
The earlier source-only push was not a deployment; this architecture replaces it.

## Accounts and Day 1

Sign in with the same Google account as Bookrank. The initial programme uses the
existing BBC club and its six members, with Sami as organiser. No accounts or
Bookrank records are created or modified. The organiser chooses the start date
and timezone in the app; redeploying never changes those settings.

Membership requires both a Bookrank member document and the admitted programme
roster. When the organiser opens the app, that roster synchronises with the
current Bookrank members. Departures lose access immediately. Newly joined
members are admitted by that sync. Organiser authority is separately provisioned, never
taken from Bookrank's self-editable member role.

## Privacy and reveal

Future texts are blocked by Firestore rules. Opening a piece records only private
progress. Checkmarks use Firebase server timestamps; checking off on the text's
assigned local date counts as "on the day", and checking off later is "catch-up".

**What the organiser sees.** The organiser (programme `organizerUids`) has an
Organiser page with the roster and, per released text, whether and when each
member checked it off. That comes only from `dailyDose/{club}/completions/{uid}`,
a map of text id to checkmark time, written in the same transaction as the
checkmark and cleared by Mark as unread. Rules let the owner and the organiser
read it, and accept a change only when it equals the owner's own private row
after the write, so nobody can forge or hide another member's checkmark.
Ratings, thoughts, drafts and reader progress stay in the private rows, which
the organiser cannot read. The roster draws the same record as a grid per
member (50 day columns, 75 with Volume Three, 100 with Volume Four, 125 with Volume Five, rows poem, story, essay; on the day, catch-up, not
checked off, coming), built in the client from `days` and `checks`, so no
extra reads. Each member also sees their own grid, same code and legend, in
the progress strip at the top of the reading page, built from their own feed
(`mine.onTime`), so no extra reads there either. The roster's Stars switch colours the
grid by the stars each member gave, only on texts the organiser has finished
and revealed (the `collective.readers` already in their feed), so it shows no
rating a member would not see and needs no rules change. The member's own grid has
the same switch, coloured by their own stars (`mine.rating`). Rows from before this record
existed are repaired
the next time their owner opens the app (older checkmarks by members who never
return will not show). Members are told this in "How it works".

**My ranking (organiser-only for now).** The organiser can order the texts
they have checked off and rated in a private list, as in Bookrank (SPEC.md,
"My ranking"); other members do not see the feature. The order is stored in
`dailyDose/{club}/rankings/{uid}` (`{ order: [workId], updatedAt }`), which
rules let only its owner read or write. The ranked score (2.0 to 5.0 on
Bookrank's bell curve, average 3.5) is computed in the client from the order
(`client/ranking.mjs`) and never stored. Saving the list (a drag, a keyboard
move or "Save ranking"; never just opening it) sets each text's whole-star
rating to that score rounded half up, through the same `rate` write as a star
change, so the ratings other finished readers see change with it; only texts
whose stars change are written, and those writes use the existing rules for
one's own row. Until the `rankings` rules are deployed, the client keeps the
order on the device only (`localStorage`).

**Desert island (every member).** A pairwise ranking game (SPEC.md, "Desert
island"), opened from the progress strip (`#desert-island`): of two texts the
member has checked off, which would they take to a desert island? The choices
are stored in `dailyDose/{club}/desertIsland/{uid}` (`{ choices: [{ w, l, at }],
updatedAt }`, at most 5000), which rules let only its owner read or write.
`client/desert-island.mjs` fits a Bayesian Bradley-Terry model to the whole
history (flat N(0, 1) prior, Newton to the MAP, Laplace covariance, 400 seeded
posterior draws for the star ranges), chooses the next pair actively, and maps
places to 1 to 5 stars on My ranking's bell curve (`quantileScore` in
`client/ranking.mjs`). It never writes a rating. Until the `desertIsland`
rules are deployed, the client keeps the choices on the device only
(`localStorage`).

For each text, a reader checks it off, chooses a whole-star rating from 0 to 5,
writes a nonblank thought of at most 140 Unicode code points, then chooses
**Finish & reveal**. This explicitly submits the response and immediately unlocks
other submitted responses to that text for that reader. There is no midnight
reveal, shared finish moment, pending-reader gate or “Not reading today” action.
Reading a different text or another reader submitting does not grant access.

Zero is a real rating, distinct from unrated. Before submission, a rating may be
cleared and responses are private drafts, saved to the private row as they are
typed. Edits to a submitted thought stay on the device (localStorage, keyed by
account, club and text) until Save changes, because the row is shared. After submission, ratings/comments can
be edited while preserving the original reading time; both a new rating and a new
thought are shared only by Save changes. Shared views contain only
submitted responses, their average rating and read-on-day/catch-up statistics.
Drafts never enter the shared query, even for the organiser.

**Mark as unread** corrects accidental checkmarks. It clears the completion and
submission timestamps, removes the response from shared views, hides the
discussion for its owner and preserves the rating/comment as a private draft.
Undo within five minutes restores the original checkmark time (rules check it
against the time unread set aside in the private row). Any later checkmark records a fresh server timestamp; resubmission is required to
unlock the discussion again. Previously seen information cannot be unseen.

Firestore listeners cache data; the 30-second UI refresh picks up other readers'
new submissions and redraws only the cards that changed. Shared listeners are discarded when access is revoked.
The cache is in memory, with LRU garbage collection, so a reload or a new tab
reads the feed from the server again. It was in IndexedDB (16.10. to 15.11.2026),
but there every listener costs IndexedDB work, and the feed holds about three
listeners per released text; by Day 53 a draft save or Finish & reveal waited
10 seconds or more behind them after a load, a reconnect or a resume. A page
hidden for five minutes closes its listeners and reopens them when shown again,
paying only for changed documents within 30 minutes.

**Fewer live connections** (SPEC.md has the contract). The page listens to the
club's responses and the reactions only for today's texts and for the cards on
screen (`client/app.mjs` watches the cards with an IntersectionObserver and
tells the backend, `attend`); the two days before today are fetched once
(`getDocsFromServer`, the same queries, so the rules decide exactly as
before), and older texts are read only when their card comes on screen or on
Refresh ("Today first" below). One's own rows come
from a listener per text, or, once `readsByUid` is switched on, from one
collection group query on `reads` by the rows' stamp (`uid`, `club`), with a
listener only for a row that lacks the stamp. `backend.stats()` lists the open
listeners (used by the rules suite). Going live, in this order; each step
works without the next:

1. Deploy the client (`npm run build:pages`, push). With the old rules it
   uses a listener per text for one's own rows; part A is already in effect.
2. Deploy the rules (`scripts/update-rules.mjs`, as for every fragment
   change) and create the index in `firestore/daily-dose.indexes.json`
   (collection group `reads`: `uid` ascending, `club` ascending) in the
   Firebase console or with `gcloud firestore indexes composite create
   --collection-group=reads --query-scope=COLLECTION_GROUP
   --field-config=field-path=uid,order=ascending
   --field-config=field-path=club,order=ascending`. Do not deploy the file
   with `firebase deploy --only firestore:indexes`: this repo does not hold
   the other apps' indexes, and that command would offer to delete them.
   Wait until the index is built.
3. `node scripts/backfill-read-uids.mjs` (dry run: counts), then `--apply`.
4. `node scripts/backfill-read-uids.mjs --enable --apply` switches the one
   query on for every page at its next feed. `--disable --apply` switches it
   off again. Run the dry run again a few days later: pages still running
   older code write rows without the stamp, which the client finds anyway
   (a listener each) and a second `--apply` stamps.

Rolling back: the client alone can go back at any time. The switch can go off
at any time. The rules must not go back to the old fragment while any row is
stamped (the old rules refuse every write to a stamped row): first
`--disable --apply`, let open pages reload, then `--remove --apply`, then the
old rules.

**Today first, and redraw only what changed** (25.11.2026, SPEC.md has the
contract). Client only: no rules, index, data or backfill; every read is one
of the queries above. The backend's feed takes `early` (the first draw:
today and the two days before complete, the other texts as placeholders with
`loading: true`, and `feed.loading`; it opens only those days' own rows, the
complete feed asked next opens the rest), `all` (the roster's Stars view:
every finished text not read yet, once) and `fresh` (Refresh). A finished
older text whose thoughts the page has not read comes back with `later: true`
and no `collective`; its card says the thoughts are loading until it comes on
screen. `createFirestoreBackend(app, user, db, { recentDays })` says how many
days before today are fetched at load (2). One's own reaction, Save changes
or Finish & reveal on a text that is not live marks it to be read again from
the server at the next feed (`again`). In `client/app.mjs`, `drawn` holds what
each card was drawn with; `paintFeed` compares every card's HTML with it and
morphs only the ones that differ (not the one being typed in), `growFeed` adds
the earlier days below a few at a time, and a changed outline (midnight, a
filter) draws the page again when nobody is typing. Going live: `npm run
build:pages` and push, nothing else. Rolling back: push the previous client
(`assets/app.js`, `index.html`); there is nothing on the server to undo.
Measured before and after: TESTBED.md, "Today first check". Typing in the
thought box was measured on both (26.11.2026, TESTBED.md "Typing check"):
already fast, so the input handler is unchanged. Measured again by how much
is already typed (TESTBED.md "Typing by length"): the delay does not grow
with the text, for key presses, a word at a time, keyboard composition and
autocorrect, also with another member writing meanwhile.

**Own rows on demand** (26.11.2026, SPEC.md has the contract and the
decision). Client only: no rules, index, data or backfill. The progress
counts, the Unread count, the Checked off grid and Desert island's pool
come from the one completion record (`completions/{uid}`, a listener on
one's own document), not from one listener per text. One's own row is
read only for today's texts, the two days before, the cards on screen
(the same IntersectionObserver as part A), the text open in the reader
and texts with an unsent draft on this device (`backend.need`); a card
drawn without its row has `partial: true` and says "Loading your
response…". `feed` takes `own` (every row, one fetch each, kept): My
ranking, Desert island and the member's Stars grid ask for it when
opened, and the organiser's page asks for it once after the first draw
(the rank line on cards); `all` and `fresh` include it. A row the page has kept is dropped
when the record says its checkmark changed. The record's repair compares
only the rows read, each text once per page. Chosen over part B, whose
backfill makes the rules one-way. Going live: `npm run build:pages` and
push, nothing else. Rolling back: push the previous client.

**The box at first paint, and an outbox for saves** (26.11.2026, SPEC.md
has the contract). Client only: no rules, index, data or backfill. After
every load the page keeps today's three cards in `localStorage`
(`daily-dose-paint`: the card details, checkmarks, own stars and thought,
never the club's thoughts; `client/outbox.mjs`, `paintCopy`) and draws them
at the next load before Firebase Auth and Firestore answer
(`paintFromCopy` in `client/app.mjs`), so the thought box takes keys at
once; `signedIn` then adopts the page and "redraw only what changed"
brings it up to date without touching the box being typed in. The copy is
removed on sign-out. The per-text write queues (`enqueue`, `drain`) keep a
write that cannot reach the server and try it again (2 s doubling to 30 s,
at once on `online`, on sign-in and when the page is shown); check off,
stars, Finish & reveal, Mark as unread and its Undo are also kept in
`localStorage` (`daily-dose-outbox:{uid}:{club}`) and sent by the next
load. Drafts carry where they began and when they were typed (`base`,
`at`, client to backend only, not stored); the backend's transaction keeps
the newer of two devices' thoughts (`draftConflict`) and says which. The
transactions, the clock check and the rules are unchanged. Going live:
`npm run build:pages` and push. Rolling back: push the previous client; the
keys left in `localStorage` are ignored by it (the outbox's writes not yet
sent would then be lost, as before this change). Checked on the test bed:
TESTBED.md, "First paint and outbox check".

**Counted when it was done** (26.11.2026, SPEC.md has the contract and the
alternatives). A check off carries the time it was made on the phone
(`writtenAt`, `client/outbox.mjs` `writtenAtFor`, kept in the outbox entry);
the backend's transaction writes it beside the server's `completedAt`, and
everything that says on the day or catch-up uses `countedAt` (the phone time
when there is one). The completion record holds the counted time. The
server clock measured at load is kept in `localStorage` (`daily-dose-clock`)
for a page opened offline. **This needs a rules change**
(`firestore/daily-dose.rules`: `writtenAt`, `undoWrittenAt`, the 24-hour
window, "joined on the day" and the completion record by the counted time),
tested in the rules suite. A client with the old rules still works: the
check off is refused with a phone time and sent again without one (counted
on arrival, as before), so the order is safe either way; rules first is
still the order, so the first offline check offs already count.

Going live, rules first, from a checkout of the release branch on the Mac
(`daily-dose/`), with a backup of the live release as for Volume Three and
Desert island:

1. Back up the live rules and the fragment now live (that of commit
   772bc9b, Desert island, the last rules deployed; `update-rules.mjs`
   stops if that fragment is not found exactly once in the live rules):
   `cd ~/common/projects/daily-dose/rules-backups && node fetch-live.mjs
   firestore-before-backdate-YYYY-MM-DD.rules && git -C
   ~/common/projects/skallinen.github.io show
   772bc9b:daily-dose/firestore/daily-dose.rules >
   firestore-before-backdate-YYYY-MM-DD.fragment.rules` (it prints the live
   ruleset name: note it, it is the rollback).
2. Dry run, then apply: `node scripts/update-rules.mjs
   ~/common/projects/daily-dose/rules-backups/firestore-before-backdate-YYYY-MM-DD.rules
   ~/common/projects/daily-dose/rules-backups/firestore-before-backdate-YYYY-MM-DD.fragment.rules`
   (prints `validated: true`), then the same with `--apply` (prints the new
   ruleset and the rollback). This also brings the dormant rules of "Fewer
   live connections" part B (the stamp and the one query), which allow
   only one's own rows and stay unused until its index, backfill and
   switch.
3. Push the client: `git push origin dd-release:master` (dd-release starts
   at c995282, the live master, so this is a fast-forward; its pages are
   built, `app.js?v=release-2611-1`). Check that Pages has built and the
   served `assets/app.js` matches the branch.
4. Rolling back: the client by pushing the previous one; the rules by
   releasing the rollback ruleset (or `update-rules.mjs` with the new live
   rules as the backup and this fragment as the old one, putting the 772bc9b
   fragment back). Rows written meanwhile keep `writtenAt`; the old rules
   then refuse later writes to those rows until it is removed, so roll the
   rules back only together with a cleanup, or not at all (the client
   alone can go back safely). A tab still running the old client cannot
   Mark as unread a check off made by the new one (it keeps `writtenAt` on
   an unread row, which the rules refuse); a reload fixes it.

Checked on the test bed: TESTBED.md, "Backdate check".

No background job or publication trigger is required.

Existing Firestore rows without `submittedAt` remain private, with their old
checkmarks, ratings and comments intact. No production data migration or automatic
submission occurs. Old work-level `revealedAt` fields and `gates` documents are
ignored and retained untouched; all client access to gates is denied.

Full texts are stored privately under `dailyDose/{club}/texts/{work}`, outside
GitHub and the JS bundle. They use the corrected review edition, preserving
formatting and outstanding source notes. This does not resolve editorial holds
or grant distribution rights.

**Descriptions.** Each text has a refresher of at most 280 Unicode code
points (SPEC.md, "Descriptions"), shown under the byline once the reader has
checked the text off, and as a tooltip on the title in My ranking. It is the
field `description` on `dailyDose/{club}/works/{work}`, which the existing
rules let members read only once the text is released, so no rules change was
needed and the feed brings it at no extra read. The descriptions are written
in the private editorial workspace (`descriptions.json`, text id to
description, outside this repo) and stored by
`scripts/sync-descriptions.mjs`, with the operator credential like the
podcast sync: a dry run by default, `--apply` writes only that field on the
texts whose description changed, in one commit. `client/description.mjs`
holds the limit and the checks; `test/description.test.mjs` checks the
private file too when the workspace is on the machine. The test bed seeds
the descriptions when it finds that file (or `DESCRIPTIONS=...`).

## Reactions

Finished readers can react to the club's thoughts (their own too) with one of
seven emojis, like Slack: ❤️ 👍 👆 😂 😮 😢 🤔 (see SPEC.md for why these). Under a
thought, each emoji in use shows its count, yours highlighted; tap it to take
yours back, or "React" to add one. Hover (desktop) or a long press (phone)
shows who reacted.

Data: `dailyDose/{club}/works/{work}/reactions/{uid}`, one document per member
per text, `{ on: { authorUid: ['heart', 'think'] }, last, updatedAt }`, written
with `arrayUnion` / `arrayRemove` and a merge, so each write changes only the
writer's own list for one author (`last`). Rules: read and write only for
members who have submitted their own response to that text (the same test as
reading the thoughts), only one's own document, only the seven keys without
repeats, a new reaction only on a thought that is submitted now, never a
delete. The client reads them per revealed text as it reads the thoughts (live for
today's and the cards on screen, see "Fewer live connections"). Keys and emojis live
in `client/reactions.mjs` (the rules repeat the keys; `test/reactions.test.mjs`
checks they agree).

**Rules first, or nothing shows.** The client needs the new rules fragment. Until
it is deployed, the reactions listener is refused, the client stops asking for
the session, and the thoughts show exactly as before with no reaction controls.
Deploy the fragment with `scripts/update-rules.mjs` (below).

### The count on your name

When other members react to your own thoughts, your initial next to your name
at the top shows how many reactions are new (SPEC.md defines new and looked).
Tap it to go to the thought; scrolling to the thought yourself clears it too,
per text. Data: `dailyDose/{club}/seen/{uid}`, private to its owner,
`{ works: { workId: ['reactorUid:key'] }, last, updatedAt }`, one text per
write (merge). The feed computes the count from the reactions it has already
read (today's, the two days before, the cards on screen, all after Refresh),
so it costs one extra listener (your own `seen` document) and a
write per text you look at. Until the `seen` rules are deployed, the client
keeps the record on the device only (`localStorage`); it always keeps that copy
too, and counts a reaction as seen if either copy has it.

## Podcast: each day read aloud

The club has a private podcast (RSS, one episode per day: the poem, story and
essay read in that order, with chapter times in the show notes). Its feed
address carries a private token, and this repo and `assets/app.js` are public,
so **the address is never committed or bundled.** It is stored on the programme
document as `podcast` (`feed`, `pattern`, `episodes[{day, url, duration,
chapters[{work, at}], closing}]`), which the existing rules let only admitted
members read. No rules change was needed.

The feed host sends no CORS headers, so the browser cannot read the feed.
`scripts/sync-podcast.mjs` reads it with the operator credential, matches each
chapter to the day's text by title (falling back to poem, story, essay order)
and writes the one field:

```sh
node scripts/sync-podcast.mjs 'https://.../feed.xml'           # dry run
node scripts/sync-podcast.mjs 'https://.../feed.xml' --apply   # first time
node scripts/sync-podcast.mjs --apply                          # later, reuses the stored feed
```

Re-run it after new episodes appear, for their chapter buttons. Until then the
app derives a new day's address from `pattern` and shows it (whole day, no
jumps) only after the browser has loaded the file's metadata; a missing
episode shows nothing. Where the feed is generated and hosted
(daily.pojubot.org, behind Cloudflare) is not in this repo; if that host ever
sends `Access-Control-Allow-Origin: https://1-bit-wonder.net`, the client
could read chapters itself.

In the app: each day with an episode gets a Listen button, the length, and
one button per text (Poem 0:20, Story 1:05, Essay 25:25). The reader's toolbar
has Listen/Pause for that text. One `<audio>` element lives outside `#app` in a
bar at the bottom, so re-renders never stop it; the card being read aloud is
outlined. The bar has a speed choice (0.75x, 1x, 1.25x, 1.5x, 1.75x, 2x,
2.5x, 3x; a native select, so a phone shows its own picker) at the same pitch,
kept per device in `localStorage` (`daily-dose-speed`) and set again on every
new file, play and chapter jump (`testbed/check-speed.mjs`).

While a text is open (Read now) the same bar sits at the bottom of the reader,
moved there and back in one step so the audio neither stops nor jumps. With
nothing loaded it waits, silent, at the start of the open text, and goes away
again if it was never played. Something already playing, or paused midway,
stays as it is: the bar names it, and Listen in the toolbar starts the open
text. A text that is not read aloud shows the bar only while something is
playing (`testbed/check-reader-player.mjs`). "Subscribe" under the progress lines copies the feed address
(Clipboard API, `execCommand('copy')` outside secure contexts, a prompt as the
last resort); it is also a plain link, so long-press shows the address.
Parsing and matching are tested in `test/podcast.test.mjs`.

## Build and verify

Requires Node 22.13+ for the retained local test/demo tools.

```sh
npm ci
npm test
npm run build:pages
npm run test:rules
```

The rules suite requires a Firestore emulator at `127.0.0.1:8189`, project
`demo-daily-dose`. It tests actual Firebase allow/deny decisions plus the
browser's Firestore adapter. No real club data is used in those tests.

`build:pages` generates the tracked root `index.html` and `assets/app.js`.
Push those and the source under the website repo's `daily-dose/` directory;
GitHub Pages publishes the site. Do not serve `public/index.html` directly:
that separate entrypoint is for the legacy Node/demo harness.

The local Node demo remains available with `npm run build`, `npm run demo`
and `npm run test:e2e`. It requires the separately provisioned private
`data/anthology.json`. From the full editorial workspace, generate it with
`.venv/bin/python webapp/export_anthology.py`. The demo uses fictional people
and in-memory storage, never the production Firebase database.

## Firebase deployment

Only `dailyDose/**` was added to the **retrieved live** rules. Existing Bookrank,
Agenda and survey rules were preserved byte-for-byte, not overwritten from a
potentially stale local template. The original release and full rules backup
remain in the private editorial workspace's ignored `data/` directory.

- `firestore/daily-dose.rules`: the isolated production rule fragment.
- `scripts/deploy-rules.mjs`: validates, checks the live backup and appends that
  fragment; `--apply` performs deployment. It refuses a changed live baseline or
  a second append. Subsequent updates need a newly reviewed live baseline.
- `scripts/update-rules.mjs FULL_BACKUP OLD_FRAGMENT [--apply]`: validates and
  replaces exactly the inspected Daily Dose fragment in unchanged live rules.
  Rules for other apps are preserved byte-for-byte; concurrent releases abort.
- `scripts/seed-firestore.mjs`: prepares the BBC programme and 150 sanitised
  texts; `--apply` commits 451 create-only documents atomically. Existing data
  causes the entire operation to abort. Never overwrite a programme to redeploy.
- `scripts/seed-volume-three.mjs`: adds Volume Three (Days 51 to 75) to the
  running programme from the private export (`webapp/export_volume3.py` in the
  workspace, `webapp/data/volume-3.json`) and `descriptions.json`. Dry run by
  default (`--out FILE` keeps the plan); `--apply` commits 151 writes at once:
  75 create-only works (with description, openAt, closeAt), 75 create-only
  texts, and the programme's `boundaries` (51 to 76) and `dayWorkIds` (50 to
  75) under an update mask and an update-time precondition. Nothing of Days 1
  to 50 is written. The plan is `scripts/volume-three.mjs` (tested in
  `test/volumes.test.mjs`); the test bed uses it with `VOLUME3=1`
  (`DAY1_OFFSET=52` makes today Day 53).
- `scripts/seed-volume-four.mjs`: adds Volume Four (Days 76 to 100) the same
  way, from `webapp/data/volume-4.json` (`webapp/export_volume4.py`) and
  `descriptions.json`: 151 writes, `boundaries` 76 to 101, `dayWorkIds` 75 to
  100, nothing of Days 1 to 75 written. Both plans are
  `scripts/volume-plan.mjs` (`volume-three.mjs`, `volume-four.mjs` name the
  volume); the test bed uses it with `VOLUME3=1 VOLUME4=1`
  (`DAY1_OFFSET=77` makes today Day 78).
- `scripts/seed-volume-five.mjs`: adds Volume Five (Days 101 to 125) the same
  way, all at once or the next few days at a time (1 + 6 writes a day), from
  `webapp/data/volume-5.json` (`bin/export-volume-5.sh` in the editorial
  workspace) and `descriptions.json`. Test bed: `VOLUME5=...`, see TESTBED.md.

### Own pace and invitations

The rules here are those of the new app (`daily-dose-app/backend/daily-dose.rules`; change them
there and copy them here). They allow this client everything it did before, and add people who
join by invitation. `firestore-test/before-own-pace.rules` is the fragment they replaced, for the
tests. Going live and back, step by step: `daily-dose-app/docs/go-live-own-pace.md`. This client's
part is the question about earlier thoughts (SPEC.md, "Your earlier thoughts"); it may be pushed
before or after the rules, and asks nothing until the migration has run.

### The volumes in the grids

`VOLUMES` in `client/volumes.mjs` is the one list the day seal, the grids, the
axis and the legend are drawn from: Volume One is Days 1 to 25, Volume Two Days 26
to 50, and so on. A narrow gap stands before Days 26, 51, 76 and 101, and a
programme shows only the volumes it reaches. Volume One keeps the original colours
(green cells, rust seal, grey axis numbers); Volume Two is ochre (`--v2` in
`public/style.css`). Until 20.12.2026 Days 1 to 50 were drawn as one block without
a name. Client only: no rules, seed or stored data change. Going live: `git push
origin daily-dose-volumes-1-2:master` (a fast-forward from 9175663;
`app.js?v=volumes-1-2-1`). Rolling back: push a revert of the branch's commits.

### Volume Three

The client takes the programme's length from `boundaries` (`client/volumes.mjs`),
so it shows 50 days until the seed runs and 75 after. The grids draw Days 51 to
75 in slate blue after a narrow gap, under a "Volume Three" band; the Stars view
keeps the rust scale on rated cells. The rules allow 225 texts in completions,
seen and rankings (was 150); deploy them with `scripts/update-rules.mjs` before
anyone can check off a 151st text, that is before Day 51.

### Volume Four

Days 76 to 100; Day 76 opens 10.12.2026 00:00 Helsinki, Day 100 closes at the
midnight after 3.1.2027. As for Volume Three, the client shows 75 days until the
seed runs and 100 after. Its columns are plum after a second narrow gap, under
a "Volume Four" band (on a phone the bands read "Vol. 3" and "Vol. 4"); the
seal turns plum on its days. The welcome page says a hundred days and 300
readings. The rules allow 300 texts in completions, seen and rankings (was
225): a member who has checked off all 225 texts of Days 1 to 75 is refused
the 226th under the old rules, so the rules go first.

Going live, from this branch on the Mac (`daily-dose/`), in this order:

1. Rules. Backup taken 5.12.2026 (live ruleset d20dd008, which holds the
   fragment of master 69cb903 exactly once):
   `~/common/projects/daily-dose/rules-backups/firestore-before-volume-four-2026-12-05.rules`
   and `.fragment.rules`. Refresh the operator login (`npx -y
   firebase-tools@15.23.0 projects:list`), then `node scripts/update-rules.mjs
   <backup> <fragment>` (dry run, `validated: true`, run 5.12.) and the same
   with `--apply` (prints the new ruleset and the rollback, d20dd008). If the
   live rules changed since the backup, it stops: take a new backup first.
2. Seed: `node scripts/seed-volume-four.mjs` (dry run; 5.12.2026: 151 writes,
   225 to 300 works, 75 to 100 days, nothing old written, saved as
   `output/volume-4-webapp-dry-run-2026-12-05.json` in the workspace), then
   `--apply`, before Day 76 (10.12. 00:00 Helsinki).
3. Push the client: `git push origin daily-dose-volume-4:master` from the VM
   (a fast-forward from 69cb903; `app.js?v=volume-four-1`). Pushing first is
   harmless too: the length comes from `boundaries`.
4. Rolling back: the client by pushing 69cb903; the rules by releasing
   d20dd008. The seed is create-only and has no undo script, but nobody can
   read the new texts before Day 76 opens.

### Volume Five

Days 101 to 125; Day 101 opens 4.1.2027 00:00 Helsinki, Day 125 closes at the
midnight after 28.1.2027. Each day's texts are locked by the rules until that
day's own midnight. Columns and seal are teal, after a third narrow gap, under
a "Volume Five" band; past 100 days the axis is marked every 20. The welcome
page says 125 days and 375 readings. The rules allow 375 texts in completions,
seen and rankings (was 300): under the old rules a member who has checked off
all 300 is refused the 301st, so the rules go first and the seed refuses
`--apply` until they are live.

The days can be stored in parts (101 to 109 first, say): the app then shows
109 days, and the next run adds from Day 110. A gap is refused, and so is a day
whose midnight has passed.

**Live since 20.12.2026.** Rules 13:54 (ruleset 24572c17-ce0f-4220-9cf0-8e62c65ffbb4,
before it 4d9da14f-db4d-408f-8c0f-446290d3e2cf), seed 13:54 (151 writes, all 25 days;
read back: 375 texts, 125 days, no older work or text touched), client with the
commit that added this line. The live rules, asked with a mocked member, refuse Day
101 until 4.1.2027 00:00 Helsinki. The steps as they were run:

Going live, in this order. Steps 2 and 3 on the Mac, in this branch's
`daily-dose/`; steps 1 and 4 from the VM.

1. Texts, in `~/common/projects/daily-dose` (on the VM): `bin/export-volume-5.sh`
   (or `--days 101-109`). It refuses a day without text, description or a
   passed proofreading; a pass with a doubt added needs Sami's answer and then
   `--accept 103-story`. It backs up `descriptions.json` before adding to it.
   `--trial DIR` makes the same export for a dry run only.
   Between this and step 3 `scripts/sync-descriptions.mjs` refuses to run (it
   finds descriptions of texts not stored yet).
2. Rules. Backup taken 20.12.2026 (live ruleset 4d9da14f, which holds the
   fragment of master c48dca0 exactly once):
   `~/common/projects/daily-dose/rules-backups/firestore-before-volume-five-2026-12-20.rules`
   and `.fragment.rules`. Refresh the operator login (`npx -y
   firebase-tools@15.23.0 projects:list`), then `node scripts/update-rules.mjs
   <backup> <fragment>` (dry run, `validated: true`, run 20.12.) and the same
   with `--apply`. If the live rules changed since, it stops: take a new backup.
3. Seed: `node scripts/seed-volume-five.mjs` (dry run), then `--apply`, before
   Day 101 (4.1.2027 00:00 Helsinki). Dry runs of 20.12. against the live
   programme with the real texts (a trial export): 151 writes for all 25 days, 55 for Days
   101 to 109, nothing old written.
4. Push the client: `git push origin daily-dose-volume-5:master` (a
   fast-forward from c48dca0; `app.js?v=volume-five-1`).
5. Rolling back: the client by pushing a revert of this branch's commits; the
   rules with `node scripts/release-ruleset.mjs 4d9da14f-db4d-408f-8c0f-446290d3e2cf`
   (dry run, then `--apply`), only before anyone has checked off a 301st text.
   The seed is create-only and has no undo script, but nobody can read the new
   texts before their day.
- `scripts/backfill-read-uids.mjs`: stamps the response rows with their owner
  and club (`uid`, `club`) for the one query of "Fewer live connections", and
  holds its switch (`--enable`, `--disable`) and its undo (`--remove`). Dry run
  by default. It reads and writes those two fields only. `EMULATOR=host:port
  PROJECT=demo-... CLUB=...` points it at an emulator (the rules suite and the
  test bed use it so).
- `firestore/daily-dose.indexes.json`: the composite index the one query of "Fewer live
  connections" needs (see above for how to create it; not created while the query is off). The
  new app's four are in `daily-dose-app/backend/indexes.json`.
- `scripts/firebase-operator.mjs`: local operator tooling using the existing
  Firebase CLI credential in memory. It is not imported into the browser bundle.

Do not commit `data/`, `.env`, credentials, print files or raw anthology files.
Firebase's public web configuration is an app identifier, not an admin key.
The existing authorised domain `1-bit-wonder.net` is reused.

The local Node/demo dependency tree still reports eight moderate Firebase Admin
transitive audit findings (GHSA-w5hq-g745-h8pq); Firebase Admin is not in the
deployed browser bundle. Review that upgrade before using the legacy Node server
for production. The live app uses the Firebase web SDK and the deployed rules.

See [SPEC.md](SPEC.md) for the reading contract.
