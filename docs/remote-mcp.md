# Control Factory remotely over MCP

Connect Grok Bot, T3 Code or another Streamable HTTP client to `https://factory.example.com/api/v1/mcp` with an `Authorization: Bearer <key>` header. The project, Factory binary and workers stay on the Factory host.

## Choose what to delegate

| Key permissions | Scope | Allowed operations |
| --- | --- | --- |
| Preview only (default) | Current workspace | Read the definition and preview routines |
| Save paused routines | Current workspace | Also save new paused schedules with a reviewed revision |
| Full control | All current and future workspaces in the project and the Factory host | Act as the owner through 49 tools, including workflow edits, agent runs, human approvals, member administration, provider setup and host updates |

**Only give Full control to a client you trust as the owner.** It can read private data, authorize agents, invite users, run configured workers and install software. Use a separate project for untrusted clients. The remote catalog excludes `factory_mcp_access` and `factory_security` for all keys. Keep key administration and [sign-in methods](accounts.md#passkeys-and-authenticator-apps) in Factory or a trusted local client.

Use **Key expiration** to choose a lifetime for any permission level. The default is **30 days**. You can also select **90 days**, **1 year** or **Never**. A year ends on the same date and time in UTC the following year, with February 29 adjusted to February 28. A permanent key stays valid until revoked. Keep a record of which client holds it and revoke it when retiring that client.

Existing keys keep their original expiration and permissions. To change a lifetime, create a replacement and revoke the old key after switching clients. No YAML or database schema migration is needed. Older servers cannot authenticate the new key format.

To run a Factory agent through T3 as its provider, see [Settings → T3 Code](../integrations/t3/README.md). For a local stdio client with project-wide access, see [Same machine](agents.md).

## Publish the endpoint

Run `factory serve` with accounts enabled and set up the owner locally. Keep the server on loopback. Use an HTTPS reverse proxy reachable from the T3 environment, preferably over a private network. Entering a domain in the dialog builds the URL. It does not configure DNS, certificates or the proxy.

For example, add these locations to a dedicated nginx HTTPS virtual host with a trusted certificate. Adjust both ports if Factory listens elsewhere.

```nginx
location = /api/v1/mcp {
    client_max_body_size 12m;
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
curl -i -A 'Factory-HealthCheck/1.0' -X POST https://factory.example.com/api/v1/mcp
```

Expect HTTP 401 with “Provide an active Factory MCP key.” A successful browser GET is unnecessary. HTTP 403 usually means a mismatched upstream Host or Origin. For 404 check the exact path. For 502 check the local server and port.

If a proxy returns 403 with Cloudflare error 1010, give your HTTP client a descriptive `User-Agent`. For example, a Python health check can use `request.add_header("User-Agent", "Factory-HealthCheck/1.0")` before opening a urllib request. The proxy sees this header before the request reaches Factory. MCP calls still require a valid key.

## Connect Grok Bot

This connection lets a Grok Bot use Factory tools remotely. To run a Grok model inside Factory, see [Grok CLI](chat-providers.md#grok).

1. As the owner, open **Connect your agent → Grok Bot** from the canvas. You can also ask Factory Chat “Connect Grok Bot to control Factory” and open **Connect Grok Bot to Factory**.
2. Confirm the HTTPS address. Choose **Preview only** for a first test, **Save paused routines** for scheduling, or **Full control** only for a Bot you trust with owner access to the entire project. Choose a lifetime. The default is 30 days.
3. Create the key. Choose **Copy Grok Bot prompt** and paste it into Grok Bot. The prompt names a Remote HTTPS connector, the MCP endpoint and a secret reference. It contains no token.
4. When Grok asks, use **Copy private key** and paste the key into its [secure secret card](https://docs.grok.com/grok-bot/vault). Choose **Save securely**. Do not paste it into either chat. Keep the Factory dialog open until you have saved the key. Closing it or switching clients discards the only visible copy.
5. Ask Grok to finish setup if it needs a new message. The prompt checks tool discovery and calls `factory_preview` to return five weekday times in UTC. It requires no changes or worker runs. Use **Refresh access** in Factory to see the last authenticated request and tool discovery. The Grok Bot label records the intended client. Any holder of the token can use its permissions.
6. If Grok cannot bind the secret automatically, use [Connect apps → Add a custom connector](https://docs.grok.com/grok-bot/computer-and-apps) and choose **Remote HTTPS**. Use the displayed connector name and endpoint. Set the private `Authorization` header to `Bearer`, one space and the key. Use the test prompt from Factory. A team administrator may have to allow your endpoint.

To disconnect, revoke the key in Factory and remove the connector from Grok Bot. If the key was lost or shared in chat, revoke it and create another. No software installation on the Bot computer is required.

### Create a Grok Bot connection from a trusted client

Run `factory mcp-access -w studio create-grok-bot --origin https://factory.example.com --permission preview --expires 30d --json` in a private terminal. Keep the output private. For the authenticated owner API, send the following to `POST /api/v1/command`. For local writable MCP, pass the same arguments without `action` to `factory_mcp_access`. Remote keys cannot manage keys.

```json
{"action":"mcp_access","workspace":"studio","request":{"operation":"create_grok_bot","origin":"https://factory.example.com","permission":"preview","expires":"30d"}}
```

The SDK method is `client.createGrokBot("studio", { origin: "https://factory.example.com" })`. Permission accepts `preview` (default), `save` or `full`. Only share `setup.prompt` in chat. The separate `token` is returned once. Lists include `client: "grok_bot"` for these keys. Factory creates the optional client metadata table on startup. Existing keys keep their scope and expiration. The YAML definition is unchanged.

## Connect one project

1. As owner, open the target workspace. On the canvas press `?` and choose **T3 Code → Remote URL**. In Factory Chat you can also ask “Connect my T3 agents to Factory by MCP URL” and open **Connect T3 to Factory**. Key management stays in the private dialog.
2. Enter your HTTPS origin, for example `https://factory.example.com`, or paste the full endpoint URL. Check the generated URL ends in `/api/v1/mcp`. Under **Key permissions**, choose **Full control** to operate the entire project or one of the workspace routine permissions above.
3. Check **Key expiration** and choose the create button showing your selected lifetime. Paste the generated setup request into a thread in the intended T3 project. It asks T3 to register the URL for this project with `t3_mcp_server_update` and verify the entry with `t3_mcp_servers_read`.
4. Copy the key into T3’s private `request_secret` prompt. T3 uses the secret reference with the `Bearer ` prefix in the Authorization header. Keep keys out of chat messages, URLs and project files. Copy the key before leaving the dialog. If lost, revoke it and create another.
5. Start a new T3 thread in the same project. Use the test prompt or ask “List my Factory agents, then show me a draft for the writer on weekdays at 9 AM in America/Montevideo. Wait for approval before saving.”

Choose **Refresh access** in Factory to check the key matching the server name.

| Status | What to check |
| --- | --- |
| No requests yet | No request authenticated with this key. Check reachability from the T3 environment, project selection, URL, bearer prefix and secret. |
| Connected · waiting for tool discovery | A request authenticated. Check that the MCP server is enabled and start a fresh thread so the client can request `tools/list`. |
| Tools listed | Factory handled `tools/list` at the displayed time. If a tool is missing in chat, check the selected project and agent tool permissions. Ask for the server by its displayed name. |

**Revoke** blocks new requests immediately. Existing changes, grants, queued tasks and running jobs remain. Remove obsolete entries in T3. Factory stores a key hash and access metadata in `auth.sqlite3`. Revoke workspace routine keys before removing or changing the workspace ID. Full control keys appear in every workspace and remain valid across workspace changes.

## Operate the project with Full control

Start with “List my workspaces, then show pending reviews in studio. Do not change anything.” Use `factory_state` for the project definition, tasks, providers and schedules. Check IDs before selecting a workspace. A full control session can use the [same operations as local MCP](agents.md) except key management and account sign-in methods.

1. Call `factory_design` with the workspace ID alone to discover edits. Send edits for a preview. After approval, repeat the identical edits with the returned revision. Use `factory_save` with the complete original base for project-level changes such as adding a workspace.
2. Run `factory_simulate` before submitting real work. For an authorized run, call `factory_run` with `{"workspace":"studio","agent":"writer","input":"Check the export","key":"export-42"}`. Reuse that key only for retries. The running server processes the queue.
3. Read `factory_channels` for current assignments and versions. Only approve work with explicit permission. Supply the workspace, task ID and current version to `factory_approve`. A stale version or an assignment to someone else blocks the decision.
4. For Factory Chat, `factory_chat` with operation `send` can return a pending turn. Use `read` until the reply arrives, then `preview` and `apply` with the reviewed revision.

## Create schedules with a workspace routine key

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

Review the proposed workspace. With save permission and user approval, repeat the same arguments with the returned `revision` at the top level. If the workspace changed, preview again. Review the saved trigger and enable it separately in Factory. Reauthorize the agent if prompted. Routine keys cannot activate triggers, run workers, manage keys or access other workspaces.

## Manage keys through trusted interfaces

Use a private terminal on the Factory host. Creation returns the token once. Avoid recording that output.

```sh
factory mcp-access -w studio create-full-control --expires 90d --json
factory mcp-access -w studio list --json
factory mcp-access -w studio revoke KEY_ID --json
```

The workspace selects where to manage keys. The `create-full-control` command grants access to the entire project. Use `create` or `create --write` instead for workspace routine access. Both creation commands accept `--expires 30d` (default), `--expires 90d`, `--expires 1y` or `--expires never`.

For an authenticated owner, send the following body to the local `POST /api/v1/command` endpoint. For writable local stdio MCP use `factory_mcp_access` with the same arguments minus `action`. Prefer the dialog for issuing keys so a model never sees the result.

```json
{"action":"mcp_access","workspace":"studio","request":{"operation":"create_full_control","expires":"90d"}}
```

The running server shows recent activity immediately. Separate processes such as the CLI and stdio MCP see the last saved timestamps. The server saves them in batches about once a minute during use and on graceful shutdown. An abrupt stop can lose pending activity times. Key creation and revocation take effect immediately, and each request checks expiry.

The [SDK](../sdk/README.md) equivalent is `client.mcpAccess("studio", { operation: "create_full_control", expires: "90d" })`. For all creation operations, `expires` accepts `"30d"`, `"90d"`, `"1y"` or `"never"` and defaults to `"30d"`. Use `{ "operation": "list" }` or `{ "operation": "revoke", "id": "KEY_ID" }` for the other operations. Each key reports `fullControl` for project-wide access and `write` for write access. The result includes the endpoint path and active keys with expiry, last authenticated request and last tool discovery in Unix seconds. Permanent keys return `expires: null`.
