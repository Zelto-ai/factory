# Connect a Vercel Board channel

Vercel hosts these syncs. Once connected, the board keeps receiving events even if Factory stops. The [Factory bridge](README.md) separately decides which Board tasks enter a Factory workspace.

| Source | What reaches Board | Where replies go |
| --- | --- | --- |
| Slack | One Slack channel, including threaded replies | Both ways after a channel member approves the mirror |
| Linear | Issue threads for all teams covered by the connector | Board only |
| GitHub | Issues and pull requests from repositories covered by the app | Board only |
| Jira Cloud | Issue threads matching the connector’s filters | Board only |
| Raw Connect | One thread per event, with the full payload attached as `event.json` | Board only. The text bridge sees the event type and skips the file. |

Use a dedicated channel for each source. Restrict the connector’s event scope before syncing. Anyone who can read the destination channel may see the incoming content. A Slack mirror also sends posts on that Board channel to Slack. See [Vercel Board sync](https://vercel.com/docs/board/concepts/sync) and [managed syncs](https://github.com/vercel/board/blob/main/packages/board/docs/02-sync/05-managed.md) for platform limits.

## 1. Verify the destination

From `integrations/vercel-board`, run `npm ci` with Node 22.18 or newer. Sign in on the host with `vercel login`. The SDK also accepts host credentials. Keep tokens out of arguments and project files. Unset `BOARD_URL` to target Vercel directly. Use an existing board on a specific team.

```sh
node managed.mjs inspect --scope acme --remote General
```

Check the returned actor, channel paths and existing syncs. Add `--channel issues` to filter the sync list. You need management access to the destination channel and permission to change the connector. If needed, create a private destination separately with the installed Board CLI.

```sh
./node_modules/.bin/vb channels create issues --private --scope acme --name General
```

## 2. Preview a connection

Replace the sample team, board, channel and source. These previews run offline. They check the request shape. Vercel verifies permissions, destination and connector when you apply.

```sh
node managed.mjs create --scope acme --remote General --channel issues \
  --provider linear --connector linear/acme

node managed.mjs create --scope acme --remote General --channel alerts \
  --provider slack --slack-channel '#alerts' --slack-workspace T0009

node managed.mjs create --scope acme --remote General --channel engineering \
  --provider github --connector github/acme

node managed.mjs create --scope acme --remote General --channel jira \
  --provider jira --connector jira/acme

node managed.mjs create --scope acme --remote General --channel events \
  --provider raw --connector telegram/acme
```

For Linear, GitHub, Jira or raw events, enable the relevant [Vercel Connect triggers](https://vercel.com/docs/connect/concepts/triggers) first. Use the connector’s exact service/name. For Slack, connect the Vercel Slack app to the team and invite it into the Slack channel. You can use a Slack channel ID instead of a quoted name. Omit `--slack-workspace` for a single workspace or supply an ID or domain. Prefer IDs because names can change.

## 3. Apply and verify

Append `--apply` to the reviewed command. Connector events start immediately. For Slack, use the returned `sync.accept` command in the named Slack channel, verify the team and board there, then confirm. Inspect again and check for `active`.

An exact match returns `reused` for active or pending syncs. The adapter refuses occupied destinations, unexpected changes of mode or source, and paused mirrors. The SDK reports Slack workspace IDs and the original channel name. If a domain or renamed channel gives a conflict, inspect and retry with IDs. For a paused sync, resolve the access issue before removing and recreating it.

A synced thread becomes eligible for Factory once promoted to a Board task. Use the [bridge](README.md) for manual promotion or opt-in intake of new threads. Treat incoming content as untrusted and review before enabling agents with access to external systems.

## 4. Stop future events

Preview removal using the exact channel and ID from inspect. Add `--apply` to stop the sync. Existing Board messages and work already queued in Factory remain.

```sh
node managed.mjs remove --scope acme --remote General --channel issues --id syn_4f9a2c
```

## Automation and tests

The adapter returns one JSON object on stdout. Its `result` is `preview`, `inspected`, `created`, `reused` or `removed`. On failure it writes a JSON error to stderr and exits nonzero. If a request times out, inspect before retrying. Vercel controls final acceptance, including concurrent requests. Avoid configuring one destination from multiple processes at once.

Run `node --test managed.test.mjs` for offline checks. Tests use the actual Board SDK with an in-memory backend. Three cloud-only operations use fixtures. The unmodified local backend rejects managed sync, so live OAuth and delivery require a Vercel-hosted board.
