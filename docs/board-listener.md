# Run a Board listener from Factory

A [managed sync](board-sync.md) brings conversations into Vercel Board. The listener claims eligible Board tasks for one Factory workspace and input board. They run independently.

## Start a route

1. As the owner, open a board watched by an enabled agent. Complete Board setup and check the Vercel identity on the Factory host.
2. Choose the team, remote board and exact input channel. Use a dedicated channel containing only work you intend to run. The listener can claim **any eligible ready task** there.
3. To promote new synced conversations automatically, enter the exact `from` key of a synced root. Leave it empty to promote tasks manually. This option only affects new roots the listener observes while running. Review missed messages manually after downtime.
4. Map each terminal board that should publish results to an output channel authorized to receive the completed text. A terminal board has no watchers. An unmapped output can keep work pending.
5. Start the listener. Check Task history in Commands and confirm the first delivery on Vercel Board.

The listener runs with the host’s local operator rights. Incoming messages may trigger live agents. Review provider settings and restrict who can post before starting.

## Check and stop

Status checks only the local process. A running listener can still be retrying a network request or waiting for a review. If the process exits, check Board setup, account access and the route before restarting.

Only one listener can own a local workspace and input board on this host. Factory rejects duplicate input channels or feedback through another active listener on the same named team and remote board. Use consistent team identifiers across routes. Separate servers and foreground CLI processes cannot see one another’s listeners.

Stopping the listener ends intake. It leaves queued Factory tasks and the hosted sync in place. To stop new messages arriving on Vercel Board as well, remove the managed sync separately. Normal server shutdown stops its listeners. Restarting Factory or opening a page never starts one automatically.

For a terminal-managed listener, use [factory board run](board-sync.md#run-the-listener) instead of starting a second process for the same channel.

## Control the running server from a local client

On macOS and Linux, listener commands from the CLI and MCP reach the server for the same project file. Start `factory serve` first. Run the client under the same operating system account, using the same `--config` path. A symlink to that file also works. The foreground `factory board run` command runs independently.

Factory permits one server per canonical project path and user. Local commands have the same trusted operator access as editing the project file. The socket accepts only listener commands. It carries no password or Vercel token. The server uses its own host credentials.

The socket lives in a private directory under `/tmp`. Its short name comes from a hash of the project path. An empty lock file may remain after shutdown. Leave it in place. If a server exits abruptly, starting the next server reclaims its stale socket after acquiring the project lock. If a command times out, check status before repeating it.

### CLI

For the Support starter, inspect the input, then start a listener on the server. Replace the sample Vercel team, board and channel first. Starting can claim real work and publish the result.

```sh
factory board listener status --workspace studio --board inbox
factory board listener start --workspace studio --board inbox \
  --scope acme --remote General --channel issues --publish resolved=done
```

Add `--sync-source` with the exact source key to opt into automatic promotion. Repeat `--publish` for additional output boards. Use `--json` for machine-readable results. To stop the listener from another terminal on this same host, run the following command.

```sh
factory board listener stop --workspace studio --board inbox
```

### TypeScript SDK, HTTP and MCP

Use an authenticated owner client in the [Factory SDK](../sdk/README.md). Workspace admins and invited members cannot inspect, start or stop the host’s listeners.

```ts
const route = { workspace: "studio", board: "inbox" }
const current = await client.listener({ operation: "status", ...route })
console.log(current.state, current.message)
```

The HTTP command is `listener`. The full MCP server exposes `factory_listener` and accepts the same `request` object. The read-only tool set omits it. For instance, this is a status request for either `factory command` on stdin or the authenticated `/api/v1/command` endpoint.

```json
{
  "action": "listener",
  "request": { "operation": "status", "workspace": "studio", "board": "inbox" }
}
```

Use `stop` with the same workspace and board. For `start`, also provide `scope`, `remote`, and `channel`. The optional `publish` array accepts strings like `resolved=done`. The optional `sync_source` string enables automatic promotion. Check that the route is authorized before starting or stopping work.
