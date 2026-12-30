# Keep Factory up to date

A server installed from a Factory release updates itself. It looks for a new release shortly after starting and then about every six hours. When one is available, it downloads and checks it in the background, waits until no task is running, replaces its executable and restarts. The address, process ID, sign-in sessions and queue stay the same. No service manager is required.

Builds from a source checkout and CI test artifacts have no release key. They never contact the release server. Update them with `git pull --ff-only` and `./scripts/install.sh --force`, then restart the server.

## Choose how updates install

The installation owner can open **Settings → Updates**. The choice applies to the server for this project and every workspace in it.

| Mode | Behavior |
| --- | --- |
| `auto` | Installs a new release between tasks. This is the default. |
| `notify` | Checks on the same schedule and shows a notice. Installs only on request. |
| `off` | Never contacts the release server unless you ask for a check or an update. |

```sh
factory update                # install the latest release now
factory update check          # look without installing
factory update mode notify
factory update status --json
```

Run these commands in the project directory. They reach the running server over a private local socket, so they need the same operating system user. `factory update` waits for the result. Without a running server, it replaces the executable directly. Outside a project it can still check and install.

SDK owners use `client.updates()`, `client.updates({ operation: "install" })` and `client.updates({ operation: "mode", mode: "notify" })`. Full-access MCP clients use `factory_update` with the same `request` object, after explicit approval. Read-only MCP does not expose it. Workspace members cannot read or change updates.

## What happens to running work

An automatic update looks for a moment without running tasks or chat replies and does not slow the queue. After 24 hours without one, it holds new tasks in the queue and waits for the running ones. **Update and restart** and `factory update` start holding new tasks at once. If tasks are still running after 30 minutes, the server resumes its queue and reports that it did not update. Factory never stops a task to install a release.

A running [Board listener](board-listener.md) can hold remote work and is not restored after a restart. Automatic updates wait until you stop it. An explicit update reports an error instead.

An open browser tab keeps the previous editor. It shows **Reload** after the server restarts and leaves your drafts alone until you choose it.

## If a release does not work

Before replacing anything, Factory verifies the release signature and checksum, runs the new executable and lets it open a copy of your project. A release that fails any of these checks is never installed.

If the new version still cannot start the server, it restores the previous executable and starts that instead. Factory reports the reason under **Settings → Updates** and in `factory update status`, and skips that release until you request it or a newer one appears. A process killed in the middle of its first start returns to the previous version the next time you run `factory serve`.

Each update first copies the definition and local databases to `.factory/backups/`. Factory keeps its last three copies and leaves anything else in that folder alone. They hold accounts and task history, so keep them private. Returning to the previous version does not restore them, because the databases stay readable by the previous release. To restore one yourself, stop the server, then copy its files over `.factory/` and the definition. Remove any `-wal` and `-shm` files beside the databases you replace.

The optional [Linux HTTP watchdog](install.md#linux-systemd-service-and-optional-http-watchdog) runs inside the server. Updates preserve the main PID and the systemd notification environment. The replacement server checks HTTP immediately. To return to a release predating native watchdog support, remove the watchdog drop-in and reload systemd before starting that release. Otherwise systemd will restart it for missing heartbeats.

Several projects can share one executable. The first server to update installs it. The others check their own project and restart into it at their next check. A CLI or MCP process that is already running keeps its version until you restart it.

If Factory cannot write to the directory that holds the executable, it reports that. Update it with the tool that installed it.

## Network access and trust

Factory requests `factory-update.json` and the archive for your platform from GitHub Releases over HTTPS. It sends no project, account or usage data. Set `FACTORY_UPDATE_URL` on the server to read the release information from a mirror. The archive still comes from the address in that signed information. The HTTP proxy variables apply.

The release information is signed with Ed25519. The matching public key is compiled into the executable, so a mirror, a project definition or the release host alone cannot supply a different program. An older signed release is ignored.

## Publish a release

Create the key once, on a trusted machine. Store the private key as a secret and keep an offline copy in a shared password manager. Anyone who can push a `v*` tag can publish a release without holding the key. Servers accept only the key they were built with, so a lost or replaced key means a manual reinstall for everyone.

```sh
public=$(node scripts/release.mjs key /secure/path/factory-update.key)
gh variable set FACTORY_UPDATE_KEY --body "$public"
gh secret set FACTORY_UPDATE_SIGNING_KEY < /secure/path/factory-update.key
```

For each release, set the version in `Cargo.toml`, run `cargo check` to refresh `Cargo.lock`, merge the change and push the matching tag, for example `v0.1.0-preview.2`. The **Release Factory** workflow checks the tag, packages and tests each platform, signs the update information and publishes everything together. Servers order versions by semantic versioning, so `0.1.0-preview.2` follows `0.1.0-preview.1` and `0.1.0` follows both.

Keep these contracts between releases.

- A database migration must leave data readable by the previous release. Older CLI and MCP processes share the files, and a rollback keeps them.
- `factory --version` and the hidden `factory --config PATH preflight` command must keep working. The installed version runs them to check its replacement.
- `factory serve` must keep accepting `--port`, `--workers` and `--local-no-auth`. The installed version uses them to start its replacement.

`python3 scripts/check-update.py` builds three versions with a throwaway key and exercises an automatic update during a running task, a rollback and a standalone install.
