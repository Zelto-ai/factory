# Working in Factory

[Quickstart](../README.md#quickstart) · [Installation](install.md) · [Troubleshooting](runtime.md#check-a-workspace)

## Project settings

Use your browser’s install option to open Factory in its own window. [Install the web app](install.md#install-the-web-app).

To set the default port for your account, put the port number in `~/.config/factory/port` and restart Factory. Use `factory serve --port 5001` to override it for one run. Remove the file to restore the default of 4141.

## Set up your workspace

Open **New workspace** to choose a logo and a starter, then create private invitation links for other users. Open **Settings → Definition** to validate or save your workspace JSON. In the account menu, upload a [personal picture](accounts.md#your-profile-picture) for channel messages and team lists. [Accounts and workspace access](accounts.md) explains roles, local connectivity and storage. Each installation has its own accounts.

## Canvas controls

Drag boards and agents from the sidebar to [place them on the canvas](../SPEC.md#canvas-placement). The **+** beside a board adds it to this factory. The **−** removes an unused board from this canvas while keeping its workspace history.

New agents open in a modal. The editor, CLI, MCP and SDK choose a random icon and color when you leave the design unspecified. Factory favors less-used characters and avoids repeating a combination until all 56 presets are in use. Change either under **Appearance** during creation or later in **Settings**. The lower-right badge on the canvas shows the configured provider, even while the agent is running or paused. [Agent appearance](../SPEC.md#agent-appearance) travels with your factory definition.

Press **⌘K** or **Ctrl+K** for commands. Use **B** for boards, **A** for agents, **N** for notes, **P** for freehand drawing and **F** to fit. Drag a connection from a board to an agent to watch it. Connect an agent to more than one board for independent outputs.

## Share reviews with your team

Open **Channels** to post messages, share images, reply in threads, pick up available work, see tasks assigned to you or check team assignments. Use **Find a channel** to filter by name or ID. Open the channel gear to manage reviews and subscriptions. [Set up a review channel](channels.md) or [open Vercel Board](board-inspector.md).

## Track numbers on the canvas

Press **M** and click the canvas to place a metric. Choose a counter, KPI, chart or goal. For example, create an “Organic clicks” chart with ID `organic-clicks` and record the latest weekly total. Drag a line between an agent and the metric, or open the widget and select a **Linked agent**. Click the widget or the dashed line to edit the metric in the right sidebar or remove its link. New links default to setting the latest value. Choose **Set the latest value** for a weekly total or **Add to the current value** for new events. Describe what counts, such as “Organic clicks for the last complete week in Search Console.” Save the widget. Factory asks the agent to measure it on future runs and saves reported numbers with the result. An unavailable value shows as **Not reported** in the task and leaves the previous measurement intact. [Learn how to report metrics](agents.md#track-a-workspace-metric).

To combine existing readings, click a metric and choose **Group metrics**. Select readings in display order or use **Select all from** for the reporting agent. **Save group** leaves one card with the first three readings and a **+N** button. Open it to see every value in the right sidebar. Use **Add metric** to put another reading on that card, or **Edit group** to change its members. Each metric keeps its agent link and history.

Use **Insert metric** in agent instructions, a task or a scheduled brief. For example, “Compare this week’s Search Console data with our previous total of {{metrics.organic-clicks}} clicks.” The worker reads the current number at execution time. Removing the widget leaves the metric available for other factories in the workspace.

## Resolve failed tasks

On a failed task, choose **Acknowledge** to clear it from active work. If you choose **Create new task**, submitting the replacement clears the original automatically. Both remain in the task history. From the CLI, use `factory acknowledge -w studio TASK_ID --version VERSION` or [submit a replacement](agents.md#handle-a-failed-task).

Open **Activity** to search workspace tasks and review a handoff. Use **Doctor** to [diagnose a stalled workflow](runtime.md#check-a-workspace). Owners and workspace admins can open **Settings** on the left to update the workspace name and logo or manage members.

## Recover a draft after a reload

Reloading the same tab restores unsent task text and its selected channel or agent. Factory also recovers chat and channel messages, replies, review feedback, agent instructions, canvas comments, notes, and common setup fields. Review the restored text before submitting. Recovery never sends a task or saves an edit for you.

Drafts use browser session storage scoped to your account and workspace. They expire after 24 hours. Keep the tab open and allow browser storage. Credentials, uploaded files and the raw workspace definition are excluded. A browser crash can prevent the page from saving the draft.

## Try the support example

Run `factory init` in a new directory, then `factory serve`. Create the owner account and open **Factories**. The support example uses mock agents and needs no external credentials.

1. Choose **New task** in Customer support and enter “CSV exports skip the last row.”
2. Open [Channels](channels.md), pick up the draft on **Approved specs** and look under **Assigned to me**. Edit the text and choose **Approve and release**.
3. Follow the handoff from **Approved specs** to Engineering. The developer picks up the reviewed text from the same board.
4. Open **Resolved** to read the simulated result. The channel shows the result as **Delivered**.
5. Select **Spec writer** and open **Triggers**. Preview a weekday schedule or configure a signed endpoint. Both start disabled. Choose a board’s **Triggers** tab to queue incoming events for whichever worker is available.

### Run support from the terminal

Rust alone builds the CLI, workers, API and stdio MCP server. Use an isolated copy of the starter to experiment without changing the repository.

```sh
cargo build --locked
export PATH="$PWD/target/debug:$PATH"
cd "$(mktemp -d)"
factory init
factory validate
factory doctor -w studio
factory plan -w studio
factory simulate -w studio writer "CSV exports skip the last row"
factory enqueue -w studio inbox "CSV exports skip the last row" --key ticket-42
factory work -w studio
factory tasks -w studio
```

The built-in [starter](../examples/support/factory.yaml) keeps both agents on the mock provider and disables incoming triggers. Editing the project at the repository root does not change what `factory init` installs.

Inspect a draft with `factory tasks -w studio TASK_ID`. Approve the revision you saw with `factory approve -w studio TASK_ID --version VERSION`. Run `factory work -w studio` again to process the handoff. Add `--json` to automate the same commands. Use `factory serve` for continuous workers and schedules.
