# Edit a canvas from Factory Chat or a client

Try “On Customer support, move Spec writer to (360, 40), add a note above it saying Check priority, and pin a comment asking who should review it.” Check the canvas preview and approve the changes together.

These edits use the same IDs as the [canvas definition](../SPEC.md#canvas-placement). Each operation names one factory in the selected workspace. Existing fields survive unless explicitly changed. Canvas edits do not run agents, create measurements or clear task history.

## Preview and apply

The Support starter accepts the following batch. Coordinates are canvas units measured from the center of each item. A comment with a target uses offsets from that target.

```sh
created=$(date +%s)
edits=$(cat <<JSON
[
  {"op":"move_node","factory":"support","target":"agent:writer","x":360,"y":40},
  {"op":"set_annotation","factory":"support","kind":"note","id":"priority","text":"Check priority","x":360,"y":-200},
  {"op":"add_comment","factory":"support","id":"review","target":"agent:writer","text":"Who should review it?","x":80,"y":-40,"created":$created}
]
JSON
)
factory design -w studio --json "$edits"
```

Inspect the returned preview and copy its revision into the following command.

```sh
factory design -w studio --json "$edits" --revision '<revision>'
```

For MCP, use `factory_design` with `workspace` and `edits`. For HTTP, send those fields and `"action":"design"` to `POST /api/v1/command`. Include the returned `revision` alongside the exact same batch to apply it. If the definition changed, preview again. Use the same creation time for both requests.

The typed SDK takes the same batch. Send the second request only after reviewing the preview.

```ts
const studio = client.workspace("studio")
const draft = await studio.design(edits)
if (!("preview" in draft)) throw Error("Expected a design preview")
console.log(draft.preview)
```

After approval, call `await studio.design(edits, draft.revision)` with the exact preview revision.

## Canvas operations

| Operation | Fields in addition to factory |
| --- | --- |
| `move_node` | `target` such as `agent:writer`, `board:inbox` or `annotation:priority`, plus `x` and `y`. Moving an unplaced workspace board places it on this canvas. |
| `reset_positions` | Arrange visible boards and agents. Keep annotations where they are. |
| `set_annotation` | `id`, `kind` and optional `x`, `y`. Supply `text` for a note or text label, `points` for a pen stroke, or image fields below. Reuse an ID and the same kind to edit. |
| `update_metric` | Widget `id` and just the changed fields from `label`, `metric`, `display`, `target`, `agent`, `operation`, `guidance`. Use `unlink: true` to stop requesting readings. |
| `set_metric_group` | A factory-local `groupId` and complete ordered `widgets` array of metric annotation IDs. Pass at least two IDs to group or an empty array to dissolve the card. |
| `remove_widget` | The annotation `id` of the note, text, pen drawing, image or metric widget to remove. |
| `add_comment` | A new `id`, `text`, `created` in Unix seconds, optional `author`, `target`, `x`, `y`. |
| `reply_comment` | Thread `id`, a new `reply_id`, `text`, `created` and optional `author`. Reopen a resolved thread first. |
| `edit_comment` | Thread `id`, `text` and optional `reply_id`. |
| `move_comment` | Thread `id`, `x`, `y`. Omit `target` to keep the anchor, provide a new one to reattach, or use `detach: true` for absolute coordinates. |
| `resolve_comment` | Thread `id` and `resolved`. Set to false to reopen. |
| `delete_comment` | Thread `id` and optional `reply_id`. Omitting the reply ID removes the thread and all replies. |

## Group readings on one card

Ask Factory Chat “Put Clicks, Pages, Posts and Leads on one card in that order, with Spec writer reporting Pages.” The canvas shows Clicks, Pages and Posts. Choose **+1** to read all four in the right sidebar. Each widget retains its source, reporting agent, display settings and history.

The following batch works with the Support starter. Use `widgetId` to name a new annotation in the same batch. For existing metrics, use their annotation IDs from `layout.annotations`. Each widget belongs to one group at a time.

```json
[
  {"op":"add_metric","factory":"support","id":"pages","label":"Pages","agent":"writer","widgetId":"a"},
  {"op":"add_metric","factory":"support","id":"posts","label":"Posts","widgetId":"b"},
  {"op":"add_metric","factory":"support","id":"leads","label":"Leads","widgetId":"c"},
  {"op":"add_metric","factory":"support","id":"clicks","label":"Clicks","widgetId":"d"},
  {"op":"set_metric_group","factory":"support","groupId":"scorecard","widgets":["d","a","b","c"]}
]
```

Use the same `groupId` to replace the list or reorder its readings. The first widget anchors the card. Moving any member with `move_node` moves the card and preserves its members' relative positions. Switching the first widget swaps the two leaders’ positions so the card stays in place. To put a widget in another card, remove it from its existing group first. To split the whole card into separate widgets, use the following edit.

```json
{"op":"set_metric_group","factory":"support","groupId":"scorecard","widgets":[]}
```

Groups use the optional `groupId` property on metric annotations. IDs use 1–96 lowercase ASCII letters, digits, underscores or hyphens. Annotation order controls reading order. Existing definitions require no migration.

## Examples

To create a metric, use `add_metric`. To change a widget, pass its annotation ID. Two widgets may show the same workspace metric. The goal display requires a positive target. Other displays are counter, kpi and chart.

```json
{"op":"update_metric","factory":"support","id":"metric-drafts","label":"Drafts","display":"goal","target":15,"agent":"writer","operation":"increment","guidance":"Count only new drafts created in this run."}
```

To stop the agent recording this metric, keep the underlying measurements and remove only the link.

```json
{"op":"update_metric","factory":"support","id":"metric-drafts","unlink":true}
```

For a drawing, supply up to 10,000 coordinate pairs. For a note or label, supply up to 2,000 characters.

```json
{"op":"set_annotation","factory":"support","id":"mark","kind":"pen","x":100,"y":15,"points":[[0,0],[10,20],[45,5]]}
```

Factory Chat receives bounded layout metadata including short excerpts from notes and comments. Image bytes stay out of the model context. Chat can copy an existing image by ID, change its alt text or dimensions, move it or remove it. For a new file, upload it in the editor or use the [image CLI](../SPEC.md#canvas-images). Clients can also pass an inline PNG, JPEG or WebP data URL in `src` using the same image limits. Changing only width or height keeps the aspect ratio.

```json
{"op":"set_annotation","factory":"support","kind":"image","id":"copy","copy_from":"logo","width":220,"alt":"Support logo","x":300,"y":-200}
```
