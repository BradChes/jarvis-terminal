#!/bin/sh
# Spoken progress updates for the ticket-to-pr workflow ("Jarvis mode").
#   announce.sh "message"        speak the message if voice is on (never fails, never blocks)
#   announce.sh --on [Voice]     turn voice on (default voice: Daniel)
#   announce.sh --off            turn voice off
#   announce.sh --status         show whether voice is on
FLAG="$HOME/.copilot/ticket-to-pr.voice"
case "$1" in
  --on)  printf '%s\n' "${2:-Daniel}" > "$FLAG"; echo "Voice on ($(cat "$FLAG"))"; exit 0 ;;
  --off) rm -f "$FLAG"; echo "Voice off"; exit 0 ;;
  --status) [ -f "$FLAG" ] && echo "Voice on ($(cat "$FLAG"))" || echo "Voice off"; exit 0 ;;
esac
[ -f "$FLAG" ] && [ -n "$1" ] && command -v say >/dev/null 2>&1 || exit 0
VOICE=$(head -n 1 "$FLAG")
# Queue messages so they don't talk over each other, without blocking the caller.
LOCK="${TMPDIR:-/tmp}/ticket-to-pr-voice.lock"
(
  i=0; while ! mkdir "$LOCK" 2>/dev/null && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
  say -v "${VOICE:-Daniel}" -- "$1" 2>/dev/null || say -- "$1" 2>/dev/null
  rmdir "$LOCK" 2>/dev/null
) >/dev/null 2>&1 &
exit 0
