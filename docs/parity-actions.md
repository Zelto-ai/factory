# Reviewed actions in Factory Chat

Ask “Record 12 leads”, “Show the last five runs of the Spec writer” or “Send this task back and ask for a shorter draft.” Chat uses the current workspace. If several tasks match, give it the task ID. Asking a question can be answered from context alone.

**Review action** shows the target, values and task revision. Expand **Exact operations** for the full request. **Approve** runs that one operation through Factory. A proposed action never runs automatically, even with Auto-apply selected. Plan only cannot issue actions. Ask for a new proposal if the workspace changes. A stale task or message decision fails without replacing newer work.

## Available operations

| Goal | What Chat can do |
| --- | --- |
| Tasks and runs | Queue a channel task, run or simulate an agent, submit a replacement for a failed request, retry, acknowledge or send back with feedback. |
| Activity | Show a workspace page or filter by agent, board and status. Results use submission order, newest first. Request 1–12 at a time and use the last task ID as `before` for older results with the same filters. Select a task for output and error excerpts. |
| Channel work | List available and assigned work, pick, release, assign, approve with optional edits, reject, request changes or answer. |
| Discussion | List and search messages, post, reply, edit, remove, react, pin, label, follow and mark a channel read. Post image attachments directly in Channels. |
| Reviews and membership | List reviews, subscribe, unsubscribe, inspect members, change roles, remove a member and revoke a pending invitation by ID. |
| Measurements | List readings, record an absolute value or increment a value. Adding a widget is a separate canvas edit. |
| Remote MCP | Open [Grok Bot](remote-mcp.md#connect-grok-bot) or [T3 setup](remote-mcp.md) to issue or revoke a project-wide Full control key or a workspace routine key and check tool discovery. Preview and save a paused routine through a reviewed workspace edit. |
| Sign-in methods | Show the owner's passkeys and authenticator status, and rename a passkey. Chat opens [Sign-in and security](accounts.md#passkeys-and-authenticator-apps) to add or remove one. |
| Codex | Install the verified Codex CLI for the user running Factory, or reuse an existing installation. Check sign-in separately in **Settings → Codex**. |
| Storage | Read or change the [storage mode](storage.md) of the Factory host. |
| Workspace | Pause, resume or run Doctor. Inspect, connect or disconnect configured Cursor, Orca and Hermes clients. Check, refresh or disconnect an existing named T3 connection. Revoke an agent grant. |

Sign in, create invitation links, authorize host access and create new T3 connections in the corresponding trusted controls. Chat cannot supply executable paths or connection URLs. It does not receive invitation tokens, credentials, attachment bytes or the full private provider response.

## Using reviewed actions headlessly

Use the [Chat API](chat-providers.md#cli-sdk-and-mcp) or the direct service operation. For a Chat action, keep the same workspace, thread and turn through review and apply.

```sh
factory chat send -w studio 'Record 12 leads'
factory chat preview -w studio THREAD TURN --json
factory chat apply -w studio THREAD TURN --revision REVISION
```

The preview for an action returns `command`, `revision` and `updated`. Read the exact proposal and pass that revision on apply. The saved answer then contains the result. For example, a model proposing the requested reading returns the following object.

```json
{"answer":"Record the supplied value.","changes":[{"op":"command","action":"metrics","request":{"operation":"record","id":"leads","value":12}}]}
```

Only one operational command is allowed per proposal. Factory supplies the workspace and derives submission, measurement and post keys from the reviewed turn. Starting another turn creates a new request. Assignment and decision commands require exact task versions. Message edits and deletions require exact message versions.

## What leaves the host

For task-related requests, the selected model can receive metadata for up to 25 recent matching tasks. This includes task IDs, versions, statuses, board and agent IDs, assignment IDs and update times. Some questions also include member names and roles, diagnostic codes or connection names and status. Task inputs and worker snapshots are excluded from that metadata.

Approved lookups can put message, task output and error excerpts in the conversation. Later requests can include that history. As with [named agent context](chat-providers.md), common credential redaction is best effort. Use a model you trust with the applicable workspace data.
