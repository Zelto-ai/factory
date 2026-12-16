# Build and operate Factory through MCP

Run `cargo build --locked` and initialize a project with `factory init` if it has no definition. Configure an MCP client to launch the binary with an absolute configuration path. The server uses stdio.

```json
{
  "mcpServers": {
    "factory": {
      "command": "/absolute/path/to/factory",
      "args": ["mcp", "--config", "/absolute/path/to/factory.yaml", "--read-only"]
    }
  }
}
```

The read-only tool set includes `factory_connection`, `factory_state`, `factory_schema`, `factory_template`, `factory_validate`, `factory_preview`, `factory_doctor`, `factory_members`, `factory_channels`, `factory_metrics` (list only), `factory_reviews` and `factory_simulate`. Reading state includes the full task history for every workspace in the project. The service opens the local SQLite store on startup. Only connect a client you trust with that data.

Remove `--read-only` to expose pick, release, assign, subscribe, unsubscribe, save, enqueue, run, pause, resume, approve, reject, changes, answer, retry, acknowledge, send_back, invite, revoke, set_role, remove_member and [update](updates.md). All tool names start with `factory_`. This grants control of all workspaces in the file, including approval gates and live agent configuration. Keep the read-only profile for agents that must not be able to approve work. Use an independent project with mock providers for experiments.

The local MCP process has trusted filesystem access. Use an authenticated SDK session for a user restricted to specific workspaces. See [accounts](accounts.md).

## Track a workspace metric

Record a total when the source already gives you a number. Increment a counter when one event adds a known amount. Give each observation a stable, workspace-wide key, such as the reporting period plus metric ID or the ID of a published page. Reuse that key for retries of the same write. Use a fresh key for a correction. These commands use the Support starter.

```sh
factory -w studio metrics record organic-clicks 102 --key search-console:organic-clicks:2026-W50
factory -w studio metrics increment pages-published --key publish:pricing:v1
factory -w studio metrics list --json
factory -w studio simulate writer 'Analyze {{metrics.organic-clicks}} organic clicks'
```

To initialize a new metric without overwriting an existing value, pass `--create-only` to `record`. The default increment is one. Supply a number after the ID for a different delta. Listing returns the current value, previous value if available, last update in Unix seconds and up to 100 measurements in chronological order.

With MCP call `factory_metrics` with `{"workspace":"studio","request":{"operation":"list"}}`. A writable connection also accepts these calls.

```json
{"workspace":"studio","request":{"operation":"record","id":"organic-clicks","value":102,"key":"search-console:organic-clicks:2026-W50"}}
```

```json
{"workspace":"studio","request":{"operation":"increment","id":"pages-published","value":1,"key":"publish:pricing:v1"}}
```

Include `{{metrics.organic-clicks}}` in agent instructions or task input to insert the current number when the worker runs. Missing values stop that run. Initialize metrics first and test prompts with `factory_simulate`. The substitution reads a number. For automatic updates, link the widget to the measuring agent. That agent can return the measurement in its result without a separate API call.

Only the canvas widget goes in the definition. A widget refers to its workspace metric by ID. Multiple factories can display the same measurement. Add the following object to the selected factory’s `layout.annotations` array in a copy of `factory_state`'s config, keeping the original as the save base. Validate before saving. Use a distinct annotation ID per widget. Removing a widget leaves the workspace history intact.

```json
{"type":"metric","id":"traffic-chart","metric":"organic-clicks","label":"Organic clicks","display":"chart","x":250,"y":-180}
```

The display options are `counter`, `kpi`, `chart` and `goal`. A goal needs a positive numeric `target`. See the [SDK example](../sdk/README.md#track-metrics-on-the-canvas).

### Link a reporting agent

Set `agentId` on a metric annotation to an agent in the same factory. Use `record` (the default) when the result is a total and `increment` when it counts new events. Include up to 500 characters of `guidance` to specify the source, time range and unit. Link each agent to a given metric once, even if it has several widgets.

For example, an SEO factory with agent `analyst` can use this annotation.

```json
{"type":"metric","id":"traffic-chart","metric":"organic-clicks","label":"Organic clicks","display":"chart","x":250,"y":-180,"agentId":"analyst","operation":"record","guidance":"Report Search Console clicks for the last complete week for this property."}
```

With the CLI and `jq`, link an **existing** widget in the selected project. Substitute your own workspace, factory, widget and agent IDs. This updates one entry while preserving the other layout fields.

```sh
edit=$(echo '{"action":"state"}' | factory command --json |
  jq -ce '{action:"save", base:.config, config:(.config |
    (.workspaces[] | select(.id=="studio") | .factories[] | select(.id=="seo")
      | .layout.annotations[] | select(.type=="metric" and .id=="traffic-chart")) +=
        {agentId:"analyst", operation:"record", guidance:"Report Search Console clicks for the last complete week for this property."})}
    | select(.base != .config)') &&
  printf '%s\n' "$edit" | jq '{action:"validate",config}' | factory command --json &&
  printf '%s\n' "$edit" | factory command --json
```

With MCP, copy the `config` from `factory_state` and update the widget in the copy. Run `factory_validate` with the proposed `config`, then `factory_save` with the original as `base` and the proposed `config`. To unlink, remove `agentId`, `operation` and `guidance` from the annotation. The metric keeps its history.

Factory supplies the reporting instructions when the agent runs. Return the metric ID and a numeric value alongside the summary. For selective routing, include the normal `tasks` array as well.

```json
{"summary":"Search Console reported 102 organic clicks last week.","metrics":{"organic-clicks":102}}
```

Report zero if the observed value is zero. Omit the ID if the measurement is unavailable and explain why in the summary. Only linked IDs are accepted. The saved link determines how Factory applies each measurement. Avoid a second direct write for the same observation, especially for increments.

## Choose a provider when migrating

Use the [migration checklist](../skills/build-factory/SKILL.md) with the active project. The owner can inspect `workspaceProviders` through `factory_state`, SDK state or `echo '{"action":"state"}' | factory command --json`. Filter by workspace. This inventory covers saved T3 connections, opted-in agents and configured session aliases. Check live local models with `factory -w WORKSPACE chat providers --json`. For T3 targets, run `factory -w WORKSPACE t3 status --json`. The native provider ID is `t3-connect`. Each workspace needs its own connection.

In agent settings, **Provider → Add provider** opens the connection options. T3, Orca, Cursor and Hermes have workspace settings. Other local providers show host setup instructions. Refresh after signing in. Existing custom sessions keep their names.

## Connect from the canvas

As project owner, open **Connect your agent** or press `?`. Choose Codex, Claude Code, T3 Code or Other MCP. Factory generates an entry using the installed binary and the current definition. For Codex or Claude Code, choose **Install skill + MCP** on the computer running Factory. Factory checks PATH and `~/.local/bin`. If the CLI is missing, [install it from Chat](chat-providers.md#install-a-missing-cli-from-factory) first. Factory checks the MCP handshake, registers the current project for your local user and installs the bundled skill. The server is available in all projects for that client. Start a new chat after installation.

The terminal equivalents are `factory connect codex` and `factory connect claude`. Pass `--write` only for a trusted client. SDK owners can use `client.installAgent("codex")`. Full-access MCP clients can call `factory_install_agent` with explicit user approval. Existing unrelated settings are preserved. If a local skill differs, review it before replacing it.

For T3 Code, paste the generated request into a thread in the desired project on the same machine. It runs `factory connect t3 --json` to install the Codex skill and check the server, then requests project-specific registration via T3 Code’s MCP tools. The terminal command alone leaves T3 settings intact.

To remove the shared skill, remove only Factory’s unmodified `build-factory/SKILL.md` in `~/.agents/skills` or `~/.claude/skills` when no other project uses it.

Read-only is the default. The **Allow changes** switch selects the permissions for a new installation. To change an existing connection, remove the previous entry, add the replacement and restart the client. Start a new chat and use the provided prompt to verify the current workspace and factory. MCP tool permissions do not restrict an agent that also has independent shell access.

For the equivalent JSON, run `factory connect --config path/to/factory.yaml`, call `factory_connection` over MCP or use `await client.connection()` in the SDK. The profile contains absolute paths. Keep them private. The server name is derived from the canonical project path, so regenerate it after moving the project.

## Build a factory without opening the editor

1. Read `factory_state` and keep an unmodified copy of its config as the base.
2. For a ready-made workspace, call `factory_template` with `template` set to `content` or `support`. Give the returned workspace an unused ID and append it to a copy of the config. Alternatively, construct a proposed configuration using `factory_schema`. Add a board to a workspace, a factory and an agent that watches the board.
3. Send the proposed config to `factory_validate`. Then use `factory_save` with base and config. Concurrent changes require a fresh read.
4. Check the saved workspace with `factory_doctor`. Resolve missing provider aliases and signing variables with the operator. The report reflects the MCP process environment, which may differ from the running server.
5. Call `factory_simulate` to render one agent offline, or `factory_enqueue` with a stable key to create real work.
6. Run `factory serve` separately to process the queue, or use `factory work` for a bounded batch. MCP shares storage and does not start a second worker pool. Read the new task version before every review decision.

When creating an agent with `factory_save` or `factory command --json`, leave its entry out of `layout.agentAvatars` for a random appearance. Factory picks a less-used character and avoids repeating a character and color pair until all 56 presets are taken in that factory. To choose a design yourself, set an entry such as `"writer": {"icon":"scout","color":"#8ccaff"}` in that map. Use the returned `config` as the base for your next edit. Existing agents keep their appearance. Direct YAML edits bypass the save action, so agents added by hand without a design still display the mint Gable default.

See [the agent skill](../skills/build-factory/SKILL.md) and [the TypeScript client](../sdk/README.md). Run `python3 scripts/check-mcp.py` after building to exercise the actual stdio transport against a temporary project.

Try a second [research and scriptwriting example](../examples/research/README.md) with two isolated workspaces, a scheduled agent, a signed webhook and independent output boards.

## Use T3 Connect for workspace agents

To let a Factory workspace discover T3 projects and models, copy the MCP endpoint from T3 Connect. Use the following commands on the worker host with your own endpoint.

```sh
factory t3 connect -w content --connection "Studio Mac" --url "$T3_MCP_URL"
factory t3 status -w content
factory t3 refresh -w content --connection "Studio Mac" --json
```

Open the authorization link privately, then check status. Repeat with a different name to connect another account or machine. Status lists every connection in the workspace. Refresh loads the current environments, projects, providers and models. Omit `--connection` on refresh to update all catalogs. Use `factory t3 disconnect -w content --connection "Studio Mac"` to remove just that connection. Without a name, connect and disconnect target `default`.

The writable MCP server exposes `factory_t3`. Pass `{"workspace":"content","operation":"status"}` to inspect a workspace, or request `connect`, `refresh` or `disconnect` with permission. For example, `{"workspace":"content","operation":"refresh","connection":"Studio Mac"}` refreshes one connection. Only `connect` takes a `url`. Never copy private links or tokens into a portable definition.

## Clone an agent

Choose **Clone agent** in the inspector to create an independent, disabled agent with no board connections. Dragging an agent from the sidebar moves the existing agent. See the [clone rules](../SPEC.md#clone-an-agent).

The CLI and SDK examples each create the same clone of **Spec writer** in the Support starter. Choose one. In an existing workspace, check that the agent and trigger IDs are available first.

With `jq` installed, run this from the project directory to validate the proposed definition and save against the original.

```sh
edit=$(printf '%s\n' '{"action":"state"}' | factory --json command |
  jq -ce '{action:"save", base:.config, config:(.config |
    (.workspaces[] | select(.id=="studio") | .factories[] | select(.id=="support")) |=
      (((.agents[] | select(.id=="writer")) // error("Missing writer")) as $source |
       .agents += [($source | .id="writer-en" | .name="English spec writer" |
         .enabled=false | .watches=[] | .outputs=[] |
         .triggers |= map(.id=("writer-en-" + .id) | .enabled=false))] |
       .layout.positions["agent:writer-en"] = {x:360,y:280} |
       if .layout.agentAvatars.writer then
         .layout.agentAvatars["writer-en"] = .layout.agentAvatars.writer
       else . end))}
    | select(.base != .config)') &&
  printf '%s\n' "$edit" | jq '{action:"validate",config}' | factory --json command &&
  printf '%s\n' "$edit" | factory --json command
```

For MCP, read `factory_state` and keep its original `config` as `base`. In a separate draft, deep-copy the source into the same factory’s `agents` list with a new ID and name. Clear both `watches` and `outputs`. Give all copied triggers fresh workspace-wide IDs. Disable the new agent and all its triggers. Copy the appearance into `layout.agentAvatars[newId]` if present and set `layout.positions["agent:" + newId]`. Preserve other workspaces and unknown layout fields. Call `factory_validate` with the proposed `config`, then `factory_save` with `base` and `config`. If the base is stale, read again and reconcile the edit.

The SDK handles the new trigger IDs and saves the clone in one edit.

```js
const studio = client.workspace("studio");
const clone = await studio.cloneAgent("support", "writer", {
  id: "writer-en", name: "English spec writer", x: 360, y: 280,
});
```

Review the clone’s instructions and access, then select its input and output boards before enabling it. Copied triggers remain disabled until separately enabled.

## Send a result back to its agent

Open a completed run or its delivered channel output and choose **Send back to agent**. Describe what needs to change and select **Send back**. The original stays in place. The new run uses the same agent with its current permissions and output channels. It receives the original input, previous output and feedback. It can take actions allowed by those permissions.

Use `factory send-back -w WORKSPACE TASK --version VERSION "Add a source"`, MCP `factory_send_back` with workspace, task, version and text, or SDK `client.sendBack(task, "Add a source")`. Repeating identical feedback on the same result returns the existing revision. For another round, send back the latest completed revision.

## Handle a failed task

Read the failure and check for external effects before running any more work. To clear it from active work without running an agent, use `factory acknowledge -w studio TASK_ID --version VERSION` or MCP `factory_acknowledge` with `workspace`, `task` and `version`. The history retains the original error and shows `status: "failed"` and `acknowledged: true`.

If you need a new task, use the same destination and pass the original revision when submitting. Choose one of the following commands depending on where the task originated.

```sh
factory enqueue -w studio inbox "Updated request" --replace TASK_ID --version VERSION
factory run -w studio writer "Updated request" --replace TASK_ID --version VERSION
```

MCP `factory_enqueue` and `factory_run` accept `"source": {"id": "TASK_ID", "version": 3}` alongside the usual arguments. Use the current version from `factory_state`. Factory acknowledges the original and creates the replacement together. The replacement's `replaces` field points back to the failed task. Retry an interrupted submission with the same input, destination, source and key. If you omit the key, Factory derives one from the source revision.

## Remove an agent

In the inspector choose **Remove agent** or ask Factory Chat to “Remove the spec writer and its linked channels.” Review the proposed removal before applying it, even in Auto-apply mode.

- CLI — `factory remove-agent -w studio support writer --detach-boards`
- MCP — call `factory_remove_agent` with `{"workspace":"studio","factory":"support","agent":"writer","detach_boards":true}`.
- HTTP — POST the same fields and `"action":"remove_agent"` to `/api/v1/command`.
- SDK — `await client.workspace("studio").removeAgent("support", "writer", { detachBoards: true })`.

By default linked channels remain on the canvas. Detaching removes a channel from this canvas only if no other agent here uses it. Workspace channels, other factories, task history and recorded measurements survive. The agent's triggers are removed and its widgets stop requesting measurements. Finish assigned work and clear queued or pending review items on affected input boards before removal.
