import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { Factory } from "@zelto/factory";
import { support } from "../examples/support.ts";

async function server(t, authenticated = false) {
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
    env: { PATH: process.env.PATH },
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
    await test.createFactory({ id: "auth", name: "Authentication" });
    const agent = await test.createAgent("auth", {
      id: "reviewer",
      name: "Reviewer",
      provider: "manual",
      watches: ["inbox"],
      instructions: "Review {{input}}",
      approval: true,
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
    const pending = await client.waitFor(queued);
    assert.equal(pending.status, "answer");
    const first = await client.answer(pending, "First draft");
    const changes = await client.changes(first, "Please revise");
    const next = await client.waitFor(changes);
    const final = await client.answer(next, "Updated");
    await assert.rejects(client.approve(first), /Task has changed/);
    assert.equal((await client.reject(final)).status, "rejected");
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
        assert.ok(agent.approval);
        assert.ok(agent.triggers.every((trigger) => !trigger.enabled));
      }
    }
    await client.createWorkspace({ ...starter, id: "video", name: "Video" });
    const ws = client.workspace("video");
    const topic = await ws.enqueue("topics", "Three deliveries, one ticket");
    const brief = await client.waitFor(topic);
    assert.equal(brief.status, "review");
    assert.equal((await ws.tasks("briefs")).length, 0);
    await client.approve(brief, "How the inbox handles retries");
    const [script] = await ws.tasks("briefs");
    const review = await client.waitFor(script);
    assert.equal(review.status, "review");
    assert.equal(review.input, "How the inbox handles retries");
    assert.equal((await ws.tasks("recording")).length, 0);
    await client.approve(review, "How many tickets arrived? Just one.");
    const [recording] = await ws.tasks("recording");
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
    const initial = await owner.setup(ownerAccount);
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
    assert.ok(!joined.user.owner);
    await assert.rejects(member.chat("test",{operation:"list"}), {status:403});
    await assert.rejects(member.chat("test",{operation:"send",text:"should be denied",provider:"codex",model:"default"}), {status:403});
    await assert.rejects(member.agentGrants("test"), {status:403});
    await assert.rejects(member.grantAgent("test","writer","bad",true), {status:403});
    await assert.rejects(member.revokeAgent("test","writer"), {status:403});
    await assert.rejects(member.boardSync({operation:"status"}), {status:403});
    await assert.rejects(member.connection(), { status: 403 });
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
