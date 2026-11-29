#!/bin/zsh
# The detector scorecard (docs/DETECTOR_FOUNDATIONS.md, stage 0): every scored set in one table, so a change is judged
# on all of them, never on one clip.
#
#   scripts/eval/scorecard.sh            # without the meaning model (about 2 minutes)
#   scripts/eval/scorecard.sh --meaning  # as the app runs it, with the meaning model (about 40 minutes)
#
# Sets: dev (tuned on), held-out (never tuned on), the scripted scenarios (eval/scenarios), Mac transcripts (offline-transcribe), live runs of the app
# (parity/offline/*.live-*.json, made by scripts/eval/live_run_to_offline.py) and, when KAIRO_WINDOWS_LOG names it, the
# Windows church log of 22 Nov 2026, which has no answer key: its sends are compared with eval/scorecard/windows-22nov.txt.
# Writes the table to eval/scorecard/<date>.txt as well.
set -e
cd "$(dirname "$0")/../.."
ROOT=$PWD
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$ROOT/src-tauri/target}
MEANING=()
MODE=off
[[ "$1" == "--meaning" ]] && MEANING=(--meaning bge-small.json) && MODE=on
(cd src-tauri && cargo build --release -q -p kairo-eval --bin replay --bin replay-log)
R=$CARGO_TARGET_DIR/release/replay
TMP=$(mktemp -d)
LIVE=(${(f)"$(ls parity/offline | grep '\.live-' | sed 's/\.json$//')"})
# Other preachers (scripts/eval/draft_answer_key.py keys, Mac-engine transcriptions): one half tuned on, one never.
WIDE_DEV=(church-service-1 church-service-2 yt-rogers-worry-matthew6 yt-keller-man-born-blind yt-stanley-thoughts yt-furtick-you-get-to-choose yt-bolaji-holy-spirit-win yt-jakes-discerning-moment)
WIDE_HELD=(church-service-3 church-service-4 yt-evans-distract yt-begg-compassion yt-adeboye-holy-ghost-oct2026 yt-baucham-forgiveness yt-iren-prevailing-prayer)
SCN=(${(f)"$(ls parity/golden | grep '^scn-' | sed 's/\.json$//')"})

row() { # name file
  local f=$2
  python3 -I - "$1" "$f" <<'EOF'
import re, sys
name, path = sys.argv[1], sys.argv[2]
t = open(path).read()
m = re.search(r"^Rust: found (\d+)/(\d+).*?\((\d+) wrong of (\d+) sent\).*?, (\d+) suggestions/hour", t, re.M)
d = {k: f"{a}/{b}" for k, a, b in re.findall(r"(citation|quote) ([\d.]+)s \(90th ([\d.]+)s", t)}
late = re.search(r"^Rust sent after the preacher moved on: (\d+)", t, re.M)
if not m:
    print(f"{name:<11} (no result)"); sys.exit()
print(f"{name:<11} {m[1]:>4}/{m[2]:<4} {m[3]:>5} {m[5]:>7} {d.get('citation','-'):>12} {d.get('quote','-'):>12} {late[1] if late else '-':>9}")
EOF
}

{
  echo "Detector scorecard $(date '+%Y-%m-%d %H:%M'), meaning $MODE, $(git rev-parse --short HEAD)$(git diff --quiet || echo ' + uncommitted')"
  echo "set          found  wrong  offers/h  citation s   quote s     after"
  echo "                                     (med/90th)  (med/90th)  moved on"
  $R "${MEANING[@]}" > $TMP/dev.txt 2>&1; row dev $TMP/dev.txt
  $R --held-out "${MEANING[@]}" > $TMP/held.txt 2>&1; row held-out $TMP/held.txt
  if (( ${#SCN} )); then $R "${MEANING[@]}" "${SCN[@]}" > $TMP/scn.txt 2>&1; row scenarios $TMP/scn.txt; fi
  $R --offline "${MEANING[@]}" > $TMP/mac.txt 2>&1; row mac $TMP/mac.txt
  $R --offline "${MEANING[@]}" "${WIDE_DEV[@]}" > $TMP/wdev.txt 2>&1; row wide-dev $TMP/wdev.txt
  $R --offline "${MEANING[@]}" "${WIDE_HELD[@]}" > $TMP/wheld.txt 2>&1; row wide-held $TMP/wheld.txt
  if (( ${#LIVE} )); then $R --offline "${MEANING[@]}" "${LIVE[@]}" > $TMP/live.txt 2>&1; row live $TMP/live.txt; fi
  if [[ -n "$KAIRO_WINDOWS_LOG" && -f "$KAIRO_WINDOWS_LOG" ]]; then
    $CARGO_TARGET_DIR/release/replay-log "$KAIRO_WINDOWS_LOG" --run 9 2>&1 | python3 -I -c "
import re,sys
print('\n'.join(m.group(1)+' '+m.group(2) for m in (re.match(r'[+\s]*([0-9:.]+)\s+(?:both|replay):\s+(screen .*)', l) for l in sys.stdin) if m))" > $TMP/windows.txt
    if [[ -f eval/scorecard/windows-22nov.txt ]]; then
      changed=$(diff eval/scorecard/windows-22nov.txt $TMP/windows.txt | grep -c '^[<>]' || true)
      echo "windows     $(wc -l < $TMP/windows.txt | tr -d ' ') sends; $changed lines differ from eval/scorecard/windows-22nov.txt"
    else
      mkdir -p eval/scorecard; cp $TMP/windows.txt eval/scorecard/windows-22nov.txt
      echo "windows     $(wc -l < $TMP/windows.txt | tr -d ' ') sends; saved as the baseline"
    fi
  fi
} | tee "$TMP/card.txt"
mkdir -p eval/scorecard
cp "$TMP/card.txt" "eval/scorecard/$(date +%Y-%m-%d-%H%M)-meaning-$MODE.txt"
for s in dev held scn mac wdev wheld live; do [[ -f $TMP/$s.txt ]] && grep -E "^\s+late " $TMP/$s.txt | sed "s/^/  $s: /" || true; done
rm -rf "$TMP"
