# Accounts and workspace access

Start `factory serve` in a project and open the printed loopback URL. The first person to complete setup becomes the instance owner. Complete that step on a trusted machine before granting anyone else access. Use a unique password of 12–128 characters. Later visitors must sign in or present an invitation. No public registration, email delivery, password reset or single sign-on is included.

## Set up a team

1. Open the workspace menu and choose **New workspace**. Set a name and a permanent ID. Choose a mark or upload a JPG, PNG or WebP. The editor stores a resized 128-pixel PNG in the portable definition.
2. Choose Blank, Content or Support. The workspace is saved when you click **Create workspace**.
3. Enter a teammate's email and role, then click **Create link**. Share the link privately with that person. It is valid once for 48 hours. Creating another invitation to the same address in that workspace replaces the previous link.
4. The recipient opens the link against the same running instance. A new user creates a password. An existing user signs in to accept. Possession of the link is the invitation proof. Factory does not check an email inbox.
5. Return to **Workspace settings → Members** to change roles, revoke unused invitations or remove access. Refresh the list to see accepted invitations.

The server binds to 127.0.0.1. A loopback link on someone else's laptop points to their laptop. Use separate browser profiles on the same machine for a local trial. For a remote trial, each person needs a trusted connection to the same instance, for example a port forward configured by the operator to the same local port. Distributing Factory gives people independent installations. It does not put your instance online. Do not expose the operator API directly to the internet.

## Your profile picture

Open **Account menu → Upload picture**. Choose a local JPG, PNG or WebP up to 16 MiB. Factory crops the center to a square and previews a 128 × 128 PNG in your browser. **Save changes** applies it to your account across this installation. **Cancel** discards your preview. Use **Change picture** to replace it or **Remove picture → Save changes** to return to initials.

Every signed-in member, including a viewer, can change their own picture. Only people who share a workspace can see each other’s pictures in the member list and channel messages. Old messages use the current picture. Removal invalidates old links but cannot withdraw downloads. Pictures stay in the private account database. They never go into the workflow YAML, message history or an external board. The database adds the pictures table automatically when opened. Accounts without pictures continue to show initials.

For CLI and full MCP, inject `FACTORY_EMAIL` and `FACTORY_PASSWORD` for your account from private storage into that process. Profile commands authenticate explicitly even for an operator with filesystem access. Never put account credentials in tool arguments, project files or agent prompts.

```sh
factory profile
factory profile --image ./me.png
factory profile --remove
```

The CLI, SDK and full `factory_profile` MCP tool accept a static PNG up to 96 KiB and 256 pixels per side. The CLI reads a local file. The other clients send an inline `data:image/png;base64,…` string. The server decodes and re-encodes it to discard file metadata. Read with `{"action":"profile"}` through the authenticated command API. Include `picture` to replace it or pass an empty string to clear it. Omit `action` for MCP. The optional `expected_account` guard rejects the operation if another account signed in while a preview was open. Profile management is unavailable in local no-auth mode or read-only MCP.

## Access model

| Role | Permissions |
| --- | --- |
| Owner | One instance-wide operator. Creates workspaces, configures host commands and signed triggers, and manages all workspaces. |
| Admin | Manages members and workspace settings, pauses or resumes work, and has editor access. |
| Editor | Builds and runs mock workflows, submits tasks and makes review decisions. |
| Viewer | Inspects workflows and task history within assigned workspaces. |

Roles are checked server-side for each session request. The same person can have a different role in each workspace. For workspaces containing an operator command such as T3, only the owner can edit workflows or operate tasks. Keep sensitive material out of task history that viewers can read. Removing access does not retract previously viewed data.

The trusted local CLI and MCP server have filesystem authority, just like editing the project and its private database directly. Never give untrusted people a shell or attach a full-access MCP server to an untrusted client. Use the browser or authenticated SDK for scoped access. The signed inbound event endpoints use their own signing keys. The legacy single-user editor is separate.

## Operator commands

```sh
factory workspace list
factory workspace create video --name "Video studio" --template content --logo film
factory workspace update video --logo ./team.png
factory members -w video
factory invite -w video editor@example.com --role editor
factory set-role -w video USER_ID --role viewer
factory remove-member -w video USER_ID
factory revoke -w video INVITATION_ID
```

Append the private invitation token to the server URL as `/#invite=TOKEN`. Never place invitation URLs, passwords or session tokens in tickets, public logs or Git. The [SDK](../sdk/README.md) uses the same session API. The CLI accepts a PNG up to 256 pixels on each side and 96 KiB, or gate, orbit, layers, spark, film or wave.

## Storage and limitations

The private project directory contains a separate auth.sqlite3 database with Argon2id password hashes, digests of random session and invite tokens, accounts and workspace grants. Back it up with the task database and definition. Do not commit the private directory. Sessions expire after seven days and logout revokes the current session. Browser cookies are HttpOnly and SameSite Strict on loopback. Use the editor or CLI to change definitions so membership guards apply. Reusing IDs through manual file edits can reconnect existing tasks and permissions.

The authenticated server enables SQLite write-ahead logging (WAL) for the account database. For a live backup, use SQLite’s backup API. To copy files directly, stop Factory and copy the whole private directory, including any WAL files. A running server may have committed account changes outside the main database file.

The explicit `--local-no-auth` flag is for disposable offline tests. It grants full local access and is refused for a project with an existing owner. Never use this flag to share a server.

## Design references

[n8n project roles](https://docs.n8n.io/user-management/rbac/role-types/) motivated per-workspace permissions. [Sim workspace access](https://docs.sim.ai/platform/permissions) separates editing and administration from sensitive credential access. Factory keeps credentials on the operator host. The initial scope is a self-hosted local instance with password sessions.

### Workspace definition

Open **Settings → Definition** to validate or save the workspace as JSON. The editor stays in Settings after a save. **Copy workspace JSON** copies the current text and **Download full configuration schema** downloads the project schema. If someone saves first, copy your draft and select **Reload definition** to fetch their revision. Editors can use the workspace menu shortcut. Viewers get a read-only copy of their workspace without administrative settings.
