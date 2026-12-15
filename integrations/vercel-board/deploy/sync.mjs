import { into, mirror } from "@vercel/board/sync";
import { github, repos } from "@vercel/board/sync-github";
import { jira } from "@vercel/board/sync-jira";
import { linear, teams } from "@vercel/board/sync-linear";
import { plain } from "@vercel/board/sync-plain";
import { channels, slack } from "@vercel/board/sync-slack";

const path = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/;
const kinds = {
  slack: ["SLACK_CHANNELS", /^[CG][A-Z0-9]+$/, channels, slack],
  linear: ["LINEAR_TEAMS", /^[A-Z][A-Z0-9_]*$/, teams, linear],
  github: ["GITHUB_REPOS", /^[\w.-]+\/[\w.-]+$/, repos, github],
};

function requireValue(value, message) {
  if (!value) throw Error(message);
}

// Board's channel helpers normally keep delivering to previously synced
// threads outside their maps. Preserve the helpers' webhook filters while
// blocking that fallback when a route has been removed.
function mappedOnly(handler, map, kind) {
  return new Proxy(handler, {
    apply(target, _, [event]) {
      if (event.direction === "out" && event.target === null)
        return target(event);
      if (!event.channel) return;
      const key =
        kind === "github" ? event.channel.split(":")[0] : event.channel;
      if (!Object.hasOwn(map, key)) return;
      // IDs are already canonical. Avoid the SDK's default delivery path
      // when a previously valid ID can no longer resolve.
      return kind === "github" ? target(event) : map[key](event);
    },
  });
}

function route(kind, channel, outbound) {
  if (!outbound) return into(channel);
  const send = mirror(channel);
  return async (event) => {
    if (event.direction === "in") return event.import(channel);
    // A board-written reply can be public on GitHub. Never forward a
    // third-party import or start a new issue from a Board root.
    if (event.message.channel !== channel || event.message.from !== null)
      return;
    if (kind === "github") {
      if (event.target !== null && event.event.type === "message.posted")
        await event.deliver();
      return;
    }
    await send(event);
  };
}

export function settings(env) {
  const { FACTORY_BOARD_TEAM: team, FACTORY_BOARD_NAME: name } = env;
  requireValue(!env.BOARD_URL, "Unset BOARD_URL to use Vercel Board.");
  requireValue(
    team && /^[\w-]+$/.test(team),
    "Set FACTORY_BOARD_TEAM to the Vercel team ID or slug.",
  );
  requireValue(
    name &&
      name.trim() === name &&
      name.length <= 64 &&
      !/[\/\p{C}]/u.test(name),
    "Set FACTORY_BOARD_NAME to an existing board name.",
  );
  const sync = {};
  const used = new Set();
  const writes = new Set(
    env.BOARD_OUTBOUND?.split(",").map((s) => s.trim()) ?? [],
  );
  function destination(channel) {
    requireValue(
      channel && channel.length <= 2048 && path.test(channel),
      "Use a lowercase destination channel like ops/issues.",
    );
    requireValue(
      !used.has(channel),
      "Give each source a different Board channel.",
    );
    used.add(channel);
    return channel;
  }
  function connector(kind) {
    const field = kind.toUpperCase() + "_CONNECTOR";
    requireValue(
      env[field] &&
        new RegExp("^" + kind + "/[a-zA-Z0-9_-]+$").test(env[field]),
      "Set " + field + " to " + kind + "/NAME.",
    );
    return env[field];
  }
  for (const [kind, [field, pattern, helper, create]] of Object.entries(
    kinds,
  )) {
    if (!env[field] && !env[kind.toUpperCase() + "_CONNECTOR"]) continue;
    requireValue(env[field], "Set " + field + " to SOURCE=channel.");
    const map = Object.create(null);
    for (const pair of env[field].split(",")) {
      const [source, channel, ...rest] = pair.trim().split("=");
      requireValue(
        pattern.test(source) && !rest.length && !Object.hasOwn(map, source),
        "Check the sources in " + field + ". Use each source once.",
      );
      map[source] = route(kind, destination(channel), writes.delete(channel));
    }
    sync[kind] = create(connector(kind), mappedOnly(helper(map), map, kind));
  }
  if (env.JIRA_CONNECTOR || env.JIRA_CHANNEL)
    sync.jira = jira(connector("jira"), into(destination(env.JIRA_CHANNEL)));
  if (env.PLAIN_CHANNEL || env.PLAIN_SIGNING_SECRET || env.PLAIN_API_KEY) {
    requireValue(
      env.PLAIN_SIGNING_SECRET?.trim() && env.PLAIN_API_KEY?.trim(),
      "Plain requires PLAIN_SIGNING_SECRET and PLAIN_API_KEY.",
    );
    sync.plain = plain(
      {
        secret: env.PLAIN_SIGNING_SECRET,
        apiKey: env.PLAIN_API_KEY,
      },
      into(destination(env.PLAIN_CHANNEL)),
    );
  }
  requireValue(
    !writes.size,
    "BOARD_OUTBOUND must name mapped Slack, Linear or GitHub Board channels.",
  );
  requireValue(used.size > 0, "Enable at least one provider.");
  return { team, name, ensure: false, basePath: "/api/board", sync };
}
