# Review work in Channels

Open **Channels** and click **+** beside the channel list. A workspace can have channels before it has any factories. To use a channel in a factory, open **Factories** and drag its board from the sidebar onto the canvas.

Use **Find a channel** to filter by name or ID, with or without a leading `#`. Press Enter to open a single match or Escape to clear the search. **Search messages** searches inside the open channel.

[Watch channel creation and search on desktop and mobile](https://raw.githubusercontent.com/Zelto-ai/factory/21437ed451c967358bca8213e828755b54d140a3/channel-start.mp4)

Select a channel on the left to read the conversation. Use the bottom composer to post text or an image. Press Enter to send or Shift+Enter for a new line. Hover or focus a message to reply in its thread, react, follow, label, pin or edit. Select **Tasks** to see that channel’s work. A message can link to a task without creating or approving it.

The gear opens channel settings. Owners can configure [sync](board-sync.md) and open the [native Vercel Board inspector](board-inspector.md) from the sidebar. Factory discussions are local to this project. Mentions are highlighted text, without automatic notifications. The inspector operates on the selected Board using your Vercel identity. Opening it leaves the local discussion history separate.

## Pick up work

**Available** lists unclaimed reviews and outstanding pre-upgrade questions from every factory in the workspace. Choose **Pick up** to reserve an item. **Assigned to me** shows your claims and work that someone assigned to you. **Team** shows who holds the rest. Select a task to read it, release it or decide it. A release returns an item to Available. **Approve and release** accepts the edited text and lets the channel deliver it.

Choose **All channels**, **Subscribed** or one board in the filter. In the task views, select a board under **Workspace channels** to follow it or change the review setting. You can also click the board on a canvas and open **Reviews**. Owners and admins can subscribe teammates, assign items to editors and release stuck claims. Subscriptions are personal filters. They do not grant access, claim work or send notifications. Viewers can follow work but cannot take it. Workspaces with host commands restrict execution and decisions to the installation owner.

## Choose what requires a decision

Each shared board is one channel. Enable **Require approval** to hold future arrivals for review before any worker can take them. This includes submissions, triggers and handoffs. Approval queues that same item once. Rejection closes that item. Each output channel reviews its own copy independently. An ordinary queued item waiting for a worker is not a human review. Direct agent runs bypass input boards and follow their output channels. Only [pre-upgrade work](../SPEC.md#upgrading-old-workers) can still request a human answer.

An unclaimed review can be decided directly. Once claimed, only its assignee can decide it. Use **Release** before handing it back to the team. A competing claim or edit invalidates the old task version. Read the current task before trying again.

## Terminal

```sh
factory board review -w content briefs on
factory members -w content
factory subscribe -w content briefs --user MEMBER_ID
factory channels -w content
factory pick -w content TASK_ID --version VERSION
factory channels -w content --json
factory approve -w content TASK_ID --version CURRENT_VERSION "Updated brief"
```

Replace IDs and versions with the current values. Each assignment changes the version. Use `factory release` with the task and version to return it, or `factory assign` with an additional `--user MEMBER_ID`. Local commands use the installation owner by default. After account setup, `factory reviews` lists subscribed work and `factory unsubscribe` stops following a board.

## SDK and MCP

```ts
const workspace = client.workspace("content")
await workspace.setBoardReview("briefs", true)
await workspace.subscribe("briefs")
const { available, assigned } = await workspace.channels()
const next = available.find(task => task.board === "briefs")
if (next) {
  const mine = await workspace.pick(next)
  console.log(mine.id, mine.version)
}
```

MCP exposes `factory_channels` and `factory_reviews` in read-only mode. Use `factory_pick`, `factory_release`, `factory_assign`, `factory_subscribe` and `factory_unsubscribe` for changes. To set a review rule, change `review` on the board in a copy of the definition and use `factory_validate` and `factory_save` with the original base.

## Upgrading

Upgrade every worker together. Existing definitions with `approval: true` on agents load with review on each output board. A terminal agent without outputs gets a reviewed results board. All producers sharing that board follow its review policy. The next explicit save persists the new definition. Tasks already in flight retain their original rules, including any pending legacy decisions. Reauthorize local model agents after checking all output channels. Each must require review.
