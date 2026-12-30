# Factory templates

A template is a published copy of one factory inside a workspace. The original canvas remains editable. Each new factory gets its own agents, channels, schedules and task history.

## Create a maintenance factory

1. Select **New factory → Template → Project maintenance**.
2. Enter a name, a repository such as `org/web`, and one or more Sentry projects such as `org/web, org/frontend`. Use the organization and project slugs. Choose a daily time and an IANA time zone. The default is 21:00 in Montevideo.
3. Choose a connected T3 environment, project and model, or configure the workers later. Read the proposed instructions, channels and schedule under **Preview changes**. Select **Create factory**.
4. Check that the selected T3 worker has the intended repository and Sentry access. Enable the agents and their schedules when ready. Existing connections and authorization rules apply.

The first maintenance factory in the workspace is the source for future updates. Its local project settings stay separate. Creating a new factory leaves existing deployments and queues alone.

The dependency agent routes actionable findings to the review channel. The Sentry detector sends an issue to the work queue with a first line such as `SENTRY WEB-12 12345` and a description below. Factory creates a matching card in **Channels → Available** and a job for the repair agent in the same transaction. The default workflow has one repair agent per factory. SQLite allows one running job per agent. Leave the review card open while the agent works.

A repair checks the Sentry identity and production behavior. When code changes are needed, the agent prepares a fix and verification. An open pull request alone leaves the card and thread open. After confirming resolution with Sentry, the worker ends its report with the exact line `SENTRY_RESUELTO WEB-12 12345`. Factory trusts the worker's verification. It matches both identifiers, the original handoff and the workspace, completes the review card and requests T3 Settle. A blocked job keeps its card. Further scans skip duplicates while the card remains open. A reopened issue can be submitted after closure. No external cleanup timer is needed for these new factories.

## Publish a custom template

Open the source canvas and choose **Save as template**. Give the snapshot a unique ID and a name, preview it, then save. Select the saved name when creating another factory. A channel used by two factories is copied into an independent channel for the new instance.

Copies start disabled. Signed triggers, connections, permissions, comments, credentials and runtime history stay out of the template. Review free text, images and notes for project-specific content before saving. Use these placeholders for values that vary. Factory expands them once when creating a copy.

| Placeholder | Example value |
| --- | --- |
| `{{factory}}` | West |
| `{{repository}}` | org/west |
| `{{sentry}}` | org/web, org/api |
| `{{board:specs}}` | west-specs |

The worker still receives `{{input}}` at execution. Linked metric references use the copied widget IDs. Leave the daily time and zone blank to keep custom schedules. Supplying a time converts all copied schedules to that daily time.

Edit the original canvas, then choose **Update template** on that canvas. Review the affected factories and publish. The last published snapshot is the baseline. Agent names, instructions, wiring, routing, automatic settlement and schedule fields propagate where the local value still matches the baseline. Project bindings, credentials, permissions, activation, channel review gates and local overrides stay local. New workers and schedules start disabled. Existing resources are retained when removed from the source. Renaming an ID creates a new resource. A conflicting ID or stale revision rejects the batch.

## Automation

Factory Chat understands requests such as “Save Customer support as a template called Triage and create West from Triage.” Review the proposed workspace before applying.

The CLI, HTTP API, MCP and SDK use the same design edits. For example, preview a copy using the CLI.

```sh
edits='[{"op":"save_factory_template","factory":"support","id":"triage","name":"Triage"},{"op":"create_from_template","template":"triage","id":"west","name":"West"}]'
factory design -w studio "$edits" --json
factory design -w studio "$edits" --revision REVISION --json
```

Replace `REVISION` with the returned value after review. To publish from the source use `{"op":"update_factory_template","template":"triage"}`. Use `factory_state` or the state API to inspect the workspace templates and bindings.

```ts
import type { DesignEdit } from "@zelto/factory"

const edits: DesignEdit[] = [{
  op: "create_from_template", template: "maintenance",
  id: "web", name: "Web", repository: "org/web", sentry: "org/web,org/api",
  time: "21:00", timezone: "America/Montevideo"
}]
const preview = await workspace.design(edits)
if ("preview" in preview) {
  // Review preview.preview and preview.changes before applying.
  await workspace.design(edits, preview.revision)
}
```

For a connected target supply `environment` and `project` IDs together with `model` encoded as a JSON string containing the provider and model IDs. Use the workspace T3 catalog. Pass the same edits to MCP `factory_design` or HTTP `POST /api/v1/command` with `{"action":"design","workspace":"studio","edits":[...]}`. Repeat with `revision` to apply. Read-only and schedule-only MCP scopes retain their existing restrictions.
