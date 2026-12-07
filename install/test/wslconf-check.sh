#!/usr/bin/env bash
# Tests the /etc/wsl.conf edit that install/get.ps1 runs as root inside WSL.
# Usage: wslconf-check.sh PATH_TO_wslconf.sh   (ps1-check.sh runs it in an Ubuntu container)
set -euo pipefail
EDIT="$1"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
pass=0; fail=0
check() { # name, input (or __none__), expected output, expected status word
  local name="$1" input="$2" expected="$3" word="$4" f="$T/wsl.conf" got status
  rm -f "$f" "$f.longhall.bak"
  [ "$input" = __none__ ] || printf '%s' "$input" > "$f"
  status="$(LONGHALL_WSL_CONF="$f" bash "$EDIT")"
  got="$(cat "$f")"
  if [ "$got" = "$expected" ] && [ "$status" = "$word" ]; then pass=$((pass+1)); echo "ok   $name"
  else fail=$((fail+1)); echo "FAIL $name: status=$status"; diff <(printf '%s\n' "$expected") <(printf '%s\n' "$got") || true; fi
  # Second run: never changes anything.
  status="$(LONGHALL_WSL_CONF="$f" bash "$EDIT")"
  if [ "$status" = unchanged ] && [ "$(cat "$f")" = "$expected" ]; then pass=$((pass+1)); echo "ok   $name (idempotent)"
  else fail=$((fail+1)); echo "FAIL $name: second run $status"; fi
  if [ "$input" != __none__ ] && [ "$word" = changed ]; then
    if [ "$(cat "$f.longhall.bak")" = "$(printf '%s' "$input")" ]; then pass=$((pass+1)); echo "ok   $name (backup)"; else fail=$((fail+1)); echo "FAIL $name: backup"; fi
  fi
}
nl=$'\n'
check 'missing file' __none__ "[boot]${nl}systemd=true" changed
check 'empty file' '' "${nl}[boot]${nl}systemd=true" changed
check 'other sections kept' "[automount]${nl}enabled=true${nl}${nl}[user]${nl}default=dev${nl}" "[automount]${nl}enabled=true${nl}${nl}[user]${nl}default=dev${nl}${nl}[boot]${nl}systemd=true" changed
check 'systemd=false flipped in place' "[boot]${nl}command=service ssh start${nl}systemd = false${nl}[user]${nl}default=dev${nl}" "[boot]${nl}command=service ssh start${nl}systemd=true${nl}[user]${nl}default=dev" changed
check 'boot section without systemd' "[boot]${nl}command=echo hi${nl}${nl}[network]${nl}hostname=x${nl}" "[boot]${nl}command=echo hi${nl}${nl}systemd=true${nl}[network]${nl}hostname=x" changed
check 'boot section last' "[user]${nl}default=dev${nl}[boot]${nl}command=echo hi" "[user]${nl}default=dev${nl}[boot]${nl}command=echo hi${nl}systemd=true" changed
check 'already enabled' "[boot]${nl}systemd=true${nl}" "[boot]${nl}systemd=true" unchanged
check 'duplicate keys collapse' "[boot]${nl}systemd=false${nl}systemd=false${nl}" "[boot]${nl}systemd=true" changed
check 'comments and other sections untouched' "# systemd=false in a comment${nl}[interop]${nl}systemd=false${nl}" "# systemd=false in a comment${nl}[interop]${nl}systemd=false${nl}${nl}[boot]${nl}systemd=true" changed
check 'CRLF header and case' "[Boot]"$'\r'"${nl}systemd=false"$'\r'"${nl}" "[Boot]"$'\r'"${nl}systemd=true" changed
# Permissions survive an edit.
f="$T/perm.conf"; printf '[user]\ndefault=x\n' > "$f"; chmod 644 "$f"
LONGHALL_WSL_CONF="$f" bash "$EDIT" >/dev/null
if [ "$(stat -c %a "$f")" = 644 ]; then pass=$((pass+1)); echo 'ok   mode kept'; else fail=$((fail+1)); echo 'FAIL mode'; fi
echo "wsl.conf edit: $pass passed, $fail failed"
[ "$fail" = 0 ]
