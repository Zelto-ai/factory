# Run an agent in T3 Code

## Connect a workspace over MCP

The Factory owner can connect a workspace to several T3 Code accounts or servers. Each connection has its own name, authorization and catalog. Factory for Mac includes Node.js 24. For a standalone server, install Node.js 24 on the Factory host. The Factory binary includes the MCP client. You can use it without installing a separate T3 CLI on that host.

1. In T3 Code, open **Settings → Sharing & access** and copy **MCP URL**. Use the T3 Connect HTTPS address for another machine or a loopback address when both apps run on this computer.
2. Open **Settings → T3 Code** in the Factory workspace. Name the connection, paste that URL and approve the sign-in in T3. Repeat for another account or machine with a different connection name. Complete the browser step on the Factory host so it can reach the local callback. Read-only access lets you inspect the catalog. To run agents, allow at least supervised access.
3. In **Factories**, select an agent and choose **T3 Code** under **Provider**. Choose the connection and environment, then select a repository, provider instance and model. Save the agent. Open **Doctor** to check its selection.
4. Submit a new task. By default a T3 agent starts a supervised thread in the selected project checkout. The completed reply flows to the agent’s output channels. Check T3 before retrying a task that stopped for input or lost its connection. A retry can start another thread.

You can also select **T3 Code** in the Chat model picker to build or revise a factory. Each turn sends the builder prompt and workspace context to a supervised T3 thread. Factory checks the returned proposal using the selected Chat permission mode. Stopping the local wait does not cancel a remote run.

Use **Refresh** in workspace settings after enabling a provider or adding a project in T3. The picker uses active projects, reachable linked environments and the models advertised by T3. T3 may shorten large catalogs. Disconnecting one account removes its local credentials and choices. Agents configured for that account cannot use a different connection automatically, even if it advertises the same projects and models. Revoke sign-in in T3 under **Sharing & access** to invalidate the grant there. Disconnecting cannot stop an existing thread.

Connect only to a trusted server and workspace. Submitted tasks can use the selected provider account and project files. Channel reviews happen after the T3 run. OAuth credentials stay on the Factory host under `$HOME/.config/zelto-factory/t3`, scoped by project and workspace. Keep authorization URLs private. A copied project needs its own connection.

### Completed threads

**Auto-settle T3 threads** is on by default for existing and new T3 Connect agents. Switch it off in agent settings or set `autoSettle: false` on the agent in YAML, CLI/MCP definition saves or the SDK. Factory uses the value captured for the run. Earlier completed threads are unchanged.

After saving a successful result and its handoffs, Factory checks the latest message on the same T3 connection and thread before requesting settlement. A newer message, failed run, pending T3 approval or invalid output leaves the thread open. Channel reviews continue independently in Factory. Settlement is best effort. If T3 refuses or the worker stops during cleanup, the task stays completed. Factory Chat conversations are separate.

### Agent permissions

An agent’s `runtimeMode` controls what T3 may do inside its thread. Omitting the field keeps existing agents at `approval-required`. For a `t3-connect` agent, the installation owner can choose `auto-accept-edits`, `auto` or `full-access` when supported by the provider and connection. T3 still enforces its own access limits. Factory Chat always requests `approval-required`. Channel reviews govern output delivery after execution.

Saving the agent applies its selected mode to direct runs, revisions, watched channels and triggers on the connected workspace. Review the project and inputs before using Full access. A schedule or webhook can start a run without a person present. To request approval again, save the agent in Supervised mode.

The provider catalog includes `supportedRuntimeModes` when advertised by T3. Refresh the connection to update the catalog.

### Resume approval

In **Settings → T3 Code**, use **Open authorization** if the browser blocked the tab. After a reload, choose **Restart approval** on the waiting connection to get a fresh link. Approve in the newest tab within five minutes. **Check status** reads the current state. An expired request shows **Reconnect**. Neither action requires pasting the MCP URL again.

In the CLI, SDK or MCP, repeat `connect` with the same workspace, connection name and MCP URL to restart pending approval. An active connection cannot be replaced this way. Only the connect response includes the private approval URL.

### Terminal, SDK and MCP

```sh
factory t3 connect -w content --connection "Team Mac" --url https://YOUR-T3-ADDRESS/mcp
# Open the printed authorization URL and approve the request.
factory t3 status -w content --json
factory t3 refresh -w content --connection "Team Mac" --json
factory doctor -w content
factory t3 disconnect -w content --connection "Team Mac"
```

`status` lists every connection and the combined environment catalog. Omitting `--connection` on `connect` or `disconnect` targets the default connection. Omitting it on `refresh` updates all connections. Existing single-connection workspaces keep their default environment IDs. For additional connections, copy the complete environment ID returned by Factory. Treat it as opaque even when the T3 environments have identical names.

For Chat, run `factory chat providers -w content --json`. Copy one complete model ID from `t3-connect` into `factory chat send -w content --provider t3-connect --model "$MODEL_ID" "Add a podcast factory"`. A Chat model ID combines environment, project, provider and model IDs.

In the SDK use `client.workspace("content").t3({operation:"connect",connection:"Team Mac",url})`, then `.t3()` for status or `.t3({operation:"refresh",connection:"Team Mac"})` for fresh choices. The Factory MCP tool `factory_t3` takes `workspace`, `operation`, optional `connection` for operations other than status and, for connect, `url`. Operations are `connect`, `status`, `refresh` and `disconnect`.

For a definition edit, select IDs from one environment in the combined `environments` list. Use its ID verbatim, even if it differs from the raw T3 environment ID. Set `provider` to `t3-connect`, `environment` to its ID, `repo` to a project ID and `model` to the string produced by `JSON.stringify([provider.id, model.id])`. Save through the normal workspace edit path. Keep paths, tokens and server settings out of the definition.

See [T3’s outside agents guide](https://github.com/pingdotgg/t3code/blob/ecb6443cc76b532d082d57749b47338d045c8c6b/docs/user/outside-agents.md) for connection permissions and linked environments.

## Existing host CLI adapter (`provider: t3`)

The optional Node adapter starts a fresh T3 thread in a Git worktree for an approved combination of workspace, agent, repository, environment and model. A private file maps those labels to a local project, base ref and T3 provider. T3 must already be running on the same machine with that project and model configured.

## Test offline first

From the Factory repository root, use Node 22.18+ on macOS or Linux. There are no npm dependencies. The tests use a disposable T3 executable, a loopback OAuth and MCP fixture with three overlapping account catalogs, and the actual Factory CLI.

```sh
cargo build --locked
FACTORY_BIN="$PWD/target/debug/factory" node --test integrations/t3/*.test.mjs
```

The tests check the host CLI contract, successful reviews, human questions, timeouts and retries. They never call a live provider.

## Configure a trusted host

1. Check `t3 thread start --help` for `--worktree`, `--wait`, `--json`, `--provider`, `--model` and stdin via `-`. The desktop installation may place the executable at `$HOME/.t3/bin/t3`. This adapter targets the [T3 host CLI](https://github.com/pingdotgg/t3code/blob/aa2b4a63d12b0b16fef7d2305bf20038624c9991/docs/user/outside-agents.md#host-scripts-t3-thread).
2. Choose a trusted project in T3. Check the project's default permissions and credentials. A worktree separates Git changes but grants no additional OS isolation. A Factory review holds the agent's result **after** the thread runs. It cannot prevent tool calls made during the run.
3. Save the following as `$HOME/.config/factory/t3.json` outside the repository. Replace every placeholder with the actual absolute path or T3 identifier. Keep its parent directory private and run `chmod 600 "$HOME/.config/factory/t3.json"`. Do not use shell variables or `~` inside JSON paths.

```json
{
  "cli": "/home/operator/.t3/bin/t3",
  "bindings": [
    {
      "workspace": "studio",
      "agent": "writer",
      "repo": "app",
      "environment": "local",
      "model": "spec",
      "project": "/home/operator/projects/app",
      "base": "main",
      "provider": "codex",
      "modelId": "replace-with-enabled-model-slug"
    }
  ]
}
```

4. Add an alias to your private `sessions.json` using the absolute Node executable, a reviewed copy of this adapter and the private settings path.

```json
{
  "t3": ["/absolute/path/to/node", "/absolute/path/to/thread.mjs", "/home/operator/.config/factory/t3.json"]
}
```

5. In a trusted copy of the [starter](../../factory.yaml), update the existing `writer` under `studio`. Leave the triggers disabled while testing. Keep its outputs and leave review enabled on the specs channel.

```yaml
provider: t3
repo: app
environment: local
model: spec
```

6. Export the settings for the Factory process. The outer timeout applies to every session command. The adapter reserves five seconds for cleanup. An optional top-level `timeoutSeconds` in `t3.json` may shorten the inner timeout.

```sh
export FACTORY_SESSIONS="$HOME/.config/factory/sessions.json"
export FACTORY_SESSION_TIMEOUT_SECS=1800
factory validate
factory plan -w studio
```

Validation and planning inspect the portable definition only. The adapter checks for exactly one matching private binding at execution. Any caller with permission to edit that agent can change the model's instructions. Use this integration only with trusted workflows and inputs.

## Opt in to a live run

The next commands can start real work and incur provider charges. Use an isolated Factory directory with an empty queue and no server running. `work` takes the oldest eligible task, so the empty queue matters.

```sh
factory run -w studio writer "Draft a regression test plan for empty CSV exports. Reply with text only."
factory work -w studio --limit 1
factory tasks -w studio
```

The adapter passes the instructions and task through stdin. It takes the final text from T3's [structured response](https://github.com/pingdotgg/t3code/blob/aa2b4a63d12b0b16fef7d2305bf20038624c9991/apps/server/src/cli/thread.ts#L804-L850) and returns up to 64 KiB to Factory. A new attempt, including a requested revision, creates a fresh thread. The adapter leaves worktree cleanup to the operator.

## Find and reconcile a thread

Receipts are private files under `t3.json.runs/WORKSPACE/TASK_ID/` beside the settings file. They record the title, attempt, timestamps, status and available thread/run IDs. Prompts, replies and CLI diagnostics stay out of receipts. Factory stores task text in its local database.

- **Completed or terminal failure** creates `ATTEMPT.json`. A failed task needs an explicit retry. Inspect any external effects first.
- **Waiting for input** leaves `pending.json` and fails the Factory attempt with a message identifying the T3 thread. Answer in T3 Code. The adapter cannot automatically resume the Factory task from the answer.
- **Interrupted, malformed or timed out** can leave a pending receipt without a thread ID. Stopping the local CLI does not cancel a server-side thread. Look up the recorded title with `t3 thread list --project /absolute/project --json`. Inspect a known thread with `t3 thread show THREAD_ID --json`.

A pending receipt prevents another launch for the same workspace and task. Only after checking the old thread, stopping any outstanding work and deciding a **new** attempt is safe, move `pending.json` and any interrupted `result.tmp` into a private archive. Then issue an explicit Factory retry. This does not import old results or roll back changes.

The adapter starts host threads only. Remote host authentication, repository provisioning, automatic approval answers and live thread streaming are outside this adapter.

### Restarting a worker

After T3 confirms a launch, Factory saves the thread and run IDs in a private receipt alongside the host connection. The running task links to the thread in T3 Code. A replacement worker waits for the previous claim to expire (up to 150 seconds), then resumes waiting for the same run. It keeps the attempt number and never submits the prompt again during recovery.

Keep the same host data directory, project, saved agent and authorized T3 connection. If a worker stops before recording a confirmed launch or the receipt is unavailable, check the thread in T3 before manually retrying. A retry starts a new attempt. This recovery applies to T3 Code agent tasks. Factory Chat and local command sessions have separate lifecycles.

### Reviewed inputs

Factory fills each `{{input}}` in T3 instructions with the task text, including edits made during channel review. With no placeholder it appends the input once. A task released by channel review also carries its workspace, board, task ID and approval time. This record applies to the submitted text only. The agent's T3 permission mode still controls execution.

When a handoff reaches a channel without any watchers, the canvas and Activity show **Delivered**. The item remains available to a watcher added later. Delivery says where the output arrived, without implying that the agent published or deployed anything.
