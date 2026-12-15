# Vercel Board bridge

Use a Vercel Board channel as a source for a Factory board and send results back after the entire task tree finishes. This optional Node process uses the real `@vercel/board` SDK. It connects to Factory over loopback. The Rust runtime still owns execution and persists its own tasks in SQLite. The bridge does not replace the Rust `BoardProvider` implementation.

## Local demonstration

Use Node 22.18+ and stable Rust. Run from the repository root.

```sh
cargo build --locked
cd integrations/vercel-board
npm ci
npm test
npm run smoke
```

The smoke test creates disposable local Board and Factory databases. It creates a temporary account, starts the bridge, submits a support ticket and forces the session to expire during review. The test checks that the bridge releases the claim and resumes the same Factory task after restart, then approves the mock spec and checks for exactly one ready result on Board. Run `npm run smoke -- --local-no-auth` to exercise a disposable server without accounts. No Vercel account or cloud requests are needed.

## Run the bridge

Start `factory serve` from the root with the [starter definition](../../factory.yaml). Set up the owner in the UI and invite a dedicated editor to the target workspace. The example uses mock workers. Workspaces with host commands require the owner.

In another shell, run these commands from `integrations/vercel-board`. Supply the bridge account's `FACTORY_EMAIL` and `FACTORY_PASSWORD` to the **bridge process** through a private environment or secret manager. Keep them out of arguments, shell history, Board tasks and project files. Omit both only for a disposable `factory serve --local-no-auth` project.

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
- `--remote NAME` opts into a **live, existing board** using the SDK's Vercel credentials and team selection. Confirm your linked team and board before running. The bridge rejects a custom `BOARD_URL`. Remote mode can process real work and publish real tasks.
- `--port NUMBER` selects the local Factory server. The default is 4141.
- `--channel` selects an exact Board channel. The bridge uses the SDK's default ownership rules. Use a dedicated channel containing trusted text tasks. Avoid overlapping routes or chains that lead back to the source.
- Repeat `--publish factory-board=board-channel` for each terminal output. Only unwatched Factory boards can be published. Unmapped queues, disabled workers and human reviews keep the source pending. A completed agent with no outputs requires no mapping.

The bridge signs in once over loopback, keeps the seven-day session token in memory and attempts to sign out on shutdown. Expired or revoked sessions and denied access stop the bridge and release held claims. Check the account and restart with the same route to resume. The bridge never automatically resubmits a password.

## Delivery semantics

The bridge polls the Factory state and renews its Board lease. A source thread generates a stable Factory request key. If the process stops after enqueueing, another claim with the same route can resume the task. Keep the same route and both databases until outstanding claims settle.

A published task waits on the source via Board's `needs` relationship. Output IDs are deterministic, so a retry after a lost response does not duplicate a handoff. The bridge uses `noSync` for output tasks. Treat mapped channels as destinations authorized to see the full result.

A rejected or failed Factory task fails the source. A result over 10,000 characters fails the source instead of silently truncating text. For a recoverable failure, retry the Factory task first and then reopen the Board task. Transport errors release the claim for retry. If release fails, the lease expires. Canceling a source does not cancel work already in Factory.

This adapter transfers only task text. Attachments, identities, comments and credentials stay on the source system. It publishes only descendants of tasks it claimed. Schedule and webhook runs remain local. Factory can continue running without this process, and paused or pending tasks consume bridge worker slots. Use this bridge for small queues, since it reads the full Factory state while waiting.
