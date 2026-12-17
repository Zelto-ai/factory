# Release Factory for Mac

Local builds are ad hoc signed. They have no production feed and cannot be distributed as notarized downloads. A test build takes no production credentials.

## Test the download

From the repository root, use macOS with Swift, Rust, Node.js 24 and Python 3.11+ with pip.

```sh
./mac/build.sh
./mac/installer/check.sh
./mac/installer/check-update.sh
export FACTORY_APP="$PWD/mac/build/Factory.app"
FACTORY_BIN="$FACTORY_APP/Contents/Helpers/factory" ./mac/build.sh test
```

The disk image check mounts the actual DMG and validates its checksum, Finder layout, Applications link and code signature. The update check signs a disposable copy with a temporary Ed25519 key, validates the appcast and rejects a changed URL. It does not exercise a production upgrade. Before enabling distribution, test a real upgrade on a clean Mac with two signed builds, including account sign-in after relaunch.

## Configure GitHub Releases

The tag workflow keeps CLI-only releases working until the repository variable `FACTORY_MAC_RELEASE` is set to `true`. Once enabled, a failed Mac job blocks the whole release. Keep it enabled for future releases because Sparkle follows the latest GitHub Release. Use protected release tags. Never check credentials or private keys into the repository.

1. Create a Developer ID Application certificate. Set `MAC_DEVELOPER_ID` to its full signing identity. Store the base64-encoded certificate and private key export in the secret `MAC_CERTIFICATE_P12_BASE64` and the export password in `MAC_CERTIFICATE_PASSWORD`.
2. Create an App Store Connect team API key with notarization access. Set the variables `MAC_NOTARY_KEY_ID` and `MAC_NOTARY_ISSUER`. Put the base64-encoded P8 in the secret `MAC_NOTARY_P8_BASE64`.
3. Follow [Sparkle’s key setup](https://sparkle-project.org/documentation/) with `mac/build/sparkle/bin/generate_keys` after the local build. Keep the private key backed up securely. Set `SPARKLE_PUBLIC_KEY` to the public key and the secret `SPARKLE_PRIVATE_KEY` to the single-line exported private key. Keep this key pair stable across releases. The CLI updater has a separate key.
4. Enable the variable and follow the normal version-tag release process. The Apple Silicon job signs the app and embedded helpers, notarizes the app and DMG, validates the disk image, then signs the update feed. GitHub publishes the DMG, checksum, signed XML and CLI packages together. Only enable the website download after verifying the published assets.

The release workflow run number is the increasing CFBundleVersion. Preserve its sequence when renaming workflows. The version shown in Finder comes from Cargo.toml. Sparkle uses a stable feed at `https://github.com/Zelto-ai/factory/releases/latest/download/Factory-Mac-arm64.xml` and a version-specific DMG URL. The whole bundle updates together. The embedded CLI never updates itself.

For a local Developer ID build, supply `CODESIGN_IDENTITY`, `NOTARY_PROFILE`, `SPARKLE_PUBLIC_KEY` and an increasing numeric `FACTORY_MAC_BUILD` to `./mac/build.sh`. The profile must already exist in the local keychain. Only the release job needs the Sparkle private key.
