# Install Factory

Factory runs as one native executable with the browser editor, CLI, MCP server, SQLite and starter projects embedded. The optional integrations and SDK are separate packages.

## Use the Mac app

With a [Factory for Mac](https://github.com/Zelto-ai/factory/blob/main/mac/README.md) ZIP for your Mac, unzip it, move **Factory.app** to Applications and open it. The app starts its own local project and includes the full editor. macOS 14 or later is required. Development ZIPs use a local signature and may be blocked by macOS.

The Mac app includes Node and [Pi](https://github.com/Zelto-ai/factory/blob/main/docs/local-agents.md#run-pi-inside-factory). The standalone package embeds the Pi worker and needs Node.js 24 on PATH to run it. For a development build, run `npm --prefix integrations/pi ci --ignore-scripts` and `npm --prefix integrations/pi run build` before compiling Rust. The install and packaging scripts do this automatically.

The following instructions are for the standalone CLI and server.

## Install a release

Releases support Apple Silicon Macs and Linux with glibc on x86-64 or ARM64. They include the editor and [update themselves](https://github.com/Zelto-ai/factory/blob/main/docs/updates.md). Use the [GitHub CLI](https://cli.github.com) to download the latest one into a new directory.

On a Raspberry Pi 4 or 5 that stores its project on an SD card, turn on the [Raspberry storage mode](https://github.com/Zelto-ai/factory/blob/main/docs/storage.md). Use a 64-bit operating system such as Raspberry Pi OS (64-bit) based on Debian 13. The Linux ARM64 archive is named `factory-vVERSION-aarch64-unknown-linux-gnu.tar.gz`. Releases through `v0.1.0-preview.2` shipped without this archive.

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

To choose another revision, replace `main` with the desired tag or branch. The installer builds the editor before compiling Rust. A plain Cargo Git install skips the editor. The default destination is `$HOME/.cargo/bin/factory`, or `$CARGO_HOME/bin/factory` if you set Cargo’s home. To choose a different directory, run `./scripts/install.sh --bin-dir "$HOME/.local/bin"`. The installer leaves shell profiles alone and refuses to replace an existing executable unless you pass `--force`.

If your shell cannot find the command, use the full path printed by the installer or add the chosen directory to your shell’s PATH. For the default installation, run this in the current shell.

```sh
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
factory --version
```

## Choose a chat provider

The owner lands in Chat. Open **Settings → Codex** to [install Codex and check ChatGPT sign-in](https://github.com/Zelto-ai/factory/blob/main/docs/chat-providers.md#install-a-missing-cli-from-factory) on the Factory machine. From a terminal on that machine, use `factory install-cli codex` and follow the printed sign-in instructions. You can also [enable Claude Code on your personal machine](https://github.com/Zelto-ai/factory/blob/main/docs/chat-providers.md#use-claude-code-on-your-personal-machine) or [use local Ollama](https://github.com/Zelto-ai/factory/blob/main/docs/chat-providers.md#use-ollama-locally). Select **Factories** to work without a model. Invited members open the canvas directly.

## Start a project

Keep each project in its own directory, separate from the source checkout.

```sh
mkdir my-factory && cd my-factory && factory init && factory serve
```

Open [127.0.0.1:4141](http://127.0.0.1:4141) and create the owner account. The starter uses mock agents. To start with a scriptwriting workflow instead, use `factory init --template content` in an empty directory. With the content starter, choose **Factories → Research** and [walk through both channel reviews](https://github.com/Zelto-ai/factory/blob/main/examples/content/README.md#in-the-editor). Stop the server with Ctrl+C. To reopen a project, run `factory serve` from its directory.

Keep the local `.factory/` directory private. It holds accounts and task history. The CLI and MCP tools use your operating system’s file access. Give only trusted callers access to the project directory.

## Linux systemd service and optional HTTP watchdog

The Linux server can send health notifications to systemd from its existing runtime. There is one executable and one server process. On a systemd host with `systemd-sysusers` and `runuser`, inspect the service and its watchdog settings, then install from a **trusted release**. Run the privileged command from the verified download, outside the writable service directory. Finish active work first because enabling supervision restarts the service.

```sh
./factory install-service --watchdog --dry-run
sudo ./factory install-service --watchdog
./factory watchdog --once --json
systemctl show zelto-factory -p MainPID -p WatchdogUSec -p WatchdogTimestampMonotonic -p NRestarts
```

The standard installation uses `/var/lib/zelto-factory/bin/factory`, a private `/var/lib/zelto-factory/project` and loopback port 4141. It initializes the starter if the definition is missing. Create the owner account before exposing the server. Setup preserves an existing server unit and definition and refuses to replace a different installed binary. Use the normal update mechanism for upgrades. Omitting `--watchdog` leaves existing supervision settings unchanged.

The installer disables the old `zelto-factory-watchdog.service` if present, restores private binary permissions and adds `50-watchdog.conf` under `/etc/systemd/system/zelto-factory.service.d/`. It restarts Factory so systemd supplies the watchdog environment. Verify that the monotonic timestamp advances before removing any retired monitor unit. The standalone monitor command is retired. The one-shot diagnostic still checks port 4141.

Every 20 seconds, starting immediately, the server checks its bound loopback port with an anonymous GET to `/api/v1/session`. It identifies itself as `Factory-HealthCheck/1.0` and uses a 4 KiB buffer and a five-second deadline including the body. Only a complete HTTP 200 response with a body permits a `WATCHDOG=1` notification. Checks bypass the public proxy and launch no subprocess. A process outside systemd supervision does not run the loop.

If no heartbeat arrives for 75 seconds, systemd sends SIGTERM, allows up to 15 seconds for shutdown, then forces termination if necessary. The standard unit restarts Factory after four seconds. Manual stops are respected. For diagnostics use `journalctl -u zelto-factory.service`. To disable supervision, remove only the installer’s `50-watchdog.conf`, run `sudo systemctl daemon-reload` and restart the server during a maintenance window.

To check an existing HTTPS deployment that exposes both the editor and MCP, run `python3 scripts/check_health.py https://factory.example.com` from the checkout. This one-time check uses the same User-Agent as the watchdog. It expects a configured session endpoint (200) and Factory's missing-key response from MCP (401). It sends no credentials and does not control service recovery. For a proxy exposing only MCP, use the [MCP routing check](https://github.com/Zelto-ai/factory/blob/main/docs/remote-mcp.md#publish-the-endpoint).

### Small-memory ARM64 build

For a dedicated 64-bit Raspberry Pi OS (Debian 13) host, the following native Linux build uses the Rust toolchain's LLD to pack relative relocations. This reduces the pages loaded from the executable. Run after building the UI and Pi assets. Keep the same release verification key when rebuilding an auto-updating installation. The flags apply to this build only. Use the standard build for distributions without packed relocation support.

```sh
cargo rustc --locked --release --bin factory -- \
  -C link-arg="-B$(rustc --print sysroot)/lib/rustlib/aarch64-unknown-linux-gnu/bin/gcc-ld/" \
  -C link-arg=-fuse-ld=lld -C link-arg=-Wl,-z,pack-relative-relocs -C strip=symbols
```

## Install the web app

Open the loopback URL printed by `factory serve` in Chrome or Edge and choose **Install Factory** from the address bar or browser menu. Launch Factory from its app icon to open it in a standalone window. Keep using the same hostname and port so the app opens the same server address.

The editor needs the running Factory server for workspaces, tasks and chat. When the server is unreachable, the installed app shows a **Try again** screen. The service worker caches only that screen. PWA installation is managed by the browser.

On iPhone, open your HTTPS Factory address in Safari and choose **Share → Add to Home Screen**. The header stays fixed and opaque at the top edge because iOS 27 otherwise blurs the top of installed web apps. If an older icon still shows the blur after updating Factory, close and reopen the app. If the blur persists, remove the icon and add it again.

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
