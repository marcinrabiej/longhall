#!/usr/bin/env bash
# Longhall bootstrap, published as https://longhall.ai/install.sh:
#
#   curl -fsSL https://longhall.ai/install.sh | bash
#   curl -fsSL https://longhall.ai/install.sh | bash -s -- join --hub user@host
#
# It checks the platform (macOS arm64/x64, Linux x64/arm64 including WSL2),
# makes sure Node.js 24+, tmux and ssh are present, downloads the prebuilt
# Longhall release, verifies its SHA-256 and starts the installation wizard with
# the given arguments. Repository checkouts use ./install.sh instead.
#
# Environment (mostly for tests):
#   LONGHALL_DOWNLOAD_BASE  release directory (default https://longhall.ai/releases)
#   LONGHALL_RUNTIME_DIR    where Node.js is installed if needed (default ~/.local/share/longhall-runtime)
#   LONGHALL_DIST_DIR       where releases are unpacked (default ~/.local/share/longhall-dist)
#   LONGHALL_BUNDLE         absolute path of a local release archive named longhall-<version>.tar.gz,
#                           installed instead of the published release (latest.json is not read and
#                           nothing is downloaded from LONGHALL_DOWNLOAD_BASE). `longhall hub move`
#                           sends the hub's own release this way.
#   LONGHALL_BUNDLE_SHA256  SHA-256 of that archive (64 hex digits), required with LONGHALL_BUNDLE;
#                           on a mismatch nothing is installed.
#
# Everything runs inside main(), called on the last line, so a truncated download
# never runs half a script. Compatible with bash 3.2 (macOS).

longhall_bootstrap() {
  set -euo pipefail
  local BASE RUNTIME DIST OS ARCH NODE_OS TMP YES TTY BUNDLE BUNDLE_SUM SRC INFO VERSION FILE SUM
  BUNDLE="${LONGHALL_BUNDLE:-}"; BUNDLE_SUM="${LONGHALL_BUNDLE_SHA256:-}"; SRC=''; INFO=''; VERSION=''; FILE=''; SUM=''
  BASE="${LONGHALL_DOWNLOAD_BASE:-https://longhall.ai/releases}"
  BASE="${BASE%/}"
  RUNTIME="${LONGHALL_RUNTIME_DIR:-$HOME/.local/share/longhall-runtime}"
  DIST="${LONGHALL_DIST_DIR:-$HOME/.local/share/longhall-dist}"
  YES=0
  for a in "$@"; do [ "$a" != --yes ] || YES=1; done
  TTY=0
  if [ -t 0 ]; then TTY=1; elif (exec </dev/tty) 2>/dev/null; then TTY=2; fi

  say() { printf '==> %s\n' "$*" >&2; }
  die() { printf 'Longhall install: %s\n' "$*" >&2; exit 1; }
  ask_yes() { # question; true on yes. Without a terminal only --yes says yes.
    local answer
    if [ "$TTY" = 0 ]; then [ "$YES" = 1 ]; return; fi
    if [ "$YES" = 1 ]; then return 0; fi
    printf '%s [Y/n] ' "$1" >&2
    read -r answer </dev/tty || return 1
    case "$answer" in ''|y|Y|yes|YES|Yes) return 0;; *) return 1;; esac
  }
  sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
    else die 'sha256sum or shasum is needed to verify downloads'; fi
  }
  fetch() { # url file
    command -v curl >/dev/null 2>&1 || die "curl is required to download $1"
    case "$1" in
      https://*) curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 -o "$2" "$1" ;;
      *) curl --fail --silent --show-error --location --proto '=http' --proto-redir '=http' -o "$2" "$1" ;;
    esac || die "download failed: $1"
  }

  case "$BASE" in
    https://*) ;;
    http://127.0.0.1|http://127.0.0.1[:/]*|http://localhost|http://localhost[:/]*) ;;
    *) die "LONGHALL_DOWNLOAD_BASE must use https:// (plain http only to 127.0.0.1 or localhost): $BASE" ;;
  esac
  [ -n "$BUNDLE" ] || command -v curl >/dev/null 2>&1 || die 'curl is required'
  command -v tar >/dev/null 2>&1 || die 'tar is required'

  # A release sent along (hub move): checked before anything is installed.
  if [ -n "$BUNDLE" ]; then
    case "$BUNDLE" in /*) ;; *) die "LONGHALL_BUNDLE must be an absolute path: $BUNDLE" ;; esac
    [ -f "$BUNDLE" ] || die "LONGHALL_BUNDLE: no file at $BUNDLE"
    printf '%s\n' "$BUNDLE_SUM" | grep -Eq '^[a-f0-9]{64}$' || die 'LONGHALL_BUNDLE_SHA256 (64 lowercase hex digits) is required with LONGHALL_BUNDLE'
    FILE="${BUNDLE##*/}"; VERSION="${FILE#longhall-}"; VERSION="${VERSION%.tar.gz}"
    { [ "$FILE" = "longhall-$VERSION.tar.gz" ] && printf '%s\n' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'; } || die "LONGHALL_BUNDLE must be named longhall-<version>.tar.gz: $FILE"
    [ "$(sha256_of "$BUNDLE")" = "$BUNDLE_SUM" ] || die "checksum mismatch for $FILE: the archive is damaged or was changed. Nothing was installed."
    say "Longhall $VERSION sent with this installation; checksum verified (SHA-256)"
    SRC="$BUNDLE"
  fi

  OS="$(uname -s)"; ARCH="$(uname -m)"
  case "$OS" in
    Darwin) NODE_OS=darwin ;;
    Linux) NODE_OS=linux
      if grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null; then say 'Windows Subsystem for Linux detected (WSL2 is supported).'; fi ;;
    *) die "unsupported system $OS. Longhall runs on macOS and Linux; on Windows use WSL2 (Ubuntu) and run this command there." ;;
  esac
  case "$ARCH" in
    x86_64|amd64) ARCH=x64 ;;
    arm64|aarch64) ARCH=arm64 ;;
    *) die "unsupported processor $ARCH. Supported: x64 and arm64." ;;
  esac
  say "Platform: $OS $ARCH"

  TMP="$(mktemp -d "${TMPDIR:-/tmp}/longhall.XXXXXX")"
  trap 'rm -rf "$TMP"' EXIT

  # tmux runs the coding sessions; ssh connects machines to the hub.
  local MISSING=''
  command -v tmux >/dev/null 2>&1 || MISSING="tmux"
  command -v ssh >/dev/null 2>&1 || MISSING="${MISSING:+$MISSING and }ssh"
  if [ -n "$MISSING" ]; then
    local SUDO='' PM='' PKGS=''
    if [ "$OS" = Darwin ]; then
      command -v brew >/dev/null 2>&1 || die "tmux is missing. Install Homebrew (https://brew.sh), run: brew install tmux, then run this command again."
      ask_yes "Install $MISSING with Homebrew (brew install tmux)?" || die 'Missing: tmux. Run: brew install tmux (or rerun with --yes), then run this command again.'
      brew install tmux </dev/null || die 'brew install tmux failed'
    else
      if command -v apt-get >/dev/null 2>&1; then PM=apt; PKGS='tmux openssh-client'
      elif command -v dnf >/dev/null 2>&1; then PM=dnf; PKGS='tmux openssh-clients'
      elif command -v pacman >/dev/null 2>&1; then PM=pacman; PKGS='tmux openssh'
      elif command -v zypper >/dev/null 2>&1; then PM=zypper; PKGS='tmux openssh-clients'
      else die "Missing: $MISSING, and no known package manager was found. Install tmux and an OpenSSH client, then run this command again."; fi
      if [ "$(id -u)" != 0 ]; then
        command -v sudo >/dev/null 2>&1 || die "Missing: $MISSING. Ask an administrator to install $PKGS (or run this command as root), then run it again."
        SUDO=sudo
        [ "$TTY" != 0 ] || SUDO='sudo -n'
      fi
      ask_yes "Install $PKGS with $PM${SUDO:+ (asks for your sudo password)}?" || die "Missing: $MISSING. Install with: sudo $PM install $PKGS (or rerun with --yes to let this script do it), then run this command again."
      say "Installing $PKGS..."
      local IN=/dev/null; [ "$TTY" = 0 ] || IN=/dev/tty
      case "$PM" in
        apt) $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update -qq <"$IN" && $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $PKGS <"$IN" >/dev/null ;;
        dnf) $SUDO dnf install -y -q $PKGS <"$IN" ;;
        pacman) $SUDO pacman -S --needed --noconfirm $PKGS <"$IN" ;;
        zypper) $SUDO zypper --non-interactive install $PKGS <"$IN" ;;
      esac || die "installing $PKGS failed"
    fi
    command -v tmux >/dev/null 2>&1 && command -v ssh >/dev/null 2>&1 || die 'tmux or ssh is still missing after installation'
  fi
  say "tmux and ssh found"

  # Node.js 24 or newer: one on PATH, a previous Longhall runtime, or the official build.
  export PATH="$RUNTIME/bin:$PATH"
  node_ok() { command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null; }
  if node_ok; then
    say "Node.js $(node -v) found"
  else
    say 'Node.js 24 not found; downloading it from nodejs.org'
    local NFILE NV
    fetch https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt "$TMP/SHASUMS256.txt"
    NFILE="$(awk -v t="-$NODE_OS-$ARCH.tar.gz" '{ n=$2; if (n ~ /^node-v24\.[0-9]+\.[0-9]+-/ && substr(n, length(n)-length(t)+1) == t) print n }' "$TMP/SHASUMS256.txt")"
    [ -n "$NFILE" ] && [ "$(printf '%s\n' "$NFILE" | wc -l | tr -d ' ')" = 1 ] || die 'could not find a Node.js 24 build for this platform'
    NV="${NFILE#node-}"; NV="${NV%%-*}"
    fetch "https://nodejs.org/dist/$NV/$NFILE" "$TMP/$NFILE"
    [ "$(sha256_of "$TMP/$NFILE")" = "$(awk -v f="$NFILE" '$2 == f {print $1}' "$TMP/SHASUMS256.txt")" ] || die "checksum mismatch for $NFILE"
    mkdir -p "$RUNTIME"
    tar -xzf "$TMP/$NFILE" --strip-components=1 -C "$RUNTIME"
    node_ok || die "Node.js was installed in $RUNTIME but does not run"
    say "Node.js $(node -v) installed in $RUNTIME"
  fi

  # The prebuilt release: latest.json names the archive and its SHA-256.
  if [ -z "$SRC" ]; then
    say "Checking the latest release at $BASE"
    fetch "$BASE/latest.json" "$TMP/latest.json"
    INFO="$(node -e '
      const x = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      if (!/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(x.version || "")) throw new Error("invalid version");
      if (x.file !== `longhall-${x.version}.tar.gz` || !/^[a-f0-9]{64}$/.test(x.sha256 || "")) throw new Error("invalid file or sha256");
      console.log(x.version + " " + x.file + " " + x.sha256);' "$TMP/latest.json" 2>/dev/null)" || die "the release index $BASE/latest.json is not valid"
    VERSION="${INFO%% *}"; SUM="${INFO##* }"; FILE="${INFO#* }"; FILE="${FILE%% *}"
    say "Downloading Longhall $VERSION"
    fetch "$BASE/$FILE" "$TMP/$FILE"
    [ "$(sha256_of "$TMP/$FILE")" = "$SUM" ] || die "checksum mismatch for $FILE: the download is damaged or was changed. Nothing was installed."
    say 'Checksum verified (SHA-256)'
    SRC="$TMP/$FILE"
  fi
  mkdir -p "$DIST" "$TMP/unpack"
  tar -xzf "$SRC" -C "$TMP/unpack" || die "could not unpack $FILE"
  [ -f "$TMP/unpack/longhall-$VERSION/PREBUILT" ] && [ -f "$TMP/unpack/longhall-$VERSION/install/wizard.mjs" ] || die 'the release archive has an unexpected layout'
  rm -rf "${DIST:?}/$VERSION"
  mv "$TMP/unpack/longhall-$VERSION" "$DIST/$VERSION"
  say "Unpacked to $DIST/$VERSION"

  rm -rf "$TMP"; trap - EXIT
  say 'Starting the installer'
  if [ "$TTY" = 2 ]; then exec node "$DIST/$VERSION/install/wizard.mjs" "$@" </dev/tty; fi
  exec node "$DIST/$VERSION/install/wizard.mjs" "$@"
}

longhall_bootstrap "$@"
