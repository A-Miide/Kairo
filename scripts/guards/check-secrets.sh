#!/usr/bin/env bash
# Fails when a tracked file looks like it holds a secret: cloud and GitHub keys, private keys, Slack and
# Stripe tokens, OpenAI-style keys. Prints where, never the value.
set -euo pipefail
cd "$(dirname "$0")/../.."
pattern='AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[abprs]-[A-Za-z0-9-]{10,}|sk_live_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{32,}|AIza[0-9A-Za-z_-]{35}'
hits=$(git ls-files -z | xargs -0 grep -IlE "$pattern" -- 2>/dev/null | grep -v '^scripts/guards/check-secrets.sh$' || true)
if [ -n "$hits" ]; then
  echo "Possible secrets in these files (values not shown):"
  echo "$hits"
  exit 1
fi
echo "No secrets found in tracked files."
