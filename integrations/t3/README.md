# Run an agent in T3 Code

The optional Node adapter starts a fresh T3 thread in a Git worktree for an approved combination of workspace, agent, repository, environment and model. A private file maps those labels to a local project, base ref and T3 provider. T3 must already be running on the same machine with that project and model configured.

## Test offline first

From the Factory repository root, use Node 22.18+ on macOS or Linux. There are no npm dependencies. All tests use a disposable fake T3 executable. The last two tests run the actual Factory CLI.

```sh
cargo build --locked
FACTORY_BIN="$PWD/target/debug/factory" node --test integrations/t3/thread.test.mjs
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
