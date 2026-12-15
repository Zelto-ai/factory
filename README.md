# Zelto Factory

## Design a factory headlessly

Install stable Rust. Run these commands from the repository root. The example connects Customer support and Engineering through an approved-specs board. The mock simulation makes no network calls.

```sh
cargo run --locked -- validate
cargo run --locked -- plan -w studio
cargo run --locked -- simulate -w studio writer "CSV export is blank"
cargo run --locked -- preview "0 9 * * 1-5" --timezone America/Los_Angeles
```

Use `--json` for automation, `--config PATH` to select a file and `factory init` to create a starter in an empty directory. See the [definition format](SPEC.md), [architecture](ARCHITECTURE.md) and [vision](VISION.md). See [runtime operations](docs/runtime.md) for the review loop, failure recovery and the local control API. Start a persistent server with `cargo run --locked -- serve` to enable workers, [schedules and signed webhook or Slack intake](docs/triggers.md). The starter keeps external triggers off. The existing pipeline editor uses its own JSON format.

## Original pipeline editor

Build a pipeline for work that follows the same steps every time. Connect model sessions, text templates and human reviews on a visual canvas. Pass the approved result into another pipeline and track the workflow in Git.

![Factory showing the release notes pipeline with an agent, a human review and a handoff to Distribution](assets/workspace.png)

## Run locally

Install stable Rust and Git, then run the following commands.

```sh
git clone https://github.com/Zelto-ai/factory.git
cd factory
cargo run --locked
```

Open [127.0.0.1:4141](http://127.0.0.1:4141). The Rust binary serves the editor and runs the pipelines. No Node build, API key or cloud account is required.

## Try a review

1. Open **Release notes** and choose **Run pipeline**. Enter a few changes, such as “Added search and fixed CSV exports.”
2. Copy the generated prompt to a model session you already use. Paste its reply into Factory and continue. You can also type a sample reply to test the flow.
3. Edit the draft and approve it. **Distribution** receives the approved text, formats a newsletter and pauses for a second review.
4. Open **Run history** to resume a pending review or inspect each step's output. The example ends with a local draft. It never sends email.

Use the **+** buttons between steps to insert a step. Select a step to edit its settings or move it. **Git changes** shows the diff and recent commits for [factory.json](factory.json). Committing from the editor only commits that file and never pushes.

## Use your own session

**Manual session** works with any model interface that accepts text. Factory does not read browser cookies or sign in to an account.

To automate a step, put a JSON map of session names to command arguments in a private file outside the repo. For a local round trip on macOS or Linux, try this example.

```json
{
  "Local echo": ["cat"]
}
```

```sh
FACTORY_SESSIONS="$HOME/.config/factory/sessions.json" cargo run --locked
```

Select **Local echo** in an agent step and save it. The command receives the instructions, a blank line, the previous output and a newline on standard input. Factory uses UTF-8 standard output as the next component. Replace `cat` with a wrapper for your preferred model CLI. The wrapper manages credentials and any conversation state. Factory starts a new process for each step.

Only run trusted workflows and commands. Commands inherit your account permissions and environment and may send input to a provider. The editor sees session names only. Keep secrets out of prompts and templates, which are tracked in Git.

## Execution model

- Each run takes a snapshot of the ordered steps, including linked pipelines. Later edits apply to new runs. The order is deterministic. Model responses can vary.
- A handoff must be last. Rust rejects loops, missing destinations and empty pipelines.
- Reviews pause until you approve or reject. Rejection ends the run. An approval passes the reviewed text forward.
- Inputs and outputs are text up to 64 KiB each. A command failure or a 120-second timeout stops the run. There are no automatic retries.
- This is a local, single-user prototype. Writes are serialized. Run history, including prompts and results, lives in plaintext in the Git-ignored `.factory/runs.json`. Keep that directory private.

## Development

The [engine](src/engine.rs) validates plans and advances runs. The [server](src/main.rs) handles persistence and embeds the [web editor](web). Restart Cargo after editing web files.

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

The visual handoffs and human checkpoints were inspired by Agustin Suarez's [Factory Floor](https://github.com/S4M3R/factory-floor).

[MIT license](LICENSE)

## Vercel Board

The optional [Board bridge](integrations/vercel-board/README.md) claims text tasks from a Vercel Board channel, waits through Factory reviews and posts results to explicitly mapped output channels. Test the complete round trip locally with `cargo build --locked`, then `npm ci && npm test && npm run smoke` from `integrations/vercel-board` using Node 24. The Rust engine continues to own local task state.

## Build from code or an agent

Connect the [MCP stdio server](docs/agents.md) with `factory mcp --read-only`, use the [build-factory skill](skills/build-factory/SKILL.md) or create workspaces programmatically with the [Zelto Factory TypeScript SDK](sdk/README.md). The SDK is distributed here as source. Run `npm pack` in the SDK directory to use it locally.
