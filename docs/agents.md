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

The read-only tool set includes `factory_connection`, `factory_state`, `factory_schema`, `factory_template`, `factory_validate`, `factory_preview`, `factory_doctor`, `factory_members`, `factory_channels`, `factory_reviews` and `factory_simulate`. Reading state includes the full task history for every workspace in the project. The service opens the local SQLite store on startup. Only connect a client you trust with that data.

Remove `--read-only` to expose pick, release, assign, subscribe, unsubscribe, save, enqueue, run, pause, resume, approve, reject, changes, answer, retry, invite, revoke, set_role, remove_member and [update](updates.md). All tool names start with `factory_`. This grants control of all workspaces in the file, including approval gates and live agent configuration. Keep the read-only profile for agents that must not be able to approve work. Use an independent project with mock providers for experiments.

The local MCP process has trusted filesystem access. Use an authenticated SDK session for a user restricted to specific workspaces. See [accounts](accounts.md).

## Connect from the canvas

As project owner, open **Connect your agent** or press `?`. Choose Codex, Claude Code, T3 Code or Other MCP. Factory generates an entry using the installed binary and the current definition. For Codex or Claude Code, choose **Install skill + MCP** on the computer running Factory. The corresponding CLI must be on PATH. Factory checks the MCP handshake, registers the current project for your local user and installs the bundled skill. The server is available in all projects for that client. Start a new chat after installation.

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

## Send a result back to its agent

Open a completed run or its delivered channel output and choose **Send back to agent**. Describe what needs to change and select **Send back**. The original stays in place. The new run uses the same agent with its current permissions and output channels. It receives the original input, previous output and feedback. It can take actions allowed by those permissions.

Use `factory send-back -w WORKSPACE TASK --version VERSION "Add a source"`, MCP `factory_send_back` with workspace, task, version and text, or SDK `client.sendBack(task, "Add a source")`. Repeating identical feedback on the same result returns the existing revision. For another round, send back the latest completed revision.
