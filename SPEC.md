# Factory definition v1

See [factory.yaml](factory.yaml) for a complete sample. Run `factory schema` to generate JSON Schema from the Rust types. Run `factory validate` as well to check references, cron expressions and cycles.

A definition contains `version: 1` and a nonempty list of `workspaces`. Each workspace contains an ID, a display name, boards and factories. Each board has an ID, name and optional triggers. A board trigger places an unassigned task on the shared queue. An agent trigger assigns the task directly. Both use the same trigger schema and ID namespace. Each factory has an ID, name, agents and optional JSON-compatible layout. Positions and annotations never control execution.

Use 1–96 lowercase ASCII letters, digits, underscores or hyphens per ID. Workspace IDs are unique across the document. Within a workspace each resource kind has its own ID namespace. Agent and trigger IDs must be unique even across factories. Keep IDs stable across edits. Rename the display name to change what users see.

| Agent field | Meaning |
| --- | --- |
| id, name | Required identity and display name |
| provider | Defaults to mock. The manual provider delegates to a person. Other names select trusted session commands. |
| instructions | Up to 64 KiB. Mock mode replaces every `{{input}}` or appends the input. |
| model, repo, environment | Optional execution metadata for the selected provider |
| watches, outputs | Lists of workspace board IDs. An empty watch list allows direct starts only. |
| approval | When true, hold the result for review before delivering any outputs. Defaults to false. |
| enabled | Defaults to true. |
| triggers | Optional list of scheduled or signed event sources |

A schedule has an ID, `kind: schedule`, a five-field `cron`, IANA `timezone` (UTC by default) and optional `task`. A `webhook` or `slack` trigger references a secret by environment variable name beginning with `FACTORY_HOOK_`. Slack also requires a channel ID. Each trigger can be disabled independently with `enabled: false`.

Automatic cycles, duplicate wires, missing boards and unknown fields are errors. A reviewer can request another revision without adding a cycle. Multiple output boards create independent tasks. A board without a watcher holds work until a consumer is available.

## Workspace identity

An optional `logo` is a preset name (gate, orbit, layers, spark, film or wave) or a base64 PNG data URL up to 96 KiB decoded and 256 × 256 pixels. Omit it for initials. Existing files need no migration. Membership and credentials stay in the private instance database. Copying a workspace to another instance never copies access grants.
