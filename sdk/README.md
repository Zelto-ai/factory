# Zelto Factory SDK

Use `@zelto/factory` from a developer tool or a coding agent. The SDK sends typed commands to a running Factory server. Rust owns validation, routing, task history and review decisions. The package uses native `fetch` and has no runtime dependencies.

## Try it locally

Use Node.js 22.18+ and stable Rust. From the repository root, launch a disposable server in one terminal.

```sh
cargo build --locked
demo=$(mktemp -d)
target/debug/factory --config "$demo/factory.yaml" init
target/debug/factory --config "$demo/factory.yaml" serve --local-no-auth
```

In a second terminal, run these commands from the repository root.

```sh
cd sdk
npm ci
npm run example
```

The example creates a new workspace in the server's configuration, runs two mock agents, approves an edited sample spec and prints the engineering result. Each invocation adds a workspace. To select another local server, pass its URL after `--` as in `npm run example -- http://127.0.0.1:4242`.

To run the example against an authenticated server, first create the owner account in the UI. Inject the owner's `FACTORY_EMAIL` and `FACTORY_PASSWORD` from private storage into the example process and run the same command. The example signs in, creates the workspace and signs out on exit. Use a trusted loopback server. Avoid putting credentials in arguments, shell history or project files.

For a separate ESM project, run `npm pack` inside `sdk/` and install the resulting tarball with `npm install /path/to/zelto-factory-0.1.0.tgz`. The default server is `http://127.0.0.1:4141`. Use `--local-no-auth` only for a disposable, trusted local project. It gives every local caller owner access. A project with existing accounts rejects this flag.

## Remote MCP for Grok Bot and T3 agents

Use `await client.createGrokBot("studio", { origin: "https://factory.example.com", permission: "preview", expires: "30d" })` as the installation owner. Copy only `setup.prompt` from the result into Grok Bot. Enter `token` separately in the secure secret card. Keep the result out of logs. Permission defaults to `preview`. Use `save` for paused schedules or `full` to grant owner access across the entire project. Check `client.mcpAccess("studio")` for the matching key ID, `client: "grok_bot"`, `lastDiscovery` and `lastSeen`. [Grok Bot setup](../docs/remote-mcp.md#connect-grok-bot)

An authenticated owner can list keys with `await client.mcpAccess("studio")`, issue one with `await client.mcpAccess("studio", { operation: "create", write: true })` and revoke it with `await client.mcpAccess("studio", { operation: "revoke", id })`. Omit `write` for preview access. To grant owner permissions for all workspaces and the host, use `await client.mcpAccess("studio", { operation: "create_full_control" })`. These keys have `fullControl: true` and can be listed and revoked from any workspace. The routine option `write: true` stays limited to saving paused schedules.

All creation requests accept `expires` with `"30d"` (default), `"90d"`, `"1y"` or `"never"`. For example, `await client.mcpAccess("studio", { operation: "create", expires: "1y" })` issues a preview key for one year. Each active key reports `expires` in Unix seconds, or `null` if it stays active until revoked. Creation returns a private token once. Keep it out of logs. The returned `path` is relative to the HTTPS proxy. See [remote MCP setup and permissions](../docs/remote-mcp.md).

## Sign in and manage access

A normal `factory serve` requires an account. Use a trusted local server. For first-time setup, open Factory in a browser or call `client.setup({ name, email, password })` when `(await client.session()).initialized` is false. The first account owns the instance. New passwords must be 12–128 characters.

For subsequent Node sessions, provide credentials from private storage and keep the same client instance for related requests.

```ts
import { Factory } from "@zelto/factory";

const client = new Factory();
const email = process.env.FACTORY_EMAIL;
const password = process.env.FACTORY_PASSWORD;
if (!email || !password) throw Error("Supply local account credentials");
await client.login({ email, password });
try {
  const studio = client.workspace("studio");
  const { members, invites } = await studio.members();
  console.log(members.length, invites.length);
} finally {
  await client.logout();
}
```

Node keeps the seven-day session token in memory on that client and uses it as a bearer credential. A same-origin browser uses Factory's HttpOnly cookie. Do not share a client between accounts. Use `session()` to read the current user and workspace roles. HTTP 401 means sign-in is required. HTTP 403 indicates the current account lacks permission.

### Passkeys and authenticator codes

If the account uses an authenticator app, `login` and `accept` fail with a `FactoryError` whose `codeRequired` is true. Ask for the current code, or a recovery code, and send it with the same credentials.

```ts
import { FactoryError } from "@zelto/factory";

try {
  await client.login({ email, password });
} catch (error) {
  if (!(error instanceof FactoryError) || !error.codeRequired) throw error;
  await client.login({ email, password, code: await askForCode() });
}
```

Manage the signed-in account with these methods.

- `security()` returns its passkeys, authenticator status and the localhost page for creating a passkey.
- `startAuthenticator(password)` returns a QR image and key. `confirmAuthenticator(code)` turns it on and returns `recoveryCodes` once. Use `replaceRecoveryCodes(password)` for a new set and `removeAuthenticator(password)` to turn it off.
- `renamePasskey(id, name)` and `removePasskey(id, password)` manage existing passkeys.
- `passkeyOptions(password)` and `addPasskey(name, credential)` register one. `passkeyLoginOptions()` and `loginWithPasskey(credential)` sign in with one. The browser creates the credential between the two calls, at `http://localhost` on the server's port. If `session()` returns a `passkeyOrigin`, pass it as `passkeyOptions(password, origin)` and `passkeyLoginOptions(origin)` to use that public address instead. Send its binary fields as base64url.

Never log keys, codes or recovery codes. Unattended clients need an account without an authenticator. See [how sign-in methods work](../docs/accounts.md#passkeys-and-authenticator-apps).

### Personal pictures

Use the signed-in client for your own profile. A static PNG must fit in 96 KiB and 256 × 256 pixels. The server strips metadata. Existing messages and workspace rosters show the current picture.

```ts
import { readFile } from "node:fs/promises";

const png = await readFile("./me.png");
await client.setProfilePicture("data:image/png;base64," + png.toString("base64"));
const { image } = await client.profile(); // Your current inline PNG, when set.
```

Call `await client.removeProfilePicture()` to switch back to initials. A member or message’s `picture` is an opaque revision. For a message with that field, `await client.memberPicture(workspaceId, message.author, message.picture)` returns the PNG as a `Uint8Array`. A replaced picture or lost workspace access yields HTTP 404. Never persist a private copy in the portable definition.

The owner and workspace admins manage access. The following calls assume authenticated clients. Pass the invitation through a private channel and keep it out of logs, URLs and version control. Factory does not send email.

```ts
// On the administrator's client
const studio = client.workspace("studio");
const { token } = await studio.invite("alex@example.org", "editor");

// On the recipient's separate client
const recipient = new Factory();
await recipient.accept({ token, email: "alex@example.org", name: "Alex", password: recipientPassword });
```

Invitations are email-bound, single-use and expire after 48 hours. Inviting the same address again replaces the previous token for that workspace. Existing users supply their current password and can omit `name`. Use `studio.revoke(inviteId)` for a pending invitation, `studio.setRole(memberId, "viewer")` to change access and `studio.removeMember(memberId)` to remove it. Get IDs from `studio.members()`. Assignable roles are `admin`, `editor` and `viewer`. The owner cannot be removed or reassigned. Membership and credentials stay outside the portable workspace definition.

## Build a factory

Start with an unused workspace ID. The server rejects duplicate IDs. A workspace owns its boards, so additional factories in the same workspace can watch `specs` without a direct reference to `support`.

```ts
import { Factory } from "@zelto/factory";

const client = new Factory();
await client.createWorkspace({ id: "pilot", name: "Pilot", logo: "gate" });
const pilot = client.workspace("pilot");
await pilot.createBoard({ id: "inbox", name: "Support inbox" });
await pilot.createBoard({ id: "specs", name: "Specs", review: true });
await pilot.createFactory({ id: "support", name: "Support" });
await pilot.createAgent("support", {
  id: "writer",
  name: "Spec writer",
  instructions: "Investigate {{input}}",
  watches: ["inbox"],
  outputs: ["specs"],
  triggers: [
    { id: "daily", kind: "schedule", cron: "0 9 * * 1-5",
      timezone: "America/Los_Angeles", task: "Review new tickets", enabled: false },
    { id: "ticket", kind: "webhook", secret_env: "FACTORY_HOOK_TICKET", enabled: false },
  ],
});
```

Each helper reads the current definition and saves one edit. Await them in order. To make several changes atomically, supply nested factories, agents and boards to `createWorkspace` or mutate a draft in `client.edit`. Use the environment variable name in a trigger and set its secret separately on the server.

```ts
await client.edit((draft) => {
  const workspace = draft.workspaces.find((w) => w.id === "pilot");
  if (!workspace) throw Error("Missing pilot workspace");
  workspace.name = "Support pilot";
  workspace.boards?.push({ id: "archive", name: "Archive" });
});
```

If another editor saves first, Factory rejects the stale edit. Reload the definition and reconcile the change. The SDK never replays a write automatically.

## Change workspace branding

```ts
const updated = await pilot.update({ name: "Support pilot", logo: "orbit" });
console.log(updated.id, updated.name);
await pilot.update({ logo: null });
```

Choose `gate`, `orbit`, `layers`, `spark`, `film` or `wave`, or supply a PNG data URL beginning with `data:image/png;base64,`. PNGs must fit within 256 × 256 pixels and 96 KiB. The image becomes part of the versioned definition. Omitting `logo` preserves it. Passing `null` removes it. Updates preserve workspace IDs, boards, factories and canvas layout.

## Review a channel before the next handoff

A board is a workspace channel. Set `review: true` on the destination board to hold every arrival there, including direct submissions and handoffs from any factory. Each destination makes its own decision. To change an existing channel, use `await pilot.setBoardReview("specs", true)`. Pass `false` to disable review for future arrivals. An agent keeps the output review settings it captured when it took the task. Changing this setting leaves pending reviews in place.

```ts
const ticket = await pilot.enqueue("inbox", "a blank CSV export", { key: "ticket-42" });
const written = await client.waitFor(ticket);
if (written.status !== "completed") throw Error(written.error || written.status);

const draft = (await pilot.tasks("specs")).find(task => task.parent === written.id);
if (!draft || draft.status !== "review") throw Error("Expected a spec to review");
console.log(draft.output); // Keep this revision until a person decides.
```

Approve the exact revision with `client.approve(draft, editedText)`, or omit the text to accept it unchanged. The same channel task becomes queued with the approved text in `input`. A reviewer can instead use `client.reject(draft, reason)` to end the task. A stale decision fails. If a rewrite is needed, reject and submit a new request with feedback. The legacy `client.changes` method only applies to old agent reviews still in flight.

### Follow a channel

With a signed-in account, call `await pilot.subscribe("specs")` and then `const { reviews, answers } = await pilot.reviews()`. The private inbox groups pending channel reviews separately from answers pending before the upgrade. Use `pilot.unsubscribe("specs")` to stop following. Subscribers keep their existing role and permissions. Owners and admins can pass a current member ID as the second argument to subscribe or unsubscribe. The inbox always belongs to the signed-in user. Local no-auth mode has no private inbox.

### Migrate existing projects

Legacy YAML with agent `approval: true` loads with review enabled on each output channel. A terminal agent with no outputs gets a results channel. The next explicit save writes the migrated definition. Check shared channels since this affects all producers. New SDK agent definitions omit `approval`.

### Task operations

- `pilot.run("writer", input, { key })` targets one worker directly. `enqueue` lets one eligible worker claim a board task. Reuse the same 1–512 byte key only for retries of that submission to the same destination.
- `client.waitFor(task)` polls until a human needs to act or the task completes, fails or is rejected. Check `status` and `error` explicitly. Set `until`, `timeoutMs`, `intervalMs` or `signal` as needed. The default deadline is 30 seconds. Cancelling a wait leaves execution unchanged.
- `pilot.tasks("specs")` lists tasks on the destination board. Match `parent` to the original task ID. A board without a watcher keeps tasks queued.
- `client.answer(task, text)` can complete an outstanding pre-upgrade answer. Check for external effects before calling `client.retry(failedTask)`.
- `client.acknowledge(failedTask)` clears the failure from active work and returns the updated task. History retains `status: "failed"` with `acknowledged: true`.
- To replace a failure, pass `{ source: failedTask }` to `pilot.enqueue(failedTask.board, input, { source: failedTask })` for a board task or `pilot.run(failedTask.agent, input, { source: failedTask })` for a direct run. Use the current failed revision in the same workspace. A successful submission marks the original acknowledged and returns a new task with `replaces: failedTask.id`. Keep the same input and key when retrying a submission.
- `pilot.pause()` and `pilot.resume()` control new claims. Existing workers can finish.
- `client.state()`, `client.schema()`, `client.validate(config)`, `client.save(base, draft)` and `client.preview(cron, timezone)` expose configuration and scheduling. `client.command(...)` accepts any typed v1 action.
- HTTP errors throw `FactoryError` with the server's message and HTTP status. Local lookup errors use status zero. Transport errors and aborts retain the native fetch error.

## Verify

```sh
npm test
npm run test:live
```

The live suite launches `../target/debug/factory` on a random loopback port with its own temporary definition, runs the example and exercises workspace branding, authentication, invitations and access changes on loopback. Override the binary path with `FACTORY_BIN`.

## Check a workspace before sending work

`doctor()` reads the running server's configuration and local task store. It does not contact a provider or send a webhook. A healthy report cannot confirm that a remote credential is valid.

```ts
const { checks } = await client.workspace("pilot").doctor();
for (const { level, target, message } of checks) {
  if (level !== "ok") console.warn(level, target, message);
}
```

## Start with a template

`template("content")` and `template("support")` return a workspace without saving or running it. Pick an unused ID before adding it to your project.

```ts
const starter = await client.template("content");
await client.createWorkspace({ ...starter, id: "video", name: "Video" });
const video = client.workspace("video");
await video.enqueue("topics", "What happens when a webhook retries?");
```

The [content workflow](../examples/content/README.md) holds drafts on the `briefs` and `recording` channels for review. Its agents use mock templates until you configure providers.

## Discuss a local channel

Use a workspace board ID. Messages stay on the Factory host and are visible to members of that workspace. A linked task is a reference. Posting or replying never queues an agent or sends anything to an external sync.

```ts
const support = client.workspace("studio");
const page = await support.messages("inbox", { limit: 20 });
const first = await support.post("inbox", "Is this ready for review?", {
  key: "ticket-42-review-question",
});
const reply = await support.post("inbox", "I checked the export.", { thread: first.id });
const thread = await support.messages("inbox", { thread: first.id });
await support.discussion({
  operation: "react", board: "inbox", id: reply.id, emoji: "👍", active: true,
});
```

Use `task: task.id` to link a task in the same channel. Reuse a post's `key` only to retry the same text, thread and task. Message IDs are numbers. Pages show up to 50 root messages by default, oldest first within each page. Pass `before: page.before` when the cursor is non-null to load older messages. Set `limit` from 1 to 100. Search, label and pinned filters also return matching replies. Use `following: true` to filter followed conversations.

```ts
const results = await support.messages("inbox", { search: "export" });
const edited = await support.discussion({
  operation: "edit", board: "inbox", id: first.id,
  version: first.version, text: "Is the Safari export ready for review?",
});
```

Editors and admins can post, react, pin, label and follow. Set `active: false` to undo a reaction, pin, label or follow. Follow the root message for a whole thread. Use the current message version to edit or delete your own message. Admins can also delete other users’ messages. A stale revision fails. Fetch the current thread before deciding whether to retry.

Reading a page leaves your unread count unchanged. To mark all messages through the latest known ID as read, use `await support.discussion({ operation: "read", board: "inbox", through: page.latest })`. Viewers can read messages and advance their own read markers.

## Inspect Vercel Board

Only the installation owner can operate the native inspector. Use `client.boardSync({ operation: "inspector_status" })` to check its state. After setting up the adapter, explicitly open a local Board with `client.boardSync({ operation: "inspector", local: true })`, or supply `scope` and `remote` for an existing hosted Board. Keep the returned loopback URL private. Close it with `client.boardSync({ operation: "inspector_stop" })`. The local inspector uses its own Board data store. Factory channel discussion stays in the host project.

## Update the server

Use the installation owner session. Installing returns at once, then the server finishes running tasks and restarts at the same address. The session stays valid.

```ts
const { available, latest } = await client.updates({ operation: "check" })
if (available) await client.updates({ operation: "install" })
// Poll client.updates() until version equals latest or state is "failed".
await client.updates({ operation: "mode", mode: "notify" })
```

See [automatic updates](../docs/updates.md) for modes, rollback and builds that cannot update.

## Choose the storage mode

Use the installation owner session. On a Raspberry Pi or another slow disk, `raspberry` confirms task changes on disk about once a minute. A power cut can lose that minute, but a task never starts twice.

```ts
await client.storage({ operation: "mode", mode: "raspberry" })
const { mode, confirmSeconds } = await client.storage()
```

See [storage modes](../docs/storage.md) for what each mode protects.

## Track metrics on the canvas

Use `metrics()` for workspace data and `setMetricWidget()` for a reusable view of that data. Each measurement needs a stable event key. Repeating the same request with the same key is safe. `record` sets the value and optionally accepts `createOnly: true`. `increment` adds a delta, defaulting to one.

```ts
const studio = client.workspace("studio");
await studio.metrics({
  operation: "record", id: "organic-clicks", value: 102,
  key: "search-console:organic-clicks:2026-W50",
});
await studio.metrics({
  operation: "increment", id: "pages-published", key: "publish:pricing:v1",
});
const { metrics } = await studio.metrics();
console.log(metrics.find(m => m.id === "organic-clicks")?.history);
await studio.setMetricWidget("support", "traffic", {
  metric: "organic-clicks", label: "Organic clicks",
  display: "goal", target: 200, x: 250, y: -180,
});
```

Use `{{metrics.organic-clicks}}` in agent instructions or task input. To remove just this widget, call `await studio.setMetricWidget("support", "traffic", null)`. The measurement stays available to other agents and factories in the workspace.

### Have an agent report a value

For a factory named `seo` with an `analyst` agent, set the widget's `agentId` and describe the measurement. Each agent can have one link per metric in its own factory. Guidance is optional and limited to 500 characters.

```ts
const traffic = {
  metric: "organic-clicks", label: "Organic clicks",
  display: "chart", x: 250, y: -180,
} as const;
await studio.setMetricWidget("seo", "traffic-chart", {
  ...traffic, agentId: "analyst", operation: "record",
  guidance: "Report Search Console clicks for the last complete week for this property.",
});
```

The worker returns `{"summary":"102 clicks last week.","metrics":{"organic-clicks":102}}`. Return a `tasks` array too if the agent uses selective routing. The default `record` operation sets the total. Choose `increment` for a change such as pages newly published by this run. Return only linked IDs. Use numeric zero for a measured zero and omit unknown readings. Factory applies the numbers, so the worker should skip a separate `metrics()` write for that observation.

Inspect `task.metric_links` for the captured recording instructions and `task.measurements` for reported values. To unlink, call `await studio.setMetricWidget("seo", "traffic-chart", traffic)`. The widget and existing history remain available.

## Add a reference image

Supply a [bounded PNG, JPEG or WebP](../SPEC.md#canvas-images). The SDK keeps other annotations intact. Use the same ID to replace the image or pass null to remove it.

```ts
const studio = client.workspace("studio");
await studio.setImage("support", "flow", {
  src: `data:image/png;base64,${pngBase64}`,
  alt: "Support handoff",
  x: 340, y: -210, width: 300, height: 160,
});
await studio.setImage("support", "flow", null);
```

### Remove an agent

Use `await studio.removeAgent("support", "writer")` to remove the agent and its triggers. Pass `{ detachBoards: true }` as the third argument to also detach its channels when no other agent on this canvas uses them. The result includes the removed agent ID in `removed` and a list of detached board IDs in `detached`. Workspace channels, messages and task history remain available.

### Agent appearance

`createAgent` saves a preset alongside the new agent. It uses the same deterministic choice as chat and avoids existing combinations in the factory until all 56 have been used. Pass a third argument to choose the appearance yourself.

```ts
import { agentAvatar, agentColors, suggestAgentAvatar } from "@zelto/factory";

const studio = client.workspace("studio");
const support = (await client.state()).config.workspaces
  .find(w => w.id === "studio")!.factories.find(f => f.id === "support")!;
console.log(suggestAgentAvatar("studio", support, "archivist"));
await studio.createAgent("support", { id: "archivist", name: "Archivist", instructions: "Archive {{input}}" });
const saved = await studio.setAgentAvatar("support", "archivist", { icon: "scout", color: agentColors.Lilac });
console.log(agentAvatar(saved.factories.find(f => f.id === "support")!, "archivist"));
await studio.setAgentAvatar("support", "archivist", null); // Reset to mint Gable
```

The exported `agentIcons` and `agentColors` list the presets. Custom colors accept six-digit hex values such as `#33cc99`. Appearance lives under the factory's `layout.agentAvatars`. Reset preserves unrelated metadata.

## Install Codex on the Factory host

With the installation owner’s approval, call `await client.installCli("codex")`. The response gives the executable `path` and whether Factory installed it (`installed: true`) or reused it. [Sign in with ChatGPT](../docs/chat-providers.md#install-a-missing-cli-from-factory) separately on the host.

```ts
const { providers } = await client.chat("studio", { operation: "providers" });
const codex = providers?.find(p => p.id === "codex");
console.log(codex?.cliPath, codex?.available);
```

## Cursor, Orca and Hermes

Use the installation owner session and [enable the CLI on the host](../docs/chat-providers.md#use-orca-antigravity-cursor-or-hermes). Connections are specific to one project and workspace. The status reports whether the CLI is available and whether this workspace is connected. Orca lists installed agent IDs in `models`.

```ts
const studio = client.workspace("studio")
const status = await studio.agentConnection("cursor")
if (status.available && !status.connected) {
  await studio.agentConnection("cursor", "connect")
}
const choices = await studio.agentConnection("cursor", "refresh")
```

For the embedded Pi harness, use `await studio.connectPi()` with Ollama or pass an OpenRouter API key from your secret store to `studio.connectPi(apiKey)`. Read available choices with `await studio.agentConnection("pi")`. In a design batch use `add_agent`, then `configure_agent` with `provider: "factory-pi"`, a returned model ID and reviewed outputs. After applying, check `client.agentGrants(studio.id)` and authorize the reviewed fingerprint with `client.grantAgent(studio.id, agentId, fingerprint, true)`. Submit new work with `studio.run(agentId, input)`.

Use `"orca"` or `"hermes"` for the other integrations. Each canvas agent still requires its own grant. Calling `await studio.agentConnection("cursor", "disconnect")` invalidates those grants and keeps existing chats.

## T3 Connect

Use the installation owner session. A workspace can connect to several T3 accounts or machines. Choose a different name for each one, including when two accounts use the same endpoint. To start authorization, pass the MCP URL from T3 Connect and open the returned `authorizationUrl` privately in the owner’s browser.

```ts
const content = client.workspace("content")
const connection = "Studio Mac"
const pending = await content.t3({ operation: "connect", connection, url: mcpUrl })
// Complete authorization in the browser before continuing.
```

Check the aggregate workspace status and refresh a named catalog.

```ts
const status = await content.t3()
for (const entry of status.connections) {
  console.log(entry.name, entry.connected, entry.environments.length)
}
const { environments } = await content.t3({ operation: "refresh", connection })
for (const { id, name, projects, providers } of environments) {
  console.log(id, name, projects.length, providers.length)
}
```

Use `await content.t3({ operation: "disconnect", connection })` to remove one connection. Omitting `connection` on connect or disconnect targets `default`. Omitting it on refresh updates all connections. The client-level equivalent is `client.t3("content", request)`.

Use `t3Selection` from `@zelto/factory` to encode the selected IDs without copying a token or a local repository path into the agent. Use the environment ID from the aggregate `environments` list exactly as returned. This distinguishes machines even when T3 lists identical project and environment IDs. Choose a project and provider from that environment, and a model from that provider.

```ts
import { t3Selection } from "@zelto/factory"

const settings = t3Selection({
  environment: environment.id,
  project: project.id,
  provider: provider.id,
  model: model.id,
})
await content.createAgent("production", {
  ...settings,
  id: "writer",
  name: "Writer",
  enabled: false,
  instructions: "Draft a script from the approved brief.",
})
```
