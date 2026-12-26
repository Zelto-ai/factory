# Factory for Mac

Factory runs on macOS 14 or later. Unzip the Mac download, move **Factory.app** to Applications and open it. You don't need Terminal, a separate server, Node.js, npm, Rust or a source checkout.

## Start on this Mac

1. Create your local account with your name, email and a password of 12 to 128 characters. The account belongs to this project. If you already use remote servers, choose **Servers → Use this Mac**.
2. In **Customer support**, add a task to **Support inbox**. Pick up the draft in **Channels**, edit it and approve it. **Engineering** sends the simulated result to **Resolved**. The sample runs offline with templates.
3. Choose **Open editor** to edit the canvas, create a workspace, configure integrations or use Factory Chat. The editor opens inside the app with your current session. Real AI responses require a [configured provider](../docs/chat-providers.md). External services such as T3 Code and Vercel Board still require their own accounts and access.

### Create a Pi agent

Choose **Open editor → Settings → Pi**. Enter an OpenRouter key to use hosted models, or choose **Ollama · Local** if you have Ollama and a model on this Mac. Choose **Connect Pi**. Factory includes the Pi runtime. You supply model access.

In **Factories → Customer support**, choose **New agent**. Give it a name, choose **Pi**, pick a model and select **Approved specs** as the review channel. Choose **Create agent**, write instructions, turn on **Agent enabled** and save. Choose **Authorize Pi for new tasks**, then **Run once**. Open **Approved specs** to review the draft. For details see [Pi setup](../docs/local-agents.md#run-pi-inside-factory).

Keep Factory open for local workers and schedules. Quitting stops the local server after running work finishes. Remote servers continue independently. If you have other servers, **Servers → Stop** lets you switch back to remote-only use. **Use this Mac** reopens the project.

**Servers → Show in Finder** opens `~/Library/Application Support/Factory/Local/`. Quit Factory and back up this entire folder, including the hidden `.factory` directory, to preserve the definition, accounts and history. Replacing the app leaves them in place. If the definition is damaged or missing alongside existing history, restore it from your backup and choose **Try again**.

![A factory canvas in the Mac app](screenshot.png)

## Add a server

Choose **Add Server** and one of these connections.

- **SSH** is for remote servers. Enter a host from `~/.ssh/config` or `user@host`, and the port Factory uses there. The app runs `/usr/bin/ssh` with a local forward and no remote command. It needs a key that works without a prompt. Connect once from Terminal first to accept the host key. The server stays on loopback and needs no new open port.
- **URL** is for a server on this Mac, such as `http://127.0.0.1:4141`, or one behind an HTTPS proxy you trust. The proxy must send the server's loopback `Host`, for example `127.0.0.1:4141`. Plain HTTP to another machine is refused. Read the [access model](../docs/accounts.md#access-model) before putting a proxy in front of Factory.

Each server has its own accounts. Sign in, accept an invitation or create the owner of a new server. The session token is stored in the keychain. Passwords are not stored. If your account uses an [authenticator app](../docs/accounts.md#passkeys-and-authenticator-apps), the app asks for the code after your password. Passkeys work in your browser, not in the app. Changing a server's address discards its session.

## What you can do

The app looks and is organized like the web editor. The workspace menu in the header lists the workspaces of every server. **Inbox** and **Servers** exist only here.

- **Inbox** (⌘1) collects reviews and questions from every connected server. The Dock shows how many you can act on, and new ones send a notification while the app is open.
- **Factories** (⌘2) show the canvas, read-only. Open an agent to see its instructions and runs, or start a task from a board or agent. Scroll or drag to pan. Pinch or ⌘-scroll to zoom.
- **Channels** (⌘3) show available and assigned work, messages, threads and tasks. You can post and reply.
- **Activity** (⌘4) searches a workspace's tasks.
- **Doctor** shows the workspace checks.
- Pick up, release, edit, approve, reject, answer, request changes and retry in the task panel. A decision applies only to the revision you read. If the task changes, your unsent text stays on screen until you discard it.
- Pause or resume a workspace from the header.

For more actions, choose **Open editor** on a local workspace or use the remote server's web editor. The CLI, MCP and SDK use the same engine. The address in **Servers → This Mac** changes on each launch.

## Build and distribute

Building from source requires Swift 5.10 or newer, the Xcode Command Line Tools, stable Rust, Node.js 24 with npm, Python 3 and network access. Run from the repository root.

```sh
./mac/build.sh
open mac/build/Factory.app
```

The build produces `mac/build/Factory-<architecture>.zip` for the build Mac’s architecture. It embeds the editor and Pi agent runtime, signs the Rust helper and a checksum-pinned Node runtime, includes the locked Board adapter and signs the app. Update the entire bundle together. The bundled engine has no CLI update key.

Local and Mac CI test builds use ad hoc signatures. macOS can block these downloads. For public distribution, configure a Developer ID Application certificate and a notarytool keychain profile on the build Mac. With Xcode installed, run the following with your own identity and profile.

```sh
CODESIGN_IDENTITY="Developer ID Application: Your Company (TEAMID)" \
  NOTARY_PROFILE="factory-notary" ./mac/build.sh
```

The script submits the archive for notarization, staples the ticket, checks Gatekeeper and rebuilds the ZIP. Distribute that final ZIP only after the command succeeds.

## Develop

`FactoryClient` holds the connection, API types and canvas layout. `FactoryMac` is the interface. `Theme.swift` repeats the colors and controls of `ui/src/style.css`, so change both together. `Resources` holds the editor's fonts and Lucide icons, and `build.sh` copies the logos from `ui/public/assets`. Business rules stay in the Rust server. The client only hides controls the server would refuse.

```sh
./mac/build.sh test
export FACTORY_APP="$PWD/mac/build/Factory.app"
FACTORY_BIN="$FACTORY_APP/Contents/Helpers/factory" ./mac/build.sh test
```

With `FACTORY_APP`, the tests start the bundled engine with a minimal PATH and a private project, check the editor and Board adapter, resume a review after restarting and protect damaged projects. With `FACTORY_BIN`, the tests also start a disposable project with mock agents and a private `sshd` on loopback, then complete a review through the tunnel.
