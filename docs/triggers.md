# Start work on a timer or incoming event

Open **Triggers** on either a board or an agent. Add a schedule or webhook, configure it, then enable it. Add Slack sources on boards. New canvas triggers start paused. Each ID must be unique across boards and agents in the workspace.

- **Board** creates an unassigned task, even when the queue has no available worker. The first eligible agent claims it. A shared board has one set of triggers across every factory where it appears.
- **Agent** starts a task assigned to that agent even without an incoming board. Its output channels still apply their review rules.

For example, to put Slack messages on the Support inbox, edit the existing inbox entry under `workspaces[].boards`. Replace the example channel ID and follow the Slack setup below.

```yaml
- id: inbox
  name: Support inbox
  triggers:
    - id: inbox-slack
      kind: slack
      channel: C01234567
      secret_env: FACTORY_HOOK_INBOX_SLACK
      enabled: false
```

Set the example endpoint to `/hooks/studio/inbox-slack`. Configure a source only once for a given route. Two different trigger IDs represent two independent deliveries. A paused workspace still accepts signed events, but new claims and schedules wait for resume.

The [starter](../factory.yaml) gives the `writer` agent in `studio` two disabled triggers. Start by validating and inspecting the definition.

```sh
factory validate
factory plan -w studio
factory preview '0 9 * * 1-5' --timezone America/Los_Angeles
```

## Schedule

Set `enabled: true` on the starter's `morning` entry to create a task at 9 AM Pacific on weekdays. Keep the cron expression quoted in YAML.

```yaml
triggers:
  - id: morning
    kind: schedule
    enabled: true
    cron: '0 9 * * 1-5'
    timezone: America/Los_Angeles
    task: Review overnight support requests
```

Use five fields in order of minute, hour, day of month, month and weekday. `*/15 * * * *` runs every 15 minutes. The timezone defaults to UTC and accepts IANA names. The optional task brief supplies the agent's input. If you omit it, the input is `Scheduled run`.

Leave `factory serve` running. Each UTC minute is a distinct slot for deduplication. Missed minutes during downtime are skipped. A fixed daily time in a spring-forward gap runs at the first valid instant after the gap. During fall-back, a fixed daily time runs on its first occurrence. Intervals such as every 15 minutes run across both occurrences of the repeated hour. Preview uses the same rules.

## Signed webhook

Set `enabled: true` on `ticket` in the starter. Store only the environment variable **name** in Git. Use `FACTORY_HOOK_` followed by uppercase letters, digits or underscores.

```yaml
triggers:
  - id: ticket
    kind: webhook
    enabled: true
    secret_env: FACTORY_HOOK_TICKET
```

For a local test, start the server with an ephemeral secret. Run the commands below in the same shell.

```sh
export FACTORY_HOOK_TICKET="$(openssl rand -hex 32)"
factory serve --port 4141 &
server_pid=$!
```

After the server starts, send a sample ticket. The sender signs the **exact bytes** it sends, including any whitespace. The example uses Python 3's standard library to keep the key out of command arguments.

```sh
export timestamp="$(date +%s)"
export body='{"id":"ticket-742","text":"CSV exports lose the last row"}'
signature="$(python3 - <<'PY'
import hashlib, hmac, os
env = os.environ
message = f"{env['timestamp']}.studio.ticket.{env['body']}".encode()
print(hmac.new(env["FACTORY_HOOK_TICKET"].encode(), message, hashlib.sha256).hexdigest())
PY
)"
curl -fsS http://127.0.0.1:4141/hooks/studio/ticket \
  -H 'Content-Type: application/json' \
  -H "X-Factory-Timestamp: $timestamp" \
  -H "X-Factory-Signature: sha256=$signature" \
  --data-binary "$body"
```

The request targets `POST /hooks/{workspace}/{trigger}`. The signature covers `{unix_seconds}.{workspace}.{trigger}.{raw_body}`. A timestamp more than five minutes away from server time fails verification. Use a fresh signature and the same event ID when retrying the same delivery. Changing the text under an existing ID does not create another task. Use distinct IDs for distinct events. Supply a nonempty ID up to 256 bytes without control characters and nonempty text up to 64 KiB, within the 256 KiB HTTP body limit.

A successful response returns the Factory task ID. An unknown or disabled endpoint returns 404, invalid signatures return 401 and an unavailable secret returns 503.

Stop the local example with `kill "$server_pid"`. Unset the temporary credentials with `unset FACTORY_HOOK_TICKET timestamp body signature`.

## Slack Events API

Add a trigger under the intended board. Use the actual Slack channel ID instead of its display name.

```yaml
triggers:
  - id: slack-support
    kind: slack
    enabled: true
    channel: C01234567
    secret_env: FACTORY_HOOK_SLACK
```

1. Set `FACTORY_HOOK_SLACK` to your Slack app's signing secret in the server environment. Use a separate app and secret for each independent trust boundary. Slack signatures cover the timestamp and body and do not bind a destination URL.
2. Publish only the intended hook path through an HTTPS proxy. Keep the editor and control API private. Preserve the raw request bytes and signature headers.
3. Set the app's [Events API](https://docs.slack.dev/apis/events-api/) request URL to `https://your-host.example/hooks/studio/slack-support`. Factory verifies [Slack's signature](https://docs.slack.dev/authentication/verifying-requests-from-slack/) before answering the [URL challenge](https://docs.slack.dev/reference/events/url_verification/).
4. Subscribe to the appropriate message event for the channel, give the app access to that channel and send a text message.

Ordinary messages and thread replies from that channel use Slack's `event_id` for deduplication and `event.text` for the task. Bot output, message subtypes including edits, empty text and unrelated channels are ignored. This trigger receives events only. It never posts a response to Slack.

Treat incoming task text as untrusted. Review agent permissions and channel gates before enabling a real command provider.
