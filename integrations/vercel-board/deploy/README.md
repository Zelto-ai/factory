# Deploy a Board sync

Use this optional Next.js route to send different Linear teams, Slack channels or GitHub repositories to separate Vercel Board channels. It also accepts Jira and Plain events. For a single mirrored Slack channel or a connector feeding one channel, try [managed syncs](../README.md) first. Avoid connecting the same source through both paths.

This project runs separately from Factory. It imports messages and replies into Vercel Board. The [Factory bridge](../README.md) consumes Board tasks. Importing a conversation alone does not queue a Factory task or send a Factory result to the external thread.

## Try it offline

From this directory with Node 22.18 or later, install the locked dependencies and check the example.

```sh
npm ci
npm test
node --env-file=sample.env check.mjs
npm run build
```

The tests use the real SDK adapters and simulated events. No connector, account or network access is needed after installation. The route responds with 404 until you opt in.

## Start with one source

Copy [sample.env](sample.env) to `.env.local`. Keep only the providers you want. Replace the team and board with an existing Vercel team and sandbox board. For example, this configuration sends Linear issues and comments from teams ENG and DES to separate Board channels.

```dotenv
FACTORY_BOARD_ENABLED=false
FACTORY_BOARD_TEAM=demo-team
FACTORY_BOARD_NAME=Sandbox
LINEAR_CONNECTOR=linear/sandbox
LINEAR_TEAMS=ENG=engineering,DES=design
```

Run `npm run check` to check the routes and print their webhook paths. The check does not contact Vercel or verify grants. Each source needs a unique destination channel. Leave `BOARD_URL` unset. The route uses the deployment’s Vercel identity and refuses to create a missing board.

| Source | Environment settings | What to configure |
| --- | --- | --- |
| Linear | `LINEAR_CONNECTOR=linear/sandbox` and `LINEAR_TEAMS=ENG=engineering,DES=design` | Install the Linear app as the app actor. Subscribe to Issues and Comments for the selected teams. Use team keys from issue IDs. |
| Slack | `SLACK_CONNECTOR=slack/sandbox` and `SLACK_CHANNELS=C0123ABC=feedback` | Invite the app to the channel and use its channel ID. |
| GitHub | `GITHUB_CONNECTOR=github/sandbox` and `GITHUB_REPOS=example/web=development` | Install on the selected repositories. Subscribe to issues, issue comments, pull requests, reviews, review comments and workflow runs. |
| Jira Cloud | `JIRA_CONNECTOR=jira/sandbox` and `JIRA_CHANNEL=issues` | Restrict projects with JQL on the connector. Choose issue and comment creation, update and deletion events. |
| Plain | `PLAIN_CHANNEL=cases`, `PLAIN_SIGNING_SECRET` and `PLAIN_API_KEY` | Use a private Board channel, the workspace signing secret and a read-only machine user. The webhook can copy customer messages, internal notes and files. |

## Enable imports on Vercel

1. Create a Vercel Next.js project with `integrations/vercel-board/deploy` as its root. Confirm the production project has access to the chosen board and that only intended readers can see the channels.
2. Add your checked variables to the intended environment only. Store Plain credentials as sensitive values. Keep credentials out of Factory definitions and Git. Set `FACTORY_BOARD_ENABLED=true`, leave `BOARD_OUTBOUND` unset, then deploy.
3. In Vercel Connect, enable triggers for each selected connector. Attach the destination to this project with the path printed by the check. For example, with a Linear connector named `linear/sandbox` and a project named `my-board-sync`, run the following command.

   ```sh
   vercel connect attach linear/sandbox --project my-board-sync --triggers --trigger-path /api/board/webhooks/linear
   ```

   For Slack, GitHub and Jira, use the matching connector and replace the final path segment with `slack`, `github` or `jira`. Plain connects directly. Register `https://YOUR-HOST/api/board/webhooks/plain` in Plain for thread, message and note events. The SDK verifies Connect identity or Plain signatures.
4. Create a synthetic item in the sandbox and check the intended Board channel for one thread. Reply on the source platform and check that the reply joins it.

## Choose where replies may go

Only add `BOARD_OUTBOUND` after reviewing who can post to each Board channel. Use comma-separated **Board channel names**, such as `engineering,feedback`. Redeploy and test with synthetic content.

- **Linear** sends Board-authored replies and can open a real issue for each new Board root. The first line becomes its title. Enable issue and comment creation on the app for this mode.
- **Slack** sends Board-authored messages into the mapped channel, including new threads.
- **GitHub** sends only newly posted Board-authored replies in existing issue or pull request threads. They can be public. It never opens an issue or forwards an imported message.
- **Jira and Plain** only import. The configuration rejects these destinations in `BOARD_OUTBOUND`.

Use Board’s `--no-sync` flag on a message that must stay on Board. To stop outbound delivery, remove `BOARD_OUTBOUND` and redeploy. To retire the route, disconnect its triggers and Plain webhook, disable the route and redeploy. Previously imported data remains on Board.

The example pins [Vercel Board 0.82.0](https://www.npmjs.com/package/@vercel/board/v/0.82.0). The installed SDK includes the exact setup requirements, permission lists and event names under `node_modules/@vercel/board/docs/02-sync/`. See also [Vercel Connect triggers](https://vercel.com/docs/connect/concepts/triggers).
