#!/bin/zsh
# The detector rule audit (docs/DETECTOR_FOUNDATIONS.md, stage 1): every hold and every matcher switched off in turn
# (KAIRO_AUDIT_OFF, read by the replay tool only), each scored on every set, against the same run with nothing off.
# A rule earns its keep when switching it off loses verses or adds wrong sends; one that changes nothing, or helps when
# off, is a candidate for removal.
#
#   scripts/eval/rule_audit.sh            # writes eval/scorecard/rule-audit-<date>.txt
#
# Options, as environment variables:
#   AUDIT_MEANING=1                       # as the app runs it, with the meaning model (about 40 minutes a run over every set)
#   AUDIT_SETS="dev held"                 # only these of: dev held mac live wide (default: all five)
#   AUDIT_RULES="QuoteTie ThinStream"     # only these holds and matchers (default: all)
set -e
cd "$(dirname "$0")/../.."
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$PWD/src-tauri/target}
(cd src-tauri && cargo build --release -q -p kairo-eval --bin replay)
R=$CARGO_TARGET_DIR/release/replay
LIVE=(${(f)"$(ls parity/offline | grep '\.live-' | sed 's/\.json$//')"})
WIDE=(church-service-1 church-service-2 church-service-3 church-service-4 yt-adeboye-holy-ghost-oct2026 yt-baucham-forgiveness yt-begg-compassion yt-bolaji-holy-spirit-win yt-evans-distract yt-furtick-you-get-to-choose yt-iren-prevailing-prayer yt-jakes-discerning-moment yt-keller-man-born-blind yt-rogers-worry-matthew6 yt-stanley-thoughts)
HOLDS=(AmbiguousCitation OtherReading ChapterPickUnsure NamedPassage ParaphraseUnsure QuoteBelowBar QuoteBehindReading QuoteExplainedElsewhere QuoteUncorroborated QuoteTie ThinStream StrayVerseNumber VerseNumberAfterLapse BareNumbersDisagree RangeNotReadOnYet NumberReadInPassage LooksLikePassage)
METHODS=(context-citation continuation direct-partial chapter-keyword verbatim stream fingerprint named-passage)
SETS=(${=AUDIT_SETS:-dev held mac live wide})
RULES=(${=AUDIT_RULES:-$HOLDS $METHODS})
MEANING=()
MODE=off
[[ -n "$AUDIT_MEANING" ]] && MEANING=(--meaning bge-small.json) && MODE=on
OUT=eval/scorecard/rule-audit-$(date +%Y-%m-%d)$([[ $MODE == on ]] && echo -meaning-on).txt
mkdir -p eval/scorecard

score() { # found wrong of one replay run's output
  python3 -I -c '
import re,sys
t=sys.stdin.read()
m=re.search(r"^Rust: found (\d+)/(\d+).*?\((\d+) wrong of (\d+) sent\)", t, re.M)
print(f"{m[1]} {m[3]}" if m else "? ?")'
}
run() { # all sets with KAIRO_AUDIT_OFF=$1: "found wrong" per set
  local off=$1 line=""
  for set in $SETS; do
    case $set in
      dev) a=() ;; held) a=(--held-out) ;; mac) a=(--offline) ;; live) a=(--offline "${LIVE[@]}") ;; wide) a=(--offline "${WIDE[@]}") ;;
    esac
    line+="$(KAIRO_AUDIT_OFF=$off nice $R "${MEANING[@]}" "${a[@]}" 2>/dev/null | score) "
  done
  echo $line
}

{
  echo "Detector rule audit $(date '+%Y-%m-%d %H:%M'), $(git rev-parse --short HEAD)$(git diff --quiet || echo ' + uncommitted'), meaning $MODE"
  echo "Sets: ${SETS[*]} (dev, held-out, Mac transcripts, live runs, other preachers)."
  echo "Each row: found and wrong sends per set, and the change"
  echo "against nothing off: Δfound (negative = the rule finds verses) and Δwrong (positive = the rule prevents wrong sends)."
  base=($(run ""))
  printf "%-26s %s\n" "(nothing off)" "${base[*]}"
  for r in "${RULES[@]}"; do
    now=($(run "$r"))
    df=0; dw=0
    for ((k = 1; k < 2 * ${#SETS[@]}; k += 2)); do df=$((df + now[k] - base[k])); dw=$((dw + now[k+1] - base[k+1])); done
    printf "%-26s %s   Δfound %+d  Δwrong %+d\n" "$r" "${now[*]}" $df $dw
  done
} | tee $OUT
