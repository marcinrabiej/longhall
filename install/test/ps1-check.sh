#!/usr/bin/env bash
# Checks install/get.ps1 without Windows, in throwaway Docker containers:
#   1. PowerShell image: parser, ASCII/shape checks, PSScriptAnalyzer (Windows PowerShell 5.1
#      compatibility) and the Pester decision tests with every Windows-side call mocked.
#   2. Ubuntu image: the real /etc/wsl.conf edit, as root, on sample files.
# Modules come from the PowerShell Gallery into the container (network needed; --no-modules
# skips analyzer and Pester). Containers are removed (--rm); images stay cached.
# Nothing here exercises wsl.exe, Windows features, the registry or Task Scheduler.
#
# Usage: install/test/ps1-check.sh [--no-modules]
# Environment: LONGHALL_PS_IMAGE, LONGHALL_LINUX_IMAGE override the images.
set -euo pipefail
cd "$(dirname "$0")/.."
INSTALL="$(pwd)"
case "$(uname -m)" in
  arm64|aarch64) DEFAULT_PS=mcr.microsoft.com/powershell:7.5-azurelinux-3.0-arm64 ;;
  *) DEFAULT_PS=mcr.microsoft.com/powershell:7.5-azurelinux-3.0 ;;
esac
PS_IMAGE="${LONGHALL_PS_IMAGE:-$DEFAULT_PS}"
LINUX_IMAGE="${LONGHALL_LINUX_IMAGE:-ubuntu:24.04}"
EXTRA=()
[ "${1:-}" != --no-modules ] || EXTRA=(-NoModules)
OUT="$(mktemp -d "${TMPDIR:-/tmp}/lh-ps1.XXXXXX")"; trap 'rm -rf "$OUT"' EXIT
command -v docker >/dev/null || { echo 'docker is required' >&2; exit 1; }

status=0
echo "== PowerShell checks ($PS_IMAGE)"
docker run --rm -v "$INSTALL:/src:ro" -v "$OUT:/out" "$PS_IMAGE" \
  pwsh -NoLogo -NoProfile -File /src/test/ps1-check.ps1 -Out /out ${EXTRA[@]+"${EXTRA[@]}"} || status=1

echo "== wsl.conf edit ($LINUX_IMAGE)"
if [ -f "$OUT/wslconf.sh" ]; then
  docker run --rm -v "$INSTALL/test:/t:ro" -v "$OUT:/out:ro" "$LINUX_IMAGE" bash /t/wslconf-check.sh /out/wslconf.sh || status=1
else
  echo 'FAIL: the PowerShell step did not export the wsl.conf script'; status=1
fi
[ "$status" = 0 ] && echo 'ps1-check: all passed' || echo 'ps1-check: FAILED'
exit "$status"
