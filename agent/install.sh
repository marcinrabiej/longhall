#!/usr/bin/env bash
# Installs longhall-agent on a machine.
#   agent/install.sh local [--prefix DIR] [--agent-name NAME] [--dirs '["~/dev/a","~/dev/b"]']   - this machine
#   agent/install.sh dev@remote-1 [-i key]  - a remote machine over ssh (copies dist/ and runs "local" there)
#   agent/install.sh uninstall [--prefix DIR] [--agent-name NAME] [--purge]                       - stop and remove
#   agent/install.sh print-label [--prefix DIR] [--agent-name NAME]                               - print the launchd label
#   agent/install.sh local --no-restart                                                        - copy files only; apply with Restart agent… in the app
# Copies dist/*.mjs + hooks*.json to ~/.local/share/longhall/, roles from ../roles to ~/.local/share/longhall/roles/ (without
# AppleDouble ._* files), the dispatcher MCP from ../mcp/dist/mcp.mjs (if built), writes ~/.config/longhall/agent.json (if
# missing; --agent-name / --dirs set the name and directories in an existing file too) and (re)starts the agent:
# Linux - tmux session "longhall-agent", macOS - launchd (label dev.longhall.agent).
# launchd label: $LONGHALL_LAUNCHD_LABEL from the environment, else LONGHALL_LAUNCHD_LABEL=... in
# ${LONGHALL_CONFIG_DIR:-~/.config/longhall}/install.env (sourced if present), else dev.longhall.agent. An existing install keeps
# its label by putting it in install.env - the same label is booted out and bootstrapped again.
# --prefix DIR: isolated install (files DIR/share, config DIR/config, state and socket DIR/state, variable LONGHALL_PREFIX),
# agent in tmux "longhall-agent-<name>" or launchd "<label>.<name>" - e.g. a second instance on the same machine to test
# bootstrap. Never touches the default install.
# Does NOT change ~/.claude/settings.json (hooks only via --settings in sessions created by Longhall).
set -euo pipefail

TARGET="${1:-}"
if [ -z "$TARGET" ]; then echo "usage: $0 local [--prefix DIR] [--agent-name N] [--dirs JSON] | uninstall [--prefix DIR] [--agent-name N] [--purge] | print-label [--prefix DIR] [--agent-name N] | <ssh-target> [-i key]" >&2; exit 2; fi
shift || true
HERE="$(cd "$(dirname "$0")" && pwd)"

if [ "$TARGET" != "local" ] && [ "$TARGET" != "uninstall" ] && [ "$TARGET" != "print-label" ]; then
  SSH=(ssh -o BatchMode=yes "$@" "$TARGET")
  SCP=(scp -q -o BatchMode=yes "$@")
  [ -f "$HERE/dist/agent.mjs" ] || { echo "no dist/ - run npm run build first" >&2; exit 1; }
  "${SSH[@]}" 'rm -rf ~/.local/share/longhall/.incoming && mkdir -p ~/.local/share/longhall/.incoming'
  STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
  # COPYFILE_DISABLE: macOS tar must not add ._* files (agents/._builder.md would be loaded as an agent)
  COPYFILE_DISABLE=1 tar --no-xattrs --exclude='._*' --exclude='.DS_Store' -C "$HERE/../roles" -cf "$STAGE/roles.tar" .
  EXTRA=("$STAGE/roles.tar")
  [ -f "$HERE/../mcp/dist/mcp.mjs" ] && EXTRA+=("$HERE/../mcp/dist/mcp.mjs")
  "${SCP[@]}" "$HERE"/dist/*.mjs "$HERE"/dist/*.json "$HERE/install.sh" "${EXTRA[@]}" "$TARGET:.local/share/longhall/.incoming/"
  "${SSH[@]}" 'bash ~/.local/share/longhall/.incoming/install.sh local --from ~/.local/share/longhall/.incoming'
  exit 0
fi

MODE="$TARGET"
SRC="$HERE/dist"
PREFIX=""
AGENT_NAME=""
DIRS_JSON=""
PURGE=0
NO_RESTART=0
while [ $# -gt 0 ]; do
  case "$1" in
    --from) SRC="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --agent-name) AGENT_NAME="$2"; shift 2 ;;
    --dirs) DIRS_JSON="$2"; shift 2 ;;
    --purge) PURGE=1; shift ;;
    --no-restart) NO_RESTART=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -d "$SRC" ] || SRC="$HERE"

# launchd label: environment > install.env (sourced in a subshell, only LONGHALL_LAUNCHD_LABEL is taken) > default
INSTALL_ENV="${LONGHALL_CONFIG_DIR:-$HOME/.config/longhall}/install.env"
case "$INSTALL_ENV" in "~/"*) INSTALL_ENV="$HOME/${INSTALL_ENV#\~/}" ;; esac
FILE_LABEL=""
if [ -f "$INSTALL_ENV" ]; then
  # shellcheck disable=SC1090
  FILE_LABEL="$(unset LONGHALL_LAUNCHD_LABEL; . "$INSTALL_ENV" >/dev/null 2>&1; printf '%s' "${LONGHALL_LAUNCHD_LABEL:-}")"
fi
BASE_LABEL="${LONGHALL_LAUNCHD_LABEL:-${FILE_LABEL:-dev.longhall.agent}}"
case "$BASE_LABEL" in *[!A-Za-z0-9._-]*) echo "LONGHALL_LAUNCHD_LABEL: only letters, digits, . _ - allowed ($BASE_LABEL)" >&2; exit 2 ;; esac

if [ -n "$PREFIX" ]; then
  case "$PREFIX" in "~/"*) PREFIX="$HOME/${PREFIX#\~/}" ;; esac
  case "$PREFIX" in /*) ;; *) echo "--prefix: absolute path or ~/..." >&2; exit 2 ;; esac
  PREFIX="${PREFIX%/}"
  # guard: the prefix may only be a separate subdirectory of $HOME, never $HOME or the default Longhall dirs
  case "$PREFIX" in
    "$HOME"|"$HOME/.local"|"$HOME/.local/share"|"$HOME/.local/share/longhall"|"$HOME/.local/state"|"$HOME/.local/state/longhall"|"$HOME/.config"|"$HOME/.config/longhall"|"$HOME/.claude"|"$HOME/.ssh") echo "--prefix: directory not allowed: $PREFIX" >&2; exit 2 ;;
  esac
  case "$PREFIX" in "$HOME"/*) ;; *) echo "--prefix must be inside $HOME" >&2; exit 2 ;; esac
  INST="$PREFIX/share"; STATE="$PREFIX/state"; CONF="$PREFIX/config"
  SLUG="$(printf '%s' "${AGENT_NAME:-test}" | tr -c 'A-Za-z0-9-' '-' | cut -c1-40)"
  TMUX_NAME="longhall-agent-$SLUG"
  LABEL="$BASE_LABEL.$SLUG"
  ENVLINE="LONGHALL_PREFIX=$PREFIX "
else
  INST="$HOME/.local/share/longhall"; STATE="$HOME/.local/state/longhall"; CONF="$HOME/.config/longhall"
  TMUX_NAME="longhall-agent"
  LABEL="$BASE_LABEL"
  ENVLINE=""
fi

if [ "$MODE" = "print-label" ]; then echo "$LABEL"; exit 0; fi

if [ "$MODE" = "uninstall" ]; then
  if [ "$(uname)" = "Darwin" ] && [ -z "$PREFIX" ] && [ -f "$CONF/mac-app.managed" ]; then
    echo "Longhall.app manages this agent. Hand it back from the app menu before uninstalling." >&2
    exit 2
  fi
  if [ "$(uname)" = "Darwin" ]; then
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
  else
    if tmux has-session -t "=$TMUX_NAME" 2>/dev/null; then tmux kill-session -t "=$TMUX_NAME"; fi
  fi
  if [ -n "$PREFIX" ]; then rm -rf "$PREFIX"; echo "removed the isolated install $PREFIX (agent $TMUX_NAME/$LABEL stopped)"
  else
    rm -rf "$INST"; echo "removed $INST (agent stopped)"
    if [ "$PURGE" = 1 ]; then rm -rf "$STATE" "$CONF"; echo "also removed $STATE and $CONF"; fi
  fi
  exit 0
fi

mkdir -p "$INST" "$STATE" "$CONF"
chmod 700 "$STATE"

NODE="$(command -v node || true)"
for c in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do [ -n "$NODE" ] || { [ -x "$c" ] && NODE="$c"; }; done
[ -n "$NODE" ] || { echo "node not found" >&2; exit 1; }

for f in agent.mjs hook.mjs statusline.mjs collect.mjs; do install -m 755 "$SRC/$f" "$INST/$f"; done
for f in hooks.json hooks-test.json hooks-test-short.json; do
  sed -e "s#__LONGHALL_ENV__#$ENVLINE#g" -e "s#__LONGHALL_HOME__#$INST#g" -e "s#__NODE__#$NODE#g" "$SRC/$f" > "$INST/$f.tmp" && mv "$INST/$f.tmp" "$INST/$f"
done
if [ "$SRC/install.sh" != "$INST/install.sh" ] && [ -f "$SRC/install.sh" ]; then cp "$SRC/install.sh" "$INST/install.sh"; fi

# roles (the whole directory is swapped; running sessions have already loaded their role files)
rm -rf "$INST/roles.new"; mkdir -p "$INST/roles.new"
if [ -f "$SRC/roles.tar" ]; then tar -xf "$SRC/roles.tar" -C "$INST/roles.new" 2>/dev/null
elif [ -d "$HERE/../roles" ]; then COPYFILE_DISABLE=1 tar --no-xattrs --exclude='._*' --exclude='.DS_Store' -C "$HERE/../roles" -cf - . | tar -xf - -C "$INST/roles.new"
fi
find "$INST/roles.new" -name '._*' -delete 2>/dev/null || true
if [ -n "$(ls -A "$INST/roles.new" 2>/dev/null)" ]; then rm -rf "$INST/roles"; mv "$INST/roles.new" "$INST/roles"; else rm -rf "$INST/roles.new"; echo "no role source - keeping the current roles"; fi
echo "roles: $(ls "$INST/roles" 2>/dev/null | grep -v README | tr '\n' ' ')"

# Longhall MCP for the dispatcher (stdio; registration: mcp/README.md)
if [ -f "$SRC/mcp.mjs" ]; then install -m 755 "$SRC/mcp.mjs" "$INST/mcp.mjs"
elif [ -f "$HERE/../mcp/dist/mcp.mjs" ]; then install -m 755 "$HERE/../mcp/dist/mcp.mjs" "$INST/mcp.mjs"; fi
if [ -n "$PREFIX" ]; then
  cat > "$INST/longhall" <<WRAP
#!/bin/sh
LONGHALL_PREFIX="$PREFIX" exec "$NODE" "$INST/agent.mjs" "\$@"
WRAP
else
  cat > "$INST/longhall" <<WRAP
#!/bin/sh
exec "$NODE" "$INST/agent.mjs" "\$@"
WRAP
fi
chmod 755 "$INST/longhall"
# 0.16.32: `longhall` on the PATH (the login page says "run longhall login"): a link in ~/.local/bin for the default
# install only, never replacing a file or another installation's link there
if [ -z "$PREFIX" ]; then
  mkdir -p "$HOME/.local/bin"
  LINK="$HOME/.local/bin/longhall"
  if [ ! -e "$LINK" ] && [ ! -L "$LINK" ]; then ln -s "$INST/longhall" "$LINK"; fi
fi

if [ ! -f "$CONF/agent.json" ]; then
  NAME="$(hostname | sed 's/\.local$//')"
  cat > "$CONF/agent.json" <<JSON
{
  "name": "$NAME",
  "directories": [],
  "permissionWaitSec": 540,
  "preToolUseQueue": []
}
JSON
  echo "wrote $CONF/agent.json (add your project directories to \"directories\"; see agent.example.json)"
fi
# name and directories from bootstrap (the "Add machine" dialog) - also in an existing file, other fields unchanged
if [ -n "$AGENT_NAME" ] || [ -n "$DIRS_JSON" ]; then
  LONGHALL_AN="$AGENT_NAME" LONGHALL_DJ="$DIRS_JSON" "$NODE" -e '
    const fs = require("fs"); const p = process.argv[1];
    const c = JSON.parse(fs.readFileSync(p, "utf8"));
    if (process.env.LONGHALL_AN) c.name = process.env.LONGHALL_AN;
    if (process.env.LONGHALL_DJ) { const d = JSON.parse(process.env.LONGHALL_DJ); if (!Array.isArray(d) || d.some(x => typeof x !== "string")) throw new Error("--dirs: JSON array of paths"); c.directories = d; }
    fs.writeFileSync(p, JSON.stringify(c, null, 2) + "\n");' "$CONF/agent.json"
  echo "agent.json: name ${AGENT_NAME:-unchanged}, directories ${DIRS_JSON:-unchanged}"
fi

LOG="$STATE/agent.log"
# Copying an update must not create a second supervisor or signal a stale app PID.
# The app applies it via its checked Start/Restart/Recover action (identity-checked; sessions never block it).
if [ "$NO_RESTART" = 1 ] || { [ "$(uname)" = "Darwin" ] && [ -z "$PREFIX" ] && [ -f "$CONF/mac-app.managed" ]; }; then
  date -u +%Y-%m-%dT%H:%M:%SZ > "$STATE/agent-update.pending"
  echo "Agent files updated; the running agent was NOT restarted and no service was registered."
  echo "In Longhall.app choose Start agent, Restart agent, or Recover agent supervision."
  exit 0
fi
if [ "$(uname)" = "Darwin" ]; then
  PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  mkdir -p "$HOME/Library/LaunchAgents"
  PREFIX_ENV=""
  [ -n "$PREFIX" ] && PREFIX_ENV="<key>LONGHALL_PREFIX</key><string>$PREFIX</string>"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$INST/agent.mjs</string><string>serve</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>WorkingDirectory</key><string>$HOME</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin</string>
    <key>LANG</key><string>en_US.UTF-8</string>
    $PREFIX_ENV
  </dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PL
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  sleep 1
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "agent: launchd $LABEL"
else
  # systemd --user without lingering does not survive logout - the agent runs in its own tmux session.
  if tmux has-session -t "=$TMUX_NAME" 2>/dev/null; then tmux kill-session -t "=$TMUX_NAME"; sleep 1; fi
  tmux new-session -d -s "$TMUX_NAME" -c "$HOME" "while :; do ${ENVLINE}'$NODE' '$INST/agent.mjs' serve >> '$LOG' 2>&1; echo \"\$(date -Is) agent exited, restarting in 3 s\" >> '$LOG'; sleep 3; done"
  echo "agent: tmux $TMUX_NAME"
fi

export LONGHALL_PREFIX="$PREFIX"
[ -n "$PREFIX" ] || unset LONGHALL_PREFIX
for i in $(seq 1 20); do
  if "$NODE" "$INST/agent.mjs" ping >/dev/null 2>&1; then echo "agent responds:"; "$NODE" "$INST/agent.mjs" info; exit 0; fi
  sleep 0.5
done
echo "agent does not respond - see $LOG" >&2
tail -20 "$LOG" >&2 || true
exit 1
