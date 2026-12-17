#!/bin/sh
# Prepare a version-specific GitHub download and a stable per-architecture feed.
set -eu
cd "$(dirname "$0")"
tag="v$(sed -n 's/^version = "\(.*\)"$/\1/p' ../Cargo.toml | head -1)"
test "$tag" = "${GITHUB_REF_NAME:?Expected a release tag}"
arch=$(uname -m)
base="Factory-Mac-$arch"
prefix="https://github.com/Zelto-ai/factory/releases/download/$tag/"
feed="$PWD/build/$base.xml"
: "${SPARKLE_PRIVATE_KEY:?Expected Sparkle EdDSA signing key}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp "build/$base.dmg" "$tmp/"
printf '%s\n' "$SPARKLE_PRIVATE_KEY" | build/sparkle/bin/generate_appcast \
  --ed-key-file - --maximum-deltas 0 --download-url-prefix "$prefix" -o "$tmp/feed.xml" "$tmp"
python3 - "$tmp/feed.xml" "$prefix$base.dmg" "$tmp/$base.dmg" <<'PY'
import os, sys, xml.etree.ElementTree as ET
feed, url, image = sys.argv[1:]
item = ET.parse(feed).find('channel/item')
ns = '{http://www.andymatuschak.org/xml-namespaces/sparkle}'
assert item.findtext(ns+'version') == os.environ['FACTORY_MAC_BUILD']
enclosure = item.find('enclosure')
assert enclosure.get('url') == url and enclosure.get(ns+'edSignature')
assert int(enclosure.get('length')) == os.path.getsize(image)
PY
printf '%s\n' "$SPARKLE_PRIVATE_KEY" | build/sparkle/bin/sign_update --ed-key-file - --verify "$tmp/feed.xml"
mv "$tmp/feed.xml" "$feed"
