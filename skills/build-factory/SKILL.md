---
name: build-factory
description: Migrate existing automations into Factory, choose T3 Code or another connected provider, and create, edit and test Factory workspaces, agents, triggers and board handoffs using factory.yaml, the Factory CLI, MCP or the TypeScript SDK. Use for workflow definitions and operator tasks in Factory.
---

# Build a Factory

Read the current definition and inspect `factory plan --json` and `factory schema` or the MCP tools `factory_state` and `factory_schema`. In a source checkout, use `cargo build --locked` and the built `target/debug/factory` executable. Select a specific file with `--config PATH`. In an empty project, `factory init` writes a sample without replacing an existing file.

## Migrate an existing workflow

1. Locate the running project first. Prefer its registered Factory MCP or authenticated server. Check its actual definition and target workspace ID. A sample workspace or another checkout can have entirely different providers.
2. Inspect `factory_state` → `workspaceProviders` for that ID. The legacy `providers` array only lists host commands and mock. Check the target even if another workspace already uses T3. For a new workspace, create it with automation paused and check again.
3. For a T3 workflow, prefer native **T3 Code**. Run `factory --config PATH -w WORKSPACE t3 status --json` or use `factory_t3` with operation `status` in that workspace. Use a single environment's exact IDs. Set `provider` to `t3-connect`, `environment` to the full environment ID, `repo` to the project ID and `model` to the string `JSON.stringify([provider.id, model.id])`. Keep supervised mode unless broader permissions are authorized. A local session named `t3` is a different adapter.
4. If disconnected, show the owner **Settings → T3 Code** in that workspace. Keep agents disabled until connected. Never copy credentials across workspaces. If another provider is requested, inspect `factory -w WORKSPACE chat providers --json` and the host configuration.
5. Inventory schedules, quotas, tool restrictions, idempotency, review gates and side effects. Keep deterministic checks in the existing project code. Explain any missing capability and obtain agreement before introducing a custom session, changing host startup or replacing those controls. Test the new path in isolation before cutting over. Avoid duplicate schedulers.

## Track metrics

Use `factory_metrics` with `{"workspace":"studio","request":{"operation":"list"}}` or `factory -w studio metrics list --json`, replacing studio with the intended workspace. Insert `{{metrics.organic-clicks}}` in instructions or task input for the current value. Verify the ID exists before running. A missing metric stops the run.

With write access, use `record` for absolute readings and `increment` for deltas. An example request is `{"operation":"record","id":"organic-clicks","value":102,"key":"search-console:organic-clicks:2026-W50"}`. Use a unique key per observation and reuse it across retries. Record real measurements only. For a canvas widget, append `{"type":"metric","id":"traffic","metric":"organic-clicks","label":"Organic clicks","display":"chart","x":250,"y":-180}` to the chosen factory’s `layout.annotations` and preserve other entries. Use counter, kpi, chart, or goal with a positive target.

When an agent should report a measurement on each run, link the widget with `"agentId":"analyst","operation":"record","guidance":"Report Search Console clicks for the last complete week."`. Pick an actual agent in the same factory and use at most one link per agent and metric. Choose `record` for totals or `increment` for deltas. Keep guidance within 500 characters. Validate and save against the original config. Unlink by removing all three fields.

For linked measurements return `{"summary":"102 clicks last week.","metrics":{"organic-clicks":102}}` with the normal `tasks` array if using selective routing. Return only linked metric IDs. Report numeric zero for a true zero and omit unavailable readings. Factory applies the result, so skip duplicate direct writes for that observation.

## Clone an agent

Use **Clone agent** in the inspector or SDK `client.workspace(id).cloneAgent(factoryId, agentId, {id, name, x, y})`. To move an existing agent, drag it from the sidebar or update its position.

Prefer `factory_design` or `factory design -w WORKSPACE` for scoped edits. Pass just the workspace to discover operations. Preview an edits array such as `[{"op":"clone_agent","id":"writer","newId":"writer-en","name":"English writer"}]`. Review the preview, then send the identical edits with the returned revision when authorized. A clone is disabled with fresh paused triggers and no connections. Use `set_agent_avatar` per agent for different icons, `configure_agent` for settings and `set_metric_group` for a compact card. Use the workspace’s configured providers. Never invent a provider to stand in for a workflow. Use dedicated task and metric tools for live work.

## Build and verify

Translate each queue to a workspace board. Give each agent its own ID in that workspace. Connect factories through the same board ID. Multiple watchers compete for one task. For independent results use separate output boards. A direct run or trigger can start an agent with no watches. Set `review: true` on a board to hold arrivals until a reviewer decides. Reviews happen only on channels. Use `factory channels` to see assignments and `factory subscribe BOARD` to follow a channel. Only claim or assign tasks when authorized. If no worker is selected, set `provider: unconfigured` and `enabled: false`. Leave authorization and enablement to the operator.

Keep stable IDs, other workspaces and layout metadata intact. For MCP changes, use `factory_validate`, then `factory_save` with the unmodified base and a separate proposed config. If another writer changed the file, reload and reapply the requested edit. Saving can change an active server's next claim. Leave new live triggers disabled unless activation is authorized. Reference secrets by their FACTORY_HOOK_* environment variable names.

Run `factory validate`, inspect the plan and simulate each changed agent with `factory simulate -w WORKSPACE AGENT "sample input"`. This uses mock rendering even for live providers. For an end-to-end check, copy just the definition to an isolated directory, replace any real providers with mock, disable external triggers and use synthetic inputs. Use `factory work -w WORKSPACE` to limit the drain to one workspace. Without a workspace selector it processes all unpaused workspaces in the selected project. Check the task history and downstream input with `factory tasks -w WORKSPACE --json`. Use the observed task version for decisions. Never substitute a simulation or self-approval for a requested human review.

For agent deliverables, put HTTPS links in text or return `{"summary":"Updated redirects","artifacts":[{"title":"Preview","url":"https://example.org/preview","kind":"deployment"}]}`. With `agentRouting: true`, attach artifacts to each relevant entry of `tasks`. Summary artifacts stay on the parent run. Never invent links or include credentials.

Report the definition diff, the checks run, how to start the factory and any remaining live integrations or approvals. Distinguish a queued terminal output from an unprocessed input.

See the repository’s [runtime guide](../../docs/runtime.md) for revision-aware decisions and [trigger guide](../../docs/triggers.md) for signing details when working in a source checkout.

Before sending real work, use `factory doctor -w WORKSPACE --json` or `factory_doctor` on the saved workspace. Report errors and explain relevant warnings. Keep secret values out of output. A CLI or MCP check sees its own environment. Use the running server's Check workspace panel or SDK when its environment differs.
