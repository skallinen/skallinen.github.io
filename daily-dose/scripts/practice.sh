#!/usr/bin/env bash
# The practice copy of Daily Dose (highlights and search), one command:
#   bash scripts/practice.sh          start the test bed if it is down, then open the page
#   bash scripts/practice.sh stop     stop it
# The test bed only: local emulators, project demo-daily-dose, made-up members, never
# production. Day 1 = 26.9.2026 as in the real club, so today's day number is the real one.
# On the utm-arch VM it runs from a copy in ~/.cache/dd-practice (symlinks on the Mac share
# do not resolve there), with its own node_modules; on the Mac straight from this checkout.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
URL=http://127.0.0.1:5178/
if [ "$(uname)" = Linux ]; then
  WORK="$HOME/.cache/dd-practice/daily-dose"
  DATA="$HOME/mac/common/projects/daily-dose/webapp/data"
else
  WORK="$SRC"
  DATA="$HOME/common/projects/daily-dose/webapp/data"
fi
open_page() {
  [ -n "${NO_OPEN:-}" ] && { echo "Ready: $URL"; return; }
  if [ "$(uname)" = Linux ]; then (google-chrome-stable --new-window "$URL" >/dev/null 2>&1 &)
  else open "$URL"; fi
  echo "Practice copy: $URL  (Sign in with Google, then pick a made-up member, e.g. Mikko Saarinen.)"
}
if [ "${1:-}" = stop ]; then cd "$WORK" && bash scripts/testbed.sh stop; exit 0; fi
if curl -s -m 2 -o /dev/null "$URL" && curl -s -m 2 -o /dev/null http://127.0.0.1:8290/; then open_page; exit 0; fi
if [ "$WORK" != "$SRC" ]; then
  mkdir -p "$WORK"
  rsync -a --delete --exclude node_modules --exclude testbed/.run --exclude testbed/site --exclude tour/shots "$SRC/" "$WORK/"
  [ -d "$WORK/node_modules/firebase" ] || (cd "$WORK" && npm ci --no-audit --no-fund --loglevel=error)
fi
cd "$WORK"
export ANTHOLOGY="$DATA/anthology.json" DAILY_DOSE_PRIVATE_DATA="$DATA"
export VOLUME3=1 VOLUME4=1 VOLUME5=1 DAY1="${DAY1:-2026-09-26}"
bash scripts/testbed.sh stop >/dev/null 2>&1 || true
bash scripts/testbed.sh start
open_page
