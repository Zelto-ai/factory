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

The read-only tool set includes `factory_state`, `factory_schema`, `factory_template`, `factory_validate`, `factory_preview`, `factory_doctor`, `factory_members` and `factory_simulate`. Reading state includes the full task history for every workspace in the project. The service opens the local SQLite store on startup. Only connect a client you trust with that data.

Remove `--read-only` to expose save, enqueue, run, pause, resume, approve, reject, changes, answer, retry, invite, revoke, set_role and remove_member. All tool names start with `factory_`. This grants control of all workspaces in the file, including approval gates and live agent configuration. Keep the read-only profile for agents that must not be able to approve work. Use an independent project with mock providers for experiments.

The local MCP process has trusted filesystem access. Use an authenticated SDK session for a user restricted to specific workspaces. See [accounts](accounts.md).

## Build a factory without opening the editor

1. Read `factory_state` and keep an unmodified copy of its config as the base.
2. For a ready-made workspace, call `factory_template` with `template` set to `content` or `support`. Give the returned workspace an unused ID and append it to a copy of the config. Alternatively, construct a proposed configuration using `factory_schema`. Add a board to a workspace, a factory and an agent that watches the board.
3. Send the proposed config to `factory_validate`. Then use `factory_save` with base and config. Concurrent changes require a fresh read.
4. Check the saved workspace with `factory_doctor`. Resolve missing provider aliases and signing variables with the operator. The report reflects the MCP process environment, which may differ from the running server.
5. Call `factory_simulate` to render one agent offline, or `factory_enqueue` with a stable key to create real work.
6. Run `factory serve` separately to process the queue, or use `factory work` for a bounded batch. MCP shares storage and does not start a second worker pool. Read the new task version before every review decision.

See [the agent skill](../skills/build-factory/SKILL.md) and [the TypeScript client](../sdk/README.md). Run `python3 scripts/check-mcp.py` after building to exercise the actual stdio transport against a temporary project.

Try a second [research and scriptwriting example](../examples/research/README.md) with two isolated workspaces, a scheduled agent, a signed webhook and independent output boards.
