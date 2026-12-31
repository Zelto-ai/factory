# Operate a local workspace

Run `cargo build --locked` and put the absolute path of `target/debug` on PATH. Create a disposable project with `factory init` in an empty directory. Keep the generated `factory.yaml` in version control, and ignore `.factory/` in your project. Do not commit task history. Use `--config path/to/factory.yaml` to target a different project.

## Check a workspace

Run `factory doctor -w studio` before enabling a worker or investigating a stalled inbox. For automation, use `--json` and inspect each check's `level`, `code`, `target` and `message`. A successful command means the report was produced. Check for `error` entries before sending real work. A warning can be intentional, for example while the team is reviewing a draft or has paused the workspace.

Open **Doctor** in the left navigation or search for **Check workspace** in Commands. Select **Errors** or **Warnings** to narrow the report. Follow a failing trigger or agent to its settings, then return to **Doctor** and select **Rescan**. The same report is available through `factory_doctor` in MCP and `client.workspace("studio").doctor()` in the SDK.

Warnings about pending reviews, unanswered tasks and failed tasks link to **Activity** with the relevant status selected. You can also open **Activity** directly or search for **Task history** in Commands. Find a task by ID, text, agent or channel and open it to inspect the handoff. A bookmark such as `#workspace=studio&page=activity&status=review` keeps the workspace and status filter. Search text stays out of the URL.

The check only inspects local settings and queue state. It does not run an agent, send a test event or verify remote credentials. The CLI and MCP see their own process environments. Use the editor or SDK to check the running server. Restart that server after changing its environment or session bindings.

## Review a draft across two factories

```sh
factory enqueue -w studio inbox "CSV export is blank" --key ticket-42
factory work -w studio
factory tasks -w studio
```

Find the review on `specs` with [Channels](channels.md). Read its draft with `factory tasks -w studio TASK_ID`. Use the version from that **channel task**. An optional final argument replaces the draft with edited text.

```sh
factory approve -w studio TASK_ID --version VERSION "Fix the CSV export and include a regression test"
factory work -w studio
factory tasks -w studio
```

The spec and development tasks are complete. The final result waits in the unstaffed `resolved` board. No actual repository was changed. Both agents use the mock provider.

### When another reviewer acts first

The CLI, MCP, SDK and editor all submit the revision they read. If another person or agent has already changed it, read the current task again before making a new decision. Never automatically replay an approval on a newer version.

While the task panel is open, the editor keeps unsent text in memory when a new revision arrives. Copy any draft, feedback or manual answer you want to keep. Choose **Discard edits and view latest**, review the new content, then apply any relevant edits. Reloading the page or closing the tab loses unsent text.

## Continuous operation

`factory serve` binds to 127.0.0.1:4141. Use `--port` for another port and `--workers` to adjust the default of two independent workers. Run one active server per project. It reloads the file between claims, checks [triggers](triggers.md) and runs tasks while the process is alive. Keep it on an always-on host for unattended operation. Release builds [update themselves](updates.md) between tasks.

- `factory run -w studio writer "Check open tickets"` queues a directed task. It bypasses board competition. Use `--key` on run or enqueue for retries. Reusing a key for the same target and workspace returns the first result even if the body changes.
- `factory pause -w studio` stops new claims and scheduled starts. Existing work finishes and incoming events can still queue. Use `factory resume -w studio` to continue.
- `factory work` is a bounded drain of all unpaused workspaces, useful with the server stopped. Use `factory work -w studio` to process just Studio. It skips the scheduler. The default maximum is 100 claims.
- `factory answer` finishes an answer already pending from a pre-upgrade worker. `changes` remains available for pre-upgrade agent drafts only. `reject` closes a review. `retry` requeues a failed task. All require a workspace, ID and expected version.
- Each agent runs one task at a time. A command has 120 seconds by default. Set FACTORY_SESSION_TIMEOUT_SECS to 1–86400 for a different process-wide agent timeout. A running worker renews its claim every 45 seconds. If it disappears, its claim expires 150 seconds after the last renewal. The next worker marks it failed. Check for external side effects before retrying. If another process keeps the task database locked, the worker tries to save its renewal or finished result again while the claim is live.
- Decisions, attempts, snapshots and input and output text live in plaintext under `.factory/tasks.sqlite3`. On a Raspberry Pi or another slow disk, consider the [Raspberry storage mode](storage.md). A custom filename instead of factory.yaml gets its own subdirectory. Keep IDs stable. Deleting a resource hides or strands its pending work until its ID is restored.

## Local control API

Use `GET /api/v1/state` to read the current configuration, tasks, available providers, scheduled times and paused workspaces. Send JSON to `POST /api/v1/command` or pipe the same body to `factory command --json`.

```sh
echo '{"action":"enqueue","workspace":"studio","board":"inbox","input":"Blank export","key":"one"}' | factory command --json
echo '{"action":"state"}' | factory command --json
```

Use `save` with the complete previous `base` configuration and a new `config`. The service compares the base before atomically replacing the file. This rewrites YAML formatting and comments. Human or agent edits in Git can also use the validated file directly. The HTTP control plane trusts local callers and can edit every workspace. Never expose it publicly.

## Trusted providers

Set `FACTORY_SESSIONS` to an absolute path outside your project containing a JSON map such as `{"echo":["cat"]}`. Set an agent's `provider` to `echo` for a local smoke test. Commands receive instructions, a blank line and the input on stdin. UTF-8 stdout becomes the result. Model, repository and environment metadata are passed as FACTORY_MODEL, FACTORY_REPO and FACTORY_ENVIRONMENT along with FACTORY_WORKSPACE, FACTORY_AGENT, FACTORY_TASK_ID and FACTORY_ATTEMPT. A wrapper must implement any provisioning or isolation. The runtime itself does not clone a repository or create a sandbox.

Only enable trusted commands for reviewed workflows. A worker inherits your OS permissions and environment except for FACTORY_HOOK_* signing keys. A review holds output delivery and cannot undo actions the command has already taken. Keep untrusted message content out of shell arguments. Use the mock provider for untrusted examples.

A trusted adapter can print `FACTORY_ERROR: ` followed by a short user-facing diagnostic as its first stderr line and exit with nonzero status. Keep it under 500 bytes and free of secrets. Other stderr output is drained and discarded. Local process timeouts cannot guarantee cancellation of remote work. The [T3 adapter](../integrations/t3/README.md) keeps private receipts so an operator can check interrupted attempts before retrying.

## Conditional state reads

For repeated GETs, keep the weak ETag from the last successful state response and send it as If-None-Match. A 304 has no body. Reuse the snapshot you already have. On a fresh 200 replace your snapshot and discard the previous validator if the new response has none. The server invalidates on configuration changes, task writes, other processes committing changes, restart and minute boundaries for schedules. The editor, SDK and Board bridge handle these reads automatically. A fresh snapshot still includes complete history.
