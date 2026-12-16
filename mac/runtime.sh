#!/bin/sh
# Run from mac/ during packaging. Only the build machine needs curl and npm.
set -eu
contents=$1
version=24.24.0
case "$(uname -m)" in
  arm64) arch=arm64; sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
  x86_64) arch=x64; sha=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
  *) echo 'Unsupported Mac architecture' >&2; exit 1 ;;
esac
name="node-v$version-darwin-$arch"
mkdir -p build/runtime
archive="build/runtime/$name.tar.gz"
if ! echo "$sha  $archive" | shasum -a 256 -c - >/dev/null 2>&1; then
  curl --fail --location --retry 2 --silent --show-error "https://nodejs.org/dist/v$version/$name.tar.gz" -o "$archive"
fi
echo "$sha  $archive" | shasum -a 256 -c -
tar -xOf "$archive" "$name/bin/node" > "$contents/Helpers/node"
chmod 755 "$contents/Helpers/node"
tar -xOf "$archive" "$name/LICENSE" > "$contents/Resources/licenses/node.txt"

board="$contents/Resources/Board"
mkdir "$board"
for file in package.json package-lock.json managed.mjs bridge.mjs inspector.mjs; do
  cp "../integrations/vercel-board/$file" "$board/"
done
npm --prefix "$board" ci --ignore-scripts --no-bin-links --no-fund --no-audit
# Only V8 needs JIT permissions. Keep the app and Rust engine unentitled.
codesign --force --options runtime --entitlements Node.entitlements --sign "${CODESIGN_IDENTITY:--}" "$contents/Helpers/node"
(cd "$board" && "$contents/Helpers/node" --input-type=module -e \
  "await import('./bridge.mjs'); await import('./managed.mjs'); await import('./inspector.mjs')")
