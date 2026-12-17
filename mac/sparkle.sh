#!/bin/sh
# Sourced by build.sh. Pin both the framework and the release tools.
version=2.11.0
archive=build/sparkle-$version.tar.xz
sha=34940e60a4f8a0b1c3bcbb8a6ecc15a0708b55d0b667e9a3bfc732df354bb89e
mkdir -p build
if ! echo "$sha  $archive" | shasum -a 256 -c - >/dev/null 2>&1; then
  curl -fsSL --retry 2 "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz" -o "$archive"
fi
echo "$sha  $archive" | shasum -a 256 -c -
sparkle="$PWD/build/sparkle"
rm -rf "$sparkle"
mkdir -p "$sparkle"
tar -xf "$archive" -C "$sparkle"

embed_sparkle() {
  plist="$app/Contents/Info.plist"
  version=$(sed -n 's/^version = "\(.*\)"$/\1/p' ../Cargo.toml | head -1)
  plutil -replace CFBundleShortVersionString -string "${version%%-*}" "$plist"
  build_number=${FACTORY_MAC_BUILD:-1}
  case "$build_number" in ''|0*|*[!0-9]*) echo 'Invalid FACTORY_MAC_BUILD' >&2; exit 1;; esac
  plutil -replace CFBundleVersion -string "$build_number" "$plist"
  if [ -n "${SPARKLE_PUBLIC_KEY:-}" ]; then
    python3 -c 'import base64,os,sys; sys.exit(len(base64.b64decode(os.environ["SPARKLE_PUBLIC_KEY"],validate=True))!=32)' || {
      echo 'Invalid Sparkle Ed25519 public key' >&2; exit 1; }
    plutil -insert SUPublicEDKey -string "$SPARKLE_PUBLIC_KEY" "$plist"
    plutil -insert SUFeedURL -string "https://github.com/Zelto-ai/factory/releases/latest/download/Factory-Mac-$(uname -m).xml" "$plist"
    plutil -insert SUEnableAutomaticChecks -bool YES "$plist"
    plutil -insert SUAutomaticallyUpdate -bool YES "$plist"
    plutil -insert SURequireSignedFeed -bool YES "$plist"
  elif [ -n "${NOTARY_PROFILE:-}" ]; then
    echo 'Notarized builds require SPARKLE_PUBLIC_KEY.' >&2
    exit 1
  fi
  framework="$app/Contents/Frameworks/Sparkle.framework"
  mkdir -p "$app/Contents/Frameworks"
  ditto "$sparkle/Sparkle.framework" "$framework"
  cp "$sparkle/LICENSE" "$app/Contents/Resources/licenses/Sparkle.txt"
  # Sign nested executables inside out, retaining Sparkle's service entitlements.
  for part in "$framework"/Versions/B/XPCServices/*.xpc "$framework"/Versions/B/Autoupdate "$framework"/Versions/B/Updater.app "$framework"; do
    codesign --force --options runtime --preserve-metadata=entitlements --sign "${CODESIGN_IDENTITY:--}" "$part"
  done
}
