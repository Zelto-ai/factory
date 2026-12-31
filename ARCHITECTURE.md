# Architecture decisions

## One engine, six ways to use it

Keep validation, lifecycle rules and routing in Rust. Axum serves the local API. The visual surface is a Vite + React Flow application. The UI, CLI, MCP tools, HTTP API, typed SDK and Factory Chat must expose the same actions with the same preconditions. Chat needs context, supported operations, preview and apply for edits. Avoid privileged paths through any client.

The [Mac app](mac/README.md) uses the same API for its bundled Rust engine and independent remote servers. The engine initializes the Support starter once in the user's Application Support directory. It binds a free loopback port and reports it over a private pipe after locking the project. Closing the parent pipe stops the server and drains active work. The native client uses the normal account and keychain sessions. The local editor opens in a nonpersistent WebKit window with the same authenticated session. The app updates as a unit. Remote connections retain URL and SSH support.

## Workspace boundaries

A workspace owns boards, factories, connections and worker resources. IDs resolve inside that workspace. Two workspaces may both have an inbox. Reading Studio's inbox must never claim a task in Sandbox. A local user with access to the whole configuration is the operator of every workspace in that file. Use separate processes, OS permissions and storage for mutually untrusted operators.

A board is a queue. Several eligible agents may watch it, but only one wins a task. To create independent downstream work, send to several boards. An explicit broadcast subscription with independent acknowledgments remains a separate extension. Do not introduce hidden calls between factories.

## Execution and persistence

- Treat a trigger as a producer. Scheduled runs target one agent even when it has no input wire. Webhook events must be verified, scoped and deduplicated before they start work.
- Distinguish inbound requests from outbound worker notifications. The latter wake a worker that still has to claim its task.
- Pin the agent definition at submission for direct runs and at first claim for board tasks. Persist state transitions and check the expected revision before releasing new work. Keep human decisions durable without holding a worker open.
- Put board operations behind an interface. Vercel Board is the target integration. Keep provider-specific IDs, leases and transport details outside the portable definition.
- Store definitions and visual metadata in Git, runtime history locally in SQLite and credentials outside the repository. Treat artifacts as references when they exceed the text contract.
- Treat session commands as trusted operator configuration. Selecting a repository or environment is distinct from provisioning and isolating it.

## Updates

A release build replaces its own executable and restarts with exec, so it needs no service manager. Trust comes from a public key compiled into the build. Finish running work first and never interrupt it. Workers hold a shared gate while they claim and run a task. An update takes that gate exclusively. Migrations must leave data readable by the previous release, because a rollback and older CLI or MCP processes use the same files. [Updates](docs/updates.md) lists the contracts between versions.

## Durability

Every connection that writes to the task database reads the project's storage mode first, because SQLite keeps this setting per connection. In the default mode each commit waits for the disk. The Raspberry mode lets ordinary commits return early, and the server confirms them about once a minute with a passive checkpoint that does not block writers. Claims, pauses and mode changes wait for the disk in both modes. A claim must reach the disk before its work starts, or a power cut could run the task twice. Workers repeat a renewal or a finished result while the store is busy. [Storage modes](docs/storage.md) describes what a power cut can lose.

## Validation path

Use the sample support and engineering factories to test handoffs. Repeat delivery, restart during review, request changes, approve an edited spec and confirm the destination receives the approved text exactly once. Test the same board names in different workspaces. Use a disposable local provider before connecting external services.
