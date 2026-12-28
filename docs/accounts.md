# Accounts and workspace access

Start `factory serve` in a project and open the printed loopback URL. The first person to complete setup becomes the instance owner. Complete that step on a trusted machine before granting anyone else access. Use a unique password of 12–128 characters. Later visitors must sign in or present an invitation. You can then add [passkeys or an authenticator app](#passkeys-and-authenticator-apps). No public registration, email delivery, password reset or single sign-on is included.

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

## Passkeys and authenticator apps

Open **Account menu → Sign-in and security**. Both options are personal and optional. Every signed-in member can use them, including viewers.

**Passkeys** sign you in with a fingerprint, face or device PIN instead of a password and code. Choose **Add a passkey**, enter your password and follow the browser prompt. Next time, choose **Sign in with a passkey**. Add up to 20, name each one and remove those you no longer use.

**An authenticator app** adds a 6-digit code after your password. Choose **Set up authenticator app**, enter your password, scan the QR code with Google Authenticator, 1Password, Authy or a similar app, then enter its current code. Factory shows 10 recovery codes once. Store them away from your phone. Each one works once in place of an app code. Creating new ones cancels the old set.

Adding or removing a way to sign in asks for your current password. Renaming a passkey does not. Sessions that are already open stay signed in after any of these changes.

### Use localhost or your public address

Browsers do not allow passkeys on an IP address. Without further setup they work only at `http://localhost:PORT`, on the port Factory uses. From `127.0.0.1` the interface links to the same page on localhost, where you sign in again because the session cookie is separate. A port forward works if the local port matches the server's port. The Mac app opens your browser instead. Passwords and authenticator codes work at every address.

If people reach Factory at a domain through an HTTPS proxy, name that address on the Factory host. Passkeys then work there too, without a restart.

```sh
factory passkey-address https://factory.example.com
factory passkey-address                   # show the current address
factory passkey-address --remove          # accept passkeys only on localhost again
```

A passkey belongs to the address where you created it. One made on localhost does not work on the domain, so sign in there with your password once and add another. Changing the address stops passkeys made for the old one until you change it back. Use only the standard HTTPS port.

Only the host CLI can set the address, because it decides which site may ask for passkeys. HTTP and SDK clients can read it as `passkeyOrigin` in the session.

### If you lose your phone

Sign in with a recovery code or a passkey, then remove the authenticator in **Sign-in and security**. Without either, use the CLI on the Factory host with that account's email and password. It does not ask for a code, because a person with that access can already edit the account database.

```sh
factory security                          # list passkeys and authenticator status
factory security add-passkey              # print the page where the browser creates one
factory security rename-passkey ID "Work laptop"
factory security remove-passkey ID
factory security start-authenticator      # QR code and key
factory security confirm-authenticator 123456
factory security recovery-codes           # replace all recovery codes
factory security remove-authenticator
```

As with profile commands, inject `FACTORY_EMAIL` and `FACTORY_PASSWORD` from private storage. There is still no reset for a forgotten password. A passkey can sign you in without it, but cannot change your sign-in methods.

### Clients and agents

| Interface | What it can do |
| --- | --- |
| CLI and local stdio MCP | All management operations. Use `factory security` or `factory_security`. The browser creates the passkey itself. |
| HTTP and SDK | All management operations, plus sign-in with a code or a passkey. See the [SDK](../sdk/README.md#passkeys-and-authenticator-codes). |
| Factory Chat | Reads the owner's sign-in methods, renames a passkey after review and opens **Sign-in and security** for anything that involves a password, key or code. The model never receives those. |
| Remote MCP | None. No key, including Full control, can read or change how you sign in. Read-only MCP also excludes it. |

Over HTTP, send management requests to `/api/v1/command`. The operations are `status`, `passkey_options`, `add_passkey`, `rename_passkey`, `remove_passkey`, `start_authenticator`, `confirm_authenticator`, `recovery_codes` and `remove_authenticator`. Include `password` for the ones that ask for it.

```json
{"action":"security","request":{"operation":"start_authenticator"},"password":"…"}
```

To sign in, `POST /api/v1/session` accepts `code` with the `login` and `accept` actions. When a code is missing or wrong, the error includes `"code_required": true`. `GET /api/v1/session` returns `passkeyOrigin`, the public address for passkeys or null. For a passkey, send `{"action":"passkey_options"}`, with `"origin":"https://factory.example.com"` when signing in at that address, pass the result to the browser, then send its response with `{"action":"passkey","credential":{…}}`.

Unattended clients cannot answer a code prompt. Give a bridge or script its own account without an authenticator.

### How it is protected

- Passkeys require user verification. Each sign-in or registration challenge works once and expires after five minutes. Factory stores only public keys and does not request device attestation.
- Authenticator codes last 30 seconds, with one step of clock tolerance in each direction, and work once. Keep the host clock accurate. Five wrong codes in a row pause app codes for that account for 15 minutes. Recovery codes and passkeys still work.
- Recovery codes are stored as digests. The authenticator secret has to be readable to check codes, so it is stored unencrypted in `auth.sqlite3`, which only the user running Factory can open. Protect backups of that file.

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

The private project directory contains a separate auth.sqlite3 database with Argon2id password hashes, digests of random session and invite tokens, accounts, workspace grants, passkey public keys, authenticator secrets and recovery code digests. Back it up with the task database and definition. Do not commit the private directory. Sessions expire after seven days and logout revokes the current session. Browser cookies are HttpOnly and SameSite Strict on loopback. Use the editor or CLI to change definitions so membership guards apply. Reusing IDs through manual file edits can reconnect existing tasks and permissions.

Opening the account database adds the passkey, public passkey address and authenticator tables automatically. Existing accounts keep signing in with their password, and no YAML migration is needed. A release from before this feature can still open the database but ignores those tables. **After a downgrade, accounts with an authenticator sign in with only a password.** Their setup returns when you upgrade again.

The authenticated server enables SQLite write-ahead logging (WAL) for the account database. For a live backup, use SQLite’s backup API. To copy files directly, stop Factory and copy the whole private directory, including any WAL files. A running server may have committed account changes outside the main database file.

The explicit `--local-no-auth` flag is for disposable offline tests. It grants full local access and is refused for a project with an existing owner. Never use this flag to share a server.

## Design references

[n8n project roles](https://docs.n8n.io/user-management/rbac/role-types/) motivated per-workspace permissions. [Sim workspace access](https://docs.sim.ai/platform/permissions) separates editing and administration from sensitive credential access. Factory keeps credentials on the operator host. The scope is a self-hosted local instance with its own accounts.

### Workspace definition

Open **Settings → Definition** to validate or save the workspace as JSON. The editor stays in Settings after a save. **Copy workspace JSON** copies the current text and **Download full configuration schema** downloads the project schema. If someone saves first, copy your draft and select **Reload definition** to fetch their revision. Editors can use the workspace menu shortcut. Viewers get a read-only copy of their workspace without administrative settings.
