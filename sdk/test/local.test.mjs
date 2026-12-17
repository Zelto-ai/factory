import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { Factory, agentAvatar, suggestAgentAvatar } from "@zelto/factory";
import { support } from "../examples/support.ts";

async function server(t, authenticated = false, environment = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "factory-sdk-"));
  await writeFile(
    join(cwd, "factory.yaml"),
    "version: 1\nworkspaces: [{id: test, name: Test}]\n",
  );
  const bin = resolve(process.env.FACTORY_BIN ?? "../target/debug/factory");
  const args = ["serve", "--port", "0"];
  if (!authenticated) args.push("--local-no-auth");
  const child = spawn(bin, args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: cwd, ...environment },
  });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed.catch(() => {});
    await rm(cwd, { recursive: true, force: true });
  });
  const stderr = createInterface({ input: child.stderr });
  const [line] = await Promise.race([
    once(stderr, "line"),
    closed.then(() => {
      throw Error("Factory exited before startup");
    }),
  ]);
  const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url, line);
  return authenticated ? url : new Factory({ baseUrl: url });
}

test("removing an agent detaches only unused channels from that canvas", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  await ws.createBoard({ id: "shared", name: "Shared" });
  await ws.createBoard({ id: "reports", name: "Reports" });
  await ws.createFactory({ id: "sales", name: "Sales" });
  for (const id of ["analyst", "writer"]) {
    await ws.createAgent("sales", {
      id, name: id, provider: "mock", instructions: "Review {{input}}",
      watches: ["shared"], outputs: id === "analyst" ? ["reports"] : [],
    });
  }
  await assert.rejects(ws.removeAgent("other", "analyst"));
  assert.deepEqual(await ws.removeAgent("sales", "analyst", { detachBoards: true }), {
    removed: "analyst", detached: ["reports"],
  });
  const { config } = await client.state();
  const [workspace] = config.workspaces;
  assert.deepEqual(workspace.boards.map((b) => b.id), ["shared", "reports"]);
  const [sales] = workspace.factories;
  assert.deepEqual(sales.agents.map((a) => a.id), ["writer"]);
  assert.deepEqual(sales.agents[0].watches, ["shared"]);
  assert.equal(sales.layout?.agentAvatars?.analyst, undefined);
});

test(
  "compiled SDK operates real Rust workers on an isolated configuration",
  { timeout: 25_000 },
  async (t) => {
    const client = await server(t);
    const { config } = await client.state();
    assert.deepEqual(await client.validate(config), { valid: true });
    assert.equal((await client.schema()).title, "Config");
    assert.equal(
      (await client.preview("0 9 * * 1-5", "America/Los_Angeles")).length,
      5,
    );
    const result = await support(client);
    assert.match(result.output, /Safari/);
    assert.equal(result.factory, "engineering");
    await assert.rejects(client.save(config, config), /changed on disk/);

    const test = client.workspace("test");
    assert.deepEqual(await test.pause(), { paused: true });
    const report = await test.doctor();
    assert.equal(report.workspace, "test");
    assert.ok(report.checks.some((check) => check.level === "warning"));
    assert.deepEqual(await test.tasks(), []);
    await assert.rejects(client.workspace("missing").doctor(), /workspace/i);
    await test.createBoard({ id: "inbox", name: "Inbox" });
    await test.createBoard({ id: "drafts", name: "Drafts" });
    assert.equal((await test.setBoardReview("drafts", true)).review, true);
    await test.createFactory({ id: "auth", name: "Authentication" });
    await assert.rejects(
      test.createAgent("auth", {
        id: "obsolete",
        name: "Obsolete",
        instructions: "Draft",
        outputs: ["drafts"],
        approval: true,
      }),
      /legacy approval|review: true/,
    );
    await assert.rejects(
      test.createAgent("auth", { id: "old", name: "Old", provider: "manual" }),
      /retired manual provider/,
    );
    const agent = await test.createAgent("auth", {
      id: "reviewer",
      name: "Reviewer",
      provider: "mock",
      watches: ["inbox"],
      instructions: "Review {{input}}",
      outputs: ["drafts"],
      triggers: [
        { kind: "schedule", id: "daily", cron: "0 8 * * *", enabled: false },
      ],
    });
    assert.equal(agent.triggers[0].timezone, "UTC");
    assert.equal(await test.simulate("reviewer", "sample"), "Review sample");
    const queued = await test.enqueue("inbox", "A", { key: "case-42" });
    assert.equal(
      (await test.enqueue("inbox", "A", { key: "case-42" })).id,
      queued.id,
    );
    assert.equal((await test.tasks()).length, 1);
    assert.deepEqual(await test.resume(), { paused: false });
    const first = await client.waitFor(queued);
    // Changing the policy leaves existing channel reviews intact.
    assert.equal((await test.setBoardReview("drafts", false)).review, undefined);
    assert.equal(first.status, "completed");
    const [held] = await test.tasks("drafts");
    assert.equal(held.parent, first.id);
    assert.equal(held.status, "review");
    assert.equal(held.output, "Review A");
    await assert.rejects(client.changes(held, "Please revise"));
    assert.equal((await client.reject(held, "Rewrite")).status, "rejected");
    await assert.rejects(client.approve(held), /Task has changed/);
    const revised = await client.waitFor(await test.enqueue("inbox", "Revised"));
    assert.equal(revised.status, "completed");
    const next = (await test.tasks("drafts")).find((task) => task.parent === revised.id);
    assert.equal(next.status, "queued");
    assert.equal(next.input, "Review Revised");
    await test.createAgent("auth", {
      id: "missing",
      name: "Missing",
      provider: "unavailable",
      instructions: "noop",
    });
    const failed = await client.waitFor(
      await test.run("missing", "Test failure"),
    );
    assert.equal(failed.status, "failed");
    const retried = await client.waitFor(await client.retry(failed));
    assert.equal(retried.attempt, 2);
    assert.equal(retried.status, "failed");
    await assert.rejects(client.acknowledge(failed));
    await assert.rejects(test.run("reviewer", "wrong destination", { source: retried }));
    assert.ok(!(await client.task(retried)).acknowledged);
    const replacement = await test.run("missing", "updated input", { source: retried });
    assert.equal(replacement.replaces, retried.id);
    assert.equal((await client.task(retried)).acknowledged, true);
    const nextFailure = await client.waitFor(replacement);
    assert.equal(nextFailure.status, "failed");
    const cleared = await client.acknowledge(nextFailure);
    assert.equal(cleared.acknowledged, true);
    assert.equal(cleared.status, "failed");
    assert.equal((await client.task(nextFailure)).acknowledged, true);
  },
);

test(
  "two approvals gate a content handoff without publishing",
  { timeout: 25000 },
  async (t) => {
    const client = await server(t);
    const starter = await client.template("content");
    assert.equal((await client.state()).config.workspaces.length, 1);
    assert.equal(starter.id, "content");
    assert.equal(starter.factories.length, 2);
    for (const { agents } of starter.factories) {
      for (const agent of agents) {
        assert.equal(agent.provider, "mock");
        assert.equal(Object.hasOwn(agent, "approval"), false);
        assert.ok(agent.triggers.every((trigger) => !trigger.enabled));
      }
    }
    assert.deepEqual(
      starter.boards.filter((b) => b.review).map((b) => b.id),
      ["briefs", "recording"],
    );
    await client.createWorkspace({ ...starter, id: "video", name: "Video" });
    const ws = client.workspace("video");
    const topic = await ws.enqueue("topics", "Three deliveries, one ticket");
    assert.equal((await client.waitFor(topic)).status, "completed");
    const [brief] = await ws.tasks("briefs");
    assert.equal(brief.status, "review");
    assert.equal(brief.parent, topic.id);
    assert.equal(brief.agent, "");
    assert.equal((await ws.tasks("recording")).length, 0);
    const released = await client.approve(brief, "How the inbox handles retries");
    assert.equal(released.id, brief.id);
    const script = await client.waitFor(released);
    assert.equal(script.status, "completed");
    assert.equal(script.input, "How the inbox handles retries");
    const [review] = await ws.tasks("recording");
    assert.equal(review.status, "review");
    assert.equal(review.output, script.output);
    const recording = await client.approve(review, "How many tickets arrived? Just one.");
    assert.equal(recording.id, review.id);
    assert.equal((await ws.tasks("recording")).length, 1);
    assert.equal(recording.input, "How many tickets arrived? Just one.");
    assert.equal(recording.parent, script.id);
    assert.equal(recording.status, "queued");
    assert.equal((await client.workspace("test").tasks()).length, 0);
  },
);

test("workspace branding round-trips through Rust and survives invalid edits", async (t) => {
  const client = await server(t);
  const pilot = await client.createWorkspace({
    id: "pilot",
    name: "Pilot",
    logo: "orbit",
    boards: [{ id: "inbox", name: "Inbox" }],
    factories: [
      { id: "support", name: "Support", layout: { future: ["keep"] } },
    ],
  });
  assert.equal(pilot.logo, "orbit");
  const ws = client.workspace("pilot");
  const logo =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQjtz2HwAD5wIqntaT4gAAAABJRU5ErkJggg==";
  const updated = await ws.update({ name: "Support pilot", logo });
  assert.deepEqual(updated, { ...pilot, name: "Support pilot", logo });
  await assert.rejects(ws.update({ logo: "data:image/png;base64,broken" }));
  const { config } = await client.state();
  assert.deepEqual(
    config.workspaces.find((w) => w.id === "pilot"),
    updated,
  );
  const cleared = await ws.update({ logo: null });
  assert.equal(cleared.logo, undefined);
  assert.equal(cleared.name, "Support pilot");
  assert.deepEqual(cleared.factories, pilot.factories);
  assert.deepEqual(cleared.boards, pilot.boards);
});

test(
  "authenticated clients isolate workspaces and observe live access changes",
  { timeout: 30000 },
  async (t) => {
    const baseUrl = await server(t, true);
    const owner = new Factory({ baseUrl });
    const member = new Factory({ baseUrl });
    assert.equal((await owner.session()).initialized, false);
    await assert.rejects(owner.state(), { status: 401 });
    const ownerAccount = {
      name: "Owner",
      email: "owner@example.org",
      password: crypto.randomUUID(),
    };
    const userAccount = {
      email: "user@example.org",
      password: crypto.randomUUID(),
    };
    const key = { workspace: "test", board: "inbox" };
    const start = {
      operation: "start", ...key, scope: "acme", remote: "General", channel: "issues",
    };
    const status = { operation: "status", ...key };
    const stop = { operation: "stop", ...key };
    await assert.rejects(owner.listener(status), { status: 401 });
    const initial = await owner.setup(ownerAccount);
    const hermes = await owner.workspace("test").agentConnection("hermes");
    assert.equal(hermes.connected, false);
    assert.equal(hermes.available, false);
    await assert.rejects(owner.agentConnection("test", "hermes", "connect"), /FACTORY_HERMES/);
    await assert.rejects(owner.agentConnection("missing", "cursor"), /workspace/i);
    const t3 = await owner.t3("test");
    assert.equal(t3.connected, false);
    assert.deepEqual(t3.environments, []);
    assert.deepEqual(t3.connections, []);
    await assert.rejects(owner.t3("missing"), /workspace/i);
    assert.equal((await owner.listener(status)).state, "stopped");
    assert.equal((await owner.listener(stop)).running, false);
    const update = await owner.updates({ operation: "mode", mode: "notify" });
    assert.equal(update.mode, "notify");
    assert.equal(update.version, (await owner.state()).version);
    assert.equal((await owner.updates()).available, false);
    // Invalid local input must fail before adapter setup or network access.
    await assert.rejects(owner.listener(start), /input board/);
    assert.ok(initial.user.owner);
    assert.deepEqual(await owner.chat("test",{operation:"list"}), {threads:[]});
    const preview = await owner.boardSync({operation:"create",scope:"acme",remote:"General",channel:"issues",provider:"linear",connector:"linear/acme"});
    assert.equal(preview.result,"preview");
    assert.equal(preview.plan.connect.connector,"linear/acme");
    const [profile] = Object.values((await owner.connection()).mcpServers);
    assert.equal(profile.args.at(-1), "--read-only");
    const ws = owner.workspace("test");
    await owner.createWorkspace({ id: "private", name: "Private" });
    const privateWs = owner.workspace("private");
    const revoked = await ws.invite(userAccount.email, "editor");
    const { invites } = await ws.members();
    assert.equal(invites.length, 1);
    assert.equal("token" in invites[0], false);
    assert.deepEqual(await ws.revoke(invites[0].id), { ok: true });
    await assert.rejects(
      member.accept({ ...revoked, ...userAccount, name: "Alex" }),
    );
    const invitation = await ws.invite(userAccount.email, "viewer");
    const joined = await member.accept({
      ...invitation,
      ...userAccount,
      name: "Alex",
    });
    assert.equal(joined.user.roles.test, "viewer");
    for (const request of [status, start, stop]) {
      await assert.rejects(member.listener(request), { status: 403 });
    }
    assert.ok(!joined.user.owner);
    await assert.rejects(member.chat("test",{operation:"list"}), {status:403});
    await assert.rejects(member.chat("test",{operation:"send",text:"should be denied",provider:"codex",model:"default"}), {status:403});
    await assert.rejects(member.agentGrants("test"), {status:403});
    await assert.rejects(member.grantAgent("test","writer","bad",true), {status:403});
    await assert.rejects(member.revokeAgent("test","writer"), {status:403});
    await assert.rejects(member.boardSync({operation:"status"}), {status:403});
    await assert.rejects(member.boardSync({operation:"inspector_status"}), {status:403});
    await assert.rejects(member.boardSync({operation:"inspector_stop"}), {status:403});
    await assert.rejects(member.boardSync({operation:"inspector", local:true}), {status:403});
    await assert.rejects(member.connection(), { status: 403 });
    await assert.rejects(member.workspace("test").agentConnection("cursor"), { status: 403 });
    await assert.rejects(member.workspace("test").agentConnection("orca", "connect"), { status: 403 });
    await assert.rejects(member.workspace("test").t3(), { status: 403 });
    await assert.rejects(member.workspace("test").t3({ operation: "disconnect", connection: "Studio Mac" }), { status: 403 });
    assert.deepEqual(
      (await member.state()).config.workspaces.map((w) => w.id),
      ["test"],
    );
    const shared = member.workspace("test");
    await assert.rejects(shared.members(), { status: 403 });
    await assert.rejects(shared.update({ name: "Renamed" }), { status: 403 });
    await assert.rejects(member.workspace("private").members(), {
      status: 403,
    });
    await ws.setRole(joined.user.id, "admin");
    assert.equal((await member.session()).user.roles.test, "admin");
    for (const request of [status, start, stop]) {
      await assert.rejects(member.listener(request), { status: 403 });
    }
    assert.equal(
      (await shared.update({ name: "Renamed", logo: "film" })).logo,
      "film",
    );
    assert.equal((await shared.members()).members.length, 2);
    assert.equal((await owner.state()).config.workspaces.length, 2);
    const additional = await privateWs.invite(userAccount.email, "editor");
    assert.equal((await member.logout()).user, null);
    await assert.rejects(member.state(), { status: 401 });
    await assert.rejects(
      member.accept({
        ...additional,
        ...userAccount,
        password: crypto.randomUUID(),
      }),
    );
    const accepted = await member.accept({ ...additional, ...userAccount });
    assert.equal(accepted.user.id, joined.user.id);
    await ws.removeMember(joined.user.id);
    assert.deepEqual(
      (await member.state()).config.workspaces.map((w) => w.id),
      ["private"],
    );
    await member.logout();
    assert.equal(
      (await member.login(userAccount)).user.roles.private,
      "editor",
    );
    assert.equal((await member.session()).user.id, joined.user.id);
    await assert.rejects(privateWs.removeMember(initial.user.id));
  },
);

test("board subscriptions track private reviews without granting access", async (t) => {
  const baseUrl = await server(t, true);
  const owner = new Factory({ baseUrl });
  const viewer = new Factory({ baseUrl });
  const { user } = await owner.setup({
    name: "Owner",
    email: "owner@example.org",
    password: crypto.randomUUID(),
  });
  const ws = owner.workspace("test");
  const board = await ws.createBoard({ id: "ideas", name: "Ideas", review: true });
  assert.equal(board.review, true);
  await ws.createFactory({
    id: "content",
    name: "Content",
    agents: [
      { id: "writer", name: "Writer", provider: "mock", instructions: "{{input}}", watches: ["ideas"] },
    ],
  });
  const invite = await ws.invite("reviewer@example.org", "viewer");
  const joined = await viewer.accept({
    ...invite,
    name: "Reviewer",
    email: "reviewer@example.org",
    password: crypto.randomUUID(),
  });
  const shared = viewer.workspace("test");
  const id = joined.user.id;
  await assert.rejects(shared.setBoardReview("ideas", false), { status: 403 });
  const held = await ws.enqueue("ideas", "Unedited");
  assert.equal(held.status, "review");
  assert.equal(held.agent, "");
  assert.deepEqual((await ws.reviews()).reviews, []);
  const subscribed = await ws.subscribe("ideas", id);
  assert.deepEqual(subscribed, { workspace: "test", board: "ideas", user: id, subscribed: true });
  assert.deepEqual(await shared.subscribe("ideas"), subscribed);
  assert.deepEqual((await shared.reviews()).reviews, [held]);
  assert.deepEqual((await ws.reviews()).subscriptions, []);
  assert.deepEqual((await ws.members()).subscriptions, [{ board: "ideas", user: id }]);
  await assert.rejects(ws.reviews(id));
  await assert.rejects(shared.unsubscribe("ideas", user.id));
  await assert.rejects(viewer.approve(held));
  await assert.rejects(owner.changes(held, "Please revise"));
  assert.equal((await ws.subscribe("ideas")).user, user.id);
  assert.deepEqual((await ws.reviews(user.id)).reviews, [held]);
  const queued = await owner.approve(held, "Reviewed idea");
  assert.equal(queued.id, held.id);
  assert.equal(queued.input, "Reviewed idea");
  assert.equal(queued.output, "");
  await assert.rejects(owner.approve(held));
  const completed = await owner.waitFor(queued);
  assert.equal(completed.status, "completed");
  assert.equal(completed.output, "Reviewed idea");
  const pending = await ws.enqueue("ideas", "Another idea");
  assert.deepEqual((await shared.reviews()).reviews, [pending]);
  assert.equal((await ws.unsubscribe("ideas", id)).subscribed, false);
  assert.equal((await shared.unsubscribe("ideas")).subscribed, false);
  assert.deepEqual((await shared.reviews()).reviews, []);
  assert.deepEqual((await ws.reviews()).reviews, [pending]);
  await owner.approve(pending, "Finished");
  assert.deepEqual((await ws.reviews()).reviews, []);
});

test("channel assignments enforce scope, roles and the reviewed revision", async (t) => {
  const baseUrl = await server(t, true);
  const owner = new Factory({ baseUrl });
  const editor = new Factory({ baseUrl });
  const { user } = await owner.setup({
    name: "Owner",
    email: "owner@example.org",
    password: crypto.randomUUID(),
  });
  const ws = owner.workspace("test");
  await ws.createBoard({ id: "ideas", name: "Ideas", review: true });
  await ws.createBoard({ id: "drafts", name: "Drafts", review: true });
  await ws.createFactory({
    id: "studio",
    name: "Studio",
    agents: [{ id: "writer", name: "Writer", provider: "mock", watches: ["ideas"], outputs: ["drafts"] }],
  });
  const email = "writer@example.org";
  const invitation = await ws.invite(email, "editor");
  const joined = await editor.accept({
    ...invitation, name: "Writer", email, password: crypto.randomUUID(),
  });
  const writer = joined.user.id;
  const team = editor.workspace("test");
  const draft = await ws.enqueue("ideas", "A pitch");
  const channels = await team.channels();
  assert.equal(channels.user, writer);
  assert.deepEqual(channels.subscriptions, []);
  assert.deepEqual(channels.available, [draft]);
  assert.ok(channels.members.some((m) => m.id === writer && m.name === "Writer"));
  await assert.rejects(team.pick({ ...draft, workspace: "other" }), /another workspace/);
  await assert.rejects(team.assign(draft, user.id));
  const picked = await team.pick(draft);
  assert.equal(picked.assignee, writer);
  assert.ok(picked.version > draft.version);
  assert.deepEqual((await ws.channels()).others, [picked]);
  assert.deepEqual((await team.channels()).assigned, [picked]);
  await assert.rejects(ws.pick(draft));
  await assert.rejects(owner.approve(picked));
  const open = await team.release(picked);
  assert.equal(open.assignee, undefined);
  await assert.rejects(ws.assign(picked, user.id));
  const assigned = await ws.assign(open, writer);
  assert.equal(assigned.assignee, writer);
  const queued = await editor.approve(assigned, "Edited pitch");
  assert.equal(queued.assignee, undefined);
  assert.equal((await owner.waitFor(queued)).status, "completed");
  const [pending] = await ws.tasks("drafts");
  assert.equal(pending.status, "review");
  assert.deepEqual((await team.channels()).available, [pending]);
  const mine = await ws.pick(pending);
  await assert.rejects(team.release(mine));
  const complete = await owner.approve(mine, "Done");
  assert.equal(complete.assignee, undefined);
  assert.deepEqual((await ws.channels()).assigned, []);
  assert.deepEqual((await team.channels()).others, []);
});

test("discussion separates task links, threads, filtering and paging from agent work", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  await ws.createBoard({ id: "notes", name: "Notes" });
  await ws.createBoard({ id: "other", name: "Other" });
  const task = await ws.enqueue("notes", "Check the title");
  const post = await ws.post("notes", "Ready to review", { key: "first", task: task.id });
  assert.equal(post.task, task.id);
  const retry = await ws.post("notes", "Ready to review", { key: "first", task: task.id });
  assert.equal(retry.id, post.id);
  await assert.rejects(ws.post("other", "Incorrect task", { task: task.id }));
  await assert.rejects(ws.post("other", "Incorrect thread", { thread: post.id }));
  const second = await ws.post("notes", "Second message");
  const reply = await ws.post("notes", "This is a reply", { thread: post.id });
  const page = await ws.messages("notes", { limit: 1 });
  assert.deepEqual(page.messages.map((m) => m.id), [second.id]);
  assert.ok(page.before);
  const older = await ws.messages("notes", { before: page.before, limit: 1 });
  assert.deepEqual(older.messages.map((m) => m.id), [post.id]);
  assert.equal(older.messages[0].replies, 1);
  assert.equal(older.before, null);
  const thread = await ws.messages("notes", { thread: post.id });
  assert.equal(thread.root.id, post.id);
  assert.deepEqual(thread.messages.map((m) => m.id), [reply.id]);
  const result = await ws.messages("notes", { search: "a reply" });
  assert.deepEqual(result.messages.map((m) => m.id), [reply.id]);
  const target = { board: "notes", id: post.id };
  const { message: edited } = await ws.discussion({
    ...target, operation: "edit", version: post.version, text: "Approved copy",
  });
  assert.equal(edited.text, "Approved copy");
  await assert.rejects(ws.discussion({ ...target, operation: "delete", version: post.version }));
  await ws.discussion({ ...target, operation: "follow", active: true });
  await ws.discussion({ ...target, operation: "label", label: "editorial", active: true });
  await ws.discussion({ ...target, operation: "pin", active: true });
  await ws.discussion({ ...target, operation: "react", emoji: "👍", active: true });
  const pinned = await ws.messages("notes", { pinned: true });
  assert.equal(pinned.messages.length, 1);
  const [current] = pinned.messages;
  assert.equal(current.id, post.id);
  assert.equal(current.following, true);
  assert.deepEqual(current.labels, ["editorial"]);
  assert.deepEqual(current.reactions, [{ emoji: "👍", count: 1, mine: true }]);
  const deleted = await ws.discussion({ ...target, operation: "delete", version: current.version });
  assert.equal(deleted.message.deleted, true);
  assert.equal(deleted.message.text, "");
  assert.deepEqual((await ws.messages("other")).messages, []);
  assert.deepEqual(await ws.tasks(), [task]);
});

test("discussion uses current membership, isolates unread state and denies viewer writes", async (t) => {
  const baseUrl = await server(t, true);
  const owner = new Factory({ baseUrl });
  const viewer = new Factory({ baseUrl });
  const setup = await owner.setup({
    name: "Owner", email: "owner@example.org", password: crypto.randomUUID(),
  });
  const ws = owner.workspace("test");
  await ws.createBoard({ id: "notes", name: "Notes" });
  const hidden = await owner.createWorkspace({
    id: "private", name: "Private", boards: [{ id: "notes", name: "Notes" }],
  });
  const privateWs = owner.workspace(hidden.id);
  await privateWs.post("notes", "Private draft");
  const email = "reader@example.org";
  const invite = await ws.invite(email, "viewer");
  const joined = await viewer.accept({ ...invite, name: "Reader", email, password: crypto.randomUUID() });
  const reader = viewer.workspace("test");
  const post = await ws.post("notes", "Public to the team");
  const page = await reader.messages("notes");
  assert.equal(page.user, joined.user.id);
  assert.equal(page.role, "viewer");
  assert.equal(page.latest, post.id);
  assert.equal(page.messages[0].author, setup.user.id);
  assert.equal(page.messages.length, 1);
  assert.equal(page.unread.notes, 1);
  await assert.rejects(viewer.workspace("private").messages("notes"), { status: 403 });
  await assert.rejects(reader.post("notes", "No permission"), { status: 403 });
  const read = await reader.discussion({ operation: "read", board: "notes", through: page.latest });
  assert.equal(read.message, null);
  assert.equal(read.read, page.latest);
  assert.equal((await reader.messages("notes")).unread.notes ?? 0, 0);
  await ws.setRole(joined.user.id, "editor");
  const reply = await reader.post("notes", "Reviewed", { thread: post.id });
  assert.equal(reply.author, joined.user.id);
  assert.equal((await ws.messages("notes")).messages[0].unread, 1);
  await assert.rejects(reader.discussion({
    operation: "edit", board: "notes", id: post.id, version: post.version, text: "Not mine",
  }));
  await ws.removeMember(joined.user.id);
  await assert.rejects(reader.messages("notes"), { status: 403 });
});

test("SDK image edits preserve existing canvas annotations", async (t) => {
  const client = await server(t);
  await client.createWorkspace(await client.template("support"));
  const studio = client.workspace("studio");
  const src = "data:image/png;base64," + (await readFile(new URL("../../ui/public/assets/app-blue-32.png", import.meta.url))).toString("base64");
  const image = { src, alt: "Gate", x: 20, y: -25, width: 200, height: 200 };
  const update = await studio.setImage("support", "logo", image);
  assert.equal(update.factories[0].layout.annotations.at(-1).alt, "Gate");
  await assert.rejects(studio.setImage("support", "start", image), /already in use/);
  const removed = await studio.setImage("support", "logo", null);
  assert.deepEqual(removed.factories[0].layout.annotations.map((item) => item.id), ["start"]);
});

test("agent appearance survives a round trip through the Rust service", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  const empty = await ws.createFactory({
    id: "sales",
    name: "Sales",
    layout: { next: 1 },
  });
  const avatar = suggestAgentAvatar("test", empty, "rep");
  await ws.createAgent("sales", {
    id: "rep",
    name: "Rep",
    instructions: "Draft",
  });
  const saved = (await client.state()).config.workspaces[0].factories[0];
  assert.deepEqual(saved.layout, { next: 1, agentAvatars: { rep: avatar } });
  const edited = await ws.setAgentAvatar("sales", "rep", {
    icon: "tuck",
    color: "#fF8090",
  });
  assert.deepEqual(agentAvatar(edited.factories[0], "rep"), {
    icon: "tuck",
    color: "#ff8090",
  });
  const restored = await ws.setAgentAvatar("sales", "rep", null);
  assert.deepEqual(agentAvatar(restored.factories[0], "rep"), {
    icon: "gable",
    color: "#86f8cf",
  });
  assert.equal(restored.factories[0].layout.next, 1);
});

test("SDK and CLI share the running server’s listener registry", {
  timeout: 20_000, skip: process.platform === "win32",
}, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "factory-listener-"));
  const env = { PATH: cwd, HOME: cwd };
  const bin = resolve(process.env.FACTORY_BIN ?? "../target/debug/factory");
  const cli = (...args) => JSON.parse(execFileSync(bin, [...args, "--json"], { cwd, env }));
  // The listener sees only these two offline stand-ins. No Vercel
  // credentials, real SDK installation or remote connection.
  const tool = (name, script) => writeFile(join(cwd, name), "#!" + process.execPath + "\n" + script, { mode: 0o700 });
  await tool("node", "if (process.argv[2] === 'bridge.mjs') setTimeout(() => {}, 30000)");
  await tool("npm", `
    const fs = require("node:fs");
    const dir = "node_modules/@vercel/board/dist";
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dir + "/index.node.mjs", "");
  `);
  cli("init");
  const child = spawn(bin, ["serve", "--port", "0"], { cwd, env });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed;
    await rm(cwd, { recursive: true, force: true });
  });
  const [line] = await once(createInterface({ input: child.stderr }), "line");
  const baseUrl = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(baseUrl);
  const owner = new Factory({ baseUrl });
  await owner.setup({ name: "Owner", email: "owner@example.org", password: crypto.randomUUID() });
  assert.equal((await owner.boardSync({ operation: "setup" })).installed, true);
  const key = { workspace: "studio", board: "inbox" };
  const start = {
    ...key, operation: "start", scope: "team_demo", remote: "Test Board",
    channel: "issues", publish: ["resolved=done"],
  };
  const args = ["-w", key.workspace, "--board", key.board];
  const running = await owner.listener(start);
  assert.ok(running.running);
  assert.deepEqual(cli("board", "listener", "status", ...args), running);
  await assert.rejects(owner.listener(start), /active listener/);
  const stopped = cli("board", "listener", "stop", ...args);
  assert.equal(stopped.state, "stopped");
  assert.deepEqual(await owner.listener({ ...key, operation: "status" }), stopped);
  assert.ok((await owner.listener(start)).running);
  assert.deepEqual(await owner.listener({ ...key, operation: "stop" }), stopped);
});

test("canvas comments round-trip on a factory without crossing workspace or task boundaries", async (t) => {
  const client = await server(t);
  const sample = await client.template("support");
  await client.createWorkspace(sample);
  await client.createWorkspace({ ...sample, id: "second" });
  const ws = client.workspace("studio");
  const comment = await ws.addComment("support", {
    id: "ask",
    author: "Sam",
    text: "Review the handoff",
    target: "board:inbox",
    x: -12.5,
    y: 9,
  });
  assert.equal(comment.resolved, false);
  assert.equal(comment.target, "board:inbox");
  assert.equal(comment.x, -12.5);
  assert.ok(Number.isInteger(comment.created));
  const note = await ws.addComment("support", {
    text: "Keep this example",
    target: "annotation:start",
  });
  const writer = await ws.addComment("support", {
    text: "Check the prompt",
    target: "agent:writer",
  });
  const free = await ws.addComment("support", { text: "Check spacing" });
  assert.equal(free.target, undefined);
  assert.deepEqual(await ws.comments("support"), [comment, note, writer, free]);
  assert.deepEqual(await ws.comments("engineering"), []);
  assert.deepEqual(await client.workspace("second").comments("support"), []);
  await assert.rejects(
    ws.addComment("support", {
      text: "Wrong factory",
      target: "board:resolved",
    }),
  );
  await assert.rejects(
    ws.addComment("support", {
      text: "Wrong factory",
      target: "agent:developer",
    }),
  );
  assert.equal((await ws.resolveComment("support", comment.id)).resolved, true);
  assert.deepEqual(await ws.reopenComment("support", comment.id), comment);
  assert.deepEqual(await ws.deleteComment("support", note.id), note);
  assert.deepEqual(await ws.comments("support"), [comment, writer, free]);
  assert.deepEqual(await ws.tasks(), []);
});

test("SDK threads move between anchors and remain editable after reloading", async (t) => {
  const client = await server(t);
  await client.createWorkspace(await client.template("support"));
  const ws = client.workspace("studio");
  const pin = await ws.addComment("support", {
    id: "ask",
    author: "Reviewer",
    text: "Check",
    target: "board:inbox",
  });
  await ws.resolveComment("support", pin.id);
  await assert.rejects(
    ws.replyComment("support", pin.id, { text: "Hold" }),
    /Reopen/,
  );
  await ws.reopenComment("support", pin.id);
  const thread = await ws.replyComment("support", pin.id, {
    id: "first",
    text: "Done",
    author: "Sam",
  });
  assert.equal(thread.replies[0].text, "Done");
  await ws.resolveComment("support", pin.id);
  await assert.rejects(
    ws.editComment("support", pin.id, "Late", "first"),
    /Reopen/,
  );
  await ws.reopenComment("support", pin.id);
  const edited = await ws.editComment("support", pin.id, "Revised", "first");
  assert.deepEqual(edited.replies[0], {
    ...thread.replies[0],
    text: "Revised",
  });
  const renamed = await ws.editComment("support", pin.id, "Updated");
  assert.equal(renamed.created, pin.created);
  assert.equal(renamed.author, "Reviewer");
  assert.deepEqual(renamed.replies, edited.replies);
  const moved = await ws.moveComment("support", pin.id, { x: -10.5, y: 9 });
  assert.equal(moved.target, "board:inbox");
  await assert.rejects(
    ws.moveComment("support", pin.id, {
      target: "agent:developer",
      x: 0,
      y: 0,
    }),
  );
  const attached = await ws.moveComment("support", pin.id, {
    target: "annotation:start",
    x: 5,
    y: -12,
  });
  assert.equal(attached.target, "annotation:start");
  const free = await ws.moveComment("support", pin.id, {
    target: null,
    x: 42,
    y: 64,
  });
  assert.equal(free.target, undefined);
  assert.deepEqual(free.replies, edited.replies);
  assert.deepEqual(await ws.comments("support"), [free]);
  assert.deepEqual(await ws.tasks(), []);
});

test("pictures belong to the authenticated account and update existing messages", async (t) => {
  const baseUrl = await server(t, true);
  const owner = new Factory({ baseUrl });
  const member = new Factory({ baseUrl });
  await assert.rejects(owner.profile(), { status: 401 });
  await owner.setup({ name: "Studio", email: "owner@example.org", password: crypto.randomUUID() });
  const ws = owner.workspace("test");
  await ws.createBoard({ id: "notes", name: "Notes" });
  const email = "artist@example.org";
  const invite = await ws.invite(email, "editor");
  const { user } = await member.accept({ ...invite, name: "Artist", email, password: crypto.randomUUID() });
  await member.workspace("test").post("notes", "Posted before upload");
  const data = "data:image/png;base64," +
    (await readFile(new URL("../../ui/public/assets/app-blue-32.png", import.meta.url))).toString("base64");
  const updated = await member.setProfilePicture(data);
  assert.equal(updated.id, user.id);
  assert.match(updated.picture, /^[a-f0-9]{64}$/);
  assert.equal((await member.session()).user.picture, updated.picture);
  assert.match((await member.profile()).image, /^data:image\/png;base64,/);
  assert.equal((await ws.members()).members.find(m => m.id === user.id).picture, updated.picture);
  assert.equal((await ws.messages("notes")).messages[0].picture, updated.picture);
  const png = await owner.memberPicture("test", user.id, updated.picture);
  assert.equal(Buffer.from(png).toString("base64"), (await member.profile()).image.split(",")[1]);
  await assert.rejects(owner.memberPicture("other", user.id, updated.picture), {status: 404});
  assert.equal((await owner.profile()).picture, null);
  await assert.rejects(owner.command({ action: "profile", user: user.id, picture: "" }));
  await assert.rejects(member.setProfilePicture("https://example.invalid/avatar.png"));
  assert.equal((await member.removeProfilePicture()).picture, null);
  await assert.rejects(owner.memberPicture("test", user.id, updated.picture), { status: 404 });
  assert.equal((await ws.messages("notes")).messages[0].picture, undefined);
  await member.logout();
  await assert.rejects(member.setProfilePicture(data), { status: 401 });
});

test("a cloned worker starts disconnected and leaves the original routing intact", { timeout: 15_000 }, async (t) => {
  const client = await server(t);
  const workspace = client.workspace("test");
  await workspace.createBoard({ id: "news", name: "News" });
  await workspace.createBoard({ id: "reports", name: "Reports" });
  await workspace.createFactory({ id: "desk", name: "Desk" });
  await workspace.createAgent("desk", {
    id: "writer", name: "Writer", provider: "mock", instructions: "Report {{input}}",
    watches: ["news"], outputs: ["reports"],
    triggers: [{ id: "daily", kind: "schedule", cron: "0 12 * * *", enabled: false }],
  });
  const clone = await workspace.cloneAgent("desk", "writer", {
    id: "backup", name: "Backup", x: -220, y: 10,
  });
  assert.equal(clone.enabled, false);
  assert.deepEqual(clone.watches, []);
  assert.deepEqual(clone.outputs, []);
  assert.equal(clone.triggers[0].enabled, false);
  assert.notEqual(clone.triggers[0].id, "daily");
  const completed = await client.waitFor(await workspace.enqueue("news", "sample"));
  assert.equal(completed.agent, "writer");
  assert.equal(completed.output, "Report sample");
  const reports = await workspace.tasks("reports");
  assert.equal(reports.length, 1);
  assert.equal(reports[0].parent, completed.id);
  const { config } = await client.state();
  const factory = config.workspaces[0].factories[0];
  assert.equal(factory.agents.length, 2);
  assert.deepEqual(factory.agents[0].watches, ["news"]);
  assert.deepEqual(factory.agents[0].outputs, ["reports"]);
  assert.deepEqual(factory.layout.positions["agent:backup"], { x: -220, y: 10 });
});

test("metric widgets share values with agent instructions and preserve unrelated layout", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  const note = { type: "note", id: "note", text: "Keep", x: 10, y: 20 };
  const created = await ws.createFactory({
    id: "seo", name: "SEO", layout: { annotations: [note], future: true },
    agents: [{ id: "analyst", name: "Analyst", instructions: "{{metrics.clicks}} clicks for {{input}}" }],
  });
  const { agentAvatars } = created.layout;
  assert.match(agentAvatars.analyst.color, /^#[0-9a-f]{6}$/);
  assert.ok(agentAvatars.analyst.icon);
  const request = { operation: "record", id: "clicks", value: 102, key: "weekly", createOnly: true };
  await ws.metrics(request);
  await ws.metrics(request);
  await assert.rejects(ws.metrics({ ...request, key: "another" }));
  const increment = { operation: "increment", id: "clicks", key: "next" };
  await ws.metrics(increment);
  await ws.metrics(increment);
  const { metrics: [metric] } = await ws.metrics();
  assert.equal(metric.value, 103);
  assert.equal(metric.previous, 102);
  assert.deepEqual(metric.history.map((m) => m.value), [102, 103]);
  assert.equal(await ws.simulate("analyst", "docs"), "103 clicks for docs");
  const widget = { metric: "clicks", label: "Clicks", x: 0, y: 0, display: "goal", target: 250 };
  await assert.rejects(ws.setMetricWidget("seo", "note", widget), /already in use/);
  const linked = { ...widget, agentId: "analyst", operation: "record", guidance: "Count organic clicks." };
  const saved = await ws.setMetricWidget("seo", "stats", linked);
  assert.deepEqual(saved.factories[0].layout.annotations[1], { ...linked, type: "metric", id: "stats" });
  await assert.rejects(ws.setMetricWidget("seo", "stats", { ...widget, target: 0 }), /positive/);
  const changed = await ws.setMetricWidget("seo", "stats", { ...widget, display: "chart" });
  const chart = changed.factories[0].layout.annotations[1];
  assert.deepEqual(chart, { type: "metric", id: "stats", metric: "clicks", label: "Clicks", x: 0, y: 0, display: "chart" });
  const removed = await ws.setMetricWidget("seo", "stats", null);
  assert.deepEqual(removed.factories[0].layout, { annotations: [note], future: true, agentAvatars });
  assert.deepEqual((await ws.metrics()).metrics, [metric]);
});

test("linked agent reports record zero and add only the measured delta", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  await ws.createFactory({
    id: "seo", name: "SEO",
    agents: [{ id: "analyst", name: "Analyst", provider: "mock", instructions: "{{input}}" }],
  });
  const card = { x: 0, y: 0, display: "counter", agentId: "analyst" };
  await ws.setMetricWidget("seo", "clicks-card", { ...card, metric: "clicks", label: "Clicks" });
  await ws.setMetricWidget("seo", "pages-card", {
    ...card, x: 320, metric: "pages", label: "Pages", operation: "increment", guidance: "Only new pages.",
  });
  await ws.metrics({ operation: "record", id: "pages", value: 4, key: "baseline" });
  const payload = JSON.stringify({ summary: "Two new pages.", metrics: { clicks: 0, pages: 2 } });
  const task = await client.waitFor(await ws.run("analyst", payload), { intervalMs: 50 });
  assert.equal(task.status, "completed");
  assert.equal(task.output, "Two new pages.");
  assert.equal(task.metric_links.clicks.operation, "record");
  assert.deepEqual(task.metric_links.pages, { operation: "increment", guidance: "Only new pages." });
  assert.deepEqual(task.measurements, { clicks: 0, pages: 2 });
  const { metrics } = await ws.metrics();
  assert.deepEqual(Object.fromEntries(metrics.map(({ id, value }) => [id, value])), { clicks: 0, pages: 6 });
});

test("design compiles, reviews and fences complete batches over HTTP", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  const edits = [
    {op:"add_factory",id:"sales",name:"Sales"},
    {op:"add_agent",factory:"sales",id:"rep",name:"Rep",instructions:"Draft"},
    {op:"clone_agent",id:"rep",newId:"second",name:"Second"},
    {op:"set_agent_avatar",id:"second",icon:"pip"},
    {op:"configure_agent",id:"second",provider:"factory-claude",model:"default",repo:tmpdir(),persistentSession:true},
    {op:"create_trigger",agent:"second",id:"daily",kind:"schedule",cron:"0 9 * * *",task:"Report"},
    {op:"update_trigger",id:"daily",cron:"0 10 * * *"},
    {op:"add_metric",id:"count",label:"Count",factory:"sales",agent:"rep"},
    {op:"update_metric",factory:"sales",id:"count",agent:"second",display:"kpi"},
    {op:"add_comment",factory:"sales",id:"pin",text:"Discuss",created:1700000000}
  ];
  assert.match(JSON.stringify((await ws.design()).schema), /remove_widget/);
  const draft = await ws.design(edits);
  assert.equal(draft.applied,false);
  assert.equal(draft.preview.factories[0].agents[1].persistentSession,true);
  assert.equal(draft.preview.factories[0].agents[1].triggers[0].cron,"0 10 * * *");
  assert.equal(draft.preview.factories[0].layout.annotations[0].agentId,"second");
  await assert.rejects(ws.design(edits.slice(0,2),draft.revision));
  assert.equal((await ws.design(edits,draft.revision)).applied,true);
  await assert.rejects(ws.design(edits,draft.revision));
});

test("design groups four widgets over HTTP and can dissolve the card without losing links", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  await ws.createFactory({ id: "support", name: "Support" });
  await ws.createAgent("support", {
    id: "writer", name: "Writer", provider: "mock", instructions: "Report pages",
    watches: [], outputs: [],
  });
  const metrics = ["pages", "posts", "leads", "clicks"];
  const card = { op: "set_metric_group", factory: "support", groupId: "scorecard", widgets: ["d", "a", "b", "c"] };
  const edits = [...metrics.map((id, i) => ({
    op: "add_metric", factory: "support", id, label: id, widgetId: "abcd"[i],
    ...(id === "pages" ? { agent: "writer" } : {}),
  })), card];
  const draft = await ws.design(edits);
  await ws.design(edits, draft.revision);
  const read = async () => (await client.state()).config.workspaces[0].factories[0].layout.annotations;
  const saved = await read();
  assert.deepEqual(saved.map(w => w.id), card.widgets);
  assert.ok(saved.every(w => w.groupId === card.groupId));
  assert.equal(saved[1].agentId, "writer");
  const ungroup = [{ ...card, widgets: [] }];
  const preview = await ws.design(ungroup);
  await ws.design(ungroup, preview.revision);
  assert.deepEqual(await read(), saved.map(({ groupId, ...rest }) => rest));
});

test("connecting a first watcher preserves previous deliveries", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  await ws.createBoard({ id: "reports", name: "Reports" });
  await ws.createFactory({ id: "sales", name: "Sales" });
  for (const id of ["analyst", "reader"]) {
    await ws.createAgent("sales", {
      id, name: id, provider: "mock", instructions: "Read {{input}}",
      outputs: id === "analyst" ? ["reports"] : [],
    });
  }
  const old = await client.waitFor(await ws.run("analyst", "first"));
  const edits = [{ op: "configure_agent", id: "reader", watches: ["reports"] }];
  const draft = await ws.design(edits);
  await ws.design(edits, draft.revision);
  const tasks = (await client.state()).tasks;
  assert.equal(tasks.find((task) => task.parent === old.id).status, "delivered");
});

test("extend an agent brief without rewriting its template", async (t) => {
  const client = await server(t);
  const ws = client.workspace("test");
  await ws.createFactory({ id: "sales", name: "Sales" });
  const instructions = "Review {{input}}";
  await ws.createAgent("sales", { id: "writer", name: "Writer", provider: "mock", instructions });
  const edit = { op: "configure_agent", id: "writer", appendInstructions: "Merge your own PRs." };
  await assert.rejects(ws.design([{ ...edit, instructions }]));
  await assert.rejects(ws.design([{ ...edit, appendInstructions: " " }]));
  const draft = await ws.design([edit]);
  const expected = instructions + "\n\nMerge your own PRs.";
  assert.equal(draft.preview.factories[0].agents[0].instructions, expected);
  await ws.design([edit], draft.revision);
  await assert.rejects(ws.design([edit], draft.revision));
  assert.equal((await client.state()).config.workspaces[0].factories[0].agents[0].instructions, expected);
});

test("owner sign-in opens only the approved native CLI over HTTP, CLI and Factory Chat", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "factory-signin-"));
  t.after(() => rm(root, {recursive:true,force:true}));
  const marker = join(root, "logins");
  await writeFile(marker, "");
  async function waitForLogins(expected) {
    for (let i = 0; i < 100; i++) {
      if ((await readFile(marker, "utf8")) === expected) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(await readFile(marker, "utf8"), expected);
  }
  const script = `#!${process.execPath}
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    if (args.join(" ") === "login status") console.error("Logged in using ChatGPT");
    else if (args[0] === "exec") {
      const prompt = fs.readFileSync(0, "utf8");
      if (!prompt.includes("Sign me in to Claude Code") || !prompt.includes("login_cli")) process.exit(1);
      const text = JSON.stringify({answer:"Please review.", changes:[{op:"command",action:"login_cli",client:"claude"}]});
      console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));
      console.log(JSON.stringify({type:"turn.completed"}));
    } else if (args.join(" ") === 'login -c forced_login_method="chatgpt"' || args.join(" ") === "auth login --claudeai") {
      if (process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY || process.env.BROWSER) process.exit(2);
      fs.appendFileSync(${JSON.stringify(marker)},args[0] + "\\n");
      console.log("private status");
    } else process.exit(1);
  `;
  for (const name of ["claude", "codex"]) {
    await writeFile(join(root, name), script, {mode:0o700});
  }
  const env = {PATH:root,HOME:root,FACTORY_CLAUDE:"1",ANTHROPIC_API_KEY:"blocked",OPENAI_API_KEY:"blocked",BROWSER:"blocked"};
  const bin = resolve(process.env.FACTORY_BIN ?? "../target/debug/factory");
  const cli = JSON.parse(execFileSync(bin, ["login-cli", "codex", "--json"], {cwd:root,env}));
  assert.deepEqual(cli, {client:"codex",started:true});
  const client = await server(t, false, env);
  await waitForLogins("login\n");
  assert.deepEqual(await client.loginCli("codex"), cli);
  const chat = request => client.chat("test", request);
  let response = await chat({operation:"send",text:"Sign me in to Claude Code",provider:"codex",model:"default"});
  const thread = response.thread.id;
  for (let i = 0; response.turns[0].status === "pending" && i < 100; i++) {
    await new Promise(resolve => setTimeout(resolve, 60));
    response = await chat({operation:"read",thread});
  }
  const {id:turn,status} = response.turns[0];
  assert.equal(status, "proposed", JSON.stringify(response.turns));
  const preview = await chat({operation:"preview",thread,turn});
  assert.match(preview.command,/Claude sign-in.*across workspaces/);
  await waitForLogins("login\nlogin\n");
  const apply = {operation:"apply",thread,turn,revision:preview.revision};
  const result = await chat(apply);
  assert.equal(result.turns[0].status,"applied");
  assert.doesNotMatch(result.turns[0].answer,/private status/);
  await assert.rejects(chat(apply));
  await waitForLogins("login\nlogin\nauth\n");
});
