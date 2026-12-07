#!/bin/bash
# Builds Longhall.app and Longhall-<version>.dmg into mac/dist/.
#   mac/scripts/build-app.sh [--clean]      --clean removes mac/.build afterwards (SwiftPM's build cache, a few hundred MB)
# Signing and notarization are off by default (ad-hoc signature: Gatekeeper asks once - right-click > Open).
# With an Apple Developer account:
#   LONGHALL_SIGN_IDENTITY="Developer ID Application: Name (TEAMID)"   codesign the app and the dmg (hardened runtime)
#   LONGHALL_NOTARY_PROFILE=<profile>   also notarize and staple (profile made once with
#                                       `xcrun notarytool store-credentials <profile> --apple-id ... --team-id ...`)
# LONGHALL_APP_ARCHS="arm64 x86_64" (default) - a universal binary; "arm64" builds faster.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$HERE"
CLEAN=0; [ "${1:-}" = "--clean" ] && CLEAN=1

VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' ../agent/package.json | head -1)"
[ -n "$VERSION" ] || { echo "no version in ../agent/package.json" >&2; exit 1; }
BUILD="$(git -C "$HERE" rev-list --count HEAD 2>/dev/null || echo 1)"
ARCHS="${LONGHALL_APP_ARCHS:-arm64 x86_64}"
ARCH_FLAGS=(); for a in $ARCHS; do ARCH_FLAGS+=(--arch "$a"); done

echo "== swift build (release, $ARCHS)"
swift build -c release "${ARCH_FLAGS[@]}" --product Longhall
BIN="$(swift build -c release "${ARCH_FLAGS[@]}" --product Longhall --show-bin-path)/Longhall"

DIST="$HERE/dist"; APP="$DIST/Longhall.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Longhall"
sed -e "s/@VERSION@/$VERSION/" -e "s/@BUILD@/$BUILD/" Resources/Info.plist > "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist" >/dev/null

echo "== icon"
ICONSET="$(mktemp -d)/Longhall.iconset"
"$BIN" --render-icon "$ICONSET"   # the hall mark of longhall.ai, drawn by the app's own code
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/Longhall.icns"
rm -rf "$(dirname "$ICONSET")"

if [ -n "${LONGHALL_SIGN_IDENTITY:-}" ]; then
  echo "== codesign ($LONGHALL_SIGN_IDENTITY)"
  codesign --force --options runtime --timestamp --sign "$LONGHALL_SIGN_IDENTITY" "$APP"
else
  echo "== codesign (ad-hoc; set LONGHALL_SIGN_IDENTITY for a Developer ID signature)"
  codesign --force --sign - "$APP"
fi
codesign --verify --strict "$APP"

echo "== dmg"
DMG="$DIST/Longhall-$VERSION.dmg"
STAGE="$(mktemp -d)"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
rm -f "$DMG"
hdiutil create -quiet -volname "Longhall $VERSION" -srcfolder "$STAGE" -fs HFS+ -format UDZO "$DMG"
rm -rf "$STAGE"

if [ -n "${LONGHALL_SIGN_IDENTITY:-}" ]; then
  codesign --force --timestamp --sign "$LONGHALL_SIGN_IDENTITY" "$DMG"
  if [ -n "${LONGHALL_NOTARY_PROFILE:-}" ]; then
    echo "== notarize ($LONGHALL_NOTARY_PROFILE)"
    xcrun notarytool submit "$DMG" --keychain-profile "$LONGHALL_NOTARY_PROFILE" --wait
    xcrun stapler staple "$DMG"
    xcrun stapler staple "$APP"
  fi
elif [ -n "${LONGHALL_NOTARY_PROFILE:-}" ]; then
  echo "LONGHALL_NOTARY_PROFILE needs LONGHALL_SIGN_IDENTITY (notarization takes only Developer ID signed apps)" >&2; exit 1
fi

[ "$CLEAN" = 1 ] && rm -rf "$HERE/.build"
echo "== done"
echo "$APP"
echo "$DMG ($(du -h "$DMG" | cut -f1))"
