# Install Factory

Factory runs as one native executable with the browser editor, CLI, MCP server, SQLite and starter projects embedded. The optional integrations and SDK are separate packages.

## Use the Mac app

On Apple Silicon with macOS 14 or later, look for `Factory-Mac-arm64.dmg` on [GitHub Releases](https://github.com/Zelto-ai/factory/releases). If the release only includes command-line archives, follow the terminal instructions below.

1. Open the DMG, drag **Factory.app** onto **Applications**, and eject the disk image.
2. Launch Factory from Applications and create your local account. The editor and sample project are included. You do not need to install developer tools.
3. Keep the app open to run local agents. Signed releases update automatically. Your local account and project remain in `~/Library/Application Support/Factory/Local/`.

The Mac app includes Node and [Pi](https://github.com/Zelto-ai/factory/blob/main/docs/local-agents.md#run-pi-inside-factory). The standalone package embeds the Pi worker and needs Node.js 24 on PATH to run it. For a development build, run `npm --prefix integrations/pi ci --ignore-scripts` and `npm --prefix integrations/pi run build` before compiling Rust. The install and packaging scripts do this automatically.

The following instructions are for the standalone CLI and server.

## Install a release

Releases support Apple Silicon Macs and Linux with glibc on x86-64 or ARM64. They include the editor and [update themselves](https://github.com/Zelto-ai/factory/blob/main/docs/updates.md). Use the [GitHub CLI](https://cli.github.com) to download the latest one into a new directory.

On a Raspberry Pi 4 or 5, use a 64-bit operating system such as Raspberry Pi OS (64-bit) based on Debian 13. The Linux ARM64 archive is named `factory-vVERSION-aarch64-unknown-linux-gnu.tar.gz`. Releases through `v0.1.0-preview.2` shipped without this archive.

```sh
(
set -e
case "$(uname -sm)" in
  "Darwin arm64") target=aarch64-apple-darwin ;;
  "Linux x86_64") target=x86_64-unknown-linux-gnu ;;
  "Linux aarch64"|"Linux arm64")
    [ "$(getconf LONG_BIT)" = 64 ] || { echo 'Use a 64-bit Linux installation.' >&2; exit 1; }
    target=aarch64-unknown-linux-gnu ;;
  *) echo "Unsupported platform $(uname -sm)" >&2; exit 1 ;;
esac
mkdir factory-download
cd factory-download
gh release download --repo Zelto-ai/factory \
  --pattern "factory-*-$target.tar.gz" --pattern "factory-*-$target.tar.gz.sha256"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum -c factory-*.tar.gz.sha256
else
  shasum -a 256 -c factory-*.tar.gz.sha256
fi
tar -xzf factory-*.tar.gz
mkdir -p "$HOME/.local/bin"
install -m 755 factory-v*/factory "$HOME/.local/bin/factory"
"$HOME/.local/bin/factory" --version
)
```

Keep the executable in a directory your user can write to, so Factory can replace it. Add that directory to PATH, then [start a project](#start-a-project). Releases are not notarized by Apple. If you download the archive with a browser instead, macOS may block it.

Already have a verified archive? Skip to [unpacking the binary](#use-a-ci-archive).

## Build from GitHub on macOS or Linux

Use stable Rust with Cargo, Node.js 24 with npm, Git and a C compiler. On macOS, install the Xcode Command Line Tools. On Ubuntu, install the build-essential package. The build uses the repository’s npm and Cargo lockfiles.

```sh
git clone --depth 1 --branch main https://github.com/Zelto-ai/factory.git factory-src &&
  (cd factory-src && ./scripts/install.sh)
```

This command builds the latest commit on the main branch. To choose another revision, replace `main` with the desired tag or branch. The installer builds the editor before compiling Rust. A plain Cargo Git install skips the editor. The default destination is `$HOME/.cargo/bin/factory`, or `$CARGO_HOME/bin/factory` if you set Cargo’s home. To choose a different directory, run `./scripts/install.sh --bin-dir "$HOME/.local/bin"`. The installer leaves shell profiles alone and refuses to replace an existing executable unless you pass `--force`.

If your shell cannot find the command, use the full path printed by the installer or add the chosen directory to your shell’s PATH. For the default installation, run this in the current shell.

```sh
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
factory --version
```

## Choose a chat provider

The owner lands in Chat. To use a ChatGPT subscription, install the Codex CLI and run `codex login` on the Factory machine. Choose ChatGPT during sign-in. You can also [enable Claude Code on your personal machine](https://github.com/Zelto-ai/factory/blob/main/docs/chat-providers.md#use-claude-code-on-your-personal-machine) or [use local Ollama](https://github.com/Zelto-ai/factory/blob/main/docs/chat-providers.md#use-ollama-locally). Select **Factories** to work without a model. Invited members open the canvas directly.

## Start a project

Keep each project in its own directory, separate from the source checkout.

```sh
mkdir my-factory && cd my-factory && factory init && factory serve
```

Open [127.0.0.1:4141](http://127.0.0.1:4141) and create the owner account. The starter uses mock agents. To start with a scriptwriting workflow instead, use `factory init --template content` in an empty directory. With the content starter, choose **Factories → Research** and [walk through both channel reviews](https://github.com/Zelto-ai/factory/blob/main/examples/content/README.md#in-the-editor). Stop the server with Ctrl+C. To reopen a project, run `factory serve` from its directory.

Keep the local `.factory/` directory private. It holds accounts and task history. The CLI and MCP tools use your operating system’s file access. Give only trusted callers access to the project directory.

## Install the web app

Open the loopback URL printed by `factory serve` in Chrome or Edge and choose **Install Factory** from the address bar or browser menu. Launch Factory from its app icon to open it in a standalone window. Keep using the same hostname and port so the app opens the same server address.

The editor needs the running Factory server for workspaces, tasks and chat. When the server is unreachable, the installed app shows a **Try again** screen. The service worker caches only that screen. PWA installation is managed by the browser.

## Use a CI archive

The **Package Factory** workflow produces test artifacts for Apple Silicon Macs, x86-64 Linux and ARM64 Linux. Each artifact includes a native `.tar.gz` and a matching `.tar.gz.sha256` file. Choose a trusted workflow run for the commit you intend to use and unzip its artifact into a new directory. From that directory, check the archive and unpack it.

```sh
# macOS
shasum -a 256 -c factory-*.tar.gz.sha256
# Linux
sha256sum -c factory-*.tar.gz.sha256
```

Run only the checksum command for your operating system. Continue when it prints OK. The checksum detects corruption. These CI artifacts are unsigned.

```sh
tar -xzf factory-*.tar.gz
cd factory-v*-*/
./factory --version
```

Use that executable by its full path or copy it into a directory on PATH. The archive contains this guide, the project license and dependency notices. You can run the extracted binary without installing Rust or Node.js.

### Try the bundled content starter offline

From the extracted directory, use a new project directory. These commands leave your PATH and any existing projects alone.

```sh
binary="$PWD/factory"
mkdir ../my-content && cd ../my-content && "$binary" init --template content && "$binary" serve
```

Open the printed address, create the owner account and choose **Factories → Research**. Add a task to **Topics**. In **Channels → Available**, pick up the brief and open it under **Assigned to me**. Replace the template with your brief and choose **Approve and release**. Repeat for the script. Look under **Factories → Script → Ready to record** for the queued result. No model or external account is required.

Stop with Ctrl+C. To restart from inside `my-content`, run `"$binary" serve` in the same shell. In another shell, set `binary` to the absolute path of the extracted executable first.

## Update or remove

Servers installed from a published release [update themselves](https://github.com/Zelto-ai/factory/blob/main/docs/updates.md). Source builds and CI artifacts do not.

To update a source build, stop the server and back up your project directory, including `.factory/`. In the source checkout, run `git pull --ff-only` and then `./scripts/install.sh --force`, passing the same `--bin-dir` if you chose one. Check the destination before replacing an existing command. Restart from your project directory. To uninstall, remove the installed executable. The project and its local data remain in place.

## Verify a build

From a checkout, `./scripts/package.sh` creates a native archive and SHA-256 file in `dist/`. Pass an output directory to use another location. Packaging requires Python 3, tar and either sha256sum or shasum. It tests the packaged executable in an isolated project, including CLI work, embedded editor assets, first-run owner setup and an authenticated API request.

To repeat the smoke test, run `python3 scripts/check-install.py /path/to/factory` or pass a trusted archive with its adjacent checksum. Add `--browser` to run the Chromium account and workspace test after installing Playwright’s browser with `(cd ui && npx playwright install chromium)`. This browser check uses the checkout’s UI test dependencies.
