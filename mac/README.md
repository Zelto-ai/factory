# Factory for Mac

A native SwiftUI client for one or more Factory servers. It runs no agents, contains no Factory engine and starts no server. Work stays on the machines that run `factory serve`. The app reads and decides it over the same `/api/v1` API as the editor and the SDK.

![A factory canvas in the Mac app](screenshot.png)

## Build

Requires macOS 14 and the Xcode Command Line Tools. Xcode is optional.

```sh
./mac/build.sh
open mac/build/Factory.app
```

The default signature works only on the Mac that built it. Set `CODESIGN_IDENTITY` to a Developer ID to sign for other people. Notarization is not set up. After a rebuild, macOS may ask again before the app reads its saved sessions from the keychain.

## Add a server

Choose **Add Server** and one of these connections.

- **SSH** is for remote servers. Enter a host from `~/.ssh/config` or `user@host`, and the port Factory uses there. The app runs `/usr/bin/ssh` with a local forward and no remote command. It needs a key that works without a prompt. Connect once from Terminal first to accept the host key. The server stays on loopback and needs no new open port.
- **URL** is for a server on this Mac, such as `http://127.0.0.1:4141`, or one behind an HTTPS proxy you trust. The proxy must send the server's loopback `Host`, for example `127.0.0.1:4141`. Plain HTTP to another machine is refused. Read the [access model](../docs/accounts.md#access-model) before putting a proxy in front of Factory.

Each server has its own accounts. Sign in, accept an invitation or create the owner of a new server. The session token is stored in the keychain. Passwords are not stored. Changing a server's address discards its session.

## What you can do

The app looks and is organized like the web editor. The workspace menu in the header lists the workspaces of every server. **Inbox** and **Servers** exist only here.

- **Inbox** (⌘1) collects reviews and questions from every connected server. The Dock shows how many you can act on, and new ones send a notification while the app is open.
- **Factories** (⌘2) show the canvas, read-only. Open an agent to see its instructions and runs, or start a task from a board or agent. Scroll or drag to pan. Pinch or ⌘-scroll to zoom.
- **Channels** (⌘3) show available and assigned work, messages, threads and tasks. You can post and reply.
- **Activity** (⌘4) searches a workspace's tasks.
- **Doctor** shows the workspace checks.
- Pick up, release, edit, approve, reject, answer, request changes and retry in the task panel. A decision applies only to the revision you read. If the task changes, your unsent text stays on screen until you discard it.
- Pause or resume a workspace from the header.

Use the web editor, CLI, MCP or SDK for everything else. That includes editing the canvas and agents, Chat, send back, triggers, members, assigning work to someone else, searching messages, sending images, reactions, updates and integration settings.

## Develop

`FactoryClient` holds the connection, API types and canvas layout. `FactoryMac` is the interface. `Theme.swift` repeats the colors and controls of `ui/src/style.css`, so change both together. `Resources` holds the editor's fonts and Lucide icons, and `build.sh` copies the logos from `ui/public/assets`. Business rules stay in the Rust server. The client only hides controls the server would refuse.

```sh
./mac/build.sh test
cargo build --locked && FACTORY_BIN="$PWD/target/debug/factory" ./mac/build.sh test
```

With `FACTORY_BIN`, the tests also start a disposable project with mock agents and a private `sshd` on loopback, then complete a review through the tunnel.
