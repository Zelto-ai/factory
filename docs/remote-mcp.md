# Create Factory routines from T3 Code

Use this connection when T3 Code runs on another machine and its agents need to schedule work in Factory. T3 only needs network access to one HTTPS endpoint. The project, Factory binary and workers stay on the Factory host.

To run a Factory agent through T3 as its provider, see [Settings → T3 Code](../integrations/t3/README.md). For a local stdio client with project-wide access, see [Same machine](agents.md).

## Publish the endpoint

Run `factory serve` with accounts enabled and set up the owner locally. Keep the server on loopback. Use an HTTPS reverse proxy reachable from the T3 environment, preferably over a private network. Entering a domain in the dialog builds the URL. It does not configure DNS, certificates or the proxy.

For example, add these locations to a dedicated nginx HTTPS virtual host with a trusted certificate. Adjust both ports if Factory listens elsewhere.

```nginx
location = /api/v1/mcp {
    proxy_pass http://127.0.0.1:4141/api/v1/mcp;
    proxy_set_header Host 127.0.0.1:4141;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header Cookie "";
}
location / { return 404; }
```

Forward the request body, Accept, Content-Type, MCP headers and any Origin unchanged. Keep the editor, account endpoints and command API private. Exclude credentials and request bodies from logs. Use a native Streamable HTTP client. Factory rejects cross-origin browser requests. The endpoint handles JSON-RPC POSTs without a persistent session.

From the T3 machine, check routing without sending a key.

```sh
curl -i -X POST https://factory.example.com/api/v1/mcp
```

Expect HTTP 401 with “Provide an active Factory MCP key.” A successful browser GET is unnecessary. HTTP 403 usually means a mismatched upstream Host or Origin. For 404 check the exact path. For 502 check the local server and port.

## Connect one project

1. As owner, open the target workspace. On the canvas press `?` and choose **T3 Code → Remote URL**. In Factory Chat you can also ask “Connect my T3 agents to Factory by MCP URL” and open **Connect T3 to Factory**. Key management stays in the private dialog.
2. Enter your HTTPS origin, for example `https://factory.example.com`, or paste the full endpoint URL. Check the generated URL ends in `/api/v1/mcp`. Enable **Save paused routines** if the agent should save approved drafts. By default it can read the workspace definition and preview routines.
3. Choose **Create 30-day key**. Paste the generated setup request into a thread in the intended T3 project. It asks T3 to register the URL for this project with `t3_mcp_server_update` and verify the entry with `t3_mcp_servers_read`.
4. Copy the key into T3’s private `request_secret` prompt. T3 uses the secret reference with the `Bearer ` prefix in the Authorization header. Keep keys out of chat messages, URLs and project files. Copy the key before leaving the dialog. If lost, revoke it and create another.
5. Start a new T3 thread in the same project. Use the test prompt or ask “List my Factory agents, then show me a draft for the writer on weekdays at 9 AM in America/Montevideo. Wait for approval before saving.”

Choose **Refresh access** in Factory to check the key matching the server name.

| Status | What to check |
| --- | --- |
| No requests yet | No request authenticated with this key. Check reachability from the T3 environment, project selection, URL, bearer prefix and secret. |
| Connected · waiting for tool discovery | A request authenticated. Check that the MCP server is enabled and start a fresh thread so the client can request `tools/list`. |
| Tools listed | Factory handled `tools/list` at the displayed time. If a tool is missing in chat, check the selected project and agent tool permissions. Ask for the server by its displayed name. |

Each key is limited to one workspace for 30 days. **Revoke** blocks new requests immediately and preserves saved schedules. Remove obsolete entries in T3. Factory stores a key hash and access metadata in a new table in `auth.sqlite3`. No YAML migration is needed. Revoke active keys before removing or changing the workspace ID.

## What the agent can do

- `factory_state` reads the selected workspace definition, including agent instructions, boards and existing schedules. Share a key only with agents trusted to read this data.
- `factory_preview` takes `cron` and `timezone` and returns upcoming times.
- `factory_design` previews new paused schedules. Use an existing agent or board as the target. For example, send these arguments after checking the IDs with `factory_state`.

```json
{
  "workspace": "studio",
  "edits": [{
    "op": "create_trigger",
    "kind": "schedule",
    "id": "weekday-brief",
    "agent": "writer",
    "cron": "0 9 * * 1-5",
    "timezone": "America/Montevideo",
    "task": "Prepare the morning brief."
  }]
}
```

Review the proposed workspace. With save permission and user approval, repeat the same arguments with the returned `revision` at the top level. If the workspace changed, preview again. Review the saved trigger and enable it separately in Factory. Reauthorize the agent if prompted. Remote keys cannot activate triggers, run workers, manage keys or access other workspaces.

## Manage keys through trusted interfaces

Use a private terminal on the Factory host. Creation returns the token once. Avoid recording that output.

```sh
factory mcp-access -w studio create --write --json
factory mcp-access -w studio list --json
factory mcp-access -w studio revoke KEY_ID --json
```

For an authenticated owner, send the following body to the local `POST /api/v1/command` endpoint. For writable local stdio MCP use `factory_mcp_access` with the same arguments minus `action`. Prefer the dialog for issuing keys so a model never sees the result.

```json
{"action":"mcp_access","workspace":"studio","request":{"operation":"create","write":true}}
```

The [SDK](../sdk/README.md) equivalent is `client.mcpAccess("studio", { operation: "create", write: true })`. Use `{ "operation": "list" }` or `{ "operation": "revoke", "id": "KEY_ID" }` for the other operations. The result includes the endpoint path and active keys with expiry, last authenticated request and last tool discovery in Unix seconds.
