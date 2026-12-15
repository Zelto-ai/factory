import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { runManaged, publicError } from "./managed.mjs";

// No Vercel credentials, discovery, remote board or platform connector.
delete process.env.BOARD_URL;
const target = ["--scope", "team_Demo", "--remote", "Test Board"];
const channel = ["--channel", "ops/issues"];
const linear = ["--provider", "linear", "--connector", "linear/acme"];
const slack = [
  "--provider",
  "slack",
  "--slack-channel",
  "#alerts",
  "--slack-workspace",
  "T0009",
];
const create = (...args) => ["create", ...target, ...channel, ...args];
const remove = ["remove", ...target, ...channel, "--id", "syn_1"];
const offline = () => assert.fail("No remote requests allowed");

test("CLI previews changes offline and discloses the scope of raw events", () => {
  const cli = (...args) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("managed.mjs", import.meta.url)), ...args],
      {
        encoding: "utf8",
        env: { BOARD_URL: "https://invalid.example" },
      },
    );
  const plan = cli(
    ...create("--provider", "raw", "--connector", "telegram/acme"),
  );
  assert.equal(plan.status, 0, plan.stderr);
  const value = JSON.parse(plan.stdout);
  assert.deepEqual(value.plan.connect, {
    connector: "telegram/acme",
    raw: true,
  });
  assert.match(value.warning, /event.json/);
  assert.equal(value.result, "preview");
  assert.equal(JSON.parse(cli(...remove).stdout).result, "preview");
  const failure = cli("inspect", ...target);
  assert.equal(failure.status, 1);
  assert.match(JSON.parse(failure.stderr).error, /BOARD_URL/);
});

test("only explicit, single, scoped options reach Board", async () => {
  for (const args of [
    ["inspect"],
    ["inspect", ...target, "--apply"],
    ["inspect", ...target, ...linear],
    ["inspect", ...target, "--scope", "other"],
    ["remove", ...target, "--id", "syn_1"],
    ["remove", ...target, ...channel, "--id", "*"],
    ["create", ...target, "--channel", "ops/", ...linear],
    create("--provider", "github", "--connector", "jira/acme"),
    create("--provider", "github", "--connector", "https://example.org"),
    create("--provider", "slack", "--slack-channel", "*"),
    create(...slack, "--connector", "linear/acme"),
    create(...linear, "--slack-workspace", "domain"),
    create(...linear, "--apply", "--apply"),
    create(...linear, "--unknown", "secret"),
  ])
    await assert.rejects(
      runManaged(args, offline),
      (e) => !e.message.includes("secret") && e.code !== "ERR_ASSERTION",
    );
});

// Exercise the actual Board handle, including SDK route input validation.
// Only emulate the three cloud-only sync endpoints on the local backend.
async function fixture(t) {
  const backend = local({ memory: true });
  t.after(() => backend.close());
  const rows = [];
  let creates = 0;
  const handle = board({
    backend: {
      ...backend,
      async createSync(_, input) {
        const sync = {
          ...input,
          id: "syn_" + ++creates,
          by: "private",
          reason: "private",
          state: input.slack ? "pending" : "active",
        };
        if (input.slack)
          sync.slack = {
            app: "slack/vercel",
            channel: "C0001",
            name: "alerts",
            workspace: "T0009",
          };
        else sync.connect.service = sync.connect.connector.split("/")[0];
        rows.push(sync);
        return { sync };
      },
      async syncs(_, query) {
        return {
          syncs: rows.filter(
            (row) => !query.channel || row.channel === query.channel,
          ),
        };
      },
      async removeSync(_, { id }) {
        const index = rows.findIndex((s) => s.id === id);
        assert.notEqual(index, -1);
        return { sync: rows.splice(index, 1)[0] };
      },
    },
  });
  await handle.post("ops/issues", "Private task body.");
  return {
    rows,
    execute: (...args) =>
      runManaged(args, (options) => {
        assert.deepEqual(options, {
          name: "Test Board",
          team: "team_Demo",
          ensure: false,
        });
        return handle;
      }),
  };
}

for (const provider of ["linear", "github", "jira", "raw"]) {
  test(`${provider} creates once, detects source and channel conflicts, and removes by exact ID and destination`, async (t) => {
    const { rows, execute } = await fixture(t);
    const service = provider === "raw" ? "telegram" : provider;
    const args = [
      "--provider",
      provider,
      "--connector",
      service + "/acme",
      "--apply",
    ];
    const created = await execute(...create(...args));
    assert.equal(created.result, "created");
    assert.equal(created.sync.connect.service, service);
    assert.equal(Boolean(created.sync.connect.raw), provider === "raw");
    assert.equal((await execute(...create(...args))).result, "reused");
    await assert.rejects(
      execute("create", ...target, "--channel", "other", ...args),
      /already in use/,
    );
    await assert.rejects(
      execute(...create(...slack, "--apply")),
      /already in use/,
    );
    await assert.rejects(
      execute(
        "remove",
        ...target,
        "--channel",
        "other",
        "--id",
        "syn_1",
        "--apply",
      ),
      /No sync/,
    );
    assert.equal(rows.length, 1);
    assert.equal((await execute(...remove, "--apply")).result, "removed");
    assert.equal(rows.length, 0);
  });
}

test("Slack returns an approval instruction and never recreates a pending or paused mirror", async (t) => {
  const { rows, execute } = await fixture(t);
  const args = create(...slack, "--apply");
  const created = await execute(...args);
  assert.equal(created.sync.accept, "/vercel board sync accept syn_1");
  assert.equal(created.sync.slack.channel, "C0001");
  assert.equal((await execute(...args)).result, "reused");
  await assert.rejects(
    execute(...args.map((a) => (a === "T0009" ? "T0008" : a))),
    /already in use/,
  );
  const cancelled = await execute(...remove, "--apply");
  assert.equal(cancelled.sync.accept, undefined);
  await execute(...args);
  rows[0].state = "paused";
  await assert.rejects(execute(...args), /paused/);
  const status = await execute("inspect", ...target, ...channel);
  assert.equal(status.identity, "board:client");
  assert.deepEqual(status.channels, ["ops/issues"]);
  assert.equal(status.syncs[0].state, "paused");
  assert.equal(status.syncs[0].accept, undefined);
  assert.doesNotMatch(JSON.stringify(status), /private/i);
  assert.equal(rows.length, 1);
});

test("inspect reads every channel page, including when a sync filter is set", async () => {
  const result = await runManaged(["inspect", ...target, ...channel], () => ({
    me: async () => ({ actor: "test" }),
    channels: async ({ after }) =>
      after
        ? { channels: [{ path: "ops/issues" }], next: null }
        : { channels: [{ path: "a" }], next: "more" },
    syncs: async (query) => {
      assert.equal(query.channel, "ops/issues");
      return [];
    },
  }));
  assert.deepEqual(result.channels, ["a", "ops/issues"]);
});

test("the unmodified local SDK rejects managed sync and errors never echo credentials", async (t) => {
  const backend = local({ memory: true });
  t.after(() => backend.close());
  const team = board({ backend });
  await assert.rejects(
    runManaged(["inspect", ...target], () => team),
    (error) => {
      assert.equal(error.code, "no_managed_sync");
      assert.match(publicError(error), /hosted by Vercel/);
      return true;
    },
  );
  for (const status of [400, 401, 403, 404, 409, 500])
    assert.doesNotMatch(
      publicError({ status, message: "private credential" }),
      /private/,
    );
});
