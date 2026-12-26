# Vercel Board bridge

Use a Vercel Board channel as a source for a Factory board and send results back after the entire task tree finishes. This optional Node process uses the real `@vercel/board` SDK. It connects to Factory over loopback or through the local CLI. The Rust runtime still owns execution and persists its own tasks in SQLite. The bridge does not replace the Rust `BoardProvider` implementation.

## Local demonstration

Use Node 22.18+ and stable Rust. Run from the repository root.

```sh
cargo build --locked
cd integrations/vercel-board
npm ci
npm test
npm run smoke
npm run smoke -- --factory-cli
```

The smoke test creates disposable local Board and Factory databases. It creates a temporary account, starts the bridge, submits a support ticket and forces the session to expire during review. The test checks that the bridge releases the claim and resumes the same Factory task after restart, then approves the mock spec and checks for exactly one ready result on Board. Run `npm run smoke -- --local-no-auth` to exercise a disposable server without accounts. The second smoke test imports a synthetic Linear issue through Board’s real sync import API, automatically makes it a task, runs the local CLI against an isolated project and checks that the approved result reaches Board once. Neither test needs a Vercel account or cloud requests.

## Run the bridge

If you use the bundled `factory board` commands, rerun `factory board setup` after upgrading to this bridge version. Factory installs each adapter version in its own cache.

Start `factory serve` from the root with the [starter definition](../../factory.yaml). Set up the owner in the UI and invite a dedicated editor to the target workspace. The example uses mock workers. Workspaces with host commands require the owner.

In another shell, run these commands from `integrations/vercel-board`. Supply the bridge account's `FACTORY_EMAIL` and `FACTORY_PASSWORD` to the **bridge process** through a private environment or secret manager. Keep them out of arguments, shell history, Board tasks and project files. Use an account without an authenticator app, because the bridge cannot enter codes. In HTTP mode, omit both only for a disposable `factory serve --local-no-auth` project.

```sh
node --input-type=module <<'JS'
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
const backend = local({ dir: ".factory/board" });
const team = board({ backend });
const result = await team.tasks.create("support", "Export loses the final row.");
console.log(result.task.id);
await backend.close();
JS

node bridge.mjs --channel support --workspace studio --board inbox \
  --publish resolved=done --once
```

Approve the spec in Factory. The bridge writes the result to the local Board channel `done` and completes the original `support` task. The `resolved` task remains in the Factory outbox.

- `--once` claims at most one ready task and waits through any reviews. Omit it to keep two workers running. Use Ctrl+C to release held claims.
- `--local DIR` selects a local Board directory. It defaults to `.factory/board` in the current working directory.
- `--remote NAME` opts into a **live, existing board** using the SDK's Vercel credentials and team selection. Pin the team with `--scope TEAM` (slug or ID) and confirm the board before running. The bridge rejects a custom `BOARD_URL`. Remote mode can process real work and publish real tasks.
- `--port NUMBER` selects the local Factory server. The default is 4141.
- `--channel` selects an exact Board channel. The bridge uses the SDK's default ownership rules. Use a dedicated channel containing trusted text tasks. Avoid overlapping routes or chains that lead back to the source.
- Repeat `--publish factory-board=board-channel` for each terminal output. Only unwatched Factory boards can be published. Unmapped queues, disabled workers and human reviews keep the source pending. A completed agent with no outputs requires no mapping.

In HTTP mode the bridge signs in once over loopback, keeps the seven-day session token in memory and attempts to sign out on shutdown. Expired or revoked sessions and denied access stop the bridge and release held claims. Check the account and restart with the same route to resume. The bridge never automatically resubmits a password.

## Run as the local project operator

On the machine that owns the project, use the trusted local CLI instead of signing in. Supply both `--factory-bin` and an absolute `--config` path. Omit `--port`, `FACTORY_EMAIL` and `FACTORY_PASSWORD`. This process has operator rights across the entire file, even when its route names one workspace. Use a dedicated project if the incoming text is untrusted. Keep `factory serve` running on that same project to process work and review drafts.

```sh
node bridge.mjs --factory-bin factory --config "$HOME/my-factory/factory.yaml" \
  --channel support --workspace studio --board inbox --publish resolved=done
```

The bridge sends state and enqueue requests as JSON to `factory command` over stdin. It never puts the incoming task in shell arguments. Each CLI request has a 15-second timeout, a 1 MiB input limit and a 64 MiB response limit.

## Bring synced messages into Factory

[Vercel Board syncs](https://github.com/vercel/board/blob/main/packages/board/docs/02-sync/05-managed.md) put Slack messages and Linear, Jira and GitHub issues on Board as ordinary threads. By default you choose which ones to [turn into tasks](https://vercel.com/docs/board/concepts/tasks). Use the same Board identity for that step and the bridge. From this directory after `npm ci`, replace the example team, board, channel and root ID with yours. These commands access a **real Vercel board**. The last one creates a task and may start a worker.

```sh
./node_modules/.bin/vb --scope my-team --name General syncs support
./node_modules/.bin/vb --scope my-team --name General read support --json
./node_modules/.bin/vb --scope my-team --name General tasks create 812
```

For **automatic intake**, copy the exact `from` value of a synced root from the read result. A project sync might say `www/linear` and a managed Slack sync might say `board-sync/slack-T0ACME`. The sync key can differ from the connector name and the `syn_…` management ID. Use a dedicated channel and restrict who can send to its source. Every matching new root can trigger workers, including host commands configured by the operator.

```sh
node bridge.mjs --remote General --scope my-team --channel support \
  --sync-source www/linear --workspace studio --board inbox --publish resolved=done \
  --factory-bin factory --config "$HOME/my-factory/factory.yaml"
```

- Each launch starts at the channel’s current cursor. It watches only new, nonempty root messages from that key. It skips replies, edits to old messages, deleted messages, existing tasks and posts written on Board. A sync may itself import an old issue as a new root when the issue changes.
- The flag adds automatic promotion to the usual ready-task queue. It does **not** filter which existing ready tasks the workers claim. Use a separate input channel for each route. Remote automatic intake requires `--scope`. Omit `--once` in this mode.
- While the workspace is paused, the cursor waits. After a restart already-promoted tasks survive on Board. Messages received while the bridge was stopped or before promotion completed require manual selection. A lost response retries the page. Board allows one task per thread, and the bridge reuses the same Factory request key.
- Only the root text becomes task input. With a raw connector the event payload is an attachment and only its type reaches Factory. Completing a task updates Board’s task state. It does not post a reply to the source platform.

## Delivery semantics

The bridge polls the Factory state and renews its Board lease. A source thread generates a stable Factory request key. If the process stops after enqueueing, another claim with the same route can resume the task. Keep the same route and both databases until outstanding claims settle.

A published task waits on the source via Board's `needs` relationship. Output IDs are deterministic, so a retry after a lost response does not duplicate a handoff. The bridge uses `noSync` for output tasks. Treat mapped channels as destinations authorized to see the full result.

With [selective delivery](../../SPEC.md#selective-delivery), the bridge waits for the tasks the agent actually sent. A skipped channel needs no mapping. Two reports sent to one mapped channel produce two Board tasks. A successful run that sends no tasks completes its source without posting.

For each mapped output the bridge preserves its text and appends any missing HTTPS links from that task’s `input_artifacts`, including their titles when available. A report can include a PR link while a separate request for help omits it. References attached only to a parent’s summary stay in Factory. The bridge never fetches linked files. Live GitHub and Linear labels remain on their synced Board threads.

A rejected or failed Factory task fails the source. The bridge checks every outgoing message, including appended references, against Board's 10,000-character limit before writing any of them. A result over the limit fails the source. For a recoverable failure, retry the Factory task first and then reopen the Board task. Transport errors release the claim for retry. If release fails, the lease expires. Canceling a source does not cancel work already in Factory.

This adapter transfers task text and outgoing artifact links. Binary attachments, identities, comments and credentials stay on the source system. It publishes only descendants of tasks it claimed. Schedule and webhook runs remain local. Factory can continue running without this process, and paused or pending tasks consume bridge worker slots. Use this bridge for small queues, since it reads the full Factory state while waiting.
