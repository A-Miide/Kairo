#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# KAIRO release setup — run once before pushing your first release.
#
# What this does:
#   1. Asks for your GitHub username and patches all placeholder URLs
#   2. Uploads the updater signing key and its password to GitHub Actions
#      secrets (TAURI_SIGNING_PRIVATE_KEY, TAURI_SIGNING_PRIVATE_KEY_PASSWORD)
#   3. Reminds you about optional Apple code-signing secrets
#
# Requirements:
#   - GitHub CLI (gh) installed and authenticated: brew install gh && gh auth login
#
# The signing key:
#   - By default a new key is generated with a random password, in a private
#     temporary folder that is deleted when the script ends. The new public key
#     is written into src-tauri/tauri.conf.json. Installed copies of Kairo only
#     accept updates signed with the key they shipped with, so a new key means
#     existing users must reinstall once by hand.
#   - To reuse a key you already have, run:
#       KAIRO_UPDATER_KEY=/path/to/kairo-updater.key scripts/setup-release.sh
#     and type its password when asked.
#   - Secrets are passed to `gh` on stdin, never on the command line, and are
#     never printed.
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

# ── 1. GitHub username ────────────────────────────────────────────────────────
echo ""
echo "╔════════════════════════════════════════════╗"
echo "║        KAIRO — Release Setup               ║"
echo "╚════════════════════════════════════════════╝"
echo ""

read -rp "Enter your GitHub username: " GH_USER
if [ -z "$GH_USER" ]; then
  echo "❌ GitHub username required."; exit 1
fi

REPO_SLUG="$GH_USER/KAIRO"

echo ""
echo "→ Patching repo URLs to: $REPO_SLUG"

# Patch tauri.conf.json updater endpoint
sed -i.bak "s|YOUR_GITHUB_USERNAME/KAIRO|$REPO_SLUG|g" \
  src-tauri/tauri.conf.json && rm -f src-tauri/tauri.conf.json.bak

# Patch landing page
sed -i.bak "s|YOUR_GITHUB_USERNAME/KAIRO|$REPO_SLUG|g" \
  docs/index.html && rm -f docs/index.html.bak

echo "✓ URLs patched"

# ── 2. Upload signing key to GitHub secrets ───────────────────────────────────
if ! command -v gh &>/dev/null || ! gh auth status &>/dev/null; then
  echo ""
  echo "❌ GitHub CLI (gh) is missing or not signed in."
  echo "   Install it: brew install gh   then:  gh auth login"
  echo "   Then re-run this script. (The signing key is never printed.)"
  exit 1
fi

KEY_DIR="$(mktemp -d)"
chmod 700 "$KEY_DIR"
trap 'rm -rf "$KEY_DIR"' EXIT

if [ -n "${KAIRO_UPDATER_KEY:-}" ]; then
  if [ ! -f "$KAIRO_UPDATER_KEY" ]; then
    echo "❌ No key file at $KAIRO_UPDATER_KEY"; exit 1
  fi
  KEY_FILE="$KAIRO_UPDATER_KEY"
  read -rsp "Password for that key: " KEY_PASSWORD; echo ""
else
  echo ""
  echo "⚠  This makes a NEW updater signing key. Copies of Kairo already installed"
  echo "   will not accept updates signed with it; their users must reinstall once."
  read -rp "Type 'new key' to continue: " CONFIRM
  if [ "$CONFIRM" != "new key" ]; then
    echo "Stopped. To reuse your existing key, see the top of this script."; exit 1
  fi
  KEY_FILE="$KEY_DIR/kairo-updater.key"
  KEY_PASSWORD="$(openssl rand -base64 32 | tr -d '\n')"
  # The CLI only takes the password as an argument; it is visible to local
  # process listings for the second the command runs, and never leaves this Mac.
  CI=true npx --yes @tauri-apps/cli@2 signer generate -p "$KEY_PASSWORD" -w "$KEY_FILE" >/dev/null
  PUBKEY="$(tr -d '\n' < "$KEY_FILE.pub")"
  sed -i.bak "s|\"pubkey\": \"[^\"]*\"|\"pubkey\": \"$PUBKEY\"|" src-tauri/tauri.conf.json \
    && rm -f src-tauri/tauri.conf.json.bak
  echo "✓ New key made; its public key is now in src-tauri/tauri.conf.json (commit that)"
fi

echo ""
echo "→ Uploading TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD…"
gh secret set TAURI_SIGNING_PRIVATE_KEY --repo "$REPO_SLUG" < "$KEY_FILE"
printf '%s' "$KEY_PASSWORD" | gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --repo "$REPO_SLUG"
echo "✓ Signing secrets uploaded"

if [ -z "${KAIRO_UPDATER_KEY:-}" ]; then
  echo ""
  echo "   GitHub can't show secrets back. Save a copy in your password manager now"
  echo "   (without it, a later move to new CI means another new key)."
  read -rp "   Press Enter to copy the private key to the clipboard (or type 'skip'): " ANSWER
  if [ "$ANSWER" != "skip" ]; then
    pbcopy < "$KEY_FILE"
    read -rp "   Pasted it? Press Enter to copy the password: " _
    printf '%s' "$KEY_PASSWORD" | pbcopy
    read -rp "   Pasted it? Press Enter to clear the clipboard: " _
    printf '' | pbcopy
  fi
fi
unset KEY_PASSWORD

# ── 3. Apple notarization reminder ───────────────────────────────────────────
echo ""
echo "─────────────────────────────────────────────────────────────────"
echo "  Optional: macOS notarization (removes 'unidentified developer'"
echo "  warning on first launch)"
echo ""
echo "  Requires an Apple Developer account (\$99/yr)."
echo "  Add these secrets at:"
echo "  https://github.com/$REPO_SLUG/settings/secrets/actions"
echo ""
echo "    APPLE_CERTIFICATE           — base64 .p12:  base64 -i cert.p12 | pbcopy"
echo "    APPLE_CERTIFICATE_PASSWORD  — .p12 password"
echo "    APPLE_SIGNING_IDENTITY      — 'Developer ID Application: Name (TEAMID)'"
echo "    APPLE_ID                    — your Apple ID email"
echo "    APPLE_PASSWORD              — app-specific password from appleid.apple.com"
echo "    APPLE_TEAM_ID               — 10-char team ID from developer.apple.com"
echo ""
echo "  Skip these if you're distributing internally — users can still"
echo "  install by right-clicking the .dmg and choosing Open."
echo "─────────────────────────────────────────────────────────────────"

# ── 4. GitHub Pages ───────────────────────────────────────────────────────────
echo ""
echo "→ To enable the landing page (kairo.github.io/$GH_USER):"
echo "   1. Push to GitHub"
echo "   2. Go to: https://github.com/$REPO_SLUG/settings/pages"
echo "   3. Source: GitHub Actions"
echo "   (The workflow deploys docs/ automatically on every tagged release)"

# ── Done ──────────────────────────────────────────────────────────────────────
echo ""
echo "✅ Setup complete!"
echo ""
echo "To cut your first release:"
echo "   git tag v2.0.0 && git push origin v2.0.0"
echo ""
echo "GitHub Actions will build installers for macOS (arm64 + x64),"
echo "Windows (.msi), and Linux (.AppImage) and create a draft Release."
echo "Review the draft at: https://github.com/$REPO_SLUG/releases"
echo ""
