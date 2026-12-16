# Interface parity audit

This source review covers the six interfaces in [AGENTS.md](../AGENTS.md) as of December 15, 2026. The table identifies specific gaps. It does not certify every feature. A generic definition save can produce many of the same results, but requires the caller to know the schema and implement the edit.

| User goal | UI | CLI | MCP | HTTP API | SDK | Factory Chat |
| --- | --- | --- | --- | --- | --- | --- |
| Remove an agent and optionally detach unused channels | Inspector | remove-agent | factory_remove_agent | remove_agent | removeAgent | Reviewed proposal |
| Clone an agent without connections | Inspector | Edit definition | Edit definition | Edit definition | cloneAgent | Missing |
| Edit an existing widget, relink it or remove it | Canvas | Edit layout | Edit layout | Edit layout | setMetricWidget | Can add only |
| Record or increment a measurement | Canvas | metrics | factory_metrics | metrics | metrics | Can read current values only |
| Enable, edit or remove an existing schedule or webhook | Triggers | Edit definition | Edit definition | Edit definition | Edit definition | Can add paused triggers only |
| Change agent appearance | Inspector | Edit layout | Edit layout | Edit layout | setAgentAvatar | Missing |
| Leave or resolve a canvas comment | Canvas | comment | Edit layout | Edit layout | addComment, resolveComment | Can receive attached feedback only |
| Inspect a run or send a result back | Task details | Task commands | State and send_back tools | state, send_back | Task methods | Missing |
| Merge factories | Chat preview | Chat or edit definition | Chat or edit definition | Chat or edit definition | Chat or edit definition | Reviewed proposal |

## What to address next

1. Give clone, widget editing and trigger management shared Rust operations. Expose each operation by name and cover the same resulting definition in every client.
2. Give Chat scoped access to task status and run history before adding task actions. Require the same task revision, permissions and assignment checks as the existing commands. Test stale responses and duplicate submissions.
3. Review the remaining settings and operational flows individually. Chat cannot currently configure providers, manage membership, run Doctor or manage channel discussions. Keep sign-in, approval and credential entry in trusted controls. Never put credentials in a model prompt.

## Evidence

- [Chat operations and context](../src/service/chat_plan.rs) and [permission and apply flow](../src/service/chat.rs)
- [Service actions](../src/service.rs), [CLI commands](../src/cli.rs), [MCP tool generation](../src/mcp.rs) and [typed client](../sdk/src/index.ts)
- [Clone instructions](agents.md#clone-an-agent), [canvas data](../SPEC.md), [widget editor](../ui/src/CanvasMetrics.tsx) and [metric operations](../src/service/metrics.rs)
- [Removal tests](../src/service/removal.rs), [Chat scenarios](../ui/tests/chat.spec.ts), [CLI and MCP scenarios](../scripts/check-mcp.py) and [SDK over HTTP](../sdk/test/local.test.mjs)
