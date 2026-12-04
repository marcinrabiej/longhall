#!/usr/bin/env bash
# Deploys longhall-server and the web panel to the hub machine over ssh.
#   server/deploy.sh               - build (collector, server, web, agent) + copy + restart of the tmux session "longhall-server"
#   server/deploy.sh --no-build
# Target: ${LONGHALL_CONFIG_DIR:-~/.config/longhall}/deploy.env (see server/deploy.example.env):
#   LONGHALL_SERVER_TARGET=user@host            (required)
#   LONGHALL_SERVER_SSH_OPTS="-i ~/.ssh/key"    (optional extra ssh options)
#   LONGHALL_SERVER_PORT=8740                   (optional, port of the health check)
# Variables already set in the environment win over the file.
# Install dir on the hub: ~/.local/share/longhall/server/ (server.mjs, weights.json, web/, agent-bundle/ - the agent bundle used
# to bootstrap new machines from the panel: agent/dist + roles.tar + mcp.mjs).
# The hub config ~/.config/longhall/server.json is created on first start (token, machines). Log: ~/.local/state/longhall/server.log.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CONFIG_DIR="${LONGHALL_CONFIG_DIR:-$HOME/.config/longhall}"
ENV_FILE="$CONFIG_DIR/deploy.env"

# environment wins over the file (bash 3.2 compatible: no associative arrays)
VARS="LONGHALL_SERVER_TARGET LONGHALL_SERVER_SSH_OPTS LONGHALL_SERVER_PORT"
for v in $VARS; do if [ -n "${!v+x}" ]; then printf -v "PRESET_$v" '%s' "${!v}"; fi; done
if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$ENV_FILE"
fi
for v in $VARS; do p="PRESET_$v"; if [ -n "${!p+x}" ]; then printf -v "$v" '%s' "${!p}"; fi; done

if [ -z "${LONGHALL_SERVER_TARGET:-}" ]; then
  echo "deploy: LONGHALL_SERVER_TARGET is not set." >&2
  echo "Create $ENV_FILE (template: server/deploy.example.env) with LONGHALL_SERVER_TARGET=user@host" >&2
  echo "and optionally LONGHALL_SERVER_SSH_OPTS=\"-i ~/.ssh/key\", or export the variables." >&2
  exit 2
fi
PORT="${LONGHALL_SERVER_PORT:-8740}"
case "$PORT" in ''|*[!0-9]*) echo "deploy: LONGHALL_SERVER_PORT must be a number (got '$PORT')" >&2; exit 2;; esac

SSH_OPTS=()
if [ -n "${LONGHALL_SERVER_SSH_OPTS:-}" ]; then
  read -r -a _opts <<< "$LONGHALL_SERVER_SSH_OPTS"
  for o in "${_opts[@]}"; do
    case "$o" in "~") o="$HOME";; "~/"*) o="$HOME/${o#\~/}";; esac
    SSH_OPTS+=("$o")
  done
fi
SSH=(ssh ${SSH_OPTS[@]+"${SSH_OPTS[@]}"} -o BatchMode=yes "$LONGHALL_SERVER_TARGET")

if [ "${1:-}" != "--no-build" ]; then
  (cd "$HERE/../collector" && npm run build >/dev/null)
  (cd "$HERE" && npm run build >/dev/null)
  (cd "$HERE/../web" && npm run build >/dev/null)
  (cd "$HERE/../agent" && npm run build >/dev/null)
fi
STAGE="$(mktemp -d "$HERE/.stage.XXXX")"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/server"
cp "$HERE/dist/server.mjs" "$HERE/dist/weights.json" "$STAGE/server/"
cp -R "$HERE/../web/dist" "$STAGE/server/web"
# agent bundle for bootstrapping machines from the panel (the same files as agent/install.sh)
mkdir -p "$STAGE/server/agent-bundle"
cp "$HERE"/../agent/dist/*.mjs "$HERE"/../agent/dist/*.json "$HERE/../agent/dist/install.sh" "$STAGE/server/agent-bundle/"
COPYFILE_DISABLE=1 tar --no-xattrs --exclude='._*' --exclude='.DS_Store' -C "$HERE/../roles" -cf "$STAGE/server/agent-bundle/roles.tar" .
[ -f "$HERE/../mcp/dist/mcp.mjs" ] && cp "$HERE/../mcp/dist/mcp.mjs" "$STAGE/server/agent-bundle/"
# 0.25.0: the signed Android app of this release (npm --prefix mobile run build:release), served at /downloads/longhall.apk
if [ -f "$HERE/../mobile/dist/longhall.apk" ] && [ -f "$HERE/../mobile/dist/longhall-apk.json" ]; then
  mkdir -p "$STAGE/server/downloads"
  cp "$HERE/../mobile/dist/longhall.apk" "$HERE/../mobile/dist/longhall-apk.json" "$STAGE/server/downloads/"
else
  echo "deploy: note: mobile/dist/longhall.apk is missing; the hub will serve no Android app" >&2
fi
"${SSH[@]}" 'mkdir -p ~/.local/share/longhall/server.new ~/.local/state/longhall && rm -rf ~/.local/share/longhall/server.new/*'
COPYFILE_DISABLE=1 tar --no-xattrs -C "$STAGE/server" -cf - . | "${SSH[@]}" 'tar -C ~/.local/share/longhall/server.new -xf - && rm -rf ~/.local/share/longhall/server.old && { [ -d ~/.local/share/longhall/server ] && mv ~/.local/share/longhall/server ~/.local/share/longhall/server.old || true; } && mv ~/.local/share/longhall/server.new ~/.local/share/longhall/server'
"${SSH[@]}" "bash -s -- $PORT" <<'REMOTE'
set -e
PORT="$1"
NODE="$(command -v node)"
INST="$HOME/.local/share/longhall/server"
LOG="$HOME/.local/state/longhall/server.log"
mask() { sed -E 's#(login\?code=)[A-Za-z0-9_-]+#\1[hidden]#g'; }
# old versions wrote the login link to the log - mask any codes in an existing log
if [ -f "$LOG" ]; then sed -E -i.bak 's#(login\?code=)[A-Za-z0-9_-]+#\1[hidden]#g' "$LOG" && rm -f "$LOG.bak"; fi
if tmux has-session -t '=longhall-server' 2>/dev/null; then tmux kill-session -t '=longhall-server'; sleep 1; fi
tmux new-session -d -s longhall-server -c "$HOME" "while :; do '$NODE' --disable-warning=ExperimentalWarning '$INST/server.mjs' serve >> '$LOG' 2>&1; echo \"\$(date -u +%Y-%m-%dT%H:%M:%SZ) server exited, restarting in 3 s\" >> '$LOG'; sleep 3; done"
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    echo "longhall-server answers on 127.0.0.1:$PORT"; tail -4 "$LOG" | mask
    echo "One-time login link: run on the hub: node ~/.local/share/longhall/server/server.mjs login-link"
    exit 0
  fi
  sleep 0.5
done
echo "server does not answer on 127.0.0.1:$PORT" >&2; tail -30 "$LOG" | mask >&2; exit 1
REMOTE
