import { strict as assert } from "node:assert";
import test from "node:test";
import { Factory, FactoryError } from "@zelto/factory";

const draft = {
  workspace: "demo",
  id: "task-42",
  version: 7,
  status: "review",
  output: "spec",
};

function fixture(respond) {
  const calls = [];
  const client = new Factory({
    baseUrl: "http://127.0.0.1:5000/",
    fetch: async (url, options) => {
      const body = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ url, body, method: options.method });
      const result = await respond(body, calls.length);
      return result instanceof Response ? result : Response.json(result);
    },
  });
  return { client, calls };
}

test("uses scoped endpoints, sends stable delivery keys and never resubmits on read", async () => {
  const { client, calls } = fixture((command) =>
    command ? draft : { tasks: [draft] },
  );
  const demo = client.workspace("demo");
  const task = await demo.enqueue("inbox", "blank CSV", { key: "case-1" });
  await demo.run("developer", "fix", { key: "case-2" });
  assert.deepEqual(await client.task(task), draft);
  assert.deepEqual(calls, [
    {
      url: "http://127.0.0.1:5000/api/v1/command",
      method: "POST",
      body: {
        action: "enqueue",
        workspace: "demo",
        board: "inbox",
        input: "blank CSV",
        key: "case-1",
      },
    },
    {
      url: "http://127.0.0.1:5000/api/v1/command",
      method: "POST",
      body: {
        action: "run",
        workspace: "demo",
        agent: "developer",
        input: "fix",
        key: "case-2",
      },
    },
    {
      url: "http://127.0.0.1:5000/api/v1/state",
      method: "GET",
      body: undefined,
    },
  ]);
  await assert.rejects(
    client.task({ workspace: "other", id: draft.id }),
    /Unknown task/,
  );
});

test("every decision carries only the supplied revision and text", async () => {
  const { client, calls } = fixture(() => draft);
  await client.approve(draft);
  await client.changes(draft, "add steps");
  await client.answer(draft, "answer");
  await client.reject(draft, "duplicate");
  await client.retry(draft);
  const revision = {
    workspace: draft.workspace,
    task: draft.id,
    version: draft.version,
  };
  assert.deepEqual(
    calls.map((c) => c.body),
    [
      { ...revision, action: "approve" },
      { ...revision, action: "changes", text: "add steps" },
      { ...revision, action: "answer", text: "answer" },
      { ...revision, action: "reject", text: "duplicate" },
      { ...revision, action: "retry" },
    ],
  );
});

test("optimistic edits preserve layout and never replay a stale save", async () => {
  const layout = { notes: [{ x: 100, text: "keep" }] };
  const config = {
    version: 1,
    workspaces: [
      {
        id: "demo",
        name: "Demo",
        factories: [{ id: "sales", name: "Sales", agents: [], layout }],
      },
    ],
  };
  const { client, calls } = fixture((command) =>
    command
      ? Response.json({ error: "Factory changed on disk" }, { status: 400 })
      : { config },
  );
  await assert.rejects(
    client.workspace("demo").createAgent("sales", { id: "rep", name: "Rep" }),
    (error) =>
      error instanceof FactoryError &&
      error.message === "Factory changed on disk" &&
      error.status === 400,
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body.base, config);
  const created = calls[1].body.config.workspaces[0].factories[0];
  assert.deepEqual(created.layout, layout);
  assert.deepEqual(created.agents, [{ id: "rep", name: "Rep" }]);
  await assert.rejects(
    client.workspace("missing").createBoard({ id: "x", name: "Y" }),
    /Unknown workspace/,
  );
  assert.equal(calls.length, 3);
});

test("polling waits for a human or terminal state and accepts cancellation", async () => {
  const { client, calls } = fixture((_, n) => ({
    tasks: [n > 1 ? draft : { ...draft, status: "running" }],
  }));
  assert.deepEqual(await client.waitFor(draft, { intervalMs: 1 }), draft);
  assert.equal(calls.length, 2);
  const controller = new AbortController();
  const polling = client.waitFor(draft, {
    signal: controller.signal,
    until: () => false,
  });
  setTimeout(() => controller.abort(), 1);
  await assert.rejects(polling, { name: "AbortError" });
  assert.equal(calls.length, 3);
});

test("transport errors and malformed responses are explicit", async () => {
  const { client: invalid } = fixture(() => new Response("<!doctype html>"));
  await assert.rejects(invalid.state(), /invalid JSON/);
  const { client: down } = fixture(
    () => new Response("Unavailable", { status: 503 }),
  );
  await assert.rejects(down.state(), { status: 503, message: "Unavailable" });
});

test("conditional reads isolate callers from cached state and drop old validators", async () => {
  const sent = [];
  const client = new Factory({
    fetch: async (_, options) => {
      sent.push(new Headers(options.headers).get("If-None-Match"));
      if (options.method === "POST") return Response.json({ paused: true });
      if ([2, 3].includes(sent.length))
        return new Response(null, { status: 304 });
      return Response.json(
        { tasks: [draft] },
        { headers: sent.length === 1 ? { ETag: 'W/"first"' } : {} },
      );
    },
  });
  const first = await client.state();
  first.tasks[0].output = "local edit";
  const second = await client.task(draft);
  assert.equal(second.output, "spec");
  second.output = "another local edit";
  assert.deepEqual(await client.waitFor(draft), draft);
  await client.workspace("demo").pause();
  await client.state();
  await client.state();
  assert.deepEqual(sent, [
    null,
    'W/"first"',
    'W/"first"',
    null,
    'W/"first"',
    null,
  ]);
});

test("doctor scopes checks to the requested workspace", async () => {
  const report = { workspace: "demo", checks: [] };
  const { client, calls } = fixture(() => report);
  assert.deepEqual(await client.workspace("demo").doctor(), report);
  assert.deepEqual(calls.map((call) => call.body), [
    { action: "doctor", workspace: "demo" },
  ]);
});
