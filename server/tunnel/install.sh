#!/usr/bin/env bash
# Installs the tunnel on macOS: ~/.local/share/longhall/longhall-tunnel.sh + longhall-panel-proxy.mjs + a launchd agent
# (KeepAlive; since 0.18.5 the script loops by itself, launchd only restarts it if it dies).
# With ~/.config/longhall/mac-app.managed (the macOS app Longhall.app runs the tunnel itself) the files are updated but
# launchd is left alone: the running tunnel script gets SIGTERM and the app starts the new version.
# Settings: ${LONGHALL_CONFIG_DIR:-~/.config/longhall}/tunnel.env (template: tunnel.example.env). The launchd label is
# LONGHALL_TUNNEL_LABEL from that file (default dev.longhall.tunnel); re-running the installer with the same label replaces
# the existing agent, so an install with a custom label keeps it as long as tunnel.env sets it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CONFIG_DIR="${LONGHALL_CONFIG_DIR:-$HOME/.config/longhall}"
ENV_FILE="${LONGHALL_TUNNEL_ENV:-$CONFIG_DIR/tunnel.env}"
if [ ! -f "$ENV_FILE" ]; then
  echo "tunnel: $ENV_FILE not found - copy server/tunnel/tunnel.example.env there and fill it in" >&2
  exit 2
fi
# shellcheck disable=SC1090
. "$ENV_FILE"
[ -n "${LONGHALL_REMOTE:-}" ] || { echo "tunnel: LONGHALL_REMOTE is not set in $ENV_FILE (user@hub)" >&2; exit 2; }
[ -n "${LONGHALL_REMOTE_SOCK_DIR:-}" ] || { echo "tunnel: LONGHALL_REMOTE_SOCK_DIR is not set in $ENV_FILE (absolute directory on the hub)" >&2; exit 2; }
case "$LONGHALL_REMOTE_SOCK_DIR" in /*) ;; *) echo "tunnel: LONGHALL_REMOTE_SOCK_DIR must be an absolute path (got '$LONGHALL_REMOTE_SOCK_DIR')" >&2; exit 2;; esac
LABEL="${LONGHALL_TUNNEL_LABEL:-dev.longhall.tunnel}"
case "$LABEL" in ''|*[!A-Za-z0-9._-]*) echo "tunnel: LONGHALL_TUNNEL_LABEL must match [A-Za-z0-9._-] (got '$LABEL')" >&2; exit 2;; esac
INST="$HOME/.local/share/longhall"
LOG="$HOME/.local/state/longhall/tunnel.log"
mkdir -p "$INST" "$HOME/.local/state/longhall" "$HOME/Library/LaunchAgents"
install -m 755 "$HERE/longhall-tunnel.sh" "$INST/longhall-tunnel.sh"
install -m 644 "$HERE/longhall-panel-proxy.mjs" "$INST/longhall-panel-proxy.mjs"
if [ -f "$CONFIG_DIR/mac-app.managed" ]; then
  pkill -TERM -f "$INST/longhall-tunnel.sh" 2>/dev/null || true
  echo "tunnel: files updated in $INST; Longhall.app manages the tunnel ($CONFIG_DIR/mac-app.managed) - launchd left alone, the running tunnel restarted by the app"
  exit 0
fi
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$INST/longhall-tunnel.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin</string>
    <key>LONGHALL_TUNNEL_ENV</key><string>$ENV_FILE</string>
  </dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
sleep 1
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "tunnel: launchd $LABEL (settings $ENV_FILE, log $LOG)"
