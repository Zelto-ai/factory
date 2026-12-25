# Factory MCP design

Use the same `factory_` namespace and stable tool names across stdio and Streamable HTTP. Use Rust service actions for authorization, validation and effects. Reuse those actions through HTTP, the SDK, the CLI and Factory Chat. The installed default is read-only. Treat local filesystem access as project-wide.

The [remote endpoint](remote-mcp.md) authenticates a bearer key on each POST. Routine keys expose only `factory_state` for one workspace definition, `factory_preview` and `factory_design` restricted to creating paused schedules. Only a routine key with save permission accepts schedule revisions.

Full control keys use a distinct token prefix and the reserved scope `*`, which cannot be a workspace ID. Both must match the stored key. The server resolves the installation owner and dispatches through `Service::execute_as` on a blocking thread, just like host operations in the HTTP API. This preserves account identity, assignment rules, live listeners, background Chat and host update handling. Discovery reuses the writable stdio catalog except for `factory_mcp_access`. The dispatcher independently rejects key management. No bearer token becomes a browser session.

The lifetime is independent of permissions. Both key creation operations default to 30 days. Permanent keys store the maximum signed 64-bit integer in the existing non-null expiry column so cleanup, workspace ID checks and authorization continue to work across upgrades. The API returns `null` for permanent expiry. Existing timestamps are unchanged.

The server checks each bearer token against SQLite, including expiry and revocation. Only activity timestamps are buffered, keyed by scope and key ID. A separate connection writes the latest timestamps in one transaction every 60 seconds when there is activity and on graceful shutdown. A failed batch stays pending for retry. Updates skip revoked or expired keys and never move a timestamp backwards. Listing keys is read-only. Creation and revocation also clean up expired rows.

## How to choose a local tool

1. Inspect the workspace, configured providers and metrics. Use a focused tool such as `factory_metrics` or `factory_channels` when possible. `factory_state` returns project-wide data and history.
2. Use `factory_design` for a coherent definition change. A workspace ID alone discovers the schema. An ordered batch previews the exact resulting workspace. Applying requires the same edits and a revision bound to the original workspace and resulting definition. This lets an agent clone a worker, connect channels and group readings as one review.
3. Keep live effects separate. For example, `factory_run`, `factory_send_back` and `factory_approve` have different authorization, retry and review requirements. Never use a definition save to simulate a runtime decision.
4. Keep `factory_save` for full-definition migrations. Preserve unknown layout fields and always provide the original base.

## Why this structure

The writable stdio catalog exposes 50 tools. The read-only profile exposes 15. Adding one MCP tool per canvas operation would duplicate the definition grammar. One unrestricted command tool would make it difficult to declare which calls can change state. Use a workflow tool for related edits and separate tools where the consequences or permissions differ. This follows [Anthropic’s guidance on designing tools around agent workflows](https://www.anthropic.com/research/writing-tools-for-agents).

The server publishes sorted names, JSON input schemas and structured results. Clients can rely on stable discovery order while the catalog is unchanged. See the [MCP tools specification](https://modelcontextprotocol.io/specification/2026-07-28/server/tools). A mixed preview/apply tool advertises read-only access only in the restricted profile, where the schema omits revision and the dispatcher rejects attempts to supply one. The same restriction applies to recording metrics. [OpenAI’s tool guidance](https://developers.openai.com/plugins/plan/tools) describes the distinction between read-only and mutating tools. Hints inform clients. Enforcement stays in the server.

## Evaluate changes

Keep existing names available to installed clients. Before shrinking the default catalog or introducing a new profile, run equivalent prompts against both catalogs. Include identifying a configured T3 provider, cloning without channels, giving four protected agents different icons, grouping measurements, reviewing a failed task and rejecting a stale revision. Check the final state, unintended writes, tool errors, call count, latency and token cost. Keep the [MCP integration tests](../scripts/check-mcp.py) as the deterministic baseline. This design has no measured claim about model performance.
