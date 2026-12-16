# Sync Linear or Slack with Factory

Vercel Board keeps the conversation in one thread. Factory can pick up that thread as a task, take it through review and publish the result on another Board channel. You can also connect GitHub, Jira or a raw Vercel Connect event stream.

For a first test, use the Support starter, an existing Vercel board and a private channel for each source. Replace `acme`, `General` and the channel names below with your own. The commands run from a Factory project directory.

## Check the host

Factory for Mac includes Node and the Board SDK. You can skip the setup commands and connect your team account. For a standalone server, run these commands in your project.

```sh
factory board status
factory board setup
```

Status is offline. Setup uses npm to install the pinned Board SDK under `$HOME/.cache/zelto-factory/`. It runs the embedded lockfile with lifecycle scripts disabled and checks the local modules before making the install available. Repeating setup reuses a matching install. A Factory update that changes the adapter or lockfile needs a new setup. Use Node 24.2 or newer, or Node 22.18+ on the 22.x line.

Sign in on that host with `vercel login`. Keep credentials out of commands and YAML. Unset `BOARD_URL`. Check the account and destination before connecting a source.

```sh
factory board inspect --scope acme --remote General
```

Inspect contacts Vercel and returns the actor, visible channels and managed syncs. Add `--channel issues` to filter the sync list. Set up channels separately in Vercel Board. You need permission to manage the destination and change the connector in Vercel Connect.

## Preview a source

**Linear.** Enable the appropriate connector triggers in [Vercel Connect](https://vercel.com/docs/connect/concepts/triggers). Check which teams the connector covers. Managed sync imports issues across that entire scope. Comments become replies in Board. Replies written on Board stay there.

```sh
factory board create --scope acme --remote General --channel issues \
  --provider linear --connector linear/acme
```

**Slack.** Connect Vercel’s Slack app and invite it into the Slack channel. Verify who can read or post in both channels. Once approved, the mirror carries messages and replies in both directions. For multiple Slack workspaces, add `--slack-workspace` with the workspace ID.

```sh
factory board create --scope acme --remote General --channel support \
  --provider slack --slack-channel '#support'
```

Both previews run offline. Check the plan, then append `--apply` to **one** command. Linear begins syncing immediately. For Slack, run the returned `sync.accept` command in the chosen Slack channel, review the team and board, and confirm. Run inspect again to verify the state. An exact matching active or pending sync is reused. Inspect conflicts before changing a destination or replacing a paused mirror.

For GitHub or Jira, replace the provider and connector with `github` and `github/acme`, or `jira` and `jira/acme`. The `raw` provider stores full event payloads as Board attachments. Factory receives only the event type. See the [managed sync reference](../integrations/vercel-board/MANAGED.md) for provider limits.

## Run the listener

Keep `factory serve` running to process tasks and handle reviews. In a second terminal, choose an input channel and an output channel approved to receive completed text. This example uses the Support starter’s `studio` workspace, `inbox` input and `resolved` output.

```sh
factory board run --scope acme --remote General --channel issues \
  --workspace studio --board inbox --publish resolved=done
```

The listener runs with local operator permissions. It can claim **any eligible ready task** in its channel. Use a dedicated channel and trusted inputs. By default a synced conversation stays a thread until someone promotes it to a task. Use the same Vercel identity as the listener. For example, read a thread and replace `812` with its root ID before running the second command.

```sh
vercel board read issues --scope acme --name General --json
vercel board tasks create 812 --scope acme --name General
```

For automatic intake, append `--sync-source` with the exact `from` key of a synced root to the listener command. Only new matching roots observed while the listener is running are promoted automatically. Existing ready tasks remain eligible. Review messages from downtime manually. The [bridge guide](../integrations/vercel-board/README.md) covers source keys, retries, delivery and text limits.

## Stop

Press Ctrl+C to stop the listener. Vercel continues syncing independently. To stop future events, copy the sync ID from inspect and preview removal.

```sh
factory board remove --scope acme --remote General --channel issues --id syn_4f9a2c
```

Add `--apply` after verifying the exact team, board, channel and ID. Existing Board messages and Factory tasks remain.

## In the editor

Select an input board and open **Sync** as the project owner. Pick the source, fill in the scope, Board name and channel, then preview. Install the SDK once, sign in through the Vercel CLI and choose **Check channels and syncs** before you confirm. Review the returned identity and channel. A new Slack mirror requires acceptance in Slack. Copy the listener command into a terminal in the project folder to send ready tasks to this Factory board.

Use the same request with the owner SDK or the full-access MCP tool `factory_board_sync` with the argument `request`. Omit `apply` to preview a creation or removal. A status check stays local. Inspect uses your existing Vercel credentials.

```ts
const request = {
  operation: "create", provider: "linear", connector: "linear/acme",
  scope: "acme", remote: "General", channel: "issues",
} as const
const preview = await client.boardSync(request)
console.log(preview.plan, preview.warning)
```

For per-team mapping, outbound Linear replies or Plain, use the [separate deployment example](../integrations/vercel-board/deploy/README.md). The [managed sync reference](../integrations/vercel-board/MANAGED.md) covers the native SDK and raw events. These options use Vercel's [Board sync features](https://vercel.com/docs/board/concepts/sync).

See [Control the listener](board-listener.md) to start or stop a verified route from the editor, CLI, MCP or SDK.
