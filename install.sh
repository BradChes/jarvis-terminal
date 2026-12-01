#!/bin/sh
# One-time (and safe to re-run) setup for the ticket-to-pr skills, agents and Jarvis.
#
#   ./install.sh            link the skills and agents into ~/.copilot and check prerequisites
#   ./install.sh --dry-run  show what would happen without changing anything
#
# The files are *linked*, not copied, so `git pull` in this folder updates them everywhere.
# Anything already in ~/.copilot with the same name is moved to ~/.copilot/backup-<time>/ first.
set -eu

REPO=$(cd "$(dirname "$0")" && pwd)
COPILOT="$HOME/.copilot"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
BACKUP="$COPILOT/backup-$(date +%Y%m%d%H%M%S)"

say_ok()   { printf '  \033[32m✔\033[0m %s\n' "$1"; }
say_warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }
say_bad()  { printf '  \033[31m✖\033[0m %s\n' "$1"; }
run()      { if [ $DRY -eq 1 ]; then echo "    would run: $*"; else "$@"; fi; }

# link <source in this repo> <destination in ~/.copilot>
link() {
  src=$1; dest=$2; name=$(basename "$dest")
  if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$src" ]; then
    say_ok "$name (already linked)"; return
  fi
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    run mkdir -p "$BACKUP"
    run mv "$dest" "$BACKUP/$name"
    say_warn "$name: moved your existing copy to $BACKUP/"
  fi
  run ln -s "$src" "$dest"
  say_ok "$name linked"
}

echo "Ticket-to-PR setup$([ $DRY -eq 1 ] && echo ' (dry run, nothing will change)')"
echo
echo "1. Linking agents and skills into $COPILOT"
run mkdir -p "$COPILOT/agents" "$COPILOT/skills"
for f in "$REPO"/copilot/agents/*.agent.md; do link "$f" "$COPILOT/agents/$(basename "$f")"; done
for d in "$REPO"/copilot/skills/*/; do d=${d%/}; link "$d" "$COPILOT/skills/$(basename "$d")"; done
run chmod +x "$REPO/copilot/skills/ticket-to-pr/announce.sh"

echo
echo "2. Keeping the workflow's notes folder (.jarvis/) out of every git repo"
IGNORE=$(git config --global core.excludesFile 2>/dev/null || echo "$HOME/.config/git/ignore")
case "$IGNORE" in "~/"*) IGNORE="$HOME/${IGNORE#\~/}" ;; esac
if grep -qxF '.jarvis/' "$IGNORE" 2>/dev/null; then
  say_ok ".jarvis/ already in $IGNORE"
else
  run mkdir -p "$(dirname "$IGNORE")"
  if [ $DRY -eq 1 ]; then echo "    would add .jarvis/ to $IGNORE"; else echo '.jarvis/' >> "$IGNORE"; fi
  run git config --global core.excludesFile "$IGNORE"
  say_ok ".jarvis/ added to $IGNORE"
fi

echo
echo "3. Checking the tools it needs"
MISSING=0
need() { # need <command> <why> <how to get it>
  if command -v "$1" >/dev/null 2>&1; then say_ok "$1 found"; else say_bad "$1 missing: $2. Install: $3"; MISSING=1; fi
}
need git  "used for branches and commits" "xcode-select --install"
need gh   "opens the pull request and answers its reviews on GitHub" "brew install gh"
need twg  "reads the Jira ticket (read-only)" "curl -fsSL --retry 2 https://teamwork-graph.atlassian.com/cli/install | bash   (then add ~/.local/bin to your PATH)"
need node "runs Jarvis and generates the permission rules" "brew install node   (version 22 or newer)"
if command -v node >/dev/null 2>&1; then
  major=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$major" -lt 22 ]; then say_bad "node $major is too old: Jarvis needs 22 or newer"; MISSING=1; fi
fi
if command -v copilot >/dev/null 2>&1; then say_ok "copilot CLI found"
else say_warn "copilot CLI not found (only needed to run the workflow from the terminal without Jarvis: npm install -g @github/copilot)"; fi

if command -v gh >/dev/null 2>&1; then
  if gh auth status >/dev/null 2>&1; then say_ok "signed in to GitHub (gh)"; else say_warn "not signed in to GitHub yet: run  gh auth login"; fi
fi
if [ -f "$COPILOT/skills/modern-ios-engineer/SKILL.md" ]; then say_ok "optional modern-ios-engineer skill found"
else say_warn "optional modern-ios-engineer skill not found (the workflow still runs, just without those iOS coding standards)"; fi

echo
echo "4. Generating the Copilot CLI launcher (copilot-ticket.sh) from the permission rules"
if command -v node >/dev/null 2>&1; then
  if [ $DRY -eq 1 ]; then echo "    would run: node scripts/sync-rules.mjs --write --cli-only"
  else node "$REPO/scripts/sync-rules.mjs" --write --cli-only >/dev/null; fi
  say_ok "copilot-ticket.sh ready"
else
  say_warn "skipped (needs node)"
fi

echo
echo "Next steps"
echo "  • Sign in, if you haven't:   gh auth login   and   twg doctor"
echo "  • Install Jarvis:            cd \"$REPO\" && npm install && npm link"
echo "  • Check everything is found: cd <your iOS repo> && jarvis check"
echo "  • Optional, VS Code users:   cd \"$REPO\" && npm run sync-rules -- --write"
echo "    (lets Copilot Chat run the workflow's safe commands without asking each time)"
[ $MISSING -eq 0 ] || { echo; echo "Some required tools are missing (see ✖ above). Install them and re-run ./install.sh."; exit 1; }
