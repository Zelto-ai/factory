<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="ui/public/assets/factory-dark.svg">
    <img alt="Factory" src="ui/public/assets/factory-light.svg" width="218">
  </picture>
</h1>

**Build and run workflows where AI agents and people share the work.**

Describe a workflow in Factory Chat, draw it on the canvas, or build it with your coding agent. Factory runs locally and keeps a history of each handoff, so you can see what an agent received, what it did, and who approved the result.

[Quickstart](#quickstart) · [Watch the demo](https://raw.githubusercontent.com/Zelto-ai/factory/21437ed451c967358bca8213e828755b54d140a3/first-run.mp4) · [Connect your agent](docs/agents.md) · [TypeScript SDK](sdk/README.md)

[![The Research factory on the canvas, from Topics through the Researcher to Approved briefs](https://raw.githubusercontent.com/Zelto-ai/factory/21437ed451c967358bca8213e828755b54d140a3/first-run-research.png)](https://raw.githubusercontent.com/Zelto-ai/factory/21437ed451c967358bca8213e828755b54d140a3/first-run.mp4)

## How it works

Imagine you publish a short video every week. You drop notes into **Topics**. A researcher drafts a brief. You edit and approve it, then a writer turns the approved brief into a script.

- **Agents** do the work. They can pick up tasks from a channel, run on a schedule, or respond to a webhook.
- **Codex and Claude Code** can use [your existing CLI sign-in](docs/local-agents.md#codex-and-claude-code) to draft text or work in a local project. Choose T3 Code for linked machines and interactive threads.
- **Channels** carry work between agents and even between factories. Turn on review where you want a person to decide what moves forward.
- **The canvas** shows how everything connects. Open a task to trace it back to the original notes, or link a metric to an agent to track how many scripts you finish each week.

The same pattern works for [support tickets that become engineering specs](docs/using-factory.md#try-the-support-example) or an SEO agent that sends completed changes to **Reports** and blockers to **Needs help**. [Configure selective delivery](SPEC.md#selective-delivery).

## Quickstart

[Factory for Mac](mac/README.md) bundles the engine, editor and an offline sample project for macOS 14 or later. For Pi, see the [provider setup guide](docs/chat-providers.md).

[Install Factory for macOS or Linux](docs/install.md#install-a-release) or [build from source](docs/install.md#build-from-github-on-macos-or-linux). The executable includes the editor, workers, CLI and local API. The content starter runs offline with mock agents, so you can try both reviews without a model account or API key.

```sh
mkdir my-factory && cd my-factory
factory init --template content
factory serve
```

Open the local URL printed by Factory and create your owner account. Choose **Skip setup** to try the example below.

To build your own workflow, continue with the starter workspace or create a blank one. Factory checks for Codex, Claude Code and connected T3 servers. You can [sign in with an existing subscription](docs/chat-providers.md) or continue without an agent. Reopen the guide from **Settings → Getting started**.

**Bring in your work** can scan selected files or a folder on your device for GitHub Actions, n8n exports and scripts. Pick the ones to describe in Chat. The editable draft includes short file labels, recognized workflow types and triggers, and your description. Review it before sending. Factory leaves the originals alone and asks Chat to propose disabled agents and paused triggers.

1. **Add a topic.** In **Factories → Research**, click **+** on **Topics**. Enter “How our team cut launch planning from an hour to 15 minutes” and choose **Add task**.
2. **Review the brief.** In **Channels → Available**, pick up the task on **Approved briefs**. Open **Assigned to me**, replace the mock text with your brief, and choose **Approve and release**.
3. **Check the handoff.** Pick up **Ready to record** in **Available**. Look for your edited brief in the script template. Review the script and approve it. Nothing publishes automatically.

Mock agents fill in templates. To generate original drafts, [connect a model](docs/local-agents.md). To resume later, run `factory serve` from the same directory.

<details>
<summary>Try the same workflow from the terminal</summary>

With Factory on your PATH, start in a fresh directory. The worker stops when the brief needs review.

```sh
factory init --template content
factory doctor -w content
factory enqueue -w content topics "How our team cut launch planning from an hour to 15 minutes"
factory work -w content
factory tasks -w content
```

Inspect the pending task with `factory tasks -w content TASK_ID`. Use the review command it prints, then run `factory work -w content` again to process your approved brief. [Full walkthrough](examples/content/README.md).

</details>

## Build with Factory Chat

[Choose a chat provider](docs/chat-providers.md), select **Ask first**, and describe the outcome you want.

> Build a podcast factory. Take episode ideas from a channel, draft an outline, and wait for my approval before writing the script.

Review the proposed connections, ask for revisions, then choose **Approve** and **Open canvas**. You can keep editing in Chat or move things directly on the canvas.

[![Chat proposing a podcast factory](https://raw.githubusercontent.com/Zelto-ai/factory/09d811f014f2232e6e5a2d729c21d454e1a98e37/chat-proposal.png)](https://raw.githubusercontent.com/Zelto-ai/factory/09d811f014f2232e6e5a2d729c21d454e1a98e37/chat.mp4)

### Connect T3 Code

1. In T3 Code, open **Settings → Sharing & access → Use in another app (MCP)** and copy the MCP URL.
2. In Factory, open **Settings → T3 Code → Add connection**. Name the connection, paste the URL and approve access in T3.
3. Select an agent on the canvas. Choose **T3 Code**, its environment, repository, provider, model and approval mode. Save and check **Doctor** before submitting a task.

You can connect multiple T3 servers per workspace. [Setup, permissions and automatic thread settling](integrations/t3/README.md).

> [!IMPORTANT]
> A channel review controls the next handoff. An agent may already have used tools or changed files by then. Limit its permissions and test with a sample task. Pausing a schedule still lets the agent pick up work from channels it watches.

## Operate a factory

| I want to… | Where to start |
| --- | --- |
| Invite teammates and assign reviews | [Accounts and roles](docs/accounts.md) · [Channels](docs/channels.md) |
| Track KPIs, group metrics or use a value in a prompt | [Canvas metrics](docs/using-factory.md#track-numbers-on-the-canvas) |
| Start work on a schedule or from a webhook | [Triggers](docs/triggers.md) |
| Sync Linear, Slack, Jira or GitHub | [Vercel Board](docs/board-sync.md) · [Deployed adapters](integrations/vercel-board/deploy/README.md) |
| Find a stuck task or recover a draft | [Doctor](docs/runtime.md#check-a-workspace) · [Working in Factory](docs/using-factory.md) |
| Use Factory as an app | [Install the web app](docs/install.md#install-the-web-app) · [Factory for Mac](mac/README.md) |
| Upgrade or open an older project | [Updates](docs/updates.md) · [Original editor](docs/legacy.md) |

## Build and run headlessly

The canvas, Factory Chat, CLI, MCP, HTTP API and TypeScript SDK share one Rust engine. Commit [`factory.yaml`](examples/content/factory.yaml) to review workflow changes in Git. Exclude `.factory/` because it contains local accounts and plaintext task history. Keep the control API private.

| Interface | Start here |
| --- | --- |
| CLI | `factory plan -w content` shows the workflow. `factory doctor -w content` checks the setup. |
| Coding agents | [Connect over MCP](docs/agents.md) · [Build Factory skill](skills/build-factory/SKILL.md) · [Tool design](docs/mcp-architecture.md) |
| HTTP API | [Local control API](docs/runtime.md#local-control-api) |
| TypeScript | [SDK and runnable examples](sdk/README.md) |
| Workspace edits | [Preview and apply](docs/parity.md) · [Definition and schema](SPEC.md) |

## Development

From a checkout with stable Rust, a C compiler and Node.js 24, build the editor before starting the server.

```sh
(cd ui && npm ci && npm run build)
cargo run --locked -- serve
```

The binary embeds the Vite assets at compile time. Rebuild the UI and then Cargo after editing the canvas. To use hot reload, leave the Rust server on port 4141 and run `npm run dev` inside `ui/`.

Run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` and `cargo test --locked`. After building, run `python3 scripts/check-hooks.py` and `python3 scripts/check-mcp.py` for isolated protocol checks. Run `python3 scripts/check-update.py` after changing updates, startup or shutdown. For browser tests, build the embedded editor, then run `npm test`, `npx playwright install chromium` and `npm run test:e2e` from `ui/`.

[Vision](VISION.md) · [Architecture](ARCHITECTURE.md) · [Inspired by Factory Floor](https://github.com/S4M3R/factory-floor) · [MIT license](LICENSE)
