#!/bin/sh
# Sign a throwaway copy. Never place test keys or test feeds in the release directory.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp ../Cargo.toml "$tmp/"
ln -s "$PWD/../ui" "$tmp/ui"
mkdir -p "$tmp/mac/build"
cp -R installer dmg.sh appcast.sh "$tmp/mac/"
ln -s "$PWD/build/sparkle" "$tmp/mac/build/sparkle"
ditto build/Factory.app "$tmp/mac/build/Factory.app"
cd "$tmp/mac"
unset CODESIGN_IDENTITY NOTARY_PROFILE
export GITHUB_REF_NAME="v$(sed -n 's/^version = "\(.*\)"$/\1/p' ../Cargo.toml | head -1)"
export FACTORY_MAC_BUILD=77
export SPARKLE_PRIVATE_KEY=$(node -e "const {privateKey}=require('node:crypto').generateKeyPairSync('ed25519');console.log(privateKey.export({format:'der',type:'pkcs8'}).subarray(-32).toString('base64'))")
pub=$(node -e "const c=require('node:crypto');const key=c.createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from(process.env.SPARKLE_PRIVATE_KEY,'base64')]),format:'der',type:'pkcs8'});console.log(c.createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32).toString('base64'))")
app=build/Factory.app
plist="$app/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$FACTORY_MAC_BUILD" "$plist"
plutil -replace SUPublicEDKey -string "$pub" "$plist"
plutil -replace SUFeedURL -string "https://github.com/Zelto-ai/factory/releases/latest/download/Factory-Mac-$(uname -m).xml" "$plist"
plutil -replace SURequireSignedFeed -bool YES "$plist"
codesign --force --options runtime --sign - "$app"
sh dmg.sh
sh appcast.sh
feed=build/Factory-Mac-$(uname -m).xml
sed -i '' 's|https://github.com/|https://gitlab.com/|' "$feed"
grep -q 'gitlab.com' "$feed"
if printf '%s\n' "$SPARKLE_PRIVATE_KEY" | build/sparkle/bin/sign_update --ed-key-file - --verify "$feed"; then
  echo "Modified feed accepted" >&2; exit 1
fi
echo "Signed update verified. Modified feed rejected."
