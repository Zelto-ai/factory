# Chat providers

Workspace chat uses built-in Pi, a CLI, a connected T3 project or the OpenRouter API on the Factory host. Only the project owner can use it. An agent on the canvas has its own provider setting. Connecting a coding client over [MCP](agents.md) is separate.

## Use Pi in Factory

On Mac, choose **Open editor → Settings → Pi**, then connect OpenRouter with a private API key or use an existing local Ollama installation. In Chat, open the model picker, select **Pi** and choose a model. Pi gets the conversation and workspace context for that turn. It has no terminal or file tools. Factory previews and applies its proposals under the selected edit permissions.

The CLI uses `factory chat send -w studio --provider pi --model MODEL "What does the spec writer do?"`. Copy the complete model ID from `factory agent-connection pi status -w studio --json`. See [Pi agents](local-agents.md#run-pi-inside-factory) for execution, storage and authorization.

## Install a missing CLI from Factory

For Codex, open **Settings → Codex** as the installation owner. This checks the machine running Factory, even when you open the editor from another device.

1. Choose **Install Codex CLI** if it’s missing. Factory reuses existing installations.
2. If you see **Sign-in required**, copy the command and run it as the user running Factory on that machine. Use the same `CODEX_HOME` if the server sets one. Choose **Sign in with ChatGPT**.
3. For a remote terminal, expand **Server without a browser?** and use the command ending in `login --device-auth`. Enable [device code login](https://developers.openai.com/codex/auth/#login-on-headless-devices) in ChatGPT security settings or ask your workspace admin. Open the link from the terminal in your browser and enter the code there. Keep the code private.
4. Choose **Check again**. When the status is **Ready**, open Chat and select Codex. Canvas agents still need [individual authorization](local-agents.md).

If another model is available, ask Factory Chat “Install Codex on the Factory host.” Check the proposed destination and choose **Approve**. This requires review even in Auto-apply mode. The model can see whether Codex is installed when you ask about it. The executable path and login stay out of the installation receipt.

In **Chat**, open the model picker and choose **Codex** or **Claude Code**. Once at least one provider is ready, the picker lists only the enabled ones. Choose **+ (Add connection)** to set up another. T3 Code, Pi, Cursor, Orca and Hermes open their workspace settings. If the CLI is missing, choose **Install Codex CLI** or **Install Claude Code CLI**. The same action appears below the composer for the current provider and under **Provider → Add provider → Codex** on the canvas. Only the installation owner can start the download. Factory checks the provider again when installation finishes. Sign in on the host as the user running Factory and choose **Refresh models**. Claude chat still requires the host opt-in below. For T3 Code, choose an environment, then search its projects, listed alphabetically.

Starting the server, opening the picker and refreshing providers never install software. On macOS and Linux (x64 or arm64), Factory fetches the native package for Codex 0.177.1 or Claude Code 2.1.346 from the npm registry, verifies the pinned SHA-512 digest and links the executable into `~/.local/bin`. The package stays under `~/.local/share/zelto-factory`. No npm installation, shell startup edits or elevated privileges are needed. Factory uses an existing executable on PATH first, then checks `~/.local/bin` even when it is outside PATH. It leaves existing files intact. If your shell cannot find the command, use `~/.local/bin/codex` or `~/.local/bin/claude`.

For a headless host, run `factory install-cli codex` or `factory install-cli claude`. The SDK equivalent is `await client.installCli("codex")`. With explicit operator approval, a full-access MCP client can call `factory_install_cli` with `{"client":"codex"}`. The JSON action is `{"action":"install_cli","client":"codex"}`. The response includes the client, executable path and `installed` (false when reused). Installing a CLI leaves logins, MCP settings and canvas grants unchanged.

## Use Codex with ChatGPT

After installing the [Codex CLI](https://developers.openai.com/codex/cli/), run these commands as the user who starts Factory.

```sh
codex login
codex login status
```

Choose **Sign in with ChatGPT**. Factory checks for `Logged in using ChatGPT` before each request. API-key and token-only logins do not qualify. If you installed the CLI elsewhere and changed PATH, restart Factory to pick up that change. Use **default** to let Codex select the model. The explicit choices are suggestions and access varies by [account and CLI version](https://developers.openai.com/codex/models).

When you send a message, Codex sends the prompt and its supplied workspace context to OpenAI. Usage counts toward the signed-in account. Factory leaves credentials in Codex’s own store. It passes the host’s home directory and optional `CODEX_HOME` to Codex and does not forward API keys, Factory secrets or custom provider URLs.

Each turn uses [non-interactive Codex](https://developers.openai.com/codex/noninteractive/) in a temporary working directory. Factory requests an ephemeral, read-only run, forces ChatGPT authentication and disables user settings, web search, shell tools, apps, plugins, hooks and subagents through CLI flags. It reads only the last assistant message from a completed turn. CLI diagnostics stay off the chat transcript. These controls depend on the installed CLI. Use a trusted host and current binaries. The runner targets CLI 0.177.1 and does not retry without restrictions if a flag is unsupported.

## Use Claude Code on your personal machine

Use this option only when you own the Factory project and run Factory yourself on a private machine. Keep the server on loopback. Never share or forward the port, run this on a shared host, or give other people access to your login.

After installing [Claude Code](https://code.claude.com/docs/en/quickstart), sign in to your own Claude account directly in the CLI. From your Factory project, start the server with the opt-in enabled for this process.

```sh
claude auth login
FACTORY_CLAUDE=1 factory serve
```

Open **Chat**, click the current model and select **Claude Code**. Choose a listed model and, if available, a reasoning level. The picker may show your plan name. Start a new conversation to switch from another provider. Restart Factory without `FACTORY_CLAUDE` to disable Claude Code.

To use the CLI directly, enable the same option for each command. Replace `content` with your workspace ID.

```sh
FACTORY_CLAUDE=1 factory chat providers -w content --json
FACTORY_CLAUDE=1 factory chat send -w content --provider claude --model default "Suggest a review step for editorial briefs."
```

Factory asks the installed CLI for sign-in status and initializes it to discover models and reasoning levels. Initialization can contact Anthropic without sending a chat message. Each submitted message sends your prompt, recent conversation and workspace context to Claude Code under your own account. Usage and plan limits apply. Factory never reads credential files or forwards API keys. Claude Code stays separate from canvas agents, triggers and background workers.

Factory runs the [unmodified CLI](https://code.claude.com/docs/en/cli-reference) in a temporary directory with tools, commands, MCP connectors and session persistence disabled. Managed policies and hooks can still apply. Use a trusted installation. If discovery fails, update Claude Code, check your sign-in and refresh models. Factory requires the isolation flags supported by version 2.1.346 and never retries a turn with weaker settings. Review [Anthropic’s terms for integrations](https://code.claude.com/docs/en/legal-and-compliance) before distributing a setup.

## Use Ollama locally

Install [Ollama](https://docs.ollama.com/cli) on the host. Start its local server with [cloud features disabled](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features). If you already run the desktop app, configure that server instead of starting a second one.

```sh
OLLAMA_NO_CLOUD=1 ollama serve
```

In another terminal, install a text model that fits your machine, then launch Factory from your project folder.

```sh
ollama pull gemma4
ollama list
FACTORY_OLLAMA=1 factory serve
```

The pull downloads model files. Factory itself lists installed models only when enabled. It connects to `127.0.0.1:11434`, ignores custom hosts and excludes cloud tags and remote entries. It checks the installed list again before sending a prompt. Choose a model that supports text generation. Avoid image and audio paths in your conversation because the Ollama CLI can interpret them as file attachments. Factory rejects prompts containing potential attachments.

## Use Orca, Antigravity, Cursor or Hermes

Install the CLI and sign in as the OS user running Factory. Enable only the tools you trust in the environment of the server and any separate workers. Restart those processes after changing settings. For Antigravity, choose **Refresh models** in Chat. For Cursor, Orca or Hermes, open **Settings** in the intended workspace, choose the integration and select **Connect**. Only the installation owner can do this. **Refresh** checks the host and reloads its choices. The chat picker shows connected, available integrations. On the canvas choose the provider, select a model or Orca agent, save and authorize the agent for new tasks.

Connections live under the operator’s home directory, scoped to the project and workspace. Existing installations must connect each integration once and reauthorize its canvas agents. No YAML changes are required. Disconnecting keeps chat history, blocks new messages and invalidates canvas grants. Reconnecting restores chat access. Changing the configured Orca worktree requires a new connection.

These integrations use the host CLI and its login. T3 uses a separate MCP server. No remote URL or credentials are accepted for the CLI connections. A successful capability check means the CLI supports the requested operation. The provider can still reject a request if you need to sign in or lack access to a model.

| Provider | Host setting | Chat ID | Canvas provider | What to choose |
| --- | --- | --- | --- | --- |
| [Orca](https://orca.dev/docs/cli/reference) | `FACTORY_ORCA=1` and `FACTORY_ORCA_WORKTREE` | `orca` | `factory-orca` | An installed Orca agent with Chat UI enabled |
| [Antigravity](https://antigravity.google/docs/cli/headless/) | `FACTORY_ANTIGRAVITY=1` | `antigravity` | `factory-antigravity` | A model for `agy` |
| [Cursor](https://forum.cursor.com/t/agent-p-without-force-modifies-txt-files/149583) | `FACTORY_CURSOR=1` | `cursor` | `factory-cursor` | A model for Cursor Agent in Ask mode |
| [Hermes](https://github.com/NousResearch/hermes-agent) | `FACTORY_HERMES=1` | `hermes` | `factory-hermes` | A model for Hermes Agent in safe mode |

For example, start a server with Hermes and Cursor enabled.

```sh
export FACTORY_HERMES=1 FACTORY_CURSOR=1
factory agent-connection hermes connect -w studio
factory agent-connection cursor connect -w studio
factory chat providers -w studio --json
factory serve
```

Use `factory agent-connection cursor -w studio` for status. Replace `connect` with `refresh` or `disconnect` to recheck or remove access. MCP exposes `factory_agent_connection` with `workspace`, `provider` and `operation`. Use the same OS user and host environment for all clients and workers.

For Cursor, Hermes and Antigravity, `default` lets the CLI choose. To limit the allowed model IDs, set `FACTORY_CURSOR_MODELS`, `FACTORY_HERMES_MODELS` or `FACTORY_ANTIGRAVITY_MODELS` to a comma-separated list. Include `default` only if you want that option. Omit reasoning effort. Hermes runs with `--safe-mode --toolsets none`, so personal model settings may be ignored. Cursor needs a recent `cursor-agent` (or `agent`) with Ask mode and sandbox support. Antigravity needs sandbox and streaming JSON input and output.

For Orca, start the Orca runtime, register its CLI (`orca-ide` on Linux), and set `FACTORY_ORCA_WORKTREE` to an absolute path already open in Orca. Use a dedicated worktree with restrictive tool permissions. Factory lists installed agents there. Each request opens a separate chat with the chosen agent and its default model. Factory sends the prompt only after confirming that a structured chat opened. It waits up to 120 seconds for the matching turn and rejects shared or shortened replies. A failed, cancelled or timed-out request can leave a tab or running task in Orca. Inspect that tab before retrying.

**Check the provider's tool permissions before enabling it.** Workspace context and task data can leave your machine, consume paid credits or appear in provider history. An agent can use tools allowed by its host before Factory reviews the output. The permission menu in Chat controls proposed Factory edits only. Cursor and Orca receive the prompt as a process argument, visible to local process inspection, with a 120 KiB limit. Antigravity and Hermes receive it on standard input.

Use `factory chat send -w studio --provider hermes --model default "Suggest a review step"` for an owner chat. The same IDs work in `client.chat("studio", { operation: "providers" })` and the `factory_chat` MCP tool with `operation: "send"`. For a workflow, [authorize the saved canvas agent](local-agents.md) separately.

## Use Grok or OpenRouter

These providers work in owner chat and on the canvas. Enable them on the host that runs Factory and on any separate worker. Use the same settings for CLI and MCP processes. Run `factory chat providers -w studio --json` to check availability, then refresh the model picker.

| Provider | Host setting | Chat ID | Canvas provider | Model |
| --- | --- | --- | --- | --- |
| Grok | `FACTORY_GROK=1` | `grok` | `factory-grok` | `default` or a configured model ID |
| OpenRouter | `FACTORY_OPENROUTER=1` | `openrouter` | `factory-openrouter` | A listed ID such as `openrouter/auto` or `openrouter/free` |

### Grok

Install and sign in to the [Grok CLI](https://docs.grok.com/build/cli/reference) as the account running Factory. Check that `grok --help` works on the host. Factory uses [single-prompt mode](https://docs.grok.com/build/cli/headless-scripting) in a temporary directory with the read-only sandbox, one turn, memory, web search and subagents disabled, and restrictions on built-in tools. It never requests automatic approval. Grok can retain the session. The prompt is a process argument visible to local process inspection and is limited to 120 KiB. The CLI uses its saved login.

Set `FACTORY_GROK_MODELS` to a comma-separated allowlist of model IDs to customize the picker. Include `default` to let Grok choose. Restart Factory after changing host settings.

### OpenRouter

Use an [OpenRouter API key](https://openrouter.ai/keys) with an appropriate spending limit. Supply it via the server's `OPENROUTER_API_KEY` environment variable or a private file at `~/.config/zelto-factory/openrouter.key` containing just the key. On macOS and Linux, give the file mode `0600`. The environment variable takes precedence. Keep the key out of YAML, chat messages and repository files.

Factory fetches [public model IDs](https://openrouter.ai/api/v1/models) that support text input and output and caches them for five minutes. To restrict usage and skip the catalog request, set `FACTORY_OPENROUTER_MODELS` to a comma-separated list such as `openrouter/free,openrouter/auto`. A listing does not verify account access. Choose an explicit model ID in the CLI, SDK or MCP and omit reasoning effort. The automatic router can select a different model on successive requests.

Factory sends the prompt to [OpenRouter Chat Completions](https://openrouter.ai/docs/api/reference/overview). OpenRouter forwards it to a model provider. Each call may spend credits. A cancellation can stop local waiting after the provider already received the request. Factory accepts completed assistant text only and never executes returned tool calls.

After configuring either provider, save the canvas agent, connect reviewed output channels and [authorize it on the host](local-agents.md) before submitting a new task. Chat uses separate owner permissions.

## Limits

Provider checks have a four-second timeout per command, except Claude Code model discovery, which allows 12 seconds. A turn has 150 seconds after its check. The runner accepts up to 256 KiB of prompt text including context and 64 KiB of assistant text. Cancellation stops the local CLI process. A request already sent to a provider may still count toward usage.

## Pick a model

Click the model in the composer or press **⌘ Shift M** on macOS or **Ctrl Shift M** on Linux. Search by name or provider, use ↑ and ↓ to move, then press Enter. Escape closes the menu and preserves your draft. Star frequently used models to keep them under Favorites in this browser, scoped to the current account and workspace.

Factory asks the signed-in Codex CLI for its current model catalog. This check may contact OpenAI. If it fails, Factory tries the bundled offline list and keeps compatibility choices for older clients. A listed model can still be unavailable on your plan. For models that report supported reasoning levels, select the model and open **Reasoning** in the composer. The default leaves effort up to the CLI. Changing providers requires a new conversation.

Use `factory chat providers -w content --json` to inspect the model catalog. To override reasoning, choose an effort listed for that model and add `--effort high` to `factory chat send`. SDK and MCP callers can pass the optional `effort` field on a send request. Each saved turn records the explicit setting. Omit effort for Ollama or any model with no reported reasoning levels.

## Work with a proposal

Chat is the owner's home page. Choose the provider and model under the composer. Factory remembers the choice in this browser per account and workspace. A message sends the current workspace's design context and recent conversation to that model. If your message names an agent by name or ID, the selected provider can receive its saved instructions, provider, model, repository and environment identifiers, plus output and error excerpts from its five most recently updated tasks. Follow-ups can reuse a matching agent from the last three user messages. Up to four matches are included. Schedule metadata includes cron and time zone. Trigger payloads, raw task inputs, connection credentials and host environment variables are excluded as separate fields. Outputs can repeat inputs and contain private data. Redaction of common credential patterns is best effort. Use a provider you trust with these details.

Each conversation stays with one provider. Choose another model within that provider or start a new chat to switch providers. Keep private data out of prompts. No model request is sent until you submit a message.

Choose **Edit permissions** beside the model in Chat or on the canvas. The selected mode applies to your first message and follow-ups in this conversation. Starting a new chat, switching conversations or workspaces, and reloading all restore **Ask first**. You can open the picker with Enter, move with the arrow keys, select with Enter or close with Escape.

| Mode | Effect on the workspace | CLI `--permission` | SDK, HTTP and MCP `permission` |
| --- | --- | --- | --- |
| Plan only | Get an answer. Factory discards any proposed operations and leaves existing drafts alone. | `plan-only` | `plan_only` |
| Ask first (default) | Preview and approve every proposal before saving. | `ask-first` | `ask_first` |
| Auto-accept edits | Save display name changes to factories, boards and agents. If any other edit is included, review the entire proposal. | `auto-accept-edits` | `auto_accept_edits` |
| Auto-apply | Save eligible, validated proposals. Agent removals, merges, agent-linked metrics and changes that remove or bypass a review gate require approval. | `auto-apply` | `auto_apply` |

For example, **Auto-accept edits** can rename a writer to “Story editor”. If the same proposal changes the writer’s instructions or sends work to a new channel, Factory waits for approval before saving either edit. No mode grants shell access, authorizes a provider or enables a trigger.

When a change needs approval, Chat opens a read-only preview of the Factory canvas. Zoom, inspect a node, expand the diagram or switch factories. On a phone use **Show diagram**. Expand **Review details** for the exact operations and press **Approve** to save.

A follow-up can revise the draft. New proposals supersede earlier ones in the conversation. The builder can create factories, boards and disabled agents awaiting provider setup or local mock agents for simulations, configure [channel reviews](channels.md), rename elements, change connections and add disabled webhooks or schedules. It can [remove an agent and detach unused channels](agents.md#remove-an-agent) after review. It can [configure an existing provider and edit protected agents](parity-agents.md), [group and edit metrics](parity-canvas.md) and [propose a live command](parity-actions.md). These changes require review. New connections use trusted controls. Detaching a channel preserves workspace history. If the workspace changed, Factory can recheck a wholly separate new factory against the latest version. Other stale edits need a new proposal. Review pending tasks before changing which agents consume a board.

To run a new agent with a model after applying a proposal, [choose its provider and review host access](local-agents.md). Chat sign-in alone cannot run it.

History is local to the project in `.factory/chat.sqlite3`. The owner and trusted local operators share access. The definition contains no chat transcript. Deleting a conversation does not undo applied changes or remove a provider’s own records. Stopping a request interrupts the local process. Provider usage may already have occurred.

## CLI, SDK and MCP

```sh
factory chat providers -w content
factory chat send -w content --permission plan-only "Where should we review a draft?"
factory chat send -w content --provider codex --model default "Add a mock podcast outline writer with human approval."
factory chat list -w content
factory chat read -w content THREAD
factory chat send -w content --thread THREAD "Add a second review step."
factory chat preview -w content THREAD TURN
factory chat apply -w content THREAD TURN
```

The CLI and full-access MCP tool `factory_chat` wait for a response. Call the tool with `workspace` and `request`. For example, use `{"workspace":"content","request":{"operation":"list"}}`. The owner SDK method `client.chat("content", request)` uses the same request. Over HTTP, send returns the thread with a pending turn. Read it again until the turn settles, or issue cancel with both IDs. Review the exact turn before apply. Each conversation holds up to 100 turns. Start a new one after that.

CLI, SDK, HTTP and MCP permissions apply to one send. Omit the field on the next send to return to **Ask first**, even when using the same thread. Existing clients can still use `--auto-apply` or `auto_apply: true` for **Auto-apply**. Combining either opt-in with an explicit mode is rejected.

```ts
await client.chat("content", {
  operation: "send",
  permission: "plan_only",
  provider: "codex",
  model: "default",
  text: "Where should we review a draft?",
})
```

For review, use the `preview` operation with the thread and turn IDs. It returns the proposed workspace, an `updated` indicator and a revision. Pass the reviewed revision as `--revision` or the `revision` field of `apply` to confirm the exact version you saw.

## Returning to a conversation

Open Chat to see recent conversations for this workspace in the left column. Search by title, model, provider or factory ID. The status indicates whether a proposal needs review, is running, or has already been applied. Deleting a conversation removes its local history and leaves applied work in place. The bottom composer on a factory diagram uses the same private history and provider settings. See [canvas comments and component mentions](canvas-comments.md).

## Removing unused channels

Ask “Remove unused channels from this factory” from its canvas. The model receives the IDs of unconnected boards placed on each diagram. The `detach_board` operation removes only the named factory’s saved board position. The server checks for active inputs and outputs both before and after the batch. It rejects an attempt to disconnect a channel in order to remove it. Existing messages, reviews, subscriptions, other factories, and the workspace channel remain intact. Ask to add the same channel back, or use the plus beside it in the factory sidebar.


## Combine factories and track results

Ask Chat to “Combine all my factories into Sales and show prospects ready and reports posted.” Review the destination and the list of factories being removed. The original agents move with their IDs, settings, triggers and board connections intact. Finish work already assigned in a source factory before merging. A layout conflict stops the whole proposal.

Chat can add counters, KPIs, charts and goals to the canvas. Linked widgets tell the selected agent what to report on future runs. A widget stays empty until a measurement arrives or you record one. Creating a widget does not run an agent or backfill values. These proposals use the same Chat send, preview and apply flow in Studio, the CLI, MCP and the SDK.
