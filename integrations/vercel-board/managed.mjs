// A narrow adapter for syncs hosted by Vercel. Offline plans don't even load
// the SDK. In particular, a preview never looks up the current login or team.
import { parseArgs } from "node:util";

const usage = `Usage: node managed.mjs <operation> --scope TEAM --remote BOARD
  inspect [--channel PATH]
  create --channel PATH --provider linear|github|jira|raw --connector SERVICE/NAME [--apply]
  create --channel PATH --provider slack --slack-channel '#NAME' [--slack-workspace DOMAIN_OR_ID] [--apply]
  remove --channel PATH --id SYNC_ID [--apply]
Create and remove are offline previews without --apply. Inspect reads Vercel.`;

class SetupError extends Error {}
function requireValue(ok, message) {
  if (!ok) throw new SetupError(message);
}

function options(args) {
  const flags = [
    "scope",
    "remote",
    "channel",
    "provider",
    "connector",
    "slack-channel",
    "slack-workspace",
    "id",
  ];
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        ...Object.fromEntries(flags.map((name) => [name, { type: "string" }])),
        apply: { type: "boolean" },
      },
      tokens: true,
    });
  } catch {
    throw new SetupError(usage);
  }
  const names = parsed.tokens.map((t) => t.name);
  requireValue(
    new Set(names).size === names.length,
    "Supply each flag only once.",
  );
  return parsed.values;
}

const syncId = /^syn_[A-Za-z0-9_-]{1,128}$/;
const boardChannel = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/;

function planFor(operation, opts) {
  const {
    scope,
    remote: board,
    channel,
    provider,
    connector,
    id,
    apply,
  } = opts;
  requireValue(["inspect", "create", "remove"].includes(operation), usage);
  requireValue(
    scope && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(scope),
    "Pass --scope with a Vercel team slug or ID.",
  );
  requireValue(
    board &&
      board === board.trim() &&
      board.length <= 64 &&
      !/[\/\p{C}]/u.test(board),
    "Pass --remote with an existing board name of up to 64 characters.",
  );
  if (operation !== "inspect" || channel !== undefined)
    requireValue(
      channel && channel.length <= 2048 && boardChannel.test(channel),
      "Pass --channel with an exact lowercase Board channel path.",
    );
  const output = { scope, board, operation, ...(channel ? { channel } : {}) };
  const slack = opts["slack-channel"],
    workspace = opts["slack-workspace"];
  if (operation !== "create") {
    requireValue(
      [slack, workspace, provider, connector].every((v) => v === undefined),
      usage,
    );
    if (operation === "inspect") {
      requireValue(!apply && id === undefined, usage);
      return output;
    }
    requireValue(
      id && syncId.test(id),
      "Pass --id with the exact syn_ ID from inspect.",
    );
    return {
      ...output,
      plan: { channel, id },
      warning: "Stops future sync. Existing messages remain on Board.",
    };
  }
  requireValue(id === undefined, usage);
  if (provider === "slack") {
    requireValue(
      connector === undefined,
      "Slack uses the Vercel app. Omit --connector.",
    );
    requireValue(
      slack && /^(?:#[a-z0-9_-]{1,80}|[CG][A-Z0-9]{2,99})$/.test(slack),
      "Pass --slack-channel with a quoted '#channel-name' or Slack channel ID.",
    );
    requireValue(
      workspace === undefined ||
        /^[a-zA-Z0-9][a-zA-Z0-9-]{0,99}$/.test(workspace),
      "Use the Slack workspace ID or domain without .slack.com.",
    );
    return {
      ...output,
      plan: {
        channel,
        source: "slack",
        slack: {
          app: "slack/vercel",
          channel: slack,
          ...(workspace ? { workspace } : {}),
        },
      },
      warning:
        "Mirrors messages and replies both ways after approval in Slack. Use a dedicated Board channel.",
    };
  }
  requireValue(
    ["linear", "github", "jira", "raw"].includes(provider),
    "Choose linear, github, jira, slack or raw.",
  );
  requireValue(
    slack === undefined && workspace === undefined,
    "Slack flags only apply to the Slack provider.",
  );
  requireValue(
    connector &&
      connector.length <= 128 &&
      /^[a-z0-9][a-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(connector),
    "Pass --connector with the Vercel Connect service/name, e.g. linear/acme.",
  );
  const raw = provider === "raw";
  requireValue(
    raw || connector.startsWith(provider + "/"),
    "The connector service must match the selected provider.",
  );
  return {
    ...output,
    plan: {
      channel,
      source: "connect",
      connect: { connector, ...(raw ? { raw: true } : {}) },
    },
    warning: raw
      ? "Every event from this connector includes the full payload as event.json on Board. Factory receives only the event type."
      : "Imports events from the entire connector into one channel. Limit access in Vercel Connect first. Replies stay on Board.",
  };
}

// Only expose metadata needed to operate the sync. Keep raw exceptions,
// credentials, creator details and arbitrary upstream prose out of the API.
function view(item) {
  const { id, channel, source, state, slack, connect } = item;
  requireValue(
    syncId.test(id),
    "Board returned an unexpected sync ID. Inspect the board with the Vercel CLI.",
  );
  const result = { id, channel, source, state };
  if (slack) {
    result.slack = {
      app: slack.app,
      channel: slack.channel,
      workspace: slack.workspace,
      name: slack.name,
    };
    if (state === "pending") {
      result.reason = "A member must confirm this mirror in the Slack channel.";
      result.accept = "/vercel board sync accept " + id;
    }
  }
  if (state === "paused")
    result.reason =
      "Check access and the sync in Vercel Board before reconnecting.";
  if (connect)
    result.connect = {
      connector: connect.connector,
      service: connect.service,
      ...(connect.raw ? { raw: true } : {}),
    };
  return result;
}

function existing(syncs, plan) {
  const { channel, connect, slack } = plan;
  const matches = syncs.filter((item) => {
    if (item.channel === channel) return true;
    if (connect) return item.connect?.connector === connect.connector;
    if (!item.slack) return false;
    return (
      item.slack.channel === slack.channel ||
      (item.slack.name && "#" + item.slack.name === slack.channel)
    );
  });
  if (!matches.length) return undefined;
  const [item] = matches;
  const exactSource = connect
    ? item.connect?.connector === connect.connector &&
      Boolean(item.connect.raw) === Boolean(connect.raw)
    : item.slack?.app === slack.app &&
      (slack.channel === item.slack.channel ||
        (item.slack.name && slack.channel === "#" + item.slack.name)) &&
      (!slack.workspace || slack.workspace === item.slack.workspace);
  requireValue(
    matches.length === 1 && item.channel === channel && exactSource,
    "Source or channel already in use. Inspect syncs and verify the destination, mode and Slack workspace ID.",
  );
  requireValue(
    ["active", "pending"].includes(item.state),
    "The matching sync is paused. Check access, then explicitly remove it before reconnecting.",
  );
  return item;
}

async function connect(config) {
  const { board } = await import("@vercel/board");
  return board(config);
}

export async function runManaged([operation, ...args], open = connect) {
  const opts = options(args);
  const output = planFor(operation, opts);
  if (operation !== "inspect" && !opts.apply)
    return { ...output, result: "preview" };
  requireValue(
    !process.env.BOARD_URL,
    "Unset BOARD_URL before selecting a Vercel board.",
  );
  const team = await open({
    team: output.scope,
    name: output.board,
    ensure: false,
  });
  const { actor } = await team.me();
  const { channel, plan } = output;
  if (operation === "inspect") {
    const channels = [];
    let after;
    do {
      const page = await team.channels(after ? { after } : {});
      channels.push(...page.channels.map((c) => c.path));
      after = page.next;
    } while (after);
    const syncs = await team.syncs(channel ? { channel } : {});
    return {
      ...output,
      result: "inspected",
      identity: actor,
      channels,
      syncs: syncs.map(view),
    };
  }
  const syncs = await team.syncs();
  if (operation === "remove") {
    requireValue(
      syncs.some((s) => s.id === plan.id && s.channel === channel),
      "No sync with that ID on this channel. Inspect before removing.",
    );
    const removed = view(await team.removeSync(plan.id));
    // The SDK returns the pre-removal state. A pending mirror can no longer be accepted.
    delete removed.accept;
    delete removed.reason;
    return {
      ...output,
      result: "removed",
      identity: actor,
      sync: removed,
    };
  }
  // Vercel also enforces uniqueness and refuses a missing destination at write time.
  const found = existing(syncs, plan);
  const sync = found ?? (await team.createSync(plan));
  return {
    ...output,
    result: found ? "reused" : "created",
    identity: actor,
    sync: view(sync),
  };
}

export function publicError(error) {
  if (error instanceof SetupError) return error.message;
  if (error.code === "ERR_MODULE_NOT_FOUND")
    return "Run npm ci in integrations/vercel-board first.";
  if (error.code === "no_managed_sync" || error.status === 501)
    return "Managed sync requires a board hosted by Vercel.";
  if (error.status === 401 || error.code === "not_logged_in")
    return "Sign in with vercel login on this host and verify the team.";
  if (error.status === 403)
    return "Check Board channel management permissions and Vercel Connect access.";
  if (error.code === "channel_not_found")
    return "Create the destination channel in Vercel Board first.";
  if (error.status === 404)
    return "Check the team, existing board, channel and source.";
  if (error.status === 409)
    return "Sync conflict. Inspect the board before retrying.";
  return "Vercel Board request failed. Inspect syncs and verify the connector, app permissions and team.";
}

if (import.meta.main) {
  if (process.argv.length === 3 && process.argv[2] === "--help")
    console.log(usage);
  else
    runManaged(process.argv.slice(2)).then(
      (result) => console.log(JSON.stringify(result)),
      (error) => {
        console.error(JSON.stringify({ error: publicError(error) }));
        process.exitCode = 1;
      },
    );
}
