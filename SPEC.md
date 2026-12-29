# Factory definition v1

See [factory.yaml](factory.yaml) for a complete sample. Run `factory schema` to generate JSON Schema from the Rust types. Run `factory validate` as well to check references, cron expressions and cycles.

A definition contains `version: 1` and a nonempty list of `workspaces`. Each workspace contains an ID, a display name, boards and factories. Each board has an ID, name, optional triggers and a boolean `review` (default false). A reviewed board holds arrivals until approved. See [channel subscriptions and assignments](docs/channels.md). A board trigger places an unassigned task on the shared queue. An agent trigger assigns the task directly. Both use the same trigger schema and ID namespace. Each factory has an ID, name, agents and optional JSON-compatible layout. Positions and annotations never control execution.

Use 1–96 lowercase ASCII letters, digits, underscores or hyphens per ID. Workspace IDs are unique across the document. Within a workspace each resource kind has its own ID namespace. Agent and trigger IDs must be unique even across factories. Keep IDs stable across edits. Rename the display name to change what users see.

| Agent field | Meaning |
| --- | --- |
| id, name | Required identity and display name |
| provider | Defaults to mock in portable definitions. Use unconfigured with enabled set to false to defer provider setup. Other names select configured workers. |
| instructions | Up to 64 KiB. Mock mode replaces every `{{input}}` or appends the input. |
| model, repo, environment | Optional execution metadata for the selected provider |
| reasoningEffort | Optional [reasoning level](#agent-reasoning-effort) for an explicit Codex or T3 model. Omit to use the provider default. |
| autoSettle | Defaults to true. T3 Connect settles successful agent threads after Factory commits the result. Set false to keep them open. No migration required. |
| runtimeMode | Optional T3 Code execution mode. Defaults to `approval-required`. The other choices are `auto-accept-edits`, `auto` and `full-access`, subject to [host authorization](integrations/t3/README.md#agent-permissions). Existing definitions and task snapshots need no migration. |
| agentRouting | Optional boolean. When true, the agent chooses the destinations and text for each task. Defaults to false for broadcast. |
| watches, outputs | Lists of workspace board IDs. An empty watch list allows direct starts only. |
| enabled | Defaults to true. |
| triggers | Optional list of scheduled or signed event sources |

A schedule has an ID, `kind: schedule`, a five-field `cron`, IANA `timezone` (UTC by default) and optional `task`. A `webhook` or `slack` trigger references a secret by environment variable name beginning with `FACTORY_HOOK_`. Slack also requires a channel ID. Each trigger can be disabled independently with `enabled: false`.

Automatic cycles, duplicate wires, missing boards and unknown fields are errors. Each reviewed channel accepts an edited approval or a rejection. Multiple output boards create independent tasks. A board without a watcher holds work until a consumer is available.

## Agent reasoning effort

Open the agent’s **Settings** tab. Select a model under **Codex · ChatGPT** or **T3 Code**, choose **Reasoning effort** and save. For an existing T3 connection, use **Refresh choices** to load model capabilities. Only supported levels appear. **Default** leaves the choice to the model. Switching provider or model in Settings clears the override. Local Codex requires a new host authorization after a change. The Chat composer has its own independent setting.

Set `reasoningEffort: high` in the agent definition or omit the field for the default. Existing definitions and task snapshots need no migration. For `factory-codex`, select a specific model and check its `catalog[].efforts` in Chat providers. For `t3-connect`, check the selected environment and provider’s `models[].efforts` in T3 status. Offline validation checks the provider and level. The host checks model support before authorization or launch. A stale selection fails instead of silently falling back.

For an existing compatible agent, preview the edit with the CLI and repeat it with the returned revision.

```sh
edit='{"op":"configure_agent","id":"writer","reasoningEffort":"high"}'
factory design -w studio "$edit" --json
factory design -w studio "$edit" --revision REVISION --json
```

Use the same edit in the `edits` array for MCP `factory_design`, HTTP `POST /api/v1/command` with action `design`, or SDK `workspace.design(edits)`. Apply with the preview revision. In `configure_agent`, use `"reasoningEffort":"default"` to clear the override. In Factory Chat, ask “Set Writer’s reasoning effort to high” and review the proposed change.

## Pi agents

`provider: factory-pi` selects the embedded Pi harness. Use the exact connection model ID, such as `ollama/llama3:latest` or `openrouter/openrouter/auto`. The prefix identifies the service. IDs are checked against the current workspace connection before authorization and execution. Every output requires review. A connection, its credentials and execution grants belong to the host. Existing definitions need no schema migration. If a custom session previously used the name `factory-pi`, rename that alias and its references before upgrading.

## Selective delivery

Open the agent’s **Boards** tab, connect its allowed outputs and enable **Let the agent choose outputs**. Describe when to use each channel in the instructions. For example, send completed changes to the report channel and send a focused question to the help channel only when a decision is needed. A run may do both. Existing agents continue copying results to all connected outputs. No migration is required. Already bound runs keep their original settings.

Set `agentRouting: true` on the agent in YAML and run `factory validate` and `factory plan`. The same setting is available through `factory command` with the save action, MCP `factory_save` and SDK `client.edit`. Use the current config as the save base. Inspect the summary and deliveries with `factory tasks -w WORKSPACE TASK --json`.

Factory supplies the connected IDs and names to the worker. Templates must generate this JSON themselves. The summary stays on the run. Only each task’s text goes to its channel.

```json
{"summary":"Updated title. Waiting for verification.","tasks":[{"board":"seo-results","text":"Updated the homepage title and verified the preview."},{"board":"i-need-a-human","text":"Can you confirm which domain to use for analytics?"}]}
```

A run can send zero to 32 tasks within the 64 KiB response limit. Multiple distinct tasks can go to one channel. Invalid JSON, blank text, repeated identical tasks on one channel or an unconnected destination fail the run before any handoffs. Each destination applies its own review policy. Channel delivery is atomic with completion. External actions the agent already took cannot be rolled back.

## Task artifacts

Reports can include HTTPS references. Plain text stays supported. A broadcast worker can return this JSON instead of plain text.

```json
{"summary":"Updated the homepage.","artifacts":[{"title":"Fix homepage links","url":"https://github.com/acme/web/pull/33"},{"kind":"deployment","url":"https://preview.example.org/"}]}
```

For selective delivery, attach each reference only to its intended message.

```json
{"summary":"Prepared changes.","tasks":[{"board":"seo-results","text":"Ready for review.","artifacts":[{"url":"https://github.com/acme/web/pull/33"}]},{"board":"help","text":"Which domain should we monitor?"}]}
```

A report or delivery carries up to 16 references within the existing 64 KiB result limit. A URL must use HTTPS, contain no embedded username or password and fit in 2048 bytes. Optional titles fit on one line in 240 bytes. Kinds are `pull_request`, `linear_issue`, `document`, `image`, `deployment`, `file` and `link`. Factory infers the kind when omitted and checks tracker URLs. It recognizes GitHub PRs, Linear issues, common documents and files, and common preview hosts in plain text. Use explicit references for custom domains and extensionless files. Avoid URLs with secrets. Treat titles as untrusted descriptions.

Task `artifacts` belong to the result. With broadcast, each child receives them as `input_artifacts`. With selective delivery, only the matching delivery's artifacts reach each child. Parent summary artifacts stay on the original task. The next agent receives accompanying references as data. Existing records need no migration. Recognized URLs in old text are detected on read. No remote content is fetched when opening a report.

Inspect with `factory tasks -w WORKSPACE TASK --json`, MCP `factory_state`, or the SDK's `Task`, `AgentReport` and `RoutedReport` types. In the UI the canvas opens the first reference directly, and the task panel lists all references. Channel messages and chat answers also recognize links.

## Upgrading old workers

Opening an existing YAML file converts each `provider: manual` worker into a disabled agent with `provider: unconfigured` in memory. Its instructions, board connections, triggers and layout stay intact. Factory writes the change only when you save the definition. New saves through the API, SDK, CLI and MCP reject `manual`. The provider selector no longer offers it.

Choose a provider and review queued work before enabling the agent. A disabled agent cannot claim a task or accept a direct run. Other enabled watchers on the same channel can still claim work. Tasks that were bound to the old worker keep their original snapshot. You can finish those answers with the existing task controls. To request human approval on new work, set `review: true` on the receiving channel.

## Workspace identity

An optional `logo` is a preset name (gate, orbit, layers, spark, film or wave) or a base64 PNG data URL up to 96 KiB decoded and 256 × 256 pixels. Omit it for initials. Existing files need no migration. Membership and credentials stay in the private instance database. Copying a workspace to another instance never copies access grants.

## Canvas placement

In **Factories**, select a factory. Drag a workspace board onto the canvas or choose **+** beside its name to put it in a free spot. Drag a node on the canvas or an existing agent from the sidebar to move it. Use the target icon to center an item without editing, or click its name to inspect it. The **+** in a section heading starts a new board or agent. Drag that button to choose the position before naming the item. On phones, open the sidebar and tap the same buttons.

An unused board has a **−** button. It removes the board from this canvas only. The shared queue, messages, tasks and other factories remain intact. Connected boards stay visible. To intentionally remove a connected board, open its inspector and confirm **Disconnect and remove from canvas**. This removes the selected factory’s watches and outputs for that board. Use **Undo** to restore the previous definition.

`layout.positions` maps `board:<workspace-board-id>` and `agent:<factory-agent-id>` to finite center coordinates in canvas units. Existing agents and their watched and output boards appear automatically. Placing another board creates a position only. It does not route work. To remove an unused board, delete its position entry. Keep the board in `workspace.boards`, retain unrelated layout fields and leave other factories untouched. No migration is required.

This CLI example uses `jq` with the Support starter to place the existing **Resolved** board in **Customer support**. The original configuration is the concurrency check.

```sh
printf '%s\n' '{"action":"state"}' | factory --json command |
  jq '{action:"save", base:.config, config:(.config |
    (.workspaces[] | select(.id=="studio") | .factories[] | select(.id=="support")
     | .layout.positions["board:resolved"]) += {x:720,y:-250})}' |
  factory --json command
```

For MCP, read `factory_state`, merge the coordinates into a copy of `config`, run `factory_validate`, then call `factory_save` with the unchanged `base` and edited `config`. Reload and reconcile if another edit intervenes.

With the SDK, use `client.edit` on the same Support starter.

```js
await client.edit((draft) => {
  const ws = draft.workspaces.find((w) => w.id === "studio");
  const factory = ws?.factories.find((f) => f.id === "support");
  if (!factory || !ws.boards.some((b) => b.id === "resolved")) throw Error("Missing support board");
  const positions = ((factory.layout ??= {}).positions ??= {});
  positions["board:resolved"] = { ...positions["board:resolved"], x: 720, y: -250 };
});
```

## Factory templates

A workspace may include a `templates` array. Each item has a unique `id`, a `name`, a snapshot of the source factory in `source` and its local `boards`. Snapshot IDs are scoped to that template. Snapshot agents and triggers never execute. A copy carries an optional `binding` with the workspace template ID in `template`, the `maintenance` workflow flag, `repository`, `sentry`, `time` and `timezone`. The first maintenance copy is its source. Other templates use the factory chosen at publication.

Existing v1 definitions require no conversion. Both optional fields are omitted when unused. Upgrade readers and editing clients before saving a template. Older strict readers reject these fields. Keep an earlier definition for rollback. The runtime records the maintenance flag on new task snapshots. No database migration is required. [Creating, updating and operating templates](docs/factory-templates.md)

## Clone an agent

Select an agent and choose **Clone agent** in the inspector. The clone keeps the original’s instructions, provider settings and appearance. It starts disabled with no board connections, run history or copied grants. Changes to either agent are independent. Review the clone’s settings, connect the desired boards and enable the agent when ready. Each trigger needs separate activation.

A clone is a new entry in the same factory’s `agents` list. Deep-copy the source settings, assign a fresh workspace-wide agent ID and name, and set `enabled: false`, `watches: []` and `outputs: []`. Give every copied trigger an unused ID across all agent and board triggers in the workspace and set each to `enabled: false`. Copy the source’s `layout.agentAvatars` entry if present and set a separate `agent:<newId>` position. Existing definitions need no migration.

See [cloning from the CLI, MCP and SDK](docs/agents.md#clone-an-agent).

## Canvas metrics

A metric can carry an optional `groupId` of 1–96 lowercase ASCII letters, digits, underscores or hyphens. Within a factory, widgets with the same group ID share one canvas card. Annotation order determines the anchor and the first three readings. The inspector exposes every member. Grouping preserves distinct measurement IDs, history, instructions and agent links. Moving the card translates members by the same delta. Ungrouping restores separate cards. Older layouts require no migration and older clients can still render the individual widgets.

A metric widget is an optional entry in `factory.layout.annotations`. Its `type` is `metric`. Give it a distinct annotation `id`, canvas coordinates `x` and `y`, a display `label`, a workspace metric ID in `metric` and a `display` of `counter`, `kpi`, `chart` or `goal`. Goals require a positive numeric `target`. No migration is needed. Values and timestamps stay in the project’s local SQLite storage and do not travel with the definition. Initialize metrics when importing a definition on a new host.

Members can read workspace measurements. Editors and owners can record absolute values or increments using a stable observation key. Replaying an identical write has no effect. The API returns the latest 100 samples per metric. Removing a widget preserves the data. Factory Chat receives current workspace values as context.

Agent instructions and task input support numeric references like `{{metrics.organic-clicks}}`. Simulation and execution each use a single snapshot of workspace values. Missing metrics fail the run before launching a provider. A new attempt reads fresh values. The original templates remain in the task history. This syntax does not evaluate arbitrary expressions or helpers. See [agent examples](docs/agents.md#track-a-workspace-metric).

A widget can assign metric reporting to one agent in the same factory via `agentId`. Optional `operation` is `record` (default) or `increment`. Optional `guidance` describes the measurement in at most 500 characters. Each agent can report a given metric through one widget. Unlinking affects future bindings. Queued direct runs and retries retain their snapshot.

Linked workers return a JSON report such as `{"summary":"Created three pages","metrics":{"pages":3}}`. Include `tasks` as usual for selective routing. Missing readings leave the previous value unchanged. Unexpected metric IDs or nonnumeric readings in the metrics object fail the task. Factory applies the whole batch only on successful completion, in the same transaction as channel handoffs. Simulation never writes. The first writable startup imports existing `metrics.sqlite3` samples and their retry keys into `tasks.sqlite3` once. Keep the old file as a backup. Older servers do not see subsequent measurements.

## Canvas images

Use **Add image**, paste an image from the clipboard, or drag a file onto the canvas. Upload one PNG, JPEG or WebP at a time. The editor downsizes large files and encodes them locally. Move the image by dragging it, resize from the lower corner, or click it to change the width and alt text. Undo applies to images too.

Images are references for people on the canvas. They are not sent to agents as task input. Anyone with access to the definition or its Git history can see them.

Each entry in `layout.annotations` uses a unique `id`, `type: image`, center coordinates `x` and `y`, integer `width` and `height` from 1 to 1600, `alt` up to 500 characters, and an inline `src` data URL. Use PNG, JPEG or WebP up to 512 KiB decoded and 1600 pixels per side. Remote links and SVG are not supported. The entire definition remains limited to 4 MiB. When using MCP, edit the annotation array on a copy of the latest state and use `factory_validate` and `factory_save` with the original base.

```sh
factory image add -w studio support diagram.png --id flow --alt "Support handoff" --x 340 --y -210
factory image update -w studio support flow --width 420
factory image list -w studio support
factory image remove -w studio support flow
```

## Agent appearance

The editor reads optional `layout.agentAvatars` on each factory, keyed by the local agent ID. No migration is needed. Agents without appearance metadata default to mint Gable. The New agent modal and the shared save action used by CLI, MCP and SDK choose random presets for new agents with no supplied appearance. They favor the least used faces among unused combinations in the factory. Once all 56 presets are in use, combinations can repeat. The save response includes the assigned design in its config. Raw YAML edits bypass this step. Loading a definition never randomizes existing agents. The Shift icon identifies the Add agent action.

```yaml
layout:
  agentAvatars:
    writer:
      icon: ridge
      color: "#c0acff"
```

Choose `gable`, `shift`, `ridge`, `pip`, `forge`, `bud`, `scout` or `tuck`. Colors use quoted six-digit hex with a leading #. Missing or unrecognized fields fall back independently to `gable` and `#86f8cf`. Appearance is display metadata and has no effect on task execution.

Edit the YAML directly or use the existing definition editing paths. With `factory command`, use the `state` and `save` actions. With MCP, use `factory_state` and `factory_save`. Pass the original configuration as the base and change only the intended workspace, factory and agent in the new configuration. With the SDK, use `client.edit` and merge the entry into the factory's layout, preserving unrelated metadata.

## Handling failed tasks

Use `acknowledge` with the workspace, task ID and current version to clear a failure for the workspace. Its status stays `failed`, its error and history remain available, and `acknowledged: true` excludes it from active queues and Doctor's failure count. Acknowledging does not run the agent or deliver any work. An explicit retry at the current version clears the flag.

To replace a failed task, pass `source: {"id":"…","version":3}` with a new `run` or `enqueue` request for the same agent or board. The replacement follows current settings and review rules. Its `replaces` field points to the original. Creation and acknowledgment commit together. Repeating the same submission returns the replacement. A stale version, different destination or failed submission leaves the original unchanged.

On the first writable startup, Factory reconciles older **New task required** submissions by their exact request key, workspace, destination and failed version. Only matching authorization failures with a later submission are cleared. No definition edit is needed.
