import assert from "node:assert/strict";
import test from "node:test";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { factoryApi, factoryCli, inspect, options, processNext, watchSource } from "./bridge.mjs";

function setup() {
  const team = board({ backend: local({ memory: true }) });
  const { route } = options([
    "--channel",
    "support",
    "--board",
    "inbox",
    "--workspace",
    "studio",
    "--publish",
    "resolved=done",
  ]);
  const root = {
    workspace: "studio",
    board: "inbox",
    id: "root",
    input: "ticket",
    status: "review",
  };
  const ws = {
    id: "studio",
    boards: ["inbox", "specs", "resolved"].map((id) => ({ id })),
    factories: [{ agents: [{ watches: ["inbox"] }] }, { agents: [{ watches: ["specs"] }] }],
  };
  const state = { config: { workspaces: [ws] }, tasks: [root], paused: [] };
  const calls = [];
  const api = {
    state: async () => state,
    enqueue: async (body) => {
      calls.push(body);
      return root;
    },
  };
  function finish() {
    Object.assign(root, { status: "completed", snapshot: { outputs: ["specs"] } });
    state.tasks.push(
      {
        workspace: "studio",
        id: "spec",
        parent: "root",
        board: "specs",
        status: "completed",
        snapshot: { outputs: ["resolved"] },
      },
      {
        workspace: "studio",
        id: "fix",
        parent: "spec",
        board: "resolved",
        status: "queued",
        agent: "",
        input: "fixed",
      },
    );
  }
  const run = (signal = AbortSignal.timeout(3000)) =>
    processNext({ team, api, route, signal, pollMs: 5 });
  const source = async () => (await team.tasks.create("support", "ticket")).task.id;
  const status = async (id) => (await team.thread(id)).message.task.state;
  return { team, api, state, root, ws, route, calls, finish, run, source, status };
}

test("holds the source during review then delivers to the configured channel once", async () => {
  const { team, api, state, calls, finish, run, source, status } = setup();
  const id = await source();
  let reads = 0;
  api.state = async () => {
    reads++;
    if (reads === 3) {
      assert.equal(await status(id), "claimed");
      assert.equal((await team.tasks.list({ channel: "done" })).tasks.length, 0);
      finish();
    }
    return state;
  };
  assert.equal(await run(), "completed");
  assert.equal(await status(id), "completed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].workspace, "studio");
  assert.equal(calls[0].board, "inbox");
  assert.equal(calls[0].input, "ticket");
  assert.match(calls[0].key, /^vercel:[a-f0-9]{64}$/);
  const next = await team.tasks.claim({ channel: "done" });
  assert.equal(next.task.text, "fixed");
  assert.equal(next.task.noSync, true);
  assert.deepEqual(next.task.task.needs, [id]);
  assert.equal(await run(), "idle");
});

test("each published leaf gets its own references once, with separate tasks for one board", async () => {
  const { team, state, finish, run, source } = setup();
  await source();
  finish();
  const [, spec, fix] = state.tasks;
  const pr = "https://github.com/example/docs/pull/3";
  const file = "https://example.org/instructions.pdf";
  spec.snapshot = { outputs: ["resolved"], agentRouting: true };
  spec.artifacts = [{ url: "https://example.org/private.pdf", kind: "document" }];
  spec.deliveries = [
    { board: "resolved", text: "Change report" },
    { board: "resolved", text: "Instructions" },
  ];
  fix.input = `See [#33](${pr}3)`;
  fix.input_artifacts = [
    { url: pr + "3", kind: "pull_request" },
    { url: pr, kind: "pull_request", title: "[Earlier] PR" },
    { url: pr, kind: "pull_request" },
  ];
  state.tasks.push({
    ...fix,
    id: "instructions",
    input: "Instructions",
    input_artifacts: [{ url: file, kind: "document" }],
  });
  assert.equal(await run(), "completed");
  const results = await team.tasks.list({ channel: "done" });
  assert.deepEqual(results.tasks.map((t) => t.message.text).sort(), [
    `Instructions\n\n- <${file}>`,
    `See [#33](${pr}3)\n\n- \\[Earlier\\] PR · <${pr}>`,
  ]);
});

test("selective delivery validates board multiplicities, the allowlist and empty plans", () => {
  const { state, route, finish } = setup();
  finish();
  const [, spec, fix] = state.tasks;
  spec.snapshot = { outputs: ["resolved", "help"], agentRouting: true };
  spec.deliveries = [{ board: "resolved" }];
  assert.deepEqual(inspect(state, route, "root").outputs, [fix]);
  spec.deliveries.push({ board: "help" });
  state.tasks.push({ ...fix, id: "duplicate" });
  assert.throws(() => inspect(state, route, "root"), /Incomplete/);
  state.tasks.pop();
  spec.deliveries = [{ board: "unexpected" }];
  fix.board = "unexpected";
  assert.throws(() => inspect(state, route, "root"), /Incomplete/);
  state.tasks.pop();
  delete spec.deliveries;
  assert.deepEqual(inspect(state, route, "root"), { pending: false, outputs: [] });
});

test("the Board limit includes references and is checked before any write", async () => {
  const { team, state, finish, run, source, status } = setup();
  const id = await source();
  finish();
  const [, spec, fix] = state.tasks;
  spec.snapshot.agentRouting = true;
  spec.deliveries = [{ board: "resolved" }, { board: "resolved" }];
  state.tasks.push({
    ...fix,
    id: "too-long",
    input: "x".repeat(9999),
    input_artifacts: [{ url: "https://example.org/doc.pdf", kind: "document" }],
  });
  assert.equal(await run(), "failed");
  assert.equal(await status(id), "failed");
  assert.equal((await team.tasks.list({ channel: "done" })).tasks.length, 0);
});

test("transport loss after a Board write keeps output waiting and reuses both keys", async () => {
  const { team, calls, finish, run, source, status } = setup();
  const id = await source();
  finish();
  const create = team.tasks.create.bind(team.tasks);
  team.tasks.create = async (...args) => {
    await create(...args);
    throw Error("response lost");
  };
  await assert.rejects(run(), /response lost/);
  assert.equal(await status(id), "ready");
  assert.equal((await team.tasks.list({ channel: "done" })).tasks[0].message.task.state, "waiting");
  team.tasks.create = create;
  assert.equal(await run(), "completed");
  assert.equal(calls[0].key, calls[1].key);
  assert.equal((await team.tasks.list({ channel: "done" })).tasks.length, 1);
});

test("failure, rejection and oversized output fail the source without publishing", async () => {
  for (const result of ["failed", "rejected", "oversized"]) {
    const { state, team, finish, run, source, status } = setup();
    const id = await source();
    finish();
    if (result === "oversized") state.tasks[2].input = "x".repeat(10001);
    else state.tasks[1].status = result;
    assert.equal(await run(), "failed");
    assert.equal(await status(id), "failed");
    assert.equal((await team.tasks.list({ channel: "done" })).tasks.length, 0);
  }
});

test("pause, cancellation and stale inputs never mark the source complete", async () => {
  const { state, root, calls, run, source, status, api } = setup();
  const id = await source();
  state.paused.push("studio");
  assert.equal(await run(), "paused");
  assert.equal(calls.length, 0);
  state.paused.length = 0;
  const controller = new AbortController();
  api.state = async () => {
    if (calls.length) controller.abort();
    return state;
  };
  await assert.rejects(run(controller.signal), { name: "AbortError" });
  assert.equal(await status(id), "ready");
  root.input = "different";
  await assert.rejects(run(), /changed/);
  assert.equal(await status(id), "ready");
});

test("isolates workspace trees and refuses unknown, partial or ambiguous output routes", () => {
  const { state, route, ws, finish } = setup();
  finish();
  state.tasks.push({ workspace: "other", parent: "root", id: "x", status: "failed" });
  assert.equal(inspect(state, route, "root").pending, false);
  route.publish.clear();
  assert.equal(inspect(state, route, "root").pending, true);
  state.tasks.splice(1, 1);
  assert.throws(() => inspect(state, route, "root"), /Incomplete/);
  route.publish.set("specs", "done");
  assert.throws(() => inspect(state, route, "root"), /unwatched/);
  ws.id = "sandbox";
  assert.throws(() => inspect(state, route, "root"), /Unknown/);
});

test("does not accept prefix subscriptions or ambiguous credentials", () => {
  const args = ["--workspace", "studio", "--board", "inbox", "--channel"];
  assert.throws(() => options([...args, "support/"]), /Usage/);
  assert.throws(
    () => options([...args, "support", "--local", "dir", "--remote", "General"]),
    /Usage/,
  );
});

test("polls with the last accepted ETag and never sends it on submissions", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    requests.push(new Headers(init.headers).get("If-None-Match"));
    if (init.method === "POST") return Response.json({ id: "case" });
    if (requests.length === 2) return new Response(null, { status: 304 });
    return Response.json({ paused: [requests.length] }, { headers: { ETag: 'W/"abc"' } });
  });
  const api = factoryApi("4141", new AbortController().signal);
  assert.deepEqual(await api.state(), { paused: [1] });
  assert.deepEqual(await api.state(), { paused: [1] });
  await api.enqueue({ workspace: "studio" });
  assert.deepEqual(await api.state(), { paused: [4] });
  assert.deepEqual(requests, [null, 'W/"abc"', null, 'W/"abc"']);
});

test("sign-in rejects incomplete credentials, failed logins and unrelated cookies safely", async (t) => {
  const api = factoryApi("4141", new AbortController().signal);
  const email = "worker@example.org";
  const password = "synthetic-test-only";
  const secret = "a".repeat(64);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls++;
    assert.equal(url, "http://127.0.0.1:4141/api/v1/session");
    assert.equal(init.redirect, "error");
    assert.deepEqual(JSON.parse(init.body), { action: "login", email, password });
    return Response.json(
      { error: password },
      {
        status: calls === 1 ? 400 : 200,
        headers: { "Set-Cookie": `factory_session_9876=${secret}; HttpOnly` },
      },
    );
  });
  await assert.rejects(api.login(email), /Set both/);
  assert.equal(calls, 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(
      api.login(email, password),
      (error) =>
        error.message.startsWith("Factory sign-in failed") &&
        ![email, password, secret].some((value) => error.message.includes(value)),
    );
  }
});

test("denied enqueue releases a claim without retrying or disclosing the session", async (t) => {
  const { team, route, state, source, status } = setup();
  const id = await source();
  const signal = AbortSignal.timeout(3000);
  const api = factoryApi("4141", signal);
  const token = "b".repeat(64);
  const actions = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const action = init.body ? JSON.parse(init.body).action : "state";
    actions.push(action);
    if (action === "login") {
      return Response.json(
        {},
        { headers: { "Set-Cookie": `factory_session_4141=${token}; HttpOnly` } },
      );
    }
    assert.equal(init.headers.Authorization, "Bearer " + token);
    if (action === "enqueue") return Response.json({ error: token }, { status: 403 });
    return Response.json(state);
  });
  await api.login("worker@example.org", "synthetic-test-only");
  await assert.rejects(
    processNext({ team, api, route, signal }),
    (error) => error.message.startsWith("Factory denied access") && !error.message.includes(token),
  );
  assert.equal(await status(id), "ready");
  await api.logout();
  assert.deepEqual(actions, ["login", "state", "enqueue", "logout"]);
});

test("automatic intake needs an exact source and an explicitly scoped remote board", () => {
  const base = ["--workspace", "studio", "--board", "inbox", "--channel", "support"];
  assert.equal(options(base).source, undefined);
  const source = ["--sync-source", "board-sync/slack-T0ACME"];
  const remote = ["--remote", "General"];
  const scoped = [...base, ...remote, "--scope", "team_example"];
  assert.equal(options([...scoped, ...source]).source, source[1]);
  assert.equal(options([...scoped, ...source]).scope, "team_example");
  assert.throws(() => options([...base, ...remote, ...source]), /--scope/);
  assert.throws(() => options([...base, ...source, "--once"]), /--once/);
  assert.throws(() => options([...base, "--scope", "example"]), /Usage/);
  for (const key of ["", "board", "*", "slack/", "abc/../xyz", "slack other"])
    assert.throws(() => options([...base, "--sync-source", key]), /exact sync key/);
});

// Exercise the SDK's actual sync import, task promotion, claim and completion
// without connecting to a platform or registering anything outside memory.
async function synced() {
  const context = setup();
  const { team } = context;
  await team.register({
    watch: {},
    sync: ["linear", "slack"].map((key) => ({ key, platform: key })),
  });
  const send = async (id, { from = "linear", re, text = "ticket", channel = "support" } = {}) => {
    const { message } = await team.syncImport({
      op: "post",
      id: "test-event-" + id,
      author: { id: from + ":user:U01", handle: "test", name: "Alex", avatar: null, isBot: false },
      from,
      ...(re ? { re } : { channel }),
      text,
      origin: {
        channel: from + ":ENG",
        thread: from + ":ENG:" + (re ? "issue" : id),
        subthread: null,
        message: id,
        context: null,
      },
    });
    return message;
  };
  const watch = (signal = AbortSignal.timeout(5000)) =>
    watchSource({ ...context, signal, source: "linear" });
  return { ...context, send, watch };
}

test("only future imported roots become tasks, survive a restart, and deliver once", async () => {
  const { team, watch, send, finish, run, status, calls } = await synced();
  await send("historical");
  const poll = await watch();
  await send("other", { from: "slack" });
  await send("elsewhere", { channel: "other" });
  await team.post("support", { text: "Factory output", noSync: true });
  await team.post("support", "Not synced");
  const root = await send("issue");
  await send("comment", { re: root, text: "Update" });
  assert.equal(await run(), "idle");
  assert.match(await poll(), /Promoted 1 /);
  assert.equal(await status(root), "ready");
  assert.equal((await team.tasks.list({})).tasks.length, 1);
  await send("while-stopped");
  const restart = await watch();
  assert.equal(await restart(), "idle");
  finish();
  assert.equal(await run(), "completed");
  assert.equal(await status(root), "completed");
  assert.equal((await team.thread(root)).replies.length, 1);
  assert.equal(await send("issue"), root);
  assert.equal(await restart(), "idle");
  assert.equal(await run(), "idle");
  assert.equal(calls.length, 1);
});

test("pausing and a lost promotion response keep the cursor retryable", async () => {
  const { team, watch, send, state } = await synced();
  const poll = await watch();
  state.paused.push("studio");
  await send("first");
  await send("second");
  assert.equal(await poll(), "paused");
  assert.equal((await team.tasks.list({})).tasks.length, 0);
  state.paused.length = 0;
  const create = team.tasks.create.bind(team.tasks);
  team.tasks.create = async (...args) => {
    await create(...args);
    throw Error("response lost");
  };
  await assert.rejects(poll(), /response lost/);
  team.tasks.create = create;
  assert.match(await poll(), /Promoted 1 /);
  assert.equal((await team.tasks.list({})).tasks.length, 2);
  assert.equal(await poll(), "idle");
});

test("competing consumers cannot duplicate a root and shutdown stops promotion", async () => {
  const { team, watch, send } = await synced();
  const stop = new AbortController();
  const first = await watch(stop.signal);
  const second = await watch();
  await send("race");
  await Promise.all([first(), second()]);
  await send("unseen");
  stop.abort();
  await assert.rejects(first(), { name: "AbortError" });
  assert.equal((await team.tasks.list({})).tasks.length, 1);
});

test("local operator mode is explicit and excludes HTTP credentials", () => {
  const args = ["--workspace", "studio", "--board", "inbox", "--channel", "support"];
  const bin = ["--factory-bin", "factory"];
  const config = ["--config", "/tmp/work space/factory.yaml"];
  const all = [...args, ...bin, ...config];
  assert.equal(options(all, {}).binary, "factory");
  assert.equal(options(args, {}).port, "4141");
  assert.throws(() => options([...args, ...bin], {}), /together/);
  assert.throws(() => options([...args, ...config], {}), /together/);
  assert.throws(() => options([...args, ...bin, "--config", "file.yaml"], {}), /absolute/);
  assert.throws(() => options([...all, "--port", "4141"], {}), /Remove/);
  assert.throws(() => options(all, { FACTORY_EMAIL: "worker@example.org" }), /Remove/);
  assert.throws(() => options(all, { FACTORY_PASSWORD: "secret" }), /Remove/);
});

test("operator failures never return task text, paths, or unbounded output", async () => {
  const signal = AbortSignal.timeout(5000);
  const missing = factoryCli("/nonexistent-example/path", "/private.yaml", signal);
  await assert.rejects(missing.state(), /^Error: Cannot launch Factory/);
  const api = factoryCli(process.execPath, "/private.yaml", signal);
  await assert.rejects(api.enqueue({ input: "secret" }), (e) =>
    e.message.includes("enqueue failed") && !/secret|private.yaml/.test(e.message),
  );
  await assert.rejects(api.enqueue({ input: "x".repeat(1024 * 1024) }), /exceeds 1 MiB/);
});
