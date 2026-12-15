#!/bin/sh
# Build, test or bundle the Mac client. Needs only the Command Line Tools.
#   ./build.sh          create build/Factory.app
#   ./build.sh test     run the tests (set FACTORY_BIN to include the live ones)
set -eu
cd "$(dirname "$0")"

# Starting with the macOS 27 SDK, @State is a macro whose plugin ships only
# with Xcode. The Command Line Tools also carry the previous SDK.
if [ -z "${SDKROOT:-}" ] && ! xcodebuild -version >/dev/null 2>&1; then
  sdk=$(ls -d /Library/Developer/CommandLineTools/SDKs/MacOSX26.*.sdk 2>/dev/null | sort -V | tail -1)
  [ -z "$sdk" ] || export SDKROOT="$sdk"
fi

if [ "${1:-}" = test ]; then
  # SwiftPM does not always find this plugin in the Command Line Tools.
  plugins=/Library/Developer/CommandLineTools/usr/lib/swift/host/plugins/testing
  if [ -n "${SDKROOT:-}" ] && [ -d "$plugins" ]; then
    exec swift test -Xswiftc -plugin-path -Xswiftc "$plugins"
  fi
  exec swift test
fi

swift build -c release
app=build/Factory.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$(swift build -c release --show-bin-path)/FactoryMac" "$app/Contents/MacOS/Factory"
cp Info.plist "$app/Contents/Info.plist"

cp -R Resources/Fonts Resources/Icons "$app/Contents/Resources/"
# Logos and provider marks come from the web editor.
assets=../ui/public/assets
mkdir "$app/Contents/Resources/Images"
cp "$assets/factory-dark.svg" "$assets/mark-dark.svg" "$assets"/client-*.png "$app/Contents/Resources/Images/"

icons=build/Factory.iconset
rm -rf "$icons"
mkdir -p "$icons"
for size in 16 32 128 256 512; do
  sips -s format png -z $size $size icon.png --out "$icons/icon_${size}x$size.png" >/dev/null
  sips -s format png -z $((size * 2)) $((size * 2)) icon.png --out "$icons/icon_${size}x$size@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Contents/Resources/Factory.icns"
rm -rf "$icons"

# "-" signs for this Mac only. Pass a Developer ID to distribute the app.
codesign --force --options runtime --sign "${CODESIGN_IDENTITY:--}" "$app"
echo "Built $PWD/$app"
