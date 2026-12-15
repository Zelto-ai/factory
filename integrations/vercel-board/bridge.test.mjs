import assert from "node:assert/strict";
import test from "node:test";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { factoryApi, inspect, options, processNext } from "./bridge.mjs";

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
