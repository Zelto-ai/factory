# Let a canvas agent use a model on this host

Connect one or more output boards. On each board open **Reviews** and enable **Require approval**. Save the agent with a model and enable it. Use `factory-codex` with `default` or a supported Codex model, or `factory-ollama` with an installed local model. Connect Cursor, Orca or Hermes in workspace **Settings** before saving an agent that uses it. Disconnecting invalidates its grants for future tasks. For `factory-orca`, set `model` to the installed Orca agent ID. For `factory-antigravity`, `factory-cursor`, `factory-hermes` and `factory-grok`, choose `default` or a listed model. For `factory-openrouter`, select an explicit OpenRouter model ID. See [host setup](chat-providers.md#use-orca-antigravity-cursor-or-hermes) and [Grok and OpenRouter](chat-providers.md#use-grok-or-openrouter). Signing in for chat alone grants no canvas agent access.

A workspace owner must review the saved agent and explicitly authorize it on the worker host. Check its instructions, watched boards, upstream agents and triggers first. Anyone who can submit work to an authorized route can cause the model to run. This includes direct requests, board submissions, handoffs from another factory, schedules and webhooks.

**Human approval happens after generation.** The selected agent may send task content to its provider, use tools or consume the host account's subscription allowance before anyone reviews the output. Retries and new submissions can consume more. Revoke access to block future calls. Revocation cannot cancel a call already in progress.

## Run Pi inside Factory

1. As owner, open **Settings → Pi** in the editor. Select **OpenRouter** and paste your API key, or select **Ollama · Local** for a model already installed on this host. Choose **Connect Pi**. Connecting lists models without making a generation request. OpenRouter checks the key on first use and may charge for requests.
2. Choose **New agent** on the canvas, select **Pi**, a model and a reviewed channel. You can also change an existing agent’s **Provider** to **Pi**. Add instructions and connect a reviewed output if needed. Enable and save the agent.
3. Check the route and choose **Authorize Pi for new tasks**. Try **Run once** and open the review channel. Keep the app running. To change services or keys, disconnect Pi and reconnect. Review the model and authorize each agent again.
4. You can also select Pi in Factory Chat. Ask “Create a Pi agent called Reporter to summarize support requests in the Approved specs channel using my local model.” Review the proposed agent, model and channel before applying. Authorization stays in agent settings.

Each task starts a fresh Pi agent with the saved instructions and task data. It can return text, including structured channel deliveries. No terminal, file tools, extensions or external Pi installation are involved. Hosted generation sends the instructions and input to OpenRouter and the model provider. Local generation uses the Ollama loopback API on port 11434 and excludes models marked as remote or cloud. The app includes no model weights.

The owner’s OpenRouter key is stored in a separate, private connection file under `~/.config/zelto-factory/`, scoped to the project and workspace. It is a local file with owner-only permissions, outside the portable definition. Disconnect removes it. Do not put keys in prompts, instructions or MCP arguments.

For automation, use `factory agent-connection pi connect -w studio --json` for Ollama. For OpenRouter add `--api-key-stdin` and pipe the key from a secret manager. HTTP clients use `agent_connection` with `provider: "pi"`, `operation: "connect"` and an optional `api_key`. MCP exposes `factory_agent_connection` without key input. Set up hosted access in Settings first. Use `add_agent` followed by `configure_agent` with `provider: "factory-pi"` and an exact model from the connection. Review and apply with `design`. Inspect `agent_grants`, confirm the fingerprint with `grant_agent` and submit a new `run`.

## What happens to queued work?

Only requests submitted after authorization qualify. An older request stays ineligible even if retried or forwarded to the agent after authorization. Review the input and submit a new request if it still belongs in the queue. Repeating the same authorization keeps the original cutoff. Revoking and granting again establishes a fresh cutoff.

## What travels with the project?

Factory keeps permissions under `$HOME/.config/zelto-factory/` on the worker host. Each file contains a fingerprint and a queue cutoff. It contains no prompts, task bodies or credentials. Run the worker and the service managing permissions as the same OS user.

The permission binds the canonical project path, local queue identity, workspace, factory, agent and upstream route. Changing the model, instructions, wiring, or relevant triggers makes the existing permission ineffective for that configuration. The Orca grant also binds the configured worktree path. Moving canvas nodes leaves it intact. Moving the project or copying it to another host requires fresh authorization. Revoke before retiring an agent to prevent future reuse of its exact configuration at the same location.

## Try a content workflow

1. Open **Content → Script → Scriptwriter**. Choose **Codex · ChatGPT** and the default model, or choose **Ollama · Local** and an installed model.
2. Save the agent. Check the inputs and any active triggers. Choose **Authorize Codex for new tasks** or the corresponding Ollama action.
3. Choose **Run once** and enter a sample brief. Review the script, request a revision or reject it. Approving passes the text to **Ready to record**.
4. Return to the agent and choose **Revoke access** before changing which account is signed in on the host.

The selected provider runs on the worker machine. A grant follows the host user and project, so a later Codex login can change the account billed for subsequent calls. The CLI checks provider availability at authorization and at execution. If a provider becomes unavailable after authorization, the worker can still claim a task and record a failure. Resolve the sign-in or model issue before retrying. Workspace members cannot run workflows with host commands.

Saving a change through Factory that affects the authorized route revokes permission. Undoing that edit does not reinstate permission. Revoke before changing YAML in another editor, since Factory cannot observe every intermediate state of external files.

## CLI, SDK and MCP

After saving the configuration, review the fingerprint, the route and its triggers on the intended worker host. Only confirm if the operator agrees to future automated use.

```sh
factory agent-grants -w content
factory grant-agent -w content writer --fingerprint REVIEWED_FINGERPRINT --confirm
factory run -w content writer "Explain how a time-lapse works."
factory revoke-agent -w content writer
```

Keep `factory serve` running to process tasks, or run `factory work -w content` before revocation. In the SDK use `client.agentGrants("content")`, `client.grantAgent("content", "writer", fingerprint, true)` and `client.revokeAgent("content", "writer")`. The MCP tools are `factory_agent_grants`, `factory_grant_agent` and `factory_revoke_agent`. The read-only profile only exposes inspection.
