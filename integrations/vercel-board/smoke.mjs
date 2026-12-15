// A local, isolated end-to-end run with the real Rust server and Board SDK.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";

const root = resolve(import.meta.dirname, "../..");
const binary = resolve(process.env.FACTORY_BIN ?? join(root, "target/debug/factory"));
const cwd = await mkdtemp(join(tmpdir(), "factory-board-"));
const backend = local({ dir: join(cwd, "board") });
const team = board({ backend });
const children = [];
const signal = AbortSignal.timeout(30_000);

function start(file, args, stdio = "inherit", env = {}) {
  const proc = spawn(file, args, {
    cwd,
    stdio,
    env: {
      ...env,
      PATH: process.env.PATH,
      HOME: cwd,
      NODE_NO_WARNINGS: process.env.NODE_NO_WARNINGS,
    },
  });
  proc.on("error", (err) => console.error(err.message));
  children.push(proc);
  return proc;
}

async function waitFor(read) {
  for (;;) {
    signal.throwIfAborted();
    const result = await read();
    if (result) return result;
    if (children.some((child) => child.exitCode !== null || !child.pid)) {
      throw Error("Unexpected process exit. Run cargo build --locked before the smoke test.");
    }
    await sleep(100, undefined, { signal });
  }
}

try {
  await copyFile(join(root, "examples/support/factory.yaml"), join(cwd, "factory.yaml"));
  const operator = process.argv.includes("--factory-cli");
  const anonymous = process.argv.includes("--local-no-auth");
  const flags = anonymous ? ["--local-no-auth"] : [];
  const server = start(binary, ["serve", ...flags, "--port", "0"], ["ignore", "inherit", "pipe"]);
  const lines = createInterface({ input: server.stderr, signal });
  let port;
  lines.on("line", (line) => {
    console.log(line);
    port ??= /Factory is ready at http:\/\/127\.0\.0\.1:(\d+)/.exec(line)?.[1];
  });
  await waitFor(() => port);
  const base = `http://127.0.0.1:${port}/api/v1`;
  const headers = { "Content-Type": "application/json" };
  const credentials = {};
  let ownerHash;
  if (!anonymous) {
    const email = "operator@example.org",
      password = randomUUID();
    const setup = await fetch(base + "/session", {
      method: "POST",
      headers,
      signal,
      redirect: "error",
      body: JSON.stringify({ action: "setup", name: "Operator", email, password }),
    });
    assert.ok(setup.ok);
    const token = setup.headers
      .get("Set-Cookie")
      ?.match(/^factory_session_\d+=([a-f0-9]{64});/)?.[1];
    assert.ok(token);
    headers.Authorization = "Bearer " + token;
    ownerHash = createHash("sha256").update(token).digest();
    credentials.FACTORY_EMAIL = email;
    credentials.FACTORY_PASSWORD = password;
  }
  const state = async () =>
    (await fetch(base + "/state", { signal, headers, redirect: "error" })).json();
  await waitFor(() => state().catch(() => null));
  const text = "CSV export drops the last row.";
  const launch = () =>
    start(
      process.execPath,
      [
        join(import.meta.dirname, "bridge.mjs"),
        "--local",
        "board",
        "--channel",
        "support",
        "--workspace",
        "studio",
        "--board",
        "inbox",
        "--publish",
        "resolved=done",
        ...(operator
          ? ["--factory-bin", binary, "--config", join(cwd, "factory.yaml"), "--sync-source", "linear"]
          : ["--port", port, "--once"]),
      ],
      operator ? ["ignore", "pipe", "inherit"] : "inherit",
      operator ? {} : credentials,
    );
  let task, bridge;
  if (operator) {
    await team.register({ watch: {}, sync: [{ key: "linear", platform: "linear" }] });
    bridge = launch();
    const output = createInterface({ input: bridge.stdout, signal });
    const [line] = await once(output, "line", { signal });
    assert.match(line, /Watching new synced roots/);
    const { message } = await team.syncImport({
      op: "post",
      author: { id: "linear:user:U1", handle: "mock", name: "Alex", avatar: null, isBot: false },
      from: "linear",
      channel: "support",
      text,
      origin: {
        channel: "linear:ENG", thread: "linear:ENG:123", subthread: null, message: "123", context: null,
      },
    });
    task = { id: message, text };
    console.log("Board · imported synthetic Linear issue", task.id);
  } else {
    ({ task } = await team.tasks.create("support", text));
    console.log("Board · queued support ticket", task.id);
    bridge = launch();
  }
  const review = await waitFor(async () =>
    (await state()).tasks.find((t) => t.status === "review"),
  );
  assert.equal((await team.thread(task.id)).message.task.state, "claimed");
  assert.equal((await team.tasks.list({ channel: "done" })).tasks.length, 0);
  console.log("Factory · reviewing spec, source claimed, output empty");
  if (!anonymous && !operator) {
    // Expire only the bridge's session in the disposable test project.
    const db = new DatabaseSync(join(cwd, ".factory", "auth.sqlite3"));
    try {
      const expired = db
        .prepare("UPDATE sessions SET expires=0 WHERE token_hash != ?")
        .run(ownerHash);
      assert.equal(expired.changes, 1);
    } finally {
      db.close();
    }
    const [code] = await once(bridge, "exit", { signal });
    assert.equal(code, 1);
    assert.equal((await team.thread(task.id)).message.task.state, "ready");
    children.splice(children.indexOf(bridge), 1);
    bridge = launch();
    await waitFor(async () => (await team.thread(task.id)).message.task.state === "claimed");
    console.log("Factory · expired session released the claim, fresh login resumed it");
  }
  const approval = await fetch(base + "/command", {
    method: "POST",
    headers,
    redirect: "error",
    signal,
    body: JSON.stringify({
      action: "approve",
      workspace: "studio",
      task: review.id,
      version: review.version,
    }),
  });
  assert.equal(approval.ok, true);
  console.log("Factory · approved, Engineering can start");
  if (operator) {
    await waitFor(async () => (await team.thread(task.id)).message.task?.state === "completed");
    bridge.kill("SIGTERM");
  }
  const [exit] = await once(bridge, "exit", { signal });
  assert.equal(exit, 0);
  assert.equal((await state()).tasks.filter((t) => t.board === "inbox").length, 1);
  if (!anonymous) {
    const db = new DatabaseSync(join(cwd, ".factory", "auth.sqlite3"));
    try {
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM sessions WHERE token_hash != ?").get(ownerHash).n,
        0,
      );
    } finally {
      db.close();
    }
  }
  assert.equal((await team.thread(task.id)).message.task.state, "completed");
  const { tasks } = await team.tasks.list({ channel: "done" });
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].message.task.state, "ready");
  assert.ok(tasks[0].message.text.includes(task.text));
  assert.deepEqual(tasks[0].message.task.needs, [task.id]);
  console.log("Board · source completed, one ready result in done");
  console.log(tasks[0].message.text);
} finally {
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    const finished = once(child, "exit");
    child.kill("SIGTERM");
    await finished;
  }
  await backend.close();
  await rm(cwd, { recursive: true, force: true });
}
