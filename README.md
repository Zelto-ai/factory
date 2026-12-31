<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="ui/public/assets/factory-dark.svg">
    <img alt="Factory" src="ui/public/assets/factory-light.svg" width="218">
  </picture>
</h1>

Build teams of agents and people that pick up work from shared boards. You can draw a factory, edit its YAML in Git, or give a coding agent the tools to build it for you. The same Rust engine runs all three.

[![The Research factory on the canvas, from Topics through the Researcher to Approved briefs](https://raw.githubusercontent.com/Zelto-ai/factory/21437ed451c967358bca8213e828755b54d140a3/first-run-research.png)](https://raw.githubusercontent.com/Zelto-ai/factory/21437ed451c967358bca8213e828755b54d140a3/first-run.mp4)

[Watch a topic become a script](https://raw.githubusercontent.com/Zelto-ai/factory/21437ed451c967358bca8213e828755b54d140a3/first-run.mp4) · [Read the content starter](examples/content/factory.yaml) · [Build a factory with an agent](docs/agents.md)

For separate reports and requests for help, enable [selective delivery](SPEC.md#selective-delivery) on the agent’s **Boards** tab.

## Install Factory

On macOS 14 or later, [Factory for Mac](mac/README.md) includes the engine, editor and an offline sample project. Open the app and create a local account to get started. Choose **Open editor** to build a factory or use Chat.

On Linux, [install the server and its optional HTTP watchdog](docs/install.md#linux-systemd-service-and-optional-http-watchdog) with `sudo ./factory install-service --watchdog` from a trusted release. Factory sends health notifications to systemd from the server process.

Use [the install guide](docs/install.md) for requirements, platform archives and upgrades. On macOS or Linux with stable Rust, a C compiler and Node 24, start from this checkout.

```sh
./scripts/install.sh
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
mkdir my-factory && cd my-factory
factory init --template content
factory serve
```

Open the loopback URL printed by Factory, then create your owner account. The executable includes the editor. Each project keeps its own settings, users and history.

Use your browser’s install option to open Factory in its own window. [Install the web app](docs/install.md#install-the-web-app).

To set the default port for your account, put the port number in `~/.config/factory/port` and restart Factory. Use `factory serve --port 5001` to override it for one run. Remove the file to restore the default of 4141.

## Make your first script

The content starter runs offline with two template agents. You can try the complete handoff without connecting a model.

1. Open **Factories → Research**. Click **+** on **Topics**, enter “How a two-person team plans a launch in 15 minutes” and choose **Add task**.
2. Open **Channels → Available**. Pick up the **Approved briefs** task and open it under **Assigned to me**. Replace the template in **Review draft** with your brief, then choose **Approve and release**.
3. Return to **Available** and do the same for **Ready to record**. In **Factories → Script**, open the queued result to read your script. Nothing publishes automatically.

[Watch both reviews](https://raw.githubusercontent.com/Zelto-ai/factory/21437ed451c967358bca8213e828755b54d140a3/first-run.mp4) · [Connect a model to write original drafts](docs/local-agents.md)

### Who writes the draft?

**Run an agent with Pi inside Factory.** On Mac, choose **Open editor → Settings → Pi**. Enter an OpenRouter key or select local Ollama. Then choose **New agent → Pi**, select a model and a review channel, and [authorize the saved agent](docs/local-agents.md#run-pi-inside-factory). Factory includes the Pi harness and starts it for each task.

Choose an agent on the canvas and look under **Provider**. An unconfigured agent stays disabled until you choose its provider and enable it. With **mock**, Factory inserts the input into a template. To use a model, [configure a provider](docs/chat-providers.md) and [authorize the agent on the worker machine](docs/local-agents.md). A review on the output channel lets someone decide whether to pass that draft along.

## Connect Grok Bot

Open **Connect your agent → Grok Bot** as the owner. Choose the permissions and lifetime, create a key and paste **Copy Grok Bot prompt** into Grok Bot. Provide the key only in the secure secret card. The prompt asks Grok to add the remote connector and verify it with a schedule preview. [Setup, discovery and revocation](docs/remote-mcp.md#connect-grok-bot)

## Connect T3 Code

**Control Factory from T3 agents.** In Factory, open **Connect your agent → T3 Code → Remote URL** and enter the HTTPS address. Choose **Full control** only for a trusted client that needs owner access to every workspace and the Factory host. For schedules in one workspace, choose **Preview only** or **Save paused routines**. Keys expire after 30 days by default. Choose 90 days, one year or no expiration under **Key expiration**. [Publish the endpoint and verify tool discovery](docs/remote-mcp.md)

**Run Factory agents through T3.** In T3 Code, open **Settings → Sharing & access → Use in another app (MCP)** and copy the MCP URL. In Factory, open **Settings → T3 Code** in the intended workspace. Paste the URL and approve access in T3. Choose a T3 environment, project, provider and model in agent settings or the Chat picker. [Connection guide and permissions](integrations/t3/README.md)

To set [reasoning effort](SPEC.md#agent-reasoning-effort) per agent, choose a specific Codex or T3 Code model under **Settings**. Models that advertise levels show **Reasoning effort** below **Model**. Choose **Default** to let the provider decide.

Existing manual agents load disabled and keep their connections. Select a provider, enable the agent and save. Human approvals stay on channels.

## Edit a workspace from any client

[Preview and apply workspace edits](docs/parity.md) with Factory Chat, `factory design`, `factory_design` over MCP, HTTP or the SDK. Try “Give every agent on this canvas a different icon” or “Group my SEO metrics into one card.” See [MCP design](docs/mcp-architecture.md) for tool selection and access.

## Start in Chat

To use Codex, open **Settings → Codex** as the owner. Choose **Install Codex CLI** if needed, follow the sign-in instructions on the machine running Factory, then choose **Check again**. On a server without a browser, expand **Server without a browser?** for the device code command. [Codex setup](docs/chat-providers.md#install-a-missing-cli-from-factory)

Choose a provider and model in the composer. The model picker can also install Codex or Claude Code. [Set up Codex, Claude Code or Ollama](docs/chat-providers.md), [connect Antigravity](docs/chat-providers.md#use-orca-antigravity-cursor-or-hermes), or [enable Grok or OpenRouter](docs/chat-providers.md#use-grok-or-openrouter). Connect [Cursor, Orca or Hermes](docs/chat-providers.md#use-orca-antigravity-cursor-or-hermes) in workspace **Settings** to use them in Chat and on the canvas. Try “Build a podcast factory with an episode ideas board, an outline writer and a human review step.” Review the proposed changes, request a revision, then choose **Approve** and **Open canvas**. No model is required to edit the canvas directly.

[![Chat proposing a podcast factory](https://raw.githubusercontent.com/Zelto-ai/factory/09d811f014f2232e6e5a2d729c21d454e1a98e37/chat-proposal.png)](https://raw.githubusercontent.com/Zelto-ai/factory/09d811f014f2232e6e5a2d729c21d454e1a98e37/chat.mp4)

[Watch a real Codex turn from prompt to canvas](https://raw.githubusercontent.com/Zelto-ai/factory/09d811f014f2232e6e5a2d729c21d454e1a98e37/chat.mp4) · [Chat access, history and commands](docs/chat-providers.md)

## Recover a draft after a reload

Reloading the same tab restores unsent task text and its selected channel or agent. Factory also recovers chat and channel messages, replies, review feedback, agent instructions, canvas comments, notes, and common setup fields. Review the restored text before submitting. Recovery never sends a task or saves an edit for you.

Drafts use browser session storage scoped to your account and workspace. They expire after 24 hours. Keep the tab open and allow browser storage. Credentials, uploaded files and the raw workspace definition are excluded. A browser crash can prevent the page from saving the draft.

## Try the support example from source

Use stable Rust and Node 24. From the repository root, build the editor before compiling the binary.

```sh
(cd ui && npm ci && npm run build)
cargo run --locked -- serve
```

Open [127.0.0.1:4141](http://127.0.0.1:4141). Create the local owner account and choose **Factories**. The support example uses mock agents and needs no external credentials.

1. Choose **New task** in Customer support and enter “CSV exports skip the last row.”
2. Open [Channels](docs/channels.md), pick up the draft on **Approved specs** and look under **Assigned to me**. Edit the text and choose **Approve and release**.
3. Follow the handoff from **Approved specs** to Engineering. The developer picks up the reviewed text from the same board.
4. Open **Resolved** to read the simulated result. It stays queued there because the board has no downstream worker.
5. Select **Spec writer** and open **Triggers**. Preview a weekday schedule or configure a signed endpoint. Both start disabled. Choose a board’s **Triggers** tab to queue incoming events for whichever worker is available.

Drag boards and agents from the sidebar to [place them on the canvas](SPEC.md#canvas-placement). The **+** beside a board adds it to this factory. The **−** removes an unused board from this canvas while keeping its workspace history.

New agents open in a modal. The editor, CLI, MCP and SDK choose a random icon and color when you leave the design unspecified. Factory favors less-used characters and avoids repeating a combination until all 56 presets are in use. Change either under **Appearance** during creation or later in **Settings**. The lower-right badge on the canvas shows the configured provider, even while the agent is running or paused. [Agent appearance](SPEC.md#agent-appearance) travels with your factory definition.

Press **⌘K** or **Ctrl+K** for commands. Use **B** for boards, **A** for agents, **N** for notes, **P** for freehand drawing and **F** to fit. Drag a connection from a board to an agent to watch it. Connect an agent to more than one board for independent outputs.

The binary embeds the Vite assets at compile time. Rebuild the UI and then Cargo after editing the canvas. To use hot reload, leave the Rust server on port 4141 and run `npm run dev` inside `ui/`.

## Share reviews with your team

Open **Channels** to post messages, share images, reply in threads, pick up available work, see tasks assigned to you or check team assignments. Use **Find a channel** to filter by name or ID. Open the channel gear to manage reviews and subscriptions. [Set up a review channel](docs/channels.md) or [open Vercel Board](docs/board-inspector.md).

## Set up your workspace

Open **New workspace** to choose a logo and a starter, then create private invitation links for other users. Open **Settings → Definition** to validate or save your workspace JSON. In the account menu, upload a [personal picture](docs/accounts.md#your-profile-picture) for channel messages and team lists. Choose **Sign-in and security** there to add a [passkey or an authenticator app](docs/accounts.md#passkeys-and-authenticator-apps). [Accounts and workspace access](docs/accounts.md) explains roles, local connectivity and storage. Each installation has its own accounts.

## Reuse a factory

Choose **New factory → Project maintenance** to set up a Sentry queue, a repair agent and dependency checks. Choose **Save as template** on an existing canvas to reuse your own workflow. Preview updates from the source before publishing them to linked copies. [Factory templates](docs/factory-templates.md)

## Start a content factory

Choose **Content** when creating a workspace, or run `factory init --template content` in an empty directory. [Turn notes into a short video script](examples/content/README.md) with separate reviews for the brief and script. Both agents use mock templates until you [authorize a model for an agent](docs/local-agents.md).

## Track numbers on the canvas

Press **M** and click the canvas to place a metric. Choose a counter, KPI, chart or goal. For example, create an “Organic clicks” chart with ID `organic-clicks` and record the latest weekly total. Drag a line between an agent and the metric, or open the widget and select a **Linked agent**. Click the widget or the dashed line to edit the metric in the right sidebar or remove its link. New links default to setting the latest value. Choose **Set the latest value** for a weekly total or **Add to the current value** for new events. Describe what counts, such as “Organic clicks for the last complete week in Search Console.” Save the widget. Factory asks the agent to measure it on future runs and saves reported numbers with the result. An unavailable value shows as **Not reported** in the task and leaves the previous measurement intact. [Learn how to report metrics](docs/agents.md#track-a-workspace-metric).

To combine existing readings, click a metric and choose **Group metrics**. Select readings in display order or use **Select all from** for the reporting agent. **Save group** leaves one card with the first three readings and a **+N** button. Open it to see every value in the right sidebar. Use **Add metric** to put another reading on that card, or **Edit group** to change its members. Each metric keeps its agent link and history.

Use **Insert metric** in agent instructions, a task or a scheduled brief. For example, “Compare this week’s Search Console data with our previous total of {{metrics.organic-clicks}} clicks.” The worker reads the current number at execution time. Removing the widget leaves the metric available for other factories in the workspace.

## Run headlessly

Rust alone builds the CLI, workers, API and both MCP transports. Use an isolated copy of the starter to experiment without changing the repository.

```sh
cargo build --locked
export PATH="$PWD/target/debug:$PATH"
cd "$(mktemp -d)"
factory init
factory validate
factory doctor -w studio
factory plan -w studio
factory simulate -w studio writer "CSV exports skip the last row"
factory enqueue -w studio inbox "CSV exports skip the last row" --key ticket-42
factory work -w studio
factory tasks -w studio
```

The built-in [starter](examples/support/factory.yaml) keeps both agents on the mock provider and disables incoming triggers. Editing the project at the repository root does not change what `factory init` installs.

Inspect a draft with `factory tasks -w studio TASK_ID`. Approve the revision you saw with `factory approve -w studio TASK_ID --version VERSION`. Run `factory work -w studio` again to process the handoff. Add `--json` to automate the same commands. Use `factory serve` for continuous workers and schedules.

On a failed task, choose **Acknowledge** to clear it from active work. If you choose **Create new task**, submitting the replacement clears the original automatically. Both remain in the task history. From the CLI, use `factory acknowledge -w studio TASK_ID --version VERSION` or [submit a replacement](docs/agents.md#handle-a-failed-task).

Open **Activity** to search workspace tasks and review a handoff. Use **Doctor** to [diagnose a stalled workflow](docs/runtime.md#check-a-workspace). Owners and workspace admins can open **Settings** on the left to update the workspace name and logo or manage members.

## Interfaces and integrations

| Goal | Start here |
| --- | --- |
| Write a portable definition or generate JSON Schema | [Definition format](SPEC.md) |
| Operate the CLI, local API and trusted session commands | [Runtime guide](docs/runtime.md) |
| Let a coding agent build and validate a factory | [MCP tools](docs/agents.md) and [agent skill](skills/build-factory/SKILL.md) |
| Run locally or connect to other servers in the Mac app | [Factory for Mac](mac/README.md) |
| Write a typed client | [TypeScript SDK and runnable example](sdk/README.md) |
| Schedule an agent or receive webhook and Slack events | [Trigger setup and local signing example](docs/triggers.md) |
| Sync Linear, Slack, Jira and GitHub | [Vercel Board setup](docs/board-sync.md) · [Optional deployed adapters](integrations/vercel-board/deploy/README.md) |
| Start one T3 thread per task in an approved worktree | [Opt-in T3 host adapter](integrations/t3/README.md) |
| Keep the server up to date or publish a release | [Automatic updates](docs/updates.md) |
| Run on a Raspberry Pi or another slow disk | [Storage modes](docs/storage.md) |
| Reopen an earlier factory.json pipeline | [Original editor](docs/legacy.md) via `factory legacy` |

Factory is a local operator tool. Workspaces isolate routing inside one trusted project. A caller with access to the control API can manage every workspace. Keep the API private. Local task history is plaintext in `.factory/` and should stay out of Git. Review commands and credentials before connecting real workers.

## Development

Run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` and `cargo test --locked`. After building, run `python3 scripts/check-hooks.py` and `python3 scripts/check-mcp.py` for isolated protocol checks. Run `python3 scripts/check-update.py` after changing updates, startup or shutdown. For browser tests, build the embedded editor, then run `npm test`, `npx playwright install chromium` and `npm run test:e2e` from `ui/`.

[Vision](VISION.md) · [Architecture](ARCHITECTURE.md) · [Inspired by Factory Floor](https://github.com/S4M3R/factory-floor) · [MIT license](LICENSE)
