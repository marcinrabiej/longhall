#!/usr/bin/env bash
# Repository entry point. Dependency installation is explicit (--install-deps).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export PATH="$HOME/.local/share/longhall-runtime/bin:$PATH"
DEPS=0
for a in "$@"; do [ "$a" != --install-deps ] || DEPS=1; done
if [ "$DEPS" = 1 ]; then
  case "$(uname -s)" in
    Darwin)
      command -v brew >/dev/null || { echo 'Install Homebrew first: https://brew.sh, then rerun with --install-deps.' >&2; exit 1; }
      brew install node@24 tmux
      export PATH="$(brew --prefix node@24)/bin:$PATH"
      ;;
    Linux)
      command -v apt-get >/dev/null || { echo 'Install Node.js 24, npm, tmux, git and OpenSSH using your package manager, then rerun without --install-deps.' >&2; exit 1; }
      SUDO=(); [ "$(id -u)" = 0 ] || SUDO=(sudo)
      "${SUDO[@]}" apt-get update
      "${SUDO[@]}" apt-get install -y ca-certificates curl xz-utils tmux git openssh-client
      if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
        case "$(uname -m)" in x86_64) ARCH=x64;; aarch64|arm64) ARCH=arm64;; *) echo 'Unsupported CPU: install Node.js 24 manually.' >&2; exit 1;; esac
        TEMP="$(mktemp -d)"; trap 'rm -rf "$TEMP"' EXIT
        curl --fail --silent --show-error --location --proto '=https' https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt -o "$TEMP/SHASUMS256.txt"
        FILE="$(awk -v arch="$ARCH" '$2 ~ ("^node-v24\\.[0-9]+\\.[0-9]+-linux-" arch "\\.tar\\.xz$") {print $2}' "$TEMP/SHASUMS256.txt")"
        [ -n "$FILE" ] && [ "$(printf '%s\n' "$FILE" | wc -l)" -eq 1 ] || { echo 'Could not select a Node.js 24 archive.' >&2; exit 1; }
        VERSION="${FILE#node-}"; VERSION="${VERSION%-linux-*}"
        curl --fail --silent --show-error --location --proto '=https' "https://nodejs.org/dist/$VERSION/$FILE" -o "$TEMP/$FILE"
        (cd "$TEMP"; awk -v file="$FILE" '$2 == file' SHASUMS256.txt | sha256sum --check -)
        mkdir -p "$HOME/.local/share/longhall-runtime"
        tar -xJf "$TEMP/$FILE" --strip-components=1 -C "$HOME/.local/share/longhall-runtime"
      fi
      ;;
    *) echo 'Supported platforms: macOS and Linux.' >&2; exit 1;;
  esac
fi
command -v node >/dev/null || { echo 'Node.js 24 is required. Rerun with --install-deps (macOS/Homebrew or Debian/Ubuntu).' >&2; exit 1; }
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error("Node.js 24 or newer is required; rerun with --install-deps"); process.exit(1); }'
exec node "$HERE/install/wizard.mjs" "$@"
