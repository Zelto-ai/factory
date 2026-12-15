// A local, isolated end-to-end run with the real Rust server and Board SDK.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

function start(file, args, stdio = "inherit") {
  const proc = spawn(file, args, {
    cwd,
    stdio,
    env: { PATH: process.env.PATH, HOME: cwd, NODE_NO_WARNINGS: process.env.NODE_NO_WARNINGS },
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
  const server = start(binary, ["serve", "--local-no-auth", "--port", "0"], ["ignore", "inherit", "pipe"]);
  const lines = createInterface({ input: server.stderr, signal });
  let port;
  lines.on("line", (line) => {
    console.log(line);
    port ??= /Factory is ready at http:\/\/127\.0\.0\.1:(\d+)/.exec(line)?.[1];
  });
  await waitFor(() => port);
  const base = `http://127.0.0.1:${port}/api/v1`;
  const state = async () => (await fetch(base + "/state", { signal })).json();
  await waitFor(() => state().catch(() => null));
  const { task } = await team.tasks.create("support", "CSV export drops the last row.");
  console.log("Board · queued support ticket", task.id);
  const bridge = start(process.execPath, [
    join(import.meta.dirname, "bridge.mjs"),
    "--local",
    "board",
    "--port",
    port,
    "--channel",
    "support",
    "--workspace",
    "studio",
    "--board",
    "inbox",
    "--publish",
    "resolved=done",
    "--once",
  ]);
  const review = await waitFor(async () =>
    (await state()).tasks.find((t) => t.status === "review"),
  );
  assert.equal((await team.thread(task.id)).message.task.state, "claimed");
  assert.equal((await team.tasks.list({ channel: "done" })).tasks.length, 0);
  console.log("Factory · reviewing spec, source claimed, output empty");
  const approval = await fetch(base + "/command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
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
  const [exit] = await once(bridge, "exit", { signal });
  assert.equal(exit, 0);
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
