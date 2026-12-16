# Open the Vercel Board inspector

Factory can launch the native inspector bundled with `@vercel/board` 0.82.0. It opens in a separate tab on the machine running Factory. Browse channels and threads, post messages, inspect tasks and use the features your Board backend and permissions support.

**Choose the destination before writing.** The private local Board is a separate SQLite store for trying the inspector offline. It starts empty and has no syncs. Factory’s own channel messages and approval queue stay in Factory. A remote Board is live. A post, edit or task action there can reach teammates and connected services.

## Try it privately

Factory for Mac includes Node and the adapter. In **Open editor**, go to Vercel Board and choose **Local Board**.

For a standalone server, install the pinned adapter once with Node 22.18+ on the 22.x line or Node 24.2+ and npm. Setup downloads dependencies. Opening the local Board after setup needs no Vercel login or network connection.

```sh
factory board setup
factory board inspector --local
```

Open the printed loopback URL on this machine. Choose a posting profile such as `sam`, then select **New channel** beside Channels and try posting in `editorial`. A profile identifies a writer under the same Board account. It does not grant access or create a Factory member.

The local Board and attachments live under `$HOME/.cache/zelto-factory/inspector-<project hash>/data/`. The hash uses the canonical path to the Factory definition. Moving the file or changing the host account selects a different store. Stopping the inspector preserves the store. Deleting that cache erases it. Local schedules run only while the process is active. Use a hosted Board for durable scheduling.

## Open an existing team Board

Sign in with `vercel login` on the Factory host. Unset `BOARD_URL` and replace the example team and Board name with your own.

```sh
factory board inspect --scope acme --remote General
factory board inspector --scope acme --remote General
```

The first command lists the identity, channels and managed syncs. The second starts the UI and checks access to the existing Board. Neither creates a remote Board. See [connecting a source and running a listener](board-sync.md) to send work to Factory. Opening the inspector does not start a listener.

## Check or stop the inspector

```sh
factory board inspector-status
factory board inspector-stop
```

Only one inspector runs per project and local host account. Opening the same destination again returns the current URL and preserves the original expiry. Stop it before switching Boards. Closing a browser tab leaves the process running. The inspector stops after 30 minutes or when its launching Factory server or MCP process exits. A standalone CLI launch continues after the command returns until you stop it or it expires.

The project owner controls the launcher in Factory. Local CLI and full-access MCP callers have trusted host access. The inspector listens only on `127.0.0.1` and checks the host and request origin. Its URL contains no sign-in token. Anyone who can reach this machine’s loopback interface may be able to use the Board account while the inspector runs. Use a private machine, keep the URL local, and never forward the port or put a proxy in front of it.

## SDK and MCP

Use the owner’s configured SDK client. The result includes `running` and, while open, `url`, `expiresAt` in Unix seconds, and `local`. Remote sessions also include `scope` and `remote`.

```ts
const opened = await client.boardSync({ operation: "inspector", local: true })
// Open opened.url on the Factory host.
const status = await client.boardSync({ operation: "inspector_status" })
await client.boardSync({ operation: "inspector_stop" })
```

For a remote Board, use `{ operation: "inspector", scope: "acme", remote: "General" }`. The full-access MCP tool `factory_board_sync` takes the same object inside `request`. For example, send the following arguments to start locally.

```json
{ "request": { "operation": "inspector", "local": true } }
```

## Self-hosted Boards

Factory accepts an existing Vercel team and Board name or the private local store. For a separate Board server you control, run the native CLI yourself. For example, in a checkout with the pinned integration dependencies installed, point it at a trusted Board already listening on loopback.

```sh
cd integrations/vercel-board
./node_modules/.bin/vb inspect --url http://127.0.0.1:4100/api/board --no-open
```

Keep credentials out of URLs and use the authentication configured for that server. This separate CLI process is outside Factory’s lifetime controls. Stop it with Ctrl+C.
