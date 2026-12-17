# Edit agents and triggers across Factory

The Support starter has an agent called **Spec writer** with ID `writer`. In the inspector, choose **Clone agent**. Select the copy, change its appearance in **Settings**, then review **Boards** and **Triggers**. In Factory Chat, ask “Clone the spec writer as English writer with ID writer-en, give it a lilac Ridge face and leave its boards disconnected.” Review the preview before applying it.

Both workflows produce an independent agent. A clone inherits the original's instructions, provider settings and appearance. It starts disabled with no watches or outputs. Each copied trigger has a new workspace-wide ID and starts paused. Grants and task history stay with the original agent.

## Preview and apply

Use the same ordered edits in each client. The CLI example uses the Support starter. Run `factory design -w studio --json` without edits to discover the operation schema.

```sh
edits='[
  {"op":"clone_agent","id":"writer","newId":"writer-en","name":"English writer"},
  {"op":"set_agent_avatar","id":"writer-en","icon":"ridge","color":"#c0acff"}
]'
factory design -w studio "$edits" --json
```

Inspect the returned `preview` and `changes`. To apply, repeat the same command with `--revision` and the returned revision. If the workspace or edits change, preview again.

- MCP clients call `factory_design` with `workspace` and `edits`. Apply by adding `revision` to the same arguments.
- HTTP clients post the following body to `/api/v1/command`. Include the returned `revision` alongside `workspace` for the second request.

```json
{
  "action": "design",
  "workspace": "studio",
  "edits": [
    {"op":"clone_agent","id":"writer","newId":"writer-en","name":"English writer"},
    {"op":"set_agent_avatar","id":"writer-en","icon":"ridge","color":"#c0acff"}
  ]
}
```

The SDK exposes the same preview and revision.

```js
const studio = client.workspace("studio")
const edits = [
  {op: "clone_agent", id: "writer", newId: "writer-en", name: "English writer"},
  {op: "set_agent_avatar", id: "writer-en", icon: "ridge", color: "#c0acff"}
]
const draft = await studio.design(edits)
console.log(draft.changes)
// After reviewing the preview
await studio.design(edits, draft.revision)
```

## Agent settings

`configure_agent` patches an existing agent by workspace-wide ID. Supply only fields you want to change. To add a rule without rewriting the existing brief, use `{"op":"configure_agent","id":"writer","appendInstructions":"Merge your own PRs after required checks and approvals."}`. This preserves the original text, including templates and any lines omitted from Chat context. Use either `instructions` for a complete replacement or `appendInstructions` for an addition. Review the preview before applying. Each supplied board list replaces that list. For example, after creating the clone, give it a separate instruction and a single output.

```json
{"op":"configure_agent","id":"writer-en","instructions":"Write a spec in English from {{input}}.","outputs":["specs"],"enabled":false}
```

Other settings include `name`, `watches`, `agentRouting`, `provider`, `model`, `repo`, `environment`, `runtimeMode` and `autoSettle`. Select configured provider IDs. When switching to or from T3, include its correct model, repository and environment selections instead of relying on prior provider settings. Use the IDs exposed by your workspace connection. T3 stores its model as a JSON string containing a pair of provider ID and model ID. Applying edits never grants host access.

Use `{"op":"set_agent_avatar","id":"writer-en","reset":true}` to restore mint Gable. The [appearance reference](../SPEC.md#agent-appearance) lists all icons and colors. An explicit clone position requires both `x` and `y`.

## Triggers

Choose one agent or board for a new trigger. A schedule accepts a five-field cron expression, IANA time zone and optional task. A webhook or board Slack trigger accepts a signing environment variable name only. Keep actual credentials on the host. The default variable name is `FACTORY_HOOK_` followed by the uppercase ID with hyphens replaced by underscores. Slack also requires a channel ID.

```json
[
  {"op":"create_trigger","id":"digest","agent":"writer-en","kind":"schedule","cron":"0 9 * * 1-5","timezone":"America/Los_Angeles","task":"Prepare the daily digest."},
  {"op":"create_trigger","id":"incoming","board":"inbox","kind":"webhook","secretEnv":"FACTORY_HOOK_INCOMING"}
]
```

Both triggers start paused. To change a schedule and activate it, preview `{"op":"update_trigger","id":"digest","cron":"0 8 * * 1-5","enabled":true}`. A disabled agent still cannot run. Use `enabled: false` to pause a trigger, or `{"op":"remove_trigger","id":"digest"}` to remove it. Renaming a trigger with `newId` retains its signing variable and changes the ID used for delivery. Update senders accordingly.
