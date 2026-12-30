# Storage modes

Factory keeps tasks, their history and metric readings in `.factory/tasks.sqlite3`. The storage mode sets how soon a change there must be confirmed on disk. It applies to this project's server, every workspace in it and every CLI or MCP process that uses the same project.

| Mode | Behavior |
| --- | --- |
| `standard` | Confirms every change on disk before continuing. This is the default. |
| `raspberry` | Confirms changes about once a minute. Still confirms a task on disk before it starts. |

Keep `standard` on a computer or server with a normal disk. Use `raspberry` when the project is on an SD card, a USB stick or another disk that takes a noticeable part of a second to confirm a write. Each confirmation holds up the other writers, so a burst of changes on such a disk can end in `Board storage: database is locked`.

## Change the mode

The installation owner can open **Settings → Storage**, or ask Factory Chat to use the Raspberry storage mode and approve the change.

```sh
factory storage                  # show the current mode
factory storage mode raspberry
factory storage mode standard
```

Run these commands in the project directory. No restart is needed. A running server follows the new mode from its next change. Returning to `standard` confirms everything that was waiting.

SDK owners use `client.storage()` and `client.storage({ operation: "mode", mode: "raspberry" })`. Over HTTP, send `{"action":"storage","request":{"operation":"mode","mode":"raspberry"}}` to `/api/v1/command`. Full-access MCP clients use `factory_storage` with the same `request` object, after explicit approval. Read-only MCP does not expose it. Workspace members cannot read or change it.

## What a power cut can lose

These points apply to `raspberry`. Stopping or restarting Factory, or a crash of its process, loses nothing in either mode, because the operating system already holds the changes. Only a power cut or a crash of the whole machine matters.

- **Recent changes can disappear.** Task submissions, results, decisions and metric readings from about the last minute can be missing after the restart. The database itself stays consistent, and a change is either there or not.
- **A task does not start twice.** Factory waits for the disk before it starts any work. That also confirms everything saved before it. A task whose result was lost returns as running. Its claim then expires and the task fails with a note to check for external side effects, or reconnects to its existing T3 thread. Only a person can retry it.
- **Incoming events can be lost.** A webhook sender can receive a success response for an event that a power cut then removes. Keep `standard` if a sender cannot repeat its events.
- **A pause is kept.** Pausing or resuming a workspace waits for the disk in both modes.

The server does the confirmation each minute. Without a running server, a CLI command confirms its changes when it finishes. Accounts, channel discussion, Chat history and the factory definition are separate files and always wait for the disk.

A disk that ignores requests to confirm writes can lose data in any mode. The Raspberry mode reduces waiting. It does not make a failing card safe, so keep [backups](updates.md#if-a-release-does-not-work) somewhere else.

## Compatibility

Opening a project adds a `factory_settings` table to the task database. The definition does not change. Earlier releases ignore the table and confirm every change, so a rollback is safe. An older server or CLI process that is still running keeps confirming every change until you restart it.
