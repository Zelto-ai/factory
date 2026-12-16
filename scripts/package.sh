#!/bin/sh
# Build a native archive. Nothing is installed outside the temporary staging area.
set -eu

if [ "${1:-}" = --help ]; then
    echo 'Usage: scripts/package.sh [OUTPUT_DIR]'
    exit 0
fi
if [ "$#" -gt 1 ]; then
    echo 'Usage: scripts/package.sh [OUTPUT_DIR]' >&2
    exit 2
fi

root=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
out=${1:-"$root/dist"}
mkdir -p "$out"
out=$(CDPATH='' cd "$out" && pwd)
cd "$root"
if ! command -v cargo >/dev/null 2>&1; then
    PATH="${CARGO_HOME:-"$HOME/.cargo"}/bin:$PATH"
    export PATH
fi
target=$(rustc -vV | sed -n 's/^host: //p')
[ -n "$target" ] || exit 1
tmp=$(mktemp -d "$out/.factory-package.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM

PATH="$tmp/bin:$PATH" ./scripts/install.sh --bin-dir "$tmp/bin"
version=$("$tmp/bin/factory" --version | awk '{print $2}')
[ -n "$version" ] || exit 1
name="factory-v$version-$target"
dir="$tmp/$name"
mkdir -p "$dir/licenses"
mv "$tmp/bin/factory" "$dir/factory"
cp docs/install.md "$dir/"
sh scripts/notices.sh "$dir" "$target"

archive="$name.tar.gz"
(
    cd "$tmp"
    COPYFILE_DISABLE=1 tar -czf "$archive" "$name"
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$archive" > "$archive.sha256"
    else
        shasum -a 256 "$archive" > "$archive.sha256"
    fi
)
python3 scripts/check-install.py "$tmp/$archive"
mv "$tmp/$archive" "$tmp/$archive.sha256" "$out/"
printf 'Verified %s/%s and its SHA-256 checksum.\n' "$out" "$archive"
