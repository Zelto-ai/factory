#!/bin/sh
# Package the complete, signed app. No Finder or GUI session is required.
set -eu
cd "$(dirname "$0")"
identity=${CODESIGN_IDENTITY:--}
if [ -n "${NOTARY_PROFILE:-}" ] && [ "$identity" = - ]; then
  echo "Notarization requires a Developer ID Application identity." >&2
  exit 1
fi
codesign --verify --deep --strict build/Factory.app
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3,11) else "DMG packaging requires Python 3.11 or newer")'
tmp=$(mktemp -d "$PWD/build/dmg.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
python3 -m pip install --disable-pip-version-check --only-binary=:all: --require-hashes \
  --target "$tmp/tools" -r installer/requirements.txt
swift installer/background.swift
name="Factory-Mac-$(uname -m).dmg"
image="$tmp/$name"
PYTHONPATH="$tmp/tools" python3 -m dmgbuild -s installer/layout.py "Factory" "$image"
if [ "$identity" != - ]; then
  codesign --timestamp --sign "$identity" "$image"
  codesign --verify --strict "$image"
fi
if [ -n "${NOTARY_PROFILE:-}" ]; then
  xcrun notarytool submit "$image" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$image"
  xcrun stapler validate "$image"
  spctl --assess --type open --context context:primary-signature "$image"
fi
hdiutil verify "$image"
mv "$image" "build/$name"
(cd build && shasum -a 256 "$name" > "$name.sha256")
echo "Built $PWD/build/$name"
