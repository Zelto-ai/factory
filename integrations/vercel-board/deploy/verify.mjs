import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { settings } from "./sync.mjs";
import { POST } from "./app/api/board/[[...path]]/route.js";

const sample = parseEnv(
  readFileSync(new URL("./sample.env", import.meta.url), "utf8"),
);
const all = {
  ...sample,
  PLAIN_CHANNEL: "cases",
  PLAIN_SIGNING_SECRET: "fake-test-secret",
  PLAIN_API_KEY: "fake-test-key",
};
const enabled = { ...all, BOARD_OUTBOUND: "engineering,feedback,development" };

async function exercise(provider, channel, destination, values = {}) {
  const calls = [];
  await provider.sync({
    direction: destination ? "out" : "in",
    channel,
    target: channel ? "existing-thread" : null,
    event: { type: "message.posted" },
    message: { channel: destination, from: null },
    resolve: async (key) => key,
    import: async (board) => {
      calls.push(["import", board]);
    },
    start: async (external) => {
      calls.push(["start", external]);
    },
    deliver: async () => {
      calls.push(["deliver"]);
    },
    ...values,
  });
  return calls;
}

test("the shipped route is off until explicitly enabled", async () => {
  const saved = process.env.FACTORY_BOARD_ENABLED;
  delete process.env.FACTORY_BOARD_ENABLED;
  try {
    const response = await POST(
      new Request("https://example.org/api/board/webhooks/plain", {
        method: "POST",
      }),
    );
    assert.equal(response.status, 404);
  } finally {
    if (saved !== undefined) process.env.FACTORY_BOARD_ENABLED = saved;
  }
});

test("all five SDK adapters route imports without external writes by default", async () => {
  const { sync, ensure } = settings(all);
  assert.equal(ensure, false);
  for (const [key, source, board] of [
    ["linear", "ENG", "engineering"],
    ["linear", "DES", "design"],
    ["slack", "C0123ABC", "feedback"],
    ["slack", "C0456DEF", "operations"],
    ["github", "example/web:pulls", "development"],
    ["github", "example/web:issues", "development"],
    ["jira", "jira/sandbox", "issues"],
    ["plain", "w_123", "cases"],
  ]) {
    assert.deepEqual(await exercise(sync[key], source), [["import", board]]);
    assert.deepEqual(await exercise(sync[key], source, board), []);
    assert.deepEqual(await exercise(sync[key], null, board), []);
  }
});

test("only explicitly allowed Board channels start threads and deliver replies", async () => {
  const { sync } = settings(enabled);
  for (const [key, source, board] of [
    ["linear", "ENG", "engineering"],
    ["slack", "C0123ABC", "feedback"],
  ]) {
    assert.deepEqual(await exercise(sync[key], null, board), [
      ["start", source],
    ]);
    assert.deepEqual(await exercise(sync[key], source, board), [["deliver"]]);
    assert.deepEqual(await exercise(sync[key], "OLD", board), []);
    assert.deepEqual(await exercise(sync[key], "OLD"), []);
    assert.deepEqual(await exercise(sync[key], source, "renamed"), []);
    assert.deepEqual(
      await exercise(sync[key], source, board, {
        message: { channel: board, from: "another" },
      }),
      [],
    );
  }
  assert.deepEqual(await exercise(sync.linear, "DES", "design"), []);
  assert.deepEqual(await exercise(sync.slack, null, "operations"), []);
});

test("GitHub can receive Board-authored replies, never new issues or imported messages", async () => {
  const {
    sync: { github },
  } = settings(enabled);
  const send = (overrides) =>
    exercise(github, "example/web:pulls", "development", overrides);
  assert.deepEqual(await send(), [["deliver"]]);
  assert.deepEqual(await send({ event: { type: "reaction.added" } }), []);
  assert.deepEqual(
    await send({ message: { channel: "development", from: "slack" } }),
    [],
  );
  assert.deepEqual(await exercise(github, null, "development"), []);
});

test("reject mixed destinations, invalid config, and unsupported write paths", () => {
  for (const bad of [
    { BOARD_URL: "https://invalid.test" },
    { FACTORY_BOARD_TEAM: "" },
    { FACTORY_BOARD_NAME: "a/b" },
    { SLACK_CHANNELS: "C101=engineering" },
    { LINEAR_TEAMS: "ENG=docs,ENG=issues" },
    { SLACK_CONNECTOR: "linear/demo" },
    { GITHUB_REPOS: "org=no-repo" },
    { PLAIN_API_KEY: "" },
    { BOARD_OUTBOUND: "cases" },
    { BOARD_OUTBOUND: "issues" },
    { BOARD_OUTBOUND: "typo" },
    { LINEAR_TEAMS: "ENG=dev/" },
    { JIRA_CONNECTOR: "" },
    { JIRA_CHANNEL: "" },
  ])
    assert.throws(() => settings({ ...all, ...bad }));
});

test("Plain rejects unsigned webhooks before importing anything", async () => {
  const {
    sync: { plain },
  } = settings(all);
  const request = new Request("https://example.org/api/board/webhooks/plain", {
    method: "POST",
    body: "{}",
  });
  const response = await plain.receive("plain", request, () =>
    assert.fail("unauthorized import"),
  );
  assert.equal(response.status, 401);
});
