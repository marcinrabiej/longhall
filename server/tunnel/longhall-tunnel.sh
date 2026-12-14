#!/bin/bash
# Tunnel between this machine (e.g. a laptop) and the hub that runs longhall-server; started by launchd (KeepAlive).
# One ssh connection:
#   -R  the local agent socket -> <LONGHALL_REMOTE_SOCK_DIR>/<LONGHALL_TUNNEL_MACHINE>.sock on the hub (longhall-server connects
#       to it like to a local agent: add {"name": "<machine>", "type": "local", "socket": "<that path>"} to server.json)
#   -L  127.0.0.1:<forward port> -> 127.0.0.1:<LONGHALL_REMOTE_PORT> on the hub; the panel proxy (longhall-panel-proxy.mjs,
#       node) listens on 127.0.0.1:<LONGHALL_LOCAL_PORT> and passes through to it, answering by itself while the tunnel is
#       down (without node, or LONGHALL_PANEL_PROXY=0, ssh -L binds LONGHALL_LOCAL_PORT itself as before 0.18.5)
# Settings: ${LONGHALL_TUNNEL_ENV:-${LONGHALL_CONFIG_DIR:-~/.config/longhall}/tunnel.env} (see tunnel.example.env).
# sshd may lack StreamLocalBindUnlink, so a separate ssh removes the old socket before the tunnel is set up.
#
# 0.18.5: the script loops by itself (launchd only restarts it if it dies): a dead link is noticed in about 10 s
# (ServerAlive 5 s x 2), a network change (another default route, interface or address; checked every 2 s) cuts the
# connection at once and connects again, a refused login backs off (the hub's fail2ban bans an address after 5 failures
# in 10 min), and the state goes to ~/.local/state/longhall/tunnel.state.json for the panel.
#
# Interface for a supervisor (launchd, or the macOS app Longhall.app):
#   longhall-tunnel.sh            loop: connects, reconnects, never exits by itself (except on bad settings: exit 2)
#   longhall-tunnel.sh --once     one attempt: exits when that connection ends, with the code of what ended it (below)
#   SIGTERM / SIGINT / SIGHUP     stop: ssh and the panel proxy end, state "stopped", exit 0
#   SIGUSR1                       retry now while the tunnel is down (after a refused login: not before 60 s since the last try)
#   SIGUSR2                       the network changed: cut the connection even when it is up and connect at once
#   LONGHALL_TUNNEL_NETWATCH=0    no own network watch (route/ifconfig every 2 s) - the supervisor sends SIGUSR2 instead
#   state file <state dir>/tunnel.state.json, v 1 (a stable contract; written atomically on every change):
#     {"v":1,"state":..., "since": ISO UTC (down since / up since), "stateSince": ISO UTC, "detail": text for people,
#      "error": the last ssh error, "attempt": n, "next": epoch seconds of the next try or null, "machine", "hub", "updated", "pid"}
#     states: connecting up offline network auth refused unreachable dns lost hostkey forward error stopped
#   --once exit codes: 0 stopped by a signal, 1 error, 2 bad settings, 10 offline/network, 11 auth, 12 refused,
#     13 unreachable, 14 dns, 15 lost, 16 hostkey, 17 forward, 18 cut by a network change (SIGUSR2 or the watch)
set -u
ONCE=0; [ "${1:-}" = --once ] && ONCE=1
ENV_FILE="${LONGHALL_TUNNEL_ENV:-${LONGHALL_CONFIG_DIR:-$HOME/.config/longhall}/tunnel.env}"
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && . "$ENV_FILE"
ts() { date '+%Y-%m-%dT%H:%M:%S'; }
log() { echo "$(ts) tunnel: $*"; }
fail() { echo "$(ts) tunnel: $*" >&2; sleep 30; exit 2; }
[ -n "${LONGHALL_REMOTE:-}" ] || fail "LONGHALL_REMOTE is not set (user@hub) - edit $ENV_FILE (template: server/tunnel/tunnel.example.env)"
[ -n "${LONGHALL_REMOTE_SOCK_DIR:-}" ] || fail "LONGHALL_REMOTE_SOCK_DIR is not set (absolute directory on the hub, e.g. /home/dev/.local/state/longhall/machines) - edit $ENV_FILE"
case "$LONGHALL_REMOTE_SOCK_DIR" in /*) ;; *) fail "LONGHALL_REMOTE_SOCK_DIR must be an absolute path on the hub (got '$LONGHALL_REMOTE_SOCK_DIR')";; esac
MACHINE="${LONGHALL_TUNNEL_MACHINE:-$(hostname -s | tr '[:upper:]' '[:lower:]')}"
case "$MACHINE" in ''|*[!A-Za-z0-9._-]*) fail "LONGHALL_TUNNEL_MACHINE must match [A-Za-z0-9._-] (got '$MACHINE')";; esac
LPORT="${LONGHALL_LOCAL_PORT:-8740}"
RPORT="${LONGHALL_REMOTE_PORT:-8740}"
FPORT="${LONGHALL_LOCAL_SSH_PORT:-$((LPORT + 10000))}"
RSOCK_DIR="${LONGHALL_REMOTE_SOCK_DIR%/}"
RSOCK="$RSOCK_DIR/$MACHINE.sock"
STATE_DIR="${LONGHALL_TUNNEL_STATE_DIR:-$HOME/.local/state/longhall}"
LSOCK="${LONGHALL_TUNNEL_AGENT_SOCK:-$HOME/.local/state/longhall/agent.sock}"
STATE="$STATE_DIR/tunnel.state.json"
HERE="$(cd "$(dirname "$0")" && pwd)"
PROXY_JS="$HERE/longhall-panel-proxy.mjs"
NODE="${LONGHALL_NODE:-$(command -v node 2>/dev/null || true)}"
ALIVE="${LONGHALL_TUNNEL_ALIVE_INTERVAL:-5}"
ALIVE_MAX="${LONGHALL_TUNNEL_ALIVE_COUNT:-2}"
CONNECT_TIMEOUT="${LONGHALL_TUNNEL_CONNECT_TIMEOUT:-8}"
# a refused login waits this long (5 failures in 10 min = a 1 h ban on the hub; 150 s keeps it at 4)
AUTH_BACKOFF="${LONGHALL_TUNNEL_AUTH_BACKOFF:-150}"
mkdir -p "$STATE_DIR"
# 0.26.25: compressed by default - the agent's answers and the panel's data are JSON (tens of MB in a few minutes on 7.12
# stalled the panel's requests for seconds); LONGHALL_TUNNEL_COMPRESSION=no turns it off
COMPRESSION="${LONGHALL_TUNNEL_COMPRESSION:-yes}"
OPTS=(-o BatchMode=yes -o ControlMaster=no -o ControlPath=none -o ConnectTimeout="$CONNECT_TIMEOUT" -o ServerAliveInterval="$ALIVE" -o ServerAliveCountMax="$ALIVE_MAX" -o Compression="$COMPRESSION")
if [ -n "${LONGHALL_KEY:-}" ]; then
  KEY="$LONGHALL_KEY"; case "$KEY" in "~/"*) KEY="$HOME/${KEY#\~/}";; esac
  OPTS=(-i "$KEY" "${OPTS[@]}")
fi
# extra ssh options, e.g. LONGHALL_TUNNEL_SSH_OPTS="-o ProxyJump=bastion" (split on spaces)
# shellcheck disable=SC2206
[ -n "${LONGHALL_TUNNEL_SSH_OPTS:-}" ] && OPTS=(${LONGHALL_TUNNEL_SSH_OPTS} "${OPTS[@]}")
USE_PROXY=0
if [ "${LONGHALL_PANEL_PROXY:-1}" != 0 ] && [ -n "$NODE" ] && [ -f "$PROXY_JS" ]; then USE_PROXY=1; fi
if [ "$USE_PROXY" = 1 ]; then LFWD="127.0.0.1:$FPORT:127.0.0.1:$RPORT"; else LFWD="127.0.0.1:$LPORT:127.0.0.1:$RPORT"; fi

# ---------- state file (read by the panel proxy) ----------
CUR=""; CUR_SINCE=""; DOWN_SINCE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; ATTEMPT=0
jesc() { local s="${1//\\/\\\\}"; s="${s//\"/\\\"}"; printf '%s' "$s" | tr -d '\000-\037'; }
# put_state <state> <detail> [<last error>] [<seconds to the next try>]
put_state() {
  local now; now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [ "$1" != "$CUR" ]; then CUR="$1"; CUR_SINCE="$now"; fi
  if [ "$1" = up ]; then DOWN_SINCE=""; elif [ -z "$DOWN_SINCE" ]; then DOWN_SINCE="$now"; fi
  local next=null
  if [ -n "${4:-}" ]; then next=$(( $(date +%s) + $4 )); fi
  local since="${DOWN_SINCE:-$CUR_SINCE}"
  printf '{"v":1,"state":"%s","since":"%s","stateSince":"%s","detail":"%s","error":"%s","attempt":%d,"next":%s,"machine":"%s","hub":"%s","updated":"%s","pid":%d}\n' \
    "$1" "$since" "$CUR_SINCE" "$(jesc "$2")" "$(jesc "${3:-}")" "$ATTEMPT" "$next" "$MACHINE" "$(jesc "${LONGHALL_REMOTE#*@}")" "$now" $$ > "$STATE.tmp.$$" \
    && mv -f "$STATE.tmp.$$" "$STATE"
}

# ---------- network signature: default route + interface + its addresses (macOS; Linux: ip route) ----------
netsig() {
  if [ "${LONGHALL_TUNNEL_NETWATCH:-1}" = 0 ]; then echo "$NETGEN"; return; fi
  if [ -n "${LONGHALL_TUNNEL_NETSIG_CMD:-}" ]; then eval "$LONGHALL_TUNNEL_NETSIG_CMD"; return; fi
  local r ifc gw
  if command -v route >/dev/null 2>&1 && [ "$(uname)" = Darwin ]; then
    r="$(route -n get default 2>/dev/null)" || { echo none; return; }
    ifc="$(awk '/interface:/{print $2}' <<<"$r")"; gw="$(awk '/gateway:/{print $2}' <<<"$r")"
    [ -n "$ifc" ] || { echo none; return; }
    # IPv4 only: temporary IPv6 addresses rotate by themselves and would cut a working tunnel
    echo "$ifc $gw $(ifconfig "$ifc" 2>/dev/null | awk '/inet /{print $2}' | tr '\n' ' ')"
  elif command -v ip >/dev/null 2>&1; then
    r="$(ip -o route get 1.1.1.1 2>/dev/null)" || { echo none; return; }
    [ -n "$r" ] && echo "$r" || echo none
  else
    echo unknown
  fi
}

# with no own watch the signature is a counter the supervisor bumps with SIGUSR2
NETGEN=0
# ---------- children ----------
SSH_PID=""; PROXY_PID=""; KICK=0
ERRF="$STATE_DIR/tunnel.ssh-err.$$"
UPF="$STATE_DIR/tunnel.up.$$"
cleanup_children() {
  [ -n "$SSH_PID" ] && kill "$SSH_PID" 2>/dev/null
  [ -n "$PROXY_PID" ] && kill "$PROXY_PID" 2>/dev/null
  rm -f "$ERRF" "$UPF"
}
cleanup() { cleanup_children; put_state stopped "The tunnel is stopped."; }
trap 'cleanup; exit 0' TERM INT HUP
trap 'KICK=1' USR1
NETKICK=0
trap 'NETKICK=1' USR2
PROXY_AT=0; PROXY_FAILS=0
ensure_proxy() {
  [ "$USE_PROXY" = 1 ] || return 0
  if [ -n "$PROXY_PID" ] && kill -0 "$PROXY_PID" 2>/dev/null; then return 0; fi
  local now; now=$(date +%s)
  # a proxy that died within 10 s (e.g. the port is taken) is started again after 2, 4, 8 ... 30 s
  if [ -n "$PROXY_PID" ]; then
    if [ $((now - PROXY_AT)) -lt 10 ]; then PROXY_FAILS=$((PROXY_FAILS + 1)); else PROXY_FAILS=0; fi
    PROXY_PID=""
  fi
  if [ "$PROXY_FAILS" -gt 0 ]; then
    local d=$((2 << (PROXY_FAILS > 5 ? 5 : PROXY_FAILS - 1))); [ "$d" -gt 30 ] && d=30
    [ $((now - PROXY_AT)) -lt "$d" ] && { PROXY_PID=""; return 0; }
  fi
  PROXY_AT=$now
  "$NODE" "$PROXY_JS" "$LPORT" "$FPORT" "$STATE" $$ </dev/null &
  PROXY_PID=$!
}

# classify <ssh stderr>: sets ST (state), DETAIL, WAIT (seconds before the next try)
classify() {
  local e="$1"
  case "$e" in
    *"Permission denied"*)
      ST=auth; WAIT=$AUTH_BACKOFF
      DETAIL="The hub refused the login from this network (outside its allowed addresses it may ask for a second factor, which the tunnel cannot give). Tries again every $((AUTH_BACKOFF / 60)) min or at once on another network.";;
    *"Connection refused"*)
      ST=refused; WAIT=30
      DETAIL="The hub refuses ssh connections from this address (sshd down, or the address is blocked for a while, e.g. by fail2ban).";;
    *"Network is unreachable"*|*"No route to host"*|*"Can't assign requested address"*|*"Network is down"*)
      ST=network; WAIT=2
      DETAIL="This machine has no working network connection.";;
    *"Could not resolve hostname"*|*"nodename nor servname"*|*"Name or service not known"*|*"Temporary failure in name resolution"*)
      ST=dns; WAIT=3
      DETAIL="The hub's name does not resolve (no DNS on this network yet).";;
    *"Timeout, server"*"not responding"*)
      ST=lost; WAIT=0
      DETAIL="The connection to the hub stalled (no answer to keepalives for $((ALIVE * ALIVE_MAX)) s).";;
    *"timed out"*|*"Operation timed out"*)
      ST=unreachable; WAIT=2
      DETAIL="The hub does not answer from this network (the connection attempt timed out after ${CONNECT_TIMEOUT} s).";;
    *"Host key verification failed"*|*"REMOTE HOST IDENTIFICATION HAS CHANGED"*)
      ST=hostkey; WAIT=60
      DETAIL="The hub's host key does not match known_hosts - the tunnel will not connect until that is checked.";;
    *"forwarding failed"*|*"cannot listen"*|*"Address already in use"*|*"Could not request local forwarding"*)
      ST=forward; WAIT=5
      DETAIL="The tunnel connected but a forward failed (a port or the hub socket is busy).";;
    *)
      ST=error; WAIT=$(( ATTEMPT < 3 ? 2 : ATTEMPT < 6 ? 5 : 15 ))
      DETAIL="The ssh connection to the hub failed.";;
  esac
}
lasterr() { grep -v '^Warning: Permanently added' "$ERRF" 2>/dev/null | grep -v '^[[:space:]]*$' | tail -1; }

# waits up to $1 s; returns early when the network changes (from $2) or the script is kicked (SIGUSR1)
wait_or_change() {
  local left="$1" sig0="$2" s
  while [ "$left" -gt 0 ]; do
    if [ "$NETKICK" = 1 ]; then NETKICK=0; NETGEN=$((NETGEN + 1)); log "network change signalled (SIGUSR2)"; return 0; fi
    if [ "$KICK" = 1 ]; then
      KICK=0
      # a refused login counts toward the hub's fail2ban: a retry from the panel waits at least 60 s after the last one
      if [ "${ST:-}" = auth ] && [ $(( $1 - left )) -lt 60 ]; then log "retry requested - not yet (a refused login; waiting avoids a ban)"
      else log "retry requested"; return 0; fi
    fi
    sleep 1 & wait $! 2>/dev/null; left=$((left - 1))
    ensure_proxy
    s="$(netsig)"
    if [ "$s" != "$sig0" ]; then log "network changed ($sig0 -> $s)"; return 0; fi
  done
}

log "start ($MACHINE -> $LONGHALL_REMOTE:$RSOCK, panel 127.0.0.1:$LPORT$([ "$USE_PROXY" = 1 ] && echo " via proxy, ssh -L on $FPORT"))"
put_state connecting "Connecting to the hub."
LAST_ST=""
while true; do
  ensure_proxy
  SIG="$(netsig)"
  if [ "$SIG" = none ]; then
    [ "$CUR" = offline ] || log "no network (no default route) - waiting for one"
    put_state offline "This machine has no network (no default route). The tunnel connects as soon as there is one."
    while [ "$(netsig)" = none ] && [ "$KICK" = 0 ] && [ "$NETKICK" = 0 ]; do sleep 1 & wait $! 2>/dev/null; ensure_proxy; done
    KICK=0; NETKICK=0
    [ "$ONCE" = 1 ] && { cleanup_children; exit 10; }
    continue
  fi
  ATTEMPT=$((ATTEMPT + 1))
  # the last failure stays in the state while the next attempt runs (it is what the panel shows)
  case "$CUR" in ''|up|stopped|offline) put_state connecting "Connecting to the hub." "" "";; esac
  : > "$ERRF"
  # the old socket on the hub goes first (sshd may lack StreamLocalBindUnlink)
  if ssh "${OPTS[@]}" "$LONGHALL_REMOTE" "mkdir -p '$RSOCK_DIR' && chmod 700 '$RSOCK_DIR' && rm -f '$RSOCK'" </dev/null >/dev/null 2>"$ERRF"; then
    rm -f "$UPF"
    ssh -N "${OPTS[@]}" -o ExitOnForwardFailure=yes -o StreamLocalBindMask=0177 \
      -o PermitLocalCommand=yes -o LocalCommand="touch '$UPF'" \
      -R "$RSOCK:$LSOCK" -L "$LFWD" "$LONGHALL_REMOTE" </dev/null 2>"$ERRF" &
    SSH_PID=$!
    T0=$(date +%s); CUT=""; TICK=0
    while kill -0 "$SSH_PID" 2>/dev/null; do
      TICK=$((TICK + 1))
      if [ "$CUR" != up ] && [ -f "$UPF" ]; then
        log "up (attempt $ATTEMPT, $(( $(date +%s) - T0 )) s; network $SIG)"
        ATTEMPT=0; put_state up "The tunnel to the hub is up."
      fi
      if [ "$KICK" = 1 ]; then KICK=0; [ "$CUR" = up ] || { CUT="retry requested"; kill "$SSH_PID" 2>/dev/null; }; fi
      if [ "$NETKICK" = 1 ]; then
        NETKICK=0; NETGEN=$((NETGEN + 1)); CUT="network change signalled (SIGUSR2)"; log "$CUT - reconnecting at once"
        kill "$SSH_PID" 2>/dev/null; break
      fi
      # the network every 2 s, the rest every 0.5 s
      if [ $((TICK % 4)) = 0 ]; then
        S="$(netsig)"
        if [ "$S" != "$SIG" ]; then
          CUT="network changed ($SIG -> $S)"; log "$CUT - reconnecting at once"
          kill "$SSH_PID" 2>/dev/null; break
        fi
        ensure_proxy
      fi
      sleep 0.5 &
      wait $! 2>/dev/null
    done
    wait "$SSH_PID" 2>/dev/null; RC=$?
    SSH_PID=""
    WAS_UP=0; [ -f "$UPF" ] && WAS_UP=1
    rm -f "$UPF"
    ERR="$(lasterr)"
    if [ -n "$CUT" ]; then
      put_state connecting "The network changed - connecting again." "$ERR" ""
      [ "$ONCE" = 1 ] && { cleanup_children; exit 18; }
      continue
    fi
    [ -n "$ERR" ] || ERR="ssh exited ($RC)"
    classify "$ERR"
    [ "$WAS_UP" = 1 ] && [ "$ST" != lost ] && [ "$ST" != network ] && WAIT=1
  else
    ERR="$(lasterr)"; [ -n "$ERR" ] || ERR="ssh failed"
    classify "$ERR"
  fi
  if [ "$ST" != "$LAST_ST" ] || [ "$WAIT" -ge 30 ] || [ $((ATTEMPT % 10)) = 1 ]; then log "$ST: $ERR$([ "$WAIT" -gt 0 ] && [ "$ONCE" = 0 ] && echo " - next try in $WAIT s")"; fi
  LAST_ST="$ST"
  if [ "$ONCE" = 1 ]; then
    put_state "$ST" "$DETAIL" "$ERR" ""
    cleanup_children
    case "$ST" in network|offline) exit 10;; auth) exit 11;; refused) exit 12;; unreachable) exit 13;; dns) exit 14;; lost) exit 15;; hostkey) exit 16;; forward) exit 17;; *) exit 1;; esac
  fi
  put_state "$ST" "$DETAIL" "$ERR" "$WAIT"
  wait_or_change "$WAIT" "$SIG"
done
