# Factory interface parity

Factory has six entry points. The UI and Factory Chat let people inspect and review changes. The CLI, MCP, HTTP API and TypeScript SDK let software make the same workspace edits. Every interface uses the Rust service for validation and persistence. The table covers the workflows audited here. It does not certify every possible action or client combination.

## Definition edits

Use the inspector or canvas in the UI. In Factory Chat, name the target factory and request a change. For the same operation programmatically, use `factory design -w WORKSPACE`, `factory_design`, an HTTP request with `"action":"design"` to `/api/v1/command`, or `client.workspace(id).design(edits, revision?)`. Omit edits for the schema. Preview a batch, inspect its result and pass its revision with exactly the same edits to apply. A changed workspace invalidates the revision. Read-only MCP permits discovery and previews.

| Goal | Shared operations | UI |
| --- | --- | --- |
| [Configure agents](parity-agents.md) | add_agent, clone_agent, configure_agent, set_agent_avatar, remove_agent | Agent inspector |
| Manage schedules and webhooks | create_trigger, update_trigger, remove_trigger | Triggers |
| Organize factories and channels | add_factory, merge_factories, rename, add_board, place_board, detach_board, set_board_review | Canvas, channel settings and Chat preview |
| [Manage metrics](parity-canvas.md) | add_metric, update_metric, set_metric_group, remove_widget | Canvas and metric inspector |
| Arrange and annotate | set_annotation, move_node, reset_positions, remove_widget | Canvas |
| Discuss changes | add_comment, reply_comment, edit_comment, move_comment, resolve_comment, delete_comment | Comment pins |
| Change workspace identity | workspace_settings | Settings |

## Runtime and access

- Named-agent questions include saved configuration and bounded run evidence. For activity and a specific task, use the [reviewed actions](parity-actions.md) in Chat, the inspector, or state and task methods in clients.
- Task assignment, review, send-back, retry, acknowledgement, measurements, discussion and membership operations use existing service actions. Chat proposes one operational command at a time. Approval is required even in Auto-apply. Definition edits cannot be bundled with a live action.
- Chat can propose a [reviewed Codex installation](chat-providers.md#install-a-missing-cli-from-factory) on the host. Chat opens trusted controls for sign-in, connections, uploads and invitation links. These flows require a person or an authenticated host client. The model does not receive credentials or private installation commands. Raw project replacement remains an advanced client operation.
- The [public passkey address](accounts.md#use-localhost-or-your-public-address) is set only with `factory passkey-address` on the host. It decides which site may ask for passkeys, so no remote caller or model can change it. Creating a passkey there and signing in with it use the same account operations as on localhost.
- [Remote MCP](remote-mcp.md) offers workspace routine keys and an explicit Full control key for owner operations across the project. Manage keys through private owner controls or trusted local clients.
- Every interface can manage [passkeys and authenticator apps](accounts.md#passkeys-and-authenticator-apps) within its trust boundary. The browser creates passkeys, so the CLI and MCP return the page to open. Chat reads status, renames passkeys and opens the private dialog for the rest. Remote MCP keys have no access.
- The local MCP process has project access. Use authenticated HTTP sessions for user-level access restrictions. See [MCP design](mcp-architecture.md).

## Evidence

[CLI and MCP contract tests](../scripts/check-mcp.py), [Chat and CLI preview comparisons](../tests/canvas_design.rs), [SDK over HTTP](../sdk/test/local.test.mjs) and [Chat browser tests](../ui/tests/chat.spec.ts) cover representative workflows. The [SDK generator](../scripts/design-sdk.py) checks the edit types against the Rust schema in CI. Mock-provider tests verify the contract. A live model can still choose the wrong operation or need clarification.
