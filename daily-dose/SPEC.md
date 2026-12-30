# Daily Dose companion

See [README.md](README.md) for operation and integration.

Production uses GitHub Pages and direct Firebase Auth/Firestore, like Bookrank
and Family Agenda. Node/SQLite is retained only as a local demo/test harness.

- Same Google identity and existing Bookrank club membership; no new signup.
- Only the separately provisioned organiser selects Day 1 and the IANA timezone.
  Fifty calendar days follow. Scheduling freezes when the programme starts.
- Released days appear newest first; each contains poem, story and essay.
  Future texts remain inaccessible. Missed days remain readable.
- Opening a text records private progress, not a completed read or submission.
  The reader remembers the scroll position per text on the device.
  There is no shared group to join, no withdrawal, and nobody blocks anyone else.
- Check off as read records server time, and beside it the time the check off
  was made on the phone, which the server accepts only within 24 hours before
  its own time and never after it ("Counted when it was done" below). A
  checkmark counts at its phone time when it has one, else at the server time:
  on the assigned local day is on time; later is catch-up. No other client
  timestamps, and no backdating beyond that window.
- To unlock responses for a text, complete it, select an integer 0–5-star rating,
  write a nonblank thought of at most 140 Unicode code points and explicitly
  choose “Finish & reveal”. Zero counts; an absent rating does not.
  A longer thought is not cut: the box keeps it (on this device only), the
  count turns red, and both the hint above the button and the hint under the
  card say to shorten it; neither says the text is ready to finish.
- Before submission only one's own response is readable. Afterwards only other
  submitted responses for the same text are readable. This is enforced by
  Firestore, including direct reads and queries, not just hidden by the UI.
  The organiser has no bypass to responses or drafts; organiser access is limited
  to completion records. Midnight and other people's progress are irrelevant.
- Shared views contain submitted reader names, completion times, on-the-day/catch-up
  status, individual ratings, rating average/count and comments, newest first
  submission first. Edits never reorder the list; an edited comment says "edited".
  Other people's drafts, partial checkmarks and private progress are excluded.
- Reactions, as in Slack: under each shared thought (one's own included), a
  reader who can see it may add or remove their own reactions from a fixed set
  of seven, no free emoji picker: ❤️ heart (loved it), 👍 thumbs up (agree),
  👆 this (this, exactly: Slack's pointing finger),
  😂 laughing, 😮 surprised, 😢 moved, 🤔 made me think. Chosen for reading:
  what a text or a thought did to you, not just approval. Each emoji in use
  shows its count; one's own are highlighted and a tap takes them back;
  hovering or a long press shows who reacted (display names, "you" last).
  "React" opens the seven (one row from 390 px; rows of four and three at
  360 px). Reactions follow the thoughts' privacy exactly: only
  members who have submitted their own response to that text can read or add
  them (Firestore-enforced), and Mark as unread hides them again with the
  thoughts. A reaction can be added only to a thought that is currently
  submitted; removing one's own is always possible. Only current members count.
  Stored per text and reacting member (`works/{work}/reactions/{uid}`:
  `on` = author uid to a list of keys), so nobody can write another's.
  If the deployed rules predate reactions, the thoughts show without them.
- New reactions to your thoughts: your initial sits next to your name at the
  top; when other members have reacted to your own thoughts since you last
  looked, it becomes a button with the count on its corner (9+ above nine),
  labelled for screen readers "3 new reactions to your thoughts".
  What counts as new: a reaction (one member, one emoji) by another current
  member that is on your thought now and was not there when you last looked at
  that text. Your own reactions never count. The count is taken from the
  reactions as they are now, so a reaction taken back leaves no count behind
  (and one taken back and added again after you looked is not new again).
  Only texts you have finished count, as only those show reactions.
  What looking means, per text: your thought on that text was on screen (at
  least 60% of it, for a second, with the reader closed), or the count took you
  there. Opening the feed alone clears nothing. Your thought says "2 new
  reactions" under your name until the card is next redrawn.
  Tapping the count opens the newest day's text with news (switching to All
  readings or leaving the Organiser page if needed), scrolls your thought into
  view, moves focus to it, marks that text as looked at and says which text in
  a message. With news on several texts, each tap leads to the next.
  Stored per member as `seen/{uid}`: `works` = text id to the list of reactions
  ("reactorUid:key") on your thought when you last looked. Only you can read or
  write it, one text per write, at most 600 per text (Firestore-enforced). It
  follows your account across devices; this device also keeps a copy, and a
  reaction seen in either is not new. Until the rules for `seen` are deployed,
  the device copy alone is used. Cost: no extra reads of reactions (the feed
  already reads them with the thoughts), one listener on your own
  `seen` document, one write per text you look at while it has news.
- Timing words: "on the day" = checked off on the text's own date in the club's
  timezone; "catch-up" = checked off later. Used everywhere, defined in "How it works".
- Unsent thoughts are saved as they are typed: before submission to the private
  row (a private draft that follows the account), after submission on the device
  only until "Save changes". One rule after submission: a new star choice also
  waits for "Save changes" (kept on the device until then); before submission,
  stars save privately at once, with Undo. Zero stars is a separate choice below
  the rating status, never next to the stars.
- "Continue reading" reopens a text where it was left (saved while reading, on
  Close, Back, Escape, hiding the page and reload); a reload while reading reopens
  the reader. Filters replace the history entry; phone Back closes the reader or
  an open question before it changes anything behind them.
- The organiser sees an Organiser page: the roster, the start date and timezone
  (read-only once started), and who has checked each released text off and when
  (on the day or catch-up). Nothing else: no ratings, thoughts, drafts or reader
  progress. This comes from a per-member completion record
  (`completions/{uid}`: text id to checkmark time) written with each checkmark and
  cleared by "Mark as unread"; rules accept only values equal to the owner's own
  private row, and only the owner and the organiser may read it. Members are told
  in "How it works" that the organiser can see who has checked texts off.
  The roster shows each member as a grid, like GitHub contributions: one column
  per day (50; 75 once Volume Three is stored, 100 once Volume Four is, up to 125
  once Volume Five is). Every volume is 25 days under a band with its name, parted
  from the one before by a narrow gap, in its own colour: Volume One (Days 1 to
  25) green, Volume Two (Days 26 to 50) ochre, Volume Three (Days 51 to 75) slate
  blue, Volume Four (Days 76 to 100) plum, Volume Five (Days 101 to 125) teal. The
  legend names each volume; the day seal takes its colour from Volume Two on.
  Rows are P (poem), S (story), E (essay). In Volume One dark green = checked off
  on the day, light green = catch-up, white with an outline = not checked off (a
  past day or today), grey = a coming day; the other volumes have the same four
  shades of their colour. Same checkmark times
  and the same on the day test as the rest of the page; the text "n of m
  checked off" stays beside the name.
  A switch above the roster, "Checked off" / "Stars", turns the same grid into
  the stars each member gave (0 to 5, pale to dark rust), but only on texts the
  viewer has finished and revealed themselves: the ratings any finished member
  already sees under that text, taken from the viewer's own feed. A text the
  viewer has not finished is a dark grey "you have not finished it" cell, so
  the organiser learns no rating a member would not. Beside each name: "n
  ratings you can see, average x.x". The choice is kept on the device.
  Hovering a released cell names the text and its author (title, "by", author).
  Each member sees the same grid for themselves (same legend and key) in the
  progress strip near the top of the reading page, under "Today: n of 3 read",
  from their own checkmarks in the feed; it updates as they check texts off.
  The same "Checked off" / "Stars" switch sits above it. Stars colours each
  text the member has finished by the stars they gave it (same 0 to 5 scale);
  any other released text is "no stars yet". Their own stars are never hidden
  from them, so there is no locked cell. The choice is kept on the device,
  apart from the roster's.
- My ranking, as in Bookrank. Organiser-only for now: shown only to programme
  organisers (`organizerUids`); other members see nothing of it. A private list
  of every text the organiser has checked off and rated (whole stars 0 to 5,
  submitted or still a private draft), opened from "My ranking" in the
  progress strip (address `#ranking`), with "Back to readings".
  Until the list has been saved once, the 5-star texts come first, then the 4s
  and so on down to 0; inside a star group the order is random, fixed per
  member (it does not reshuffle on a reload or another device). They drag a
  text by its handle anywhere in the list, across star groups too, with a
  finger or a mouse; on the keyboard, arrow keys on the handle move it one
  place. The list saves itself half a second after the last move ("Saving…",
  "Saved").
  Each text shows a ranked score from its place, on Bookrank's bell curve
  (Bookrank `docs/contexts/ranking/scoring.md` section 1: midpoint quantiles,
  probit by Abramowitz & Stegun 26.2.23) but from 2 to 5 instead of 1 to 5:
  score(i, n) = 2 + 3 (z(i) - z_min) / (z_max - z_min), position i from 0 at the
  top, with probit(0.5) = 0 exactly. The top is 5.0, the bottom 2.0, a list of
  one 3.5, shown with one decimal. Because the curve is symmetric, the scores
  average exactly 3.5 for every list length. Scores are never stored, only the
  order. Each rated card also says "Your ranking: ★ 3.7, 4th of 12".
  The ranking sets the stars. Saving the list (after a drag or a keyboard move,
  or with "Save ranking") makes each text's rating its ranked score rounded to
  the nearest whole star, halves up (3.5 becomes 4), so 2 to 5 stars. It is
  written exactly as a star change is (the same "rate" write as "Save changes"
  after finishing, or a star tap before), so the other finished readers, the
  average, the Stars grids and the organiser's roster all see the new whole
  stars. Only texts whose whole stars change are written. So every text in a
  saved list has 2 to 5 stars: a 0 or 1-star text becomes at least 2; the view
  says so in one line. Opening the list never writes anything: "Save ranking"
  appears, with how many ratings it would change, while the list's stars and
  the ratings differ.
  A text rated after the list was saved goes below the last ranked text with
  as many stars or more (the bottom of its star group), so the starting rule
  keeps holding; it keeps the stars it was given until the list is next saved.
  A text whose rating is removed, or that is marked as unread, drops out.
  Stored as `rankings/{uid}`: `order` = the list of text ids, top first, and
  `updatedAt`. Only the owner reads or writes it, the organiser's own document
  included (nobody reads anyone else's); at most 375 ids, no repeats
  (Firestore-enforced). The rating writes use the existing rules for one's own
  row. Until the `rankings` rules are deployed, the order is kept on this
  device only; the device always keeps a copy, used when the account copy is
  unavailable. Cost: one listener on one's own document; per save, one write
  for the order and one per text whose stars change.
- Desert island, a ranking game for every member (not only organisers), opened
  from "Desert island" in the progress strip (address `#desert-island`), with
  "Back to readings". It shows two texts the member has checked off, side by
  side (stacked on a phone): type, day, title, author, country and year
  ("United States · 1961", as the reader's byline). Each card shows the text's
  description open below its button (Sami 17.12.2026: "keep the description
  open"); it sits outside the button, so a tap on it never chooses: only the
  card's own button does. The results list has an ⓘ by each title, as on My
  ranking, and the country and year in brackets after the author.
  The question: "Which one would you take to a desert island?" A tap on a card
  chooses it; "Skip, I cannot decide" records nothing and shows another pair;
  "Undo last choice" takes the newest choice back and shows that pair again.
  At least two checked-off texts are needed. Each member sees only their own
  choices and results. "How this works", closed until opened (like "How it
  works" on the reading page), says in plain words what a choice does, that
  every text starts equal, that the ranking comes from all the choices
  together, what the likely star range means, that the game never changes
  one's stars, and that nobody else, the organiser included, sees the choices.
  The model is a Bayesian Bradley-Terry: each text has a strength theta_i with
  the same prior for every text, theta_i ~ N(0, 1), independent (flat: the
  member's stars play no part), and a choice of i over j has the likelihood
  P(i over j) = logistic(theta_i - theta_j). Every choice is one more
  observation. The posterior is fitted afresh from the whole history (so the
  order of the choices does not matter): Newton's method to the most probable
  strengths, then the Laplace approximation (a normal with the inverse Hessian
  as covariance). A text no longer checked off drops out; its old choices stay
  stored but do not count while it is out.
  The next pair is chosen actively: each pair is worth the variance its answer
  is expected to remove from the gap between the two, q v^2 / (1 + q v), with
  q = p (1 - p), p = P(i over j) at the posterior mean and v the posterior
  variance of theta_i - theta_j. So uncertain, informative pairs come first and
  a text with few comparisons (a wide posterior) comes up soon. The pick is
  random among the best eight, in proportion to worth, and never the pair just
  shown (unless it is the only one).
  "Results" lists the texts by posterior mean, each with suggested stars from
  its place on My ranking's bell curve stretched to 1 to 5 instead of 2 to 5:
  stars = round(1 + 4 (z(i) - z_min) / (z_max - z_min)), halves up, so the top
  gets 5, the bottom 1, the middle 3 (texts with equal means share their mean
  place, so with no choices every text gets 3). Beside them: the member's own
  current stars, the likely range (the middle 80 % of 400 draws from the
  posterior, each draw ranked and mapped the same way; seeded by the member and
  the history, so it does not change between redraws), the strength with its
  posterior SD, and how many choices and wins. A line above says how many
  choices count and how settled the list is (texts with a single likely star,
  the mean width of the ranges). Desert island never writes a rating: there is
  no apply button, the stars are only suggested.
  Stored as `desertIsland/{uid}`: `choices` = the list of { w: chosen text id,
  l: the other, at: the client's time in ms }, oldest first, and `updatedAt`.
  Only the owner reads or writes it (the organiser has no bypass); at most 5000
  choices (the newest are kept); the newest choice must be in shape (two
  different text ids, an integer time), as rules cannot check every entry;
  the client validates them all (Firestore-enforced where it can be). Until
  the rules are deployed, the choices are kept on this device only; the device
  always keeps a copy, used when the account copy is unavailable. Cost: one
  listener on one's own document; one write of the whole list half a second
  after the last choice (a skip writes nothing). Computing takes a
  few to tens of milliseconds in the browser (225 texts and 2000 choices:
  about 60 ms), once per history.
- Descriptions: each text has a short description, a refresher of at most
  280 Unicode code points (one tweet) on what it is about and what stands
  out, in English like the texts, written from the text itself. It is shown
  only to a reader who has checked the text off: on the reading page, under
  the byline of the text's card, from the moment of the checkmark (Mark as
  unread hides it again); behind an ⓘ on Desert island's cards and results;
  and on My ranking as a tooltip on each text's
  title (marked ⓘ), so the list stays one line per text. The tooltip shows
  on hover or keyboard focus, and a tap on the title opens it on a phone
  and closes it again (as do Escape, a tap elsewhere, another title or a
  drag); the drag handle stays the only way to start a drag. A text without
  a description shows neither. The description is part of the text's
  private record (`works/{work}.description`), so, like the text, members can
  read it only once the text is released; nobody can read a coming text's
  description. Before the checkmark it is hidden by the app, not by the rules
  (a member could read a released text's description early with developer
  tools; it gives away no more than the text, which they can already open).
  Descriptions and texts are never in the public repository.
- Fewer live connections (15.11.2026). Why: the page kept about three live
  Firestore listeners per released text (one's own row, the club's responses,
  the reactions): 477 on Day 53. Whenever they all started at once (a load,
  the network coming back, the page shown again) the first save waited behind
  them, and typing and Finish & reveal got slower day by day on a phone. Now
  the page listens only where a member can see the difference.
  Part A, the club's responses and the reactions (the thoughts, stars,
  finished readers and emojis under a text one has finished):
  - Live, as before: the texts of the current day; every text whose card is
    on screen (from 200 px before it scrolls in until it has scrolled out)
    or whose text is open in the reader.
  - Every other finished text: no listener. Since 25.11.2026 ("Today
    first" below) only the two days before today are fetched when the page
    loads; the older ones are fetched when their card comes on screen (it
    turns live within about a second and its card is redrawn in place if
    anything changed) and when Refresh is chosen (all of them, and the
    message "Up to date" waits for that). After the page was hidden for
    five minutes or more, the two days before today are fetched again in
    the background (the feed on screen is served at once from what the
    page has, then redrawn where anything changed); older texts are not.
  - One's own action on a text that is not live (a reaction, Save changes)
    shows at once, as before: the next feed reads that text again.
  Decisions, feature by feature (every reader of these data across texts):
  - The cards of the feed: live for today and on screen, one fetch for the
    rest. Reason: nobody reads a card that is not on screen.
  - The count on your name: live for today's texts and those on screen;
    since 25.11.2026 the two days before today are fetched at load and
    after a return, older texts only when their card has been on screen
    or after Refresh ("Today first"). Reason: reactions are stored per
    text and reacting member, so no single query can ask for "reactions
    to me"; the only way to keep the count right on every text is to read
    every text, which is the thing being removed. The count is right at
    once for today's texts, at every load and return for the two days
    before, and on every text after Refresh.
  - The organiser's roster, Stars view (the stars the others gave, from the
    viewer's own feed): the same data. Opening the Stars view fetches once
    every finished text the page has not read yet; its cells show as
    loading until then.
  - One's own grid (Checked off and Stars), "Today: n of 3 read", the Unread
    count, My ranking and Desert island read only one's own rows and one's
    own documents: they stay live on every text.
  - The Organiser page's checkmarks were already one fetch per opening.
    There are no other views across texts (no themes or summary pages).
  What a member can see differently, and nothing else: on an older text
  that is not on screen, another member's new thought, edited thought,
  changed stars, new finished reader ("Finished: n on the day") or reaction
  used to appear within 30 seconds; it now appears when the card comes on
  screen or on Refresh (and, for the two days before today, on a reload
  or on returning after five minutes). The same holds for the count on
  one's name when the reaction is to a thought on an older text.
  Unchanged: the reveal gate (Firestore decides, per text, exactly as
  before; a fetch asks the same query a listener did), the fallbacks when
  access is lost (another tab marked the text unread: the fetch is refused,
  the page reads one's own row again and locks the card) and when the
  deployed rules do not know reactions.
  Part B, one's own rows in one query instead of a listener per text. A row
  carries its owner and club (`uid`, `club`: "the stamp"), written by the
  client on every create and update once the switch is on, and by
  `scripts/backfill-read-uids.mjs` for the rows that exist. The query is the
  collection group `reads` where `uid` is the asker and `club` the club;
  rules allow it only with both equalities, only for the asker's own uid and
  only for a current member of that club (Firestore-enforced; it returns
  the asker's own drafts, which were always theirs to read, and never
  anyone else's row: only the owner can write a row's stamp and only as the
  row's own uid and club). A stamped row stays stamped. It needs the
  composite index in `firestore/daily-dose.indexes.json`.
  The client uses the query only when the programme says so (`readsByUid:
  true` on `dailyDose/{club}`, set by the backfill script's `--enable`) and
  Firestore accepts it; otherwise, or when it is refused or fails (older
  rules, no index yet), it keeps to a listener per text and writes no stamp.
  With the query on, a text missing from it is asked once by its own
  listener, which closes when there is no row and stays only for a row
  without the stamp (written by a page still running older code), so
  nothing is missed whatever the order of deployment. So the order is:
  client, rules and index, backfill, switch; each step works without the
  next, and the switch can be turned off again. The old rules refuse a
  stamped row, so once rows are stamped the rules must not go back before
  the stamps are removed (`--disable`, then `--remove`).
  Measured on the test bed (Day 53, a member who has finished every earlier
  text, WebKit at phone size, 15.11.2026): 477 listeners open after a load
  before; 165 with part A; 7 with parts A and B at the top of the page, 15
  with today's poem finished and an old card on screen.
- Today first (25.11.2026). Why: at Day 61 a load, or a return after five
  minutes away, still asked Firestore about 550 questions (one's own row,
  the club's responses and the reactions, for each of 183 texts, the last
  two only after the first had answered), and the page drew nothing until
  every text had answered: 14 s on a phone-like network (4x CPU, 150 ms,
  1.6 Mbit/s, test bed) for a club shaped like the real one, 22 s for a
  busy one. Now the page asks for what is on screen first and the rest on
  demand.
  - The page is drawn as soon as today's texts and the two days before are
    ready, their cards complete (one's own row, the club's thoughts, the
    reactions). The older days follow below once one's own rows for them
    have arrived (a second or two); until then the page ends with "Loading
    earlier days…", the grids draw those days as loading (an outlined pale
    cell), "n older texts waiting" says "Loading your earlier days…" and the
    Unread filter shows no count. Nothing counted over all texts is shown
    from part of them: My ranking and Desert island say "Loading your
    texts…" until all are in. A reload while reading, or a page opened on
    My ranking, Desert island or the Organiser page, waits for every text
    as before.
  - One's own rows are read for every text, as before (a listener each, or
    the one query of part B), so checkmarks, one's own stars, thoughts and
    drafts, the grid, "Today: n of 3 read", the Unread count, My ranking
    and Desert island are exactly as before once the page is complete.
  - The club's responses and the reactions on a finished text, by day:
    today's are live (as before); the two days before today are fetched
    once at load, again on Refresh and after a return (in the background);
    an older text is read only when its card comes on screen (it then turns
    live, as in part A), when Refresh is chosen, when the organiser opens
    the roster's Stars view (once, the texts not read yet), or after one's
    own action on it (a reaction, Save changes, Finish & reveal). Until
    then its card shows "Loading the club's thoughts…" where the thoughts
    go; a card that has been read keeps what it showed when it scrolled
    away, until it comes on screen again. Own row first, then the
    responses and the reactions together (they were one after the other).
  - Unchanged: the reveal rule and the rules (each read asks exactly the
    query it asked before, so Firestore decides as before), the data, the
    fallbacks (access lost on another tab, rules without reactions).
  - What a member can see differently: an older card scrolled to quickly
    shows "Loading the club's thoughts…" for about a second on a phone;
    the count on one's name counts reactions on today's texts, the two
    days before, the cards one has had on screen since the page loaded,
    and, after Refresh, every text, so a reaction to a thought of one's
    own on an older text shows only once that card has been on screen or
    after Refresh (it used to show after a reload or a return).
- Redraw only what changed (25.11.2026). The 30-second refresh, the
  background fetch after a return, a card coming on screen and closing the
  reader used to draw every card again (0.5 to 0.8 s of frozen page at 4x
  CPU on Day 61, test bed). Now each card is compared with what is on the
  page and redrawn in place only when it differs (focus, the caret and open
  details survive, as with any one-card redraw); when nothing changed,
  nothing is touched. The card being typed in (focus in a text field
  inside it) is left as it is and brought up to date by a later refresh.
  The whole page is drawn again only when its outline changes (a new day
  at midnight, another filter, a card the filter now shows or hides), and
  not while someone is typing (it waits for a later refresh). The earlier
  days of "Today first" are added below the cards already there, a few
  days at a time, without touching them. Thought boxes are sized in one
  pass (all heights read, then all set), not one layout per box.
- Own rows on demand (26.11.2026). Why: after "Today first" a load, or a
  return after five minutes away, still opened one listener per released
  text for one's own row (183 of 205 requests at Day 61), and the first
  save after a return waited about 2.5 s behind them. Now the page reads
  one's own rows only where it shows or needs what only the row holds.
  Decision (26.11.2026, Sami approved the step at 09:19): read the
  checkmarks from the one completion record (`completions/{uid}`: text id
  to checkmark time, written with every checkmark since Day 1, readable
  only by its owner and the organiser) instead of the rows. Alternative not
  taken: part B (one query on the stamped rows, above), already built
  behind its switch, because its backfill makes the rules one-way. No
  rules, index or data change.
  - One listener on one's own completion record. From it come, for every
    text: checked off or not, the time, on the day or catch-up. So the
    progress counts, "Today: n of 3 read", "n older texts waiting", the
    Unread filter and its count, the Checked off grid and Desert island's
    pool are exactly as before, with no row read.
  - One's own row is read (a listener) for today's texts, the two days
    before (their cards are drawn complete first, as in Today first), every
    card on screen (as in part A: from 200 px before it scrolls in), the
    text open in the reader, and every text with an unsent thought or stars
    kept on this device (so the draft comes back as before). A card that
    leaves the screen keeps the row it showed, without a listener; that
    copy is dropped when the record says its checkmark changed (another
    device), and the card is then drawn from the record again.
  - Every other card is drawn from the record: title, byline, the read
    button and, if checked off, "Checked off on the day" or "as catch-up";
    where the stars, the thought and the club's thoughts go it says
    "Loading your response…" until the card comes on screen (about a
    second on a phone). It has no buttons that need the row (Mark as
    unread, stars, the thought) until then.
  - Views that need every text's own stars read every row once (a fetch
    each, kept, no listener), showing "Loading your texts…" until then: My
    ranking, Desert island (its results show one's own stars), the member's
    own Stars grid (cells loading), the organiser's Stars roster (as
    before, which also reads the club data it lacks) and Refresh (which
    also makes the count on one's name cover every text, as before). My
    ranking is organiser-only and its line on each card ("Your ranking: ★
    3.7, 4th of 12") needs every rating, so the organiser's page reads
    every row once in the background after the first draw (fetches, no
    listeners, so a return does not reopen them); until then the line waits.
  - A row written on a text without a listener (a ranking save sets the
    stars of texts off screen) is read once after the write and kept, so
    the new stars show at once.
  - The repair of the record (rows from before it existed, or written by an
    older client): every row the page reads is compared with the record
    once per page and the record is corrected from it, as before (the rules
    accept only the row's own value). It used to compare every row at each
    load; now only the rows read (today's, the two days before, the cards
    that came on screen, all of them after a view that reads them all). The
    record has been written with each checkmark since Day 1 (26.9.2026), so
    a gap should not exist; if one does, that text shows as not checked
    off, and counts so, until its card has been on screen once.
  - Unchanged: the reveal rule and the rules, the data, part A and Today
    first for the club's data, the fallbacks. If the record cannot be read
    (rules without it), every row is read as before. With part B switched
    on, the one query brings every row and the record is not used for them.
  - What a member sees differently: an older card scrolled to quickly shows
    "Loading your response…" for about a second; the organiser's rank line
    on cards comes a few seconds after the load; Desert island and the own
    Stars grid say "Loading your texts…" for a
    moment the first time they are opened on a page.
- The box at first paint (26.11.2026). Why: even with "Today first" the
  thought box appeared only after sign-in and Firestore had answered (3 to
  4 s on a phone-like network, longer on a bad one, never without one).
  - After every load and every change of one's own, the page keeps a copy
    of today's three cards on the device (browser storage, one copy per
    device, for the member signed in last): each card's title, author and
    other details, its description, whether it is checked off, one's own
    stars and thought, whether one has finished it; and of the earlier
    days only which texts there are (id, day, kind, title, author), for
    the grid. Never the club's thoughts, ratings or reactions, never the
    texts themselves.
  - At the next load, when that copy is of today in the club's timezone
    and the page opens on the readings (not on the reader, My ranking,
    Desert island or the Organiser page), the page draws today's cards
    from it at once, before sign-in or the network have answered, with
    the earlier days as loading ("Loading earlier days…") and the club's
    thoughts on a finished text as "Loading the club's thoughts…". The
    thought box takes keys at once. Opening a text, Refresh and the
    Organiser page say "Still connecting. Try again in a moment." until
    the page is connected.
  - When sign-in and the feed arrive, only what changed is drawn again
    ("Redraw only what changed"): the box being typed in is never
    replaced (text, focus and caret stay), and the earlier days are added
    below. If sign-in finds another member or none, the copy is dropped
    and the page starts as before. When the feed cannot be read (no
    network), the copy stays on screen and the page tries again every
    5 s, and at once when the network comes back.
  - Descriptions and titles are members-only, so the copy is removed on
    "Sign out" and whenever sign-in finds nobody or someone else. A copy
    from an earlier day is never drawn.
- Outbox for saves (26.11.2026). Why: every save is a Firestore
  transaction with a server clock check, which needs the network; on a
  bad connection a draft said "Not saved to your account yet" and a check
  off or Finish & reveal failed and went back.
  - Check off, stars (before finishing; after finishing they still wait
    for "Save changes") and Finish & reveal (and Save changes) go into an
    outbox on the device: shown at once as before, then sent in order per
    text. A write that cannot reach the server (no network, the server out
    of reach, not signed in yet) is not an error: it stays and is tried
    again after 2, 4, 8, 16 s and then every 30 s, and at once when the
    network comes back, when sign-in answers or when the page is shown
    again. Check off, stars and Finish & reveal are also kept in browser
    storage, as are Mark as unread and its Undo (so the order holds), and a
    reload or a closed tab sends them on the next load (after the earlier
    days have arrived, for a text not drawn yet). Opening a text is tried
    again but not kept.
    Drafts wait in their device copy (as before) and are sent the same
    way, after any check off or stars still waiting for that text.
  - While something waits (or a save is still under way after 5 s, which
    means it is waiting for the network), the line under the thought box
    says "Saved on this phone, sending when connected." and Finish &
    reveal says "Sharing your response…" until the server has it; the others'
    thoughts appear then. A write the server refuses (the rules, or the
    text is not checked off any more) goes back with its error, as before.
  - The server decides as before (the same transaction, the same rules)
    except for the time a check off counts at: since "Counted when it was
    done" (below), one made offline before midnight and sent after it
    counts on the day.
  - Two devices of one's own: a draft carries the thought the server had
    when it was begun on this device and when it was last typed. If the
    row now holds a different thought that is neither (saved from one's
    other device meanwhile), the newer typing wins: when this device's
    text was typed later it is written and the box says "Your other device
    saved a different thought. The one here is newer, so it is kept.";
    when the other device's was saved later it stays, it is put in the box
    (unless the box is being typed in, which makes this one the newer) and
    the box says "Your other device saved a different thought later. It is
    shown here instead." The note stays until Finish & reveal or a reload.
    Finish & reveal and Save changes are explicit: they always write their
    thought. Drafts kept by an older page carry no starting thought and
    are written as before.
- Counted when it was done (26.11.2026). Why: Sami 10:41, "can we record
  when it was written and backdate to that?" With the outbox a check off
  made offline before midnight and sent after it counted as catch-up,
  because the server timed it on arrival.
  - A check off records the time it was made on the phone, by the server
    clock as the page last measured it (the clock check at load; the
    measurement is kept on the phone, so a page opened offline has it too),
    and the outbox keeps that time with the write across a reload. The
    server stores it in the private row as `writtenAt`, beside its own time
    (`completedAt`, unchanged: always the server's). The checkmark counts at
    `writtenAt` when there is one, else at `completedAt`: on the day or
    catch-up, the count on one's name, the club's "Finished: n on the day",
    "joined on the day" for a text first opened by the check off, and the
    completion record the organiser reads (which holds the counted time).
  - The rules accept `writtenAt` only on a checked-off row, only when the
    checkmark itself is written (a new server time, or Undo of Mark as
    unread restoring the one set aside), never after the server's time and
    at most 24 hours before it. It cannot be added, moved or kept by any
    other write. Mark as unread sets it aside with the checkmark
    (`undoWrittenAt`) and Undo brings back exactly that.
  - Why 24 hours: it covers the cases that happen (a phone offline over an
    evening and a night, on a flight or at a cottage, sent the next
    morning or afternoon) and is the most a member can move a checkmark
    back by setting the phone clock back or by writing to Firestore
    directly: at most a day, so yesterday's text can be claimed "on the
    day" up to 24 hours after its midnight. Nothing else depends on it (the
    texts, the thoughts and their privacy do not), and a member could
    already check off without reading. 12 hours would refuse a check off
    made at 23:30 and sent after 11:30 the next day; a week would let the
    "on the day" mark mean little.
  - The page sends the phone time capped at the server's time (a phone
    clock running ahead counts at the server time) and none when it is
    more than 23 hours 50 minutes old (then it counts when it arrives, as
    before). If the server refuses it (rules older than the page), the
    check off is sent again without it.
  - Old rows, without `writtenAt`, count at `completedAt` as before; nothing
    is migrated. Finish & reveal needs the checkmark first, so its "on the
    day" is the checkmark's; `submittedAt` stays the server's time (it
    orders the club's thoughts).
  - Alternatives not taken: (a) trust the phone time with no bound (a
    member could mark any day "on the day"); (b) only the server time, as
    before (an offline check off before midnight is catch-up: the
    complaint); (c) the phone time replacing `completedAt` (the server's own
    time would be lost, and old checks of the rules on `completedAt ==
    request.time` would have to change everywhere); (d) bound the phone
    time by the text's day instead of a window (rules cannot see which day
    the member was offline on; a window is simple and the same for all).
- Editing a submitted response preserves its completion and submission timestamps.
  Removing required feedback revokes submission. The UI requires nonblank
  comments and a rating to submit; clearing stars is available in draft mode.
- “Mark as unread” clears completion/submission, removes the shared response and
  relocks the discussion for its owner. Rating/comment drafts are retained.
  Before finishing it acts at once with an Undo. Undo restores the original
  checkmark time (so on the day stays on the day): unread sets the cleared time
  aside in the private row (`undoCompletedAt`, and its phone time in
  `undoWrittenAt`), and rules accept restoring exactly that time within five
  minutes; a new row can never carry one.
  Previously viewed information cannot be unseen. A subsequent checkmark uses
  a new server timestamp and the reader must submit again.
- **Your earlier thoughts** (Sami, 20.12.2026). New members join by invitation, in the
  new app, and read from Day 1 at their own pace. What a member wrote before
  somebody joined stays closed to that person until the member says yes, by one tap.
  - The question stands on the reading page, above "How it works", in plain words: what
    newcomers can read anyway (what is written after they joined, once they have finished
    the text), what they cannot (the stars and thoughts from before), and that a yes can
    be taken back. "Yes, they may" stores it; "Not now" stores nothing and puts the
    question away on this device. The state and the opposite button stay under "How it
    works". Nobody has agreed by default.
  - Stored in `dailyDose/{club}/shared/roster`, `earlier.{uid}` = the server's time, or no
    entry. The rules let a member change only their own entry. Taking it back closes the
    thoughts at once.
  - Read once per sign-in (one document). Without the document (before the migration) or
    with older rules there is nothing to ask and nothing is shown.
  - While the programme says `joinByInvitation`, every write of one's own row carries the
    stamp (`uid`, `club`), because a newcomer's question for earlier thoughts finds the
    rows by it. How one's own rows are read does not change by this (`readsByUid` does that).
  - This client does not show people who joined by invitation, nor their thoughts.
- **Highlights** (Sami, 20.12.2026: "highlight in the texts like in kindle, in a way that
  we can later list the quotes"). Private to each reader. The same documents in this app
  and the new one (daily-dose-app `docs/data-contract.md`, "Highlights"), so the same
  quotes show in both.
  - In the reader: select text, then "Highlight" (a button that comes up under the
    selection). The passage is marked. Tapping a mark offers Copy, Note and Remove;
    Remove has an Undo.
  - A selection that starts or ends outside the text (in the sticky toolbar, the title
    or below the end) is taken up to that end of the text only when that end is on
    screen; otherwise no Highlight button comes up. (30.12.2026: a start outside
    the text stored the first 19,974 characters of E96.)
  - Works without a network: every change is kept on this device first
    (`daily-dose-highlights:{uid}:{club}` in localStorage, the highlights and a queue of
    unsent changes) and sent when the server can be reached; a mark waiting to be sent
    says so on the Quotes page.
  - "My quotes" in the strip under the day opens the Quotes page (`#quotes`): by text
    (in reading order) or by date (newest first). Each quote: Open (the reader at that
    place, the mark flashes), Copy (the quote, then author and title, then one's note),
    Note, Remove.
  - Stored in `dailyDose/{club}/highlights/{uid}/items/{id}`, `id` 20 random characters
    of `A-Za-z0-9_-` made on the device (so a retried create cannot make two):
    `{ v: 1, uid, club, work, day, start, end, quote, prefix, suffix, note, at,
    createdAt, updatedAt }`. `start` and `end` count characters (UTF-16 code units) in
    the text's plain text: its blocks' plain texts joined with two line breaks; a verse
    block's lines joined with one; a table or a space is empty; html without tags, `<br>`
    as a line break, entities decoded (`client/highlights.mjs`). `quote` is that stretch,
    `prefix` and `suffix` up to 32 characters around it, so a highlight can be found
    again if a text is corrected. `note` up to 2,000 characters, `at` the phone's time
    in ms (for "by date"), `createdAt` and `updatedAt` the server's.
  - The rules: only the owner gets, lists, creates, changes and deletes them, the
    organiser included in "nobody else"; a create only on a text open to the owner and
    with its day; afterwards only `note` (and `updatedAt`) may change. A member who is
    leaving can still read and delete their own.
- **Search** (Sami, 20.12.2026: "a search that helps you jump to a day or a text").
  - A magnifier in the top bar, always in reach: at the top it sits in the header;
    once the header has scrolled away it stays in the top right corner. Tapping it
    slides a field in over the bar with the keyboard up; the readings below filter as
    one types, by day number ("12", "day 12"), title and author, case and accents
    ignored, never inside the texts (`client/search.mjs`).
  - Closes with its ×, Esc, the phone's Back, and when a result is opened. Closing
    clears the filter and returns to the same scroll place (also after reading the
    result).
  - On a computer also "/" or simply starting to type, never while a text field, a
    dialog or a selection is active.
  - Only texts that are open to the reader are searched; a coming day is not listed
    while searching. Nothing about locked days is shown or loaded.
- Legacy checkmarks/ratings/comments remain intact as private, unsubmitted drafts.
  Old shared-reveal fields and gate documents are ignored, never migrated into
  automatic submissions. Deployments do not change the programme date or roster.
- Departures lose access immediately through Bookrank membership enforcement.
  Organiser-side roster sync admits new Bookrank members. Shared UI aggregates
  include only current members.
- The private text edition preserves formatting, source notes and editorial holds.
  The website does not imply public distribution rights or final print clearance.

The local demo uses fictional participants and separate in-memory storage,
never real club data. Tests cover Firebase allow/deny decisions, the real browser
adapter, local API parity, mobile submission and undo/re-submission.
