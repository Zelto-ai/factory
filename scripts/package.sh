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
cp LICENSE "$dir/"
cp docs/install.md "$dir/"
cp licenses/clients.md licenses/react-flow.txt ui/public/fonts.txt "$dir/licenses/"

# Include only license and notice text, never the metadata JSON or local paths.
cargo metadata --locked --offline --format-version 1 --filter-platform "$target" > "$tmp/cargo.json"
python3 - "$tmp/cargo.json" "$dir/licenses/dependencies.txt" <<'PY'
import json
from pathlib import Path
import sys

cargo = json.loads(Path(sys.argv[1]).read_text())
npm = json.loads(Path("ui/package-lock.json").read_text())
with Path(sys.argv[2]).open("w", encoding="utf-8") as out:
    def notices(label, directory):
        files = sorted(p for p in directory.iterdir() if p.is_file() and not p.is_symlink()
                       and p.name.upper().startswith(("LICENSE", "COPYING", "NOTICE", "UNLICENSE")))
        if not files:
            raise SystemExit(f"Missing license text for {label}. Review before packaging.")
        for path in files:
            print(f"\n--- {label} / {path.name} ---\n", file=out)
            print(path.read_text(encoding="utf-8"), file=out)

    for pkg in cargo["packages"]:
        if pkg["source"]:
            notices(f"Cargo {pkg['name']} {pkg['version']}", Path(pkg["manifest_path"]).parent)
    for key, pkg in npm["packages"].items():
        if key and not pkg.get("dev"):
            notices(f"npm {key.split('node_modules/')[-1]} {pkg['version']}", Path("ui", key))
PY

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
