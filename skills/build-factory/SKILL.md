---
name: build-factory
description: Create, edit and test Factory workspaces, agents, triggers and board handoffs using factory.yaml, the Factory CLI, MCP or the TypeScript SDK. Use for workflow definitions and operator tasks in Factory.
---

# Build a Factory

Read the current definition and inspect `factory plan --json` and `factory schema` or the MCP tools `factory_state` and `factory_schema`. In a source checkout, use `cargo build --locked` and the built `target/debug/factory` executable. Select a specific file with `--config PATH`. In an empty project, `factory init` writes a sample without replacing an existing file.

Translate each queue to a workspace board. Give each agent its own ID in that workspace. Connect factories through the same board ID. Multiple watchers compete for one task. For independent results use separate output boards. A direct run or trigger can start an agent with no watches. Set `review: true` on a board to hold arrivals until a reviewer decides. Reviews happen only on channels. Use `factory channels` to see assignments and `factory subscribe BOARD` to follow a channel. Only claim or assign tasks when authorized. If no worker is selected, set `provider: unconfigured` and `enabled: false`. Leave authorization and enablement to the operator.

Keep stable IDs, other workspaces and layout metadata intact. For MCP changes, use `factory_validate`, then `factory_save` with the unmodified base and a separate proposed config. If another writer changed the file, reload and reapply the requested edit. Saving can change an active server's next claim. Leave new live triggers disabled unless activation is authorized. Reference secrets by their FACTORY_HOOK_* environment variable names.

Run `factory validate`, inspect the plan and simulate each changed agent with `factory simulate -w WORKSPACE AGENT "sample input"`. This uses mock rendering even for live providers. For an end-to-end check, copy just the definition to an isolated directory, replace any real providers with mock, disable external triggers and use synthetic inputs. Use `factory work -w WORKSPACE` to limit the drain to one workspace. Without a workspace selector it processes all unpaused workspaces in the selected project. Check the task history and downstream input with `factory tasks -w WORKSPACE --json`. Use the observed task version for decisions. Never substitute a simulation or self-approval for a requested human review.

Report the definition diff, the checks run, how to start the factory and any remaining live integrations or approvals. Distinguish a queued terminal output from an unprocessed input.

See the repository’s [runtime guide](../../docs/runtime.md) for revision-aware decisions and [trigger guide](../../docs/triggers.md) for signing details when working in a source checkout.

Before sending real work, use `factory doctor -w WORKSPACE --json` or `factory_doctor` on the saved workspace. Report errors and explain relevant warnings. Keep secret values out of output. A CLI or MCP check sees its own environment. Use the running server's Check workspace panel or SDK when its environment differs.
