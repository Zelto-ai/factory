# Pin a comment to a canvas

Use a pin for feedback on a particular factory layout. A pin travels with the factory definition, so anyone with access to that definition or its Git history can read the text and author label. Keep private data out of both. Resolving a pin preserves its history on the canvas. Comments never enqueue work, change a review decision or trigger an agent.

## Command line

These examples use the support template. A free pin uses canvas coordinates. A pin with a target uses offsets from the node's origin and follows the node when it moves.

```sh
factory -w studio comment add support "Who checks this handoff?" --id handoff --target board:specs --x 32 --y -12 --author Sam
factory -w studio comment add support "Leave room for a new board" --x 720 --y 180
factory -w studio comment reply support handoff "I can check it." --reply-id check --author Alex
factory -w studio comment edit support handoff "Who checks this before release?"
factory -w studio comment edit support handoff "I will check it today." --reply-id check
factory -w studio comment move support handoff --x 10 --y 8
factory -w studio comment move support handoff --target agent:writer --x -16 --y 12
factory -w studio comment move support handoff --detach --x 480 --y 210
factory -w studio comment list support --json
factory -w studio comment resolve support handoff
factory -w studio comment reopen support handoff
factory -w studio comment delete support handoff
```

Omit `--id` for a generated ID. Both coordinates default to zero. The default author label is `Local operator`. Use `--json` to get an array for list or a single comment for a change. Replies, edits and moves return the whole updated thread. Delete removes the whole thread and returns it. List includes resolved pins.

Replies are attached to the opening comment. Reopen a resolved thread before posting or editing a reply. Omit `--reply-id` on a reply to generate its ID. On an edit, omit `--reply-id` to change the opening text. Editing preserves the original author label and timestamp. Moving keeps the current anchor unless you choose another with `--target` or detach with `--detach`. Supply both coordinates in the new coordinate system.

## SDK

Use a signed-in client with permission to edit the definition. Each write uses the current configuration as its base and fails on concurrent edits. Reload and reconcile before trying again.

```ts
const studio = client.workspace("studio");
const pin = await studio.addComment("support", {
  text: "Mention the browser in the reproduction steps.",
  target: "agent:writer", x: -24, y: 18, author: "Sam",
});
const thread = await studio.replyComment("support", pin.id, {
  text: "Safari is affected.", id: "browser", author: "Alex",
});
await studio.editComment("support", pin.id, "Include the browser and version.");
await studio.editComment("support", pin.id, "Safari 18 is affected.", "browser");
await studio.moveComment("support", pin.id, { x: -8, y: 12 });
await studio.moveComment("support", pin.id, { target: "board:specs", x: 20, y: 14 });
await studio.moveComment("support", pin.id, { target: null, x: 480, y: 210 });
const open = (await studio.comments("support")).filter(c => !c.resolved);
await studio.resolveComment("support", pin.id);
await studio.reopenComment("support", pin.id);
await studio.deleteComment("support", pin.id);
```

The SDK generates an ID if omitted and uses `SDK` as the default display label.

## Portable layout and MCP

Each factory can have a `layout.comments` array. Existing definitions need no migration. The following example attaches a pin to the starter note.

```yaml
layout:
  comments:
    - id: intro
      text: "Keep this explanation up to date."
      x: 12
      y: -8
      target: annotation:start
      author: Sam
      created: 1797206400
      resolved: false
      replies:
        - id: update
          text: "Added the latest example."
          author: Alex
          created: 1797206460
```

- Choose a stable ID unique within that factory, using 1–96 lowercase ASCII letters, digits, underscores or hyphens.
- Supply 1–4000 characters of nonblank text, a display label of up to 128 characters, finite coordinates and a creation time in Unix seconds. The label is editable metadata and conveys no permissions.
- Omit `target` for a free pin. To anchor a new pin, use `board:<id>`, `agent:<id>` or `annotation:<id>` for an existing node in this factory. A board must be connected here or have a saved position. You can still resolve, reopen or delete a comment after the target disappears.

### Edit a thread through MCP

Call `factory_state` and retain its full `config` as the unchanged base. Locate the workspace and factory by ID. List by reading the comments array. For a write, make a separate copy, create missing layout and comments containers when needed, then append one comment, change its `resolved` flag or remove the entry by ID. Preserve all other fields and entries. Never replace an incompatible container or guess between duplicate IDs.

For a reply, check that the thread is open and append to the optional `replies` array, creating it if absent. Each reply has an ID unique within this thread. Reply IDs, text, author labels and timestamps follow the same rules as the opening comment. Treat author labels as unverified display text. For a text edit, replace only `text` on the selected root or reply. To move the entire thread, change the root's `x` and `y`. Keep the original target to move relative to it, set an existing node key to change anchors, or remove `target` entirely for an absolute position.

Call `factory_validate` with the proposed `config`, then `factory_save` with both the original `base` and the proposed `config`. Generic validation accepts extensible layout data, so check the comment fields and target before saving. A read-only MCP connection can inspect and validate changes. Saving requires a write-enabled connection.

## In the editor

Press **C** or select the comment tool and click a node or empty space. Use **@** to pick a component by name or ID. Enter posts, Shift+Enter adds a line, and Escape cancels. Drag a pin to reposition it. Drop it on a node to attach it, or on empty space to detach it. Click a pin for replies and resolution, or open **Comments** in the toolbar to review all pins, including resolved threads.

The installation owner can select one or more open threads and press **Ask agent**. Review the attached comments in the bottom composer before sending. The message includes the current factory ID, the selected feedback and replies, their targets and coordinates, plus the usual workspace summary. Author labels and image bytes are excluded. The selected text becomes part of private chat history and is shared with the selected model. Resolve the pin yourself after checking the result. A mention identifies a diagram component and does not notify a teammate.

The canvas composer uses the same [edit permissions as Chat](chat-providers.md#work-with-a-proposal). **Ask first** is the default. Choose **Plan only** for advice, **Auto-accept edits** to save renames only, or **Auto-apply** to save eligible validated changes. The factory ID guides the model, while the workspace remains the boundary for edits. Use Ask first when a proposal could affect a shared board or when reviewing someone else's feedback.
