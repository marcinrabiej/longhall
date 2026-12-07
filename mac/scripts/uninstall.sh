#!/bin/bash
# Removes Longhall.app and gives the tunnel and the agent back to launchd (restores the plists saved at the takeover).
#   mac/scripts/uninstall.sh [--keep-app] [/path/to/Longhall.app]
# Works without the app too: the handback then reads ~/.config/longhall/mac-app.managed itself.
set -euo pipefail
KEEP=0; APP=/Applications/Longhall.app
for a in "$@"; do case "$a" in --keep-app) KEEP=1;; *) APP="$a";; esac; done
CONF="${LONGHALL_CONFIG_DIR:-$HOME/.config/longhall}"
MARKER="$CONF/mac-app.managed"
DOMAIN="gui/$(id -u)"

if pgrep -f "Longhall.app/Contents/MacOS/Longhall" >/dev/null; then
  echo "quitting Longhall.app (it stops the tunnel and the agent it runs)"
  osascript -e 'tell application id "dev.longhall.app" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 50); do pgrep -f "Longhall.app/Contents/MacOS/Longhall" >/dev/null || break; sleep 0.2; done
  pkill -f "Longhall.app/Contents/MacOS/Longhall" 2>/dev/null || true
fi

if [ -f "$MARKER" ]; then
  if [ -x "$APP/Contents/MacOS/Longhall" ]; then
    "$APP/Contents/MacOS/Longhall" --handback
  else
    # the same as the app's handback: put each saved plist back and bootstrap it
    i=0
    while label="$(plutil -extract "jobs.$i.label" raw -o - "$MARKER" 2>/dev/null)"; do
      plist="$(plutil -extract "jobs.$i.plist" raw -o - "$MARKER")"
      backup="$(plutil -extract "jobs.$i.backup" raw -o - "$MARKER")"
      [ -f "$plist" ] || cp "$backup" "$plist"
      launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
      launchctl bootstrap "$DOMAIN" "$plist"
      echo "back under launchd: $label"
      i=$((i + 1))
    done
    rm -f "$MARKER"
  fi
else
  echo "Longhall.app did not run the services (no $MARKER) - launchd is untouched"
fi

if [ "$KEEP" = 0 ] && [ -d "$APP" ]; then rm -rf "$APP"; echo "removed $APP"; fi
