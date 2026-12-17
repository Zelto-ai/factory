import { strict as assert } from "node:assert";
import test from "node:test";
import { Factory, FactoryError, t3Selection, agentAvatar, agentIcons, agentColors, suggestAgentAvatar } from "@zelto/factory";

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

test("removal scopes both IDs and only detaches channels when requested", async () => {
  const result = { removed: "writer", detached: [] };
  const { client, calls } = fixture(() => result);
  const studio = client.workspace("studio");
  assert.deepEqual(await studio.removeAgent("support", "writer"), result);
  await studio.removeAgent("support", "writer", { detachBoards: true });
  assert.deepEqual(calls.map(({ body }) => body), [false, true].map((detach_boards) => ({
    action: "remove_agent", workspace: "studio", factory: "support", agent: "writer", detach_boards,
  })));
});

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

test("discussion helpers preserve workspace and channel scope on every request", async () => {
  const { client, calls } = fixture(() => ({ message: { id: 3, version: 1 } }));
  const team = client.workspace("demo");
  await team.messages("notes", {
    before: 42, limit: 8, pinned: true, workspace: "other", board: "private", action: "pause",
  });
  const post = await team.post("notes", "Ready", {
    key: "event-5", task: "task-42", operation: "delete", board: "wrong", text: "wrong",
  });
  assert.equal(post.id, 3);
  await team.discussion({ operation: "edit", board: "notes", ...post, text: "Revised" });
  assert.deepEqual(calls.map((call) => call.body), [
    { action: "messages", workspace: "demo", board: "notes", before: 42, limit: 8, pinned: true },
    { action: "discussion", workspace: "demo", request: {
      operation: "post", board: "notes", text: "Ready", task: "task-42", key: "event-5",
    } },
    { action: "discussion", workspace: "demo", request: {
      operation: "edit", board: "notes", id: 3, version: 1, text: "Revised",
    } },
  ]);
});

test("Board inspector sends only the supplied local or remote target", async () => {
  const { client, calls } = fixture(({ request }) => ({
    operation: request.operation, running: request.operation !== "inspector_stop",
  }));
  const requests = [
    { operation: "inspector", local: true },
    { operation: "inspector", scope: "team-a", remote: "Editorial" },
    { operation: "inspector_status" },
    { operation: "inspector_stop" },
  ];
  for (const request of requests) {
    const result = await client.boardSync(request);
    assert.equal(result.operation, request.operation);
  }
  assert.deepEqual(calls.map((call) => call.body),
    requests.map((request) => ({ action: "board_sync", request })));
});

test("setBoardReview scopes changes to one channel and preserves its triggers", async () => {
  const board = {
    id: "ideas",
    name: "Ideas",
    triggers: [{ id: "weekly", kind: "schedule", cron: "0 9 * * 1" }],
  };
  let config = {
    version: 1,
    workspaces: ["demo", "other"].map((id) => ({ id, name: id, boards: [board] })),
  };
  const { client, calls } = fixture((command) => {
    if (command) {
      assert.equal(command.action, "save");
      assert.deepEqual(command.base, config);
      config = command.config;
    }
    return { config };
  });
  const demo = client.workspace("demo");
  await assert.rejects(demo.setBoardReview("ideas", "false"), /true or false/);
  assert.deepEqual(await demo.setBoardReview("ideas", true), { ...board, review: true });
  assert.deepEqual(config.workspaces[1].boards[0], board);
  assert.deepEqual(await demo.setBoardReview("ideas", false), board);
  await assert.rejects(demo.setBoardReview("missing", true), /Unknown board/);
  assert.equal(calls.filter((c) => c.body).length, 2);
});

test("every decision carries only the supplied revision and text", async () => {
  const { client, calls } = fixture(() => draft);
  await client.approve(draft);
  await client.changes(draft, "add steps");
  await client.answer(draft, "answer");
  await client.reject(draft, "duplicate");
  await client.retry(draft);
  await client.acknowledge(draft);
  await client.sendBack(draft, "Add a source");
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
      { ...revision, action: "acknowledge" },
      { ...revision, action: "send_back", text: "Add a source" },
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
  assert.deepEqual(created.layout, {
    ...layout, agentAvatars: { rep: { icon: "shift", color: "#c4ee85" } },
  });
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
  assert.deepEqual(
    calls.map((call) => call.body),
    [{ action: "doctor", workspace: "demo" }],
  );
});

test("workspace edits keep IDs, unknown layout and other workspaces intact", async () => {
  const original = {
    version: 1,
    workspaces: [
      { id: "other", name: "Other", logo: "film", factories: [], boards: [] },
      {
        id: "demo",
        name: "Demo",
        logo: "gate",
        boards: [{ id: "inbox", name: "Inbox" }],
        factories: [
          {
            id: "support",
            name: "Support",
            layout: { future: { text: "preserve me" } },
            agents: [{ id: "worker", name: "Worker", watches: ["inbox"] }],
          },
        ],
      },
    ],
  };
  let config = original;
  const { client, calls } = fixture((command) => {
    if (!command) return { config };
    assert.equal(command.action, "save");
    assert.deepEqual(command.base, config);
    config = command.config;
    return { config };
  });

  const demo = client.workspace("demo");
  // Untyped JS callers can pass extra fields. Only apply supported edits.
  const renamed = await demo.update({
    name: "Pilot",
    id: "other",
    users: [{ email: "private@example.com" }],
    boards: [],
    factories: [],
  });
  assert.deepEqual(renamed, { ...original.workspaces[1], name: "Pilot" });
  assert.deepEqual(await demo.update({ logo: "wave" }), {
    ...renamed,
    logo: "wave",
  });
  const cleared = await demo.update({ logo: null });
  assert.equal("logo" in cleared, false);
  assert.equal("logo" in calls.at(-1).body.config.workspaces[1], false);
  assert.equal(cleared.name, "Pilot");
  assert.deepEqual(config.workspaces[0], original.workspaces[0]);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "POST", "GET", "POST", "GET", "POST"],
  );
  await assert.rejects(
    client.workspace("missing").update({ name: "Oops" }),
    /Unknown workspace/,
  );
  assert.equal(calls.at(-1).method, "GET");
});

test("createWorkspace includes the logo and a stale workspace update fails once", async () => {
  const workspace = { id: "demo", name: "Demo", logo: "spark" };
  const { client, calls } = fixture((command, n) => {
    if (!command)
      return { config: { version: 1, workspaces: n === 1 ? [] : [workspace] } };
    if (n === 2) return { config: command.config };
    return Response.json({ error: "Factory changed on disk" }, { status: 400 });
  });
  assert.deepEqual(await client.createWorkspace(workspace), workspace);
  await assert.rejects(
    client.workspace("demo").update({ logo: "layers", name: "Support" }),
    /changed on disk/,
  );
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.at(-1).body.config.workspaces, [
    { ...workspace, logo: "layers", name: "Support" },
  ]);
});

test("session credentials stay in memory and state validators never cross logins", async () => {
  const key = "b".repeat(64);
  const hits = [];
  const client = new Factory({
    fetch: async (url, options) => {
      const path = new URL(url).pathname;
      const request = options.body && JSON.parse(options.body);
      const headers = new Headers(options.headers);
      hits.push({
        path,
        action: request?.action,
        authenticated: headers.get("authorization") === "Bearer " + key,
        conditional: headers.has("if-none-match"),
      });
      if (path === "/api/v1/session") {
        if (request?.action === "logout") return Response.json({ user: null });
        return Response.json(
          { user: { name: "Ada" } },
          {
            headers: {
              "Set-Cookie":
                "factory_session_4141=" +
                key +
                "; HttpOnly; SameSite=Strict; Path=/api/v1",
            },
          },
        );
      }
      return Response.json({ tasks: [] }, { headers: { ETag: 'W/"state"' } });
    },
  });
  await client.state();
  await client.login({
    email: "ada@example.org",
    password: crypto.randomUUID(),
  });
  assert.ok(!JSON.stringify(client).includes(key));
  await client.state();
  await client.state();
  await client.logout();
  await client.state();
  assert.deepEqual(
    hits.map((h) => h.authenticated),
    [false, false, true, true, true, false],
  );
  assert.deepEqual(
    hits.map((h) => h.conditional),
    [false, false, false, true, false, false],
  );
  assert.deepEqual(
    hits.filter((h) => h.path === "/api/v1/session").map((h) => h.action),
    ["login", "logout"],
  );
});

test("non-JSON error pages cannot echo submitted sign-in or invite data", async () => {
  const client = new Factory({
    fetch: async () => new Response("private details", { status: 400 }),
  });
  await assert.rejects(
    client.login({ email: "x@example.org", password: crypto.randomUUID() }),
    /invalid JSON/,
  );
  await assert.rejects(
    client.workspace("test").invite("x@example.org", "viewer"),
    /invalid JSON/,
  );
});

test("new avatar choices match chat and use all 56 presets before repeating", () => {
  const factory = {
    id: "sales",
    name: "Sales",
    agents: [],
    layout: { agentAvatars: {} },
  };
  assert.equal(agentIcons.length, 8);
  assert.equal(Object.keys(agentColors).length, 7);
  assert.deepEqual(suggestAgentAvatar("demo", factory, "rep"), {
    icon: "shift",
    color: agentColors.Lime,
  });
  const used = new Set();
  for (let n = 0; n < 57; n++) {
    const id = n ? "rep-" + n : "rep";
    const avatar = suggestAgentAvatar("demo", factory, id);
    assert.deepEqual(avatar, suggestAgentAvatar("demo", factory, id));
    const key = avatar.icon + avatar.color;
    assert.equal(used.has(key), n === 56);
    used.add(key);
    factory.agents.push({ id, name: id });
    factory.layout.agentAvatars[id] = avatar;
  }
});

test("avatar edits keep foreign layout fields and validate before saving", async () => {
  const factory = {
    id: "sales",
    name: "Sales",
    agents: [{ id: "rep", name: "Rep" }],
    layout: {
      future: 1,
      agentAvatars: { rep: { extra: 23 }, other: { icon: "future" } },
    },
  };
  let config = {
    version: 1,
    workspaces: [{ id: "demo", name: "Demo", factories: [factory] }],
  };
  const { client, calls } = fixture((body) => {
    if (body) config = body.config;
    return { config };
  });
  const workspace = client.workspace("demo");
  assert.deepEqual(agentAvatar(factory, "rep"), {
    icon: "gable",
    color: agentColors.Mint,
  });
  await workspace.createAgent(
    "sales",
    { id: "ops", name: "Ops" },
    { icon: "pip", color: "#123456" },
  );
  const saved = await workspace.setAgentAvatar("sales", "rep", {
    icon: "bud",
    color: "#ABC123",
  });
  assert.deepEqual(saved.factories[0].layout, {
    future: 1,
    agentAvatars: {
      rep: { extra: 23, icon: "bud", color: "#abc123" },
      other: { icon: "future" },
      ops: { icon: "pip", color: "#123456" },
    },
  });
  const reset = await workspace.setAgentAvatar("sales", "rep", null);
  assert.deepEqual(reset.factories[0].layout.agentAvatars.rep, { extra: 23 });
  assert.deepEqual(agentAvatar(reset.factories[0], "rep"), {
    icon: "gable",
    color: agentColors.Mint,
  });
  await assert.rejects(
    workspace.setAgentAvatar("sales", "missing", null),
    /Unknown agent/,
  );
  await assert.rejects(
    workspace.setAgentAvatar("sales", "rep", {
      icon: "constructor",
      color: "#abcdef",
    }),
    FactoryError,
  );
  await assert.rejects(
    workspace.setAgentAvatar("sales", "rep", {
      icon: "bud",
      color: "url(bad)",
    }),
    FactoryError,
  );
  config.workspaces[0].factories[0].layout.agentAvatars = [];
  await assert.rejects(
    workspace.setAgentAvatar("sales", "rep", null),
    /agentAvatars/,
  );
  assert.equal(calls.filter((c) => c.body).length, 3);
});

test("comment helpers preserve unrecognized layout data and reject ambiguous edits", async () => {
  const future = { id: "external", type: "foreign" };
  const original = {
    id: "ask",
    x: 12,
    y: 9,
    text: "Who reviews this?",
    created: 42,
    author: "Sam",
    target: "agent:removed",
    resolved: false,
    future: { a: 1 },
  };
  const layout = { comments: [null, future, original], other: ["keep"] };
  let config = {
    version: 1,
    workspaces: [
      {
        id: "demo",
        name: "Demo",
        factories: [{ id: "sales", name: "Sales", agents: [], layout }],
      },
    ],
  };
  const { client, calls } = fixture((body) => {
    if (body) {
      assert.deepEqual(body.base, config);
      config = body.config;
    }
    return { config };
  });
  const ws = client.workspace("demo");
  assert.deepEqual(await ws.comments("sales"), [original]);
  const resolved = await ws.resolveComment("sales", "ask");
  assert.deepEqual(resolved, { ...original, resolved: true });
  assert.deepEqual(await ws.reopenComment("sales", "ask"), original);
  assert.deepEqual(await ws.deleteComment("sales", "ask"), original);
  const saved = config.workspaces[0].factories[0].layout;
  assert.deepEqual(saved, { other: ["keep"], comments: [null, future] });
  await assert.rejects(ws.resolveComment("sales", "ask"), /Unknown comment/);
  await assert.rejects(
    ws.addComment("sales", { id: "external", text: "test" }),
    /unused/,
  );
  for (const invalid of [
    { id: "No Spaces" },
    { text: " " },
    { text: "😀".repeat(4001) },
    { author: "a".repeat(129) },
    { x: Infinity },
    { target: "agent:removed" },
  ]) {
    await assert.rejects(
      ws.addComment("sales", { text: "test", ...invalid }),
      FactoryError,
    );
  }
  saved.comments = [original, original];
  await assert.rejects(ws.deleteComment("sales", "ask"), /ambiguous/);
  saved.comments = {};
  await assert.rejects(
    ws.addComment("sales", { text: "keep" }),
    /comments array/,
  );
  assert.equal(calls.filter((c) => c.body).length, 3);
});

test("a stale comment save is never replayed", async () => {
  const config = {
    version: 1,
    workspaces: [
      {
        id: "demo",
        name: "Demo",
        factories: [{ id: "sales", name: "Sales", layout: null }],
      },
    ],
  };
  const { client, calls } = fixture((body) =>
    body
      ? Response.json({ error: "Factory changed on disk" }, { status: 400 })
      : { config },
  );
  await assert.rejects(
    client.workspace("demo").addComment("sales", { text: "Draft" }),
    /changed on disk/,
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body.base, config);
});

test("comment threads preserve foreign reply metadata and reject ambiguous edits", async () => {
  const old = {
    id: "one",
    author: "A",
    text: "Question",
    created: 2,
    extra: "kept",
  };
  const future = { kind: "future", id: "reserved" };
  const original = {
    id: "ask",
    text: "Title",
    author: "R",
    created: 1,
    x: 5,
    y: 6,
    resolved: false,
    replies: [null, future, old],
    data: "future",
  };
  const layout = { comments: [original] };
  let config = {
    version: 1,
    workspaces: [
      {
        id: "demo",
        name: "Demo",
        factories: [{ id: "sales", name: "Sales", layout }],
      },
    ],
  };
  const { client, calls } = fixture((body) => {
    if (body) {
      assert.deepEqual(body.base, config);
      config = body.config;
    }
    return { config };
  });
  const ws = client.workspace("demo");
  const revised = await ws.editComment("sales", "ask", "Revision", "one");
  assert.deepEqual(revised.replies, [{ ...old, text: "Revision" }]);
  const raw = () => config.workspaces[0].factories[0].layout.comments[0];
  assert.deepEqual(raw().replies, [null, future, { ...old, text: "Revision" }]);
  assert.equal(raw().data, "future");
  const reply = await ws.replyComment("sales", "ask", { text: "New reply" });
  assert.equal(reply.replies.length, 2);
  assert.equal(reply.replies[1].author, "SDK");
  assert.match(reply.replies[1].id, /^reply-/);
  assert.equal(raw().replies.length, 4);
  for (const input of [
    { id: "one" },
    { id: "reserved" },
    { text: " " },
    { author: "A".repeat(129) },
    { text: "📌".repeat(4001) },
  ]) {
    await assert.rejects(
      ws.replyComment("sales", "ask", { text: "New reply", ...input }),
      FactoryError,
    );
  }
  await assert.rejects(ws.editComment("sales", "ask", "   "), FactoryError);
  await assert.rejects(
    ws.moveComment("sales", "ask", { x: NaN, y: 0 }),
    FactoryError,
  );
  await assert.rejects(
    ws.moveComment("sales", "ask", { x: 1, y: 2, target: "agent:someone" }),
    FactoryError,
  );
  raw().replies.push(old);
  await assert.rejects(
    ws.editComment("sales", "ask", "Can't pick", "one"),
    /unique/,
  );
  raw().replies = { format: "unknown" };
  await assert.rejects(
    ws.replyComment("sales", "ask", { text: "Keep all" }),
    /replies array/,
  );
  await ws.editComment("sales", "ask", "New title");
  assert.deepEqual(raw().replies, { format: "unknown" });
  assert.equal(calls.filter((c) => c.body).length, 3);
});

test("chat permissions apply only to the send that requests them", async () => {
  const { client, calls } = fixture(() => ({ turns: [] }));
  const send = { operation: "send", text: "Advise", provider: "codex", model: "default" };
  for (const permission of ["plan_only", "ask_first", "auto_accept_edits", "auto_apply"]) {
    await client.chat("demo", { ...send, permission });
    assert.deepEqual(calls.at(-1).body, {
      action: "chat", workspace: "demo", request: { ...send, permission },
    });
  }
  await client.chat("demo", send);
  assert.deepEqual(calls.at(-1).body.request, send);
});

test("workspace agent connections default to status and bind operations to the workspace", async () => {
  const { client, calls } = fixture(() => ({ connected: false }));
  const content = client.workspace("content");
  await content.agentConnection("cursor");
  assert.deepEqual(calls[0].body, { action: "agent_connection", workspace: "content", provider: "cursor", operation: "status" });
  for (const operation of ["connect", "refresh", "disconnect"]) {
    await content.agentConnection("orca", operation);
    assert.deepEqual(calls.at(-1).body, { action: "agent_connection", workspace: "content", provider: "orca", operation });
  }
});

test("T3 Connect operations stay scoped to the selected workspace", async () => {
  const state = { connected: false, environments: [], connections: [] };
  const { client, calls } = fixture(() => state);
  const content = client.workspace("content");
  assert.deepEqual(await content.t3(), state);
  assert.deepEqual(calls[0].body, { action: "t3", workspace: "content", operation: "status" });
  for (const request of [
    { operation: "connect", connection: "Studio Mac", url: "https://example.org/mcp" },
    { operation: "refresh", connection: "Studio Mac" },
    { operation: "disconnect", connection: "Studio Mac" },
    { operation: "connect", url: "https://example.org/mcp" },
    { operation: "refresh" },
    { operation: "disconnect" },
  ]) {
    await content.t3({ ...request, workspace: "unrelated", action: "run" });
    assert.deepEqual(calls.at(-1).body, { ...request, workspace: "content", action: "t3" });
  }
});


test("T3 agent settings store catalog IDs without switching the agent on", () => {
  const selection = t3Selection({
    environment: "env", project: "repo", provider: "custom:account", model: "org/model",
  });
  assert.deepEqual(selection, {
    environment: "env", repo: "repo", provider: "t3-connect", model: '["custom:account","org/model"]',
  });
});

test("T3 selection includes an explicit approval mode", () => {
  assert.equal(t3Selection({
    environment: "mac", project: "docs", provider: "claude", model: "opus", runtimeMode: "auto-accept-edits",
  }).runtimeMode, "auto-accept-edits");
});

function agentCloneFixture() {
  const source = {
    id: "writer", name: "Writer", provider: "t3-connect", enabled: true,
    instructions: "Write a post", repo: "docs", environment: "dev",
    model: '["codex","model"]', runtimeMode: "auto", autoSettle: false,
    agentRouting: true, watches: ["ideas"], outputs: ["posts"],
    triggers: [
      { id: "daily", kind: "schedule", cron: "0 10 * * *", enabled: true },
      { id: "incoming", kind: "webhook", secret_env: "FACTORY_HOOK_NEWS", enabled: true },
    ],
  };
  const layout = {
    agentAvatars: { writer: { icon: "shift", color: "#123abc", future: [1] } },
    positions: {
      "agent:writer": { x: 100, y: 200, future: "keep" },
    },
    future: { "x-test": true },
  };
  let config = {
    version: 1,
    workspaces: [
      {
        id: "demo", name: "Demo",
        boards: [{ id: "ideas", triggers: [{ id: "copy-daily" }] }, { id: "posts" }],
        factories: [
          { id: "sales", name: "Sales", agents: [source], layout },
          { id: "other", name: "Other", agents: [{ id: "rep", triggers: [{ id: "copy-daily-2" }] }] },
        ],
      },
      { id: "private", factories: [{ id: "sales", agents: [{ id: "copy" }] }] },
    ],
  };
  const original = structuredClone(config);
  const { client, calls } = fixture((body) => {
    if (body) {
      assert.equal(body.action, "save");
      assert.deepEqual(body.base, config);
      config = body.config;
    }
    return { config, tasks: [{ id: "history", agent: "writer" }] };
  });
  return { workspace: client.workspace("demo"), calls, original, current: () => config };
}

test("clones preserve settings and appearance and start disabled with no board connections", async () => {
  const { workspace, original, current } = agentCloneFixture();
  const copy = await workspace.cloneAgent("sales", "writer", { id: "copy", name: "Copy", x: -25, y: 80 });
  const [source] = original.workspaces[0].factories[0].agents;
  const [factory, other] = current().workspaces[0].factories;
  assert.deepEqual(copy, {
    ...source, id: "copy", name: "Copy", enabled: false, watches: [], outputs: [],
    triggers: [
      { ...source.triggers[0], id: "copy-daily-3", enabled: false },
      { ...source.triggers[1], id: "copy-incoming", enabled: false },
    ],
  });
  assert.deepEqual(factory.layout.positions["agent:copy"], { x: -25, y: 80 });
  assert.deepEqual(factory.layout.agentAvatars.copy, factory.layout.agentAvatars.writer);
  assert.deepEqual(factory.layout.future, { "x-test": true });
  assert.deepEqual(other, original.workspaces[0].factories[1]);
  assert.deepEqual(current().workspaces[1], original.workspaces[1]);
  assert.deepEqual(factory.agents[0], source);
  assert.deepEqual(factory.agents[1], copy);
  assert.ok(!("tasks" in current()));
  const long = await workspace.cloneAgent("sales", "writer", { id: "a".repeat(96), name: "Another", x: 0, y: 0 });
  assert.equal(new Set(long.triggers.map((t) => t.id)).size, 2);
  assert.ok(long.triggers.every((t) => t.id.length <= 96 && !t.enabled));
});

test("cloning rejects invalid placement, cross-factory IDs and unsafe layout edits before save", async () => {
  const { workspace, current, calls } = agentCloneFixture();
  const copy = { id: "copy", name: "Copy", x: 0, y: 0 };
  const clone = (input) => workspace.cloneAgent("sales", "writer", { ...copy, ...input });
  await assert.rejects(clone({ id: "rep" }), /unused agent ID/);
  await assert.rejects(clone({ id: "invalid id" }), /lowercase/);
  await assert.rejects(clone({ x: Infinity }), /finite/);
  await assert.rejects(clone({ name: "   " }), /name/);
  const layout = current().workspaces[0].factories[0].layout;
  layout.agentAvatars = [];
  await assert.rejects(clone({}), /agentAvatars/);
  layout.positions = 23;
  await assert.rejects(clone({}), /positions/);
  assert.ok(calls.every(({ body }) => !body));
});

test("loginCli requests a native sign-in without handling credentials", async () => {
  const { client, calls } = fixture(() => ({ started: true }));
  for (const name of ["codex", "claude"]) {
    assert.equal((await client.loginCli(name)).started, true);
    assert.deepEqual(calls.at(-1).body, { action: "login_cli", client: name });
  }
});

test("installCli requests only the selected host CLI", async () => {
  const { client, calls } = fixture(() => ({ installed: false }));
  for (const name of ["codex", "claude"]) {
    assert.equal((await client.installCli(name)).installed, false);
    assert.deepEqual(calls.at(-1).body, { action: "install_cli", client: name });
  }
});

test("workspace metrics preserve record, increment and retry keys", async () => {
  const { client, calls } = fixture(() => ({ metrics: [] }));
  const ws = client.workspace("site");
  const record = { operation: "record", id: "clicks", value: 102, key: "clicks:week1", createOnly: true };
  const increment = { operation: "increment", id: "pages", key: "published:about" };
  await ws.metrics();
  await ws.metrics(record);
  await ws.metrics(increment);
  assert.deepEqual(calls.map(({body}) => body), [{operation: "list"}, record, increment].map(
    (request) => ({action: "metrics", workspace: "site", request}),
  ));
});

test("metric links require one reporting agent in the selected factory", async () => {
  const { workspace, current, calls } = agentCloneFixture();
  const card = { metric: "clicks", label: "Clicks", x: 0, y: 0, display: "chart" };
  const link = { ...card, agentId: "writer", operation: "increment", guidance: "Only verified clicks" };
  const save = (options) => workspace.setMetricWidget("sales", "traffic", { ...card, ...options });
  await assert.rejects(save({ agentId: "rep" }), /agent in this factory/);
  await assert.rejects(save({ operation: "increment" }), /Choose an agent/);
  await assert.rejects(save({ guidance: "Check GSC" }), /Choose an agent/);
  await assert.rejects(save({ ...link, operation: "set" }), /record or increment/);
  await assert.rejects(save({ ...link, guidance: "x".repeat(501) }), /500 characters/);
  assert.equal(calls.filter((c) => c.body).length, 0);
  await save(link);
  await assert.rejects(workspace.setMetricWidget("sales", "traffic-2", link), /already records/);
  const stored = () => current().workspaces[0].factories[0].layout.annotations[0];
  assert.deepEqual(stored(), { ...link, type: "metric", id: "traffic" });
  stored().futureData = { keep: true };
  await save({ agentId: "writer" });
  assert.deepEqual(stored(), { ...card, agentId: "writer", type: "metric", id: "traffic", futureData: { keep: true } });
  await save({});
  assert.deepEqual(stored(), { ...card, type: "metric", id: "traffic", futureData: { keep: true } });
  await workspace.setMetricWidget("sales", "traffic-2", link);
});

test("replacements send a scoped failure revision and omit task data", async () => {
  const { client, calls } = fixture(() => draft);
  const ws = client.workspace("demo");
  const source = { ...draft, status: "failed", error: "keep private" };
  await ws.run("writer", "new", { source });
  await ws.enqueue("ideas", "new", { source });
  const expected = { workspace: "demo", input: "new", source: { id: draft.id, version: draft.version } };
  assert.deepEqual(calls.map((call) => call.body), [
    { ...expected, action: "run", agent: "writer" },
    { ...expected, action: "enqueue", board: "ideas" },
  ]);
  const other = client.workspace("other");
  await assert.rejects(other.run("writer", "new", { source }), /another workspace/);
  await assert.rejects(other.enqueue("ideas", "new", { source }), /another workspace/);
  assert.equal(calls.length, 2);
});
