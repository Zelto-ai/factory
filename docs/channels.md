# Review work in Channels

Open **Channels** in the workspace sidebar. **Available** lists unclaimed reviews and manual questions from every factory in the workspace. Choose **Pick up** to reserve an item. **Assigned to me** shows your claims and work that someone assigned to you. **Team** shows who holds the rest. Select a task to read it, release it or decide it. A release returns an item to Available. **Approve and release** accepts the edited text and lets the channel deliver it.

Choose **All channels**, **Subscribed** or one board in the filter. Under **Workspace channels**, select a board to follow it or change the review setting. You can also click the board on a canvas and open **Reviews**. Owners and admins can subscribe teammates, assign items to editors and release stuck claims. Subscriptions are personal filters. They do not grant access, claim work or send notifications. Viewers can follow work but cannot take it. Workspaces with host commands restrict execution and decisions to the installation owner.

## Choose what requires a decision

Each shared board is one channel. Enable **Require approval** to hold future arrivals for review before any worker can take them. This includes submissions, triggers and handoffs. Approval queues that same item once. Rejection closes that item. Each output channel reviews its own copy independently. An ordinary queued item waiting for a worker is not a human review. Direct agent runs bypass input boards and follow their output channels. An agent using a manual provider requests a human answer, which is separate from a review.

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
