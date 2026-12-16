#!/bin/sh
# Run from the repository root after building the editor and engine.
set -eu
dir=$1
target=$2
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$dir/licenses"
cp integrations/pi/dist/licenses.txt "$dir/licenses/pi.txt"
cp LICENSE "$dir/"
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
