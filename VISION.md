# Zelto Factory

A support message becomes a spec. Someone can edit it, send it back or approve it. An engineering agent then picks up the approved spec from a shared board. A human can trace the result back to the original message. This is the first workflow we want to operate ourselves.

## Who builds a factory?

A person can draw one. A developer can check a definition into Git. A coding agent should be able to turn a description into a working factory, validate it offline, propose a diff and run it with permission. The same definition must survive all three editing paths.

Every capability must be usable by an agent through CLI/MCP, a human through the UI, a developer through a CLI with excellent DX, and a developer or coding agent through the Zelto Factory SDK. A feature is complete when those paths agree on results, errors and permissions.

## Product direction

- Run headlessly on a laptop or a long-lived host. Keep the editor optional.
- Let factories share work through boards. A producer only needs to know the destination board.
- Give people first-class work, including recording a video, editing a draft and requesting changes.
- Let the operator choose a worker, repository and execution environment independently.
- Make behavior inspectable. A user should be able to see the triggering event, input, worker settings, review and resulting tasks, then test a change without external effects.
- Keep secrets out of definitions. A factory should be safe to review before anyone grants it access.

This describes the intended product. The README documents what works in this checkout.
