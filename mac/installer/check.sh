#!/bin/sh
# Test the shipped filesystem, including the mount path used by Finder.
set -eu
cd "$(dirname "$0")/../build"
image="Factory-Mac-$(uname -m).dmg"
shasum -a 256 -c "$image.sha256"
mount=$(mktemp -d "${TMPDIR:-/tmp}/Factory test.XXXXXX")
trap 'rmdir "$mount"' EXIT
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount"; rmdir "$mount"' EXIT
test "$(readlink "$mount/Applications")" = /Applications
test -s "$mount/.DS_Store"
test -s "$mount/.background.tiff"
test -x "$mount/Factory.app/Contents/MacOS/Factory"
test -x "$mount/Factory.app/Contents/Helpers/factory"
test -x "$mount/Factory.app/Contents/Helpers/node"
codesign --verify --deep --strict "$mount/Factory.app"
