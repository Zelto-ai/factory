#!/bin/sh
# Build the editor first. A plain Cargo Git install produces a headless binary.
set -eu

usage() {
    echo 'Usage: scripts/install.sh [--bin-dir DIR] [--force]'
    echo 'Build Factory from this checkout. By default, install to Cargo’s bin directory.'
}

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

original_path=$PATH
cargo_bin=${CARGO_HOME:-"$HOME/.cargo"}/bin
bin_dir=$cargo_bin
force=no
while [ "$#" -gt 0 ]; do
    case "$1" in
        --bin-dir)
            [ "$#" -ge 2 ] && [ -n "$2" ] || fail 'Provide a directory after --bin-dir.'
            bin_dir=$2
            shift 2 ;;
        --force) force=yes; shift ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
done

case "$bin_dir" in
    /*) ;;
    *) bin_dir="$PWD/$bin_dir" ;;
esac
destination="$bin_dir/factory"
[ ! -d "$destination" ] || fail "A directory already exists at $destination."
if [ "$force" = no ] && { [ -e "$destination" ] || [ -L "$destination" ]; }; then
    fail "Already exists at $destination. Choose --bin-dir DIR or use --force to replace it."
fi

if ! command -v cargo >/dev/null 2>&1 && [ -x "$cargo_bin/cargo" ]; then
    PATH="$cargo_bin:$PATH"
    export PATH
fi
for tool in cargo rustc node npm; do
    command -v "$tool" >/dev/null 2>&1 || fail "Missing $tool. Install stable Rust and Node.js 24 with npm. See docs/install.md."
done

cd "$(dirname "$0")/.."
target=$(rustc -vV | sed -n 's/^host: //p')
[ -n "$target" ] || fail 'Could not identify the native Rust target.'
build_dir=${CARGO_TARGET_DIR:-target}
npm --prefix integrations/pi ci --include=dev --include=optional --ignore-scripts --no-fund --no-audit
npm --prefix integrations/pi run build
npm --prefix ui ci --include=dev --include=optional --no-fund --no-audit
npm --prefix ui run build
[ -s ui/dist/index.html ] && grep -q '/assets/.*\.js' ui/dist/index.html ||
    fail 'The editor build is incomplete. Check the npm build output.'
cargo build --release --locked --bin factory --target "$target" --target-dir "$build_dir"

# Stage on the destination filesystem. A failed build or copy leaves an
# existing installation intact. Never change shell profiles or use sudo.
mkdir -p "$bin_dir"
stage=$(mktemp -d "$bin_dir/.factory-install.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' HUP INT TERM
install -m 755 "$build_dir/$target/release/factory" "$stage/factory"
"$stage/factory" --version
if [ "$force" = yes ]; then
    mv -f "$stage/factory" "$destination"
else
    ln "$stage/factory" "$destination"
fi
printf 'Installed %s\n' "$destination"
case ":$original_path:" in
    *":$bin_dir:"*) ;;
    *) printf 'Add %s to PATH or use the full path above.\n' "$bin_dir" ;;
esac
