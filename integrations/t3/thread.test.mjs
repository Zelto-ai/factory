import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const adapter = join(import.meta.dirname, "thread.mjs");
const prompt = "Resolve this\n\n--provider unknown; $(touch UNEXPECTED)\n";

function fixture(t, mode = "completed") {
  const dir = mkdtempSync(join(tmpdir(), "factory-t3-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = join(dir, "mock t3");
  writeFileSync(
    cli,
    `#!/usr/bin/env node
import {appendFileSync, readFileSync} from "node:fs";
const status = ${JSON.stringify(mode)};
appendFileSync("calls.log", JSON.stringify({
  args:process.argv.slice(2), prompt:readFileSync(0,"utf8"),
  leaked:process.env.FACTORY_HOOK_TEST ?? process.env.FACTORY_SESSIONS
}) + "\\n");
console.error("PRIVATE DIAGNOSTIC");
if (status === "timeout") setTimeout(()=>{}, 5000);
else if (status === "malformed") console.log("PRIVATE DIAGNOSTIC");
else {
  console.log(JSON.stringify({
    threadId:"thread:123", runId:"run:thread:mcp%3A123:ordinal:1", status:status==="large"?"completed":status,
    reply: status === "large" ? "a".repeat(65537) : "Reviewed result", error:"PRIVATE DIAGNOSTIC"
  }));
  process.exitCode = status === "waiting" ? 2 : status === "failed" ? 1 : 0;
}
`,
    { mode: 0o700 },
  );
  const settings = join(dir, "settings.json");
  const binding = {
    workspace: "studio",
    agent: "writer",
    repo: "app",
    model: "spec",
    environment: "local",
    project: join(dir, "Project Name"),
    base: "main",
    provider: "codex",
    modelId: "fake-model",
  };
  const config = { cli, bindings: [binding] };
  function save() {
    writeFileSync(settings, JSON.stringify(config), { mode: 0o600 });
  }
  save();
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    FACTORY_TASK_ID: "abc-123",
    FACTORY_ATTEMPT: "1",
    FACTORY_WORKSPACE: "studio",
    FACTORY_AGENT: "writer",
    FACTORY_REPO: "app",
    FACTORY_MODEL: "spec",
    FACTORY_ENVIRONMENT: "local",
    FACTORY_HOOK_TEST: "SECRET",
    FACTORY_SESSIONS: "SENSITIVE",
  };
  const run = (overrides = {}) =>
    spawnSync(process.execPath, [adapter, settings], {
      cwd: dir,
      env: { ...env, ...overrides },
      input: prompt,
      encoding: "utf8",
      timeout: 4000,
    });
  const receipt = (name) => join(settings + ".runs", "studio", "abc-123", name + ".json");
  const calls = () =>
    readFileSync(join(dir, "calls.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { dir, config, binding, settings, save, run, receipt, calls };
}

test("uses stdin, an allowlisted worktree and no shell, keeping only IDs and status", (t) => {
  const { dir, run, receipt, binding, calls } = fixture(t);
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "Reviewed result");
  assert.equal(r.stderr, "");
  assert.deepEqual(calls(), [
    {
      args: [
        "thread",
        "start",
        binding.project,
        "-",
        "--title",
        "Factory writer · abc-123 · 1",
        "--worktree",
        "main",
        "--provider",
        "codex",
        "--model",
        "fake-model",
        "--wait",
        "--json",
      ],
      prompt,
    },
  ]);
  assert.equal(existsSync(join(dir, "UNEXPECTED")), false);
  const content = readFileSync(receipt(1), "utf8");
  const data = JSON.parse(content);
  assert.equal(data.threadId, "thread:123");
  assert.equal(data.runId, "run:thread:mcp%3A123:ordinal:1");
  assert.equal(data.status, "completed");
  assert.doesNotMatch(content, /Reviewed|Resolve|SECRET|PRIVATE/);
  assert.equal(statSync(receipt(1)).mode & 0o777, 0o600);
  assert.notEqual(run().status, 0);
  assert.equal(calls().length, 1);
  assert.equal(run({ FACTORY_ATTEMPT: "2" }).status, 0);
  assert.equal(calls().length, 2);
});

test("rejects cross-workspace and unapproved targets before calling the CLI", (t) => {
  const { run, dir, config, save, binding } = fixture(t);
  for (const key of ["WORKSPACE", "AGENT", "REPO", "MODEL", "ENVIRONMENT", "TASK_ID", "ATTEMPT"]) {
    const r = run({ ["FACTORY_" + key]: "../../wrong" });
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^FACTORY_ERROR: [^\n]+\n$/);
  }
  config.bindings.push({ ...binding });
  save();
  assert.match(run().stderr, /unique/);
  config.bindings.pop();
  binding.base = "--debug";
  save();
  assert.notEqual(run().status, 0);
  assert.equal(existsSync(join(dir, "calls.log")), false);
});

test("surfaces terminal failure without exposing T3 diagnostics or stderr", (t) => {
  const { run, receipt } = fixture(t, "failed");
  const r = run();
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /thread:123 failed/);
  assert.doesNotMatch(r.stderr, /PRIVATE/);
  assert.equal(JSON.parse(readFileSync(receipt(1))).status, "failed");
});

for (const mode of ["waiting", "timeout", "malformed", "large"]) {
  test(mode + " blocks blind retries and leaves a private pending receipt", (t) => {
    const { run, receipt, calls } = fixture(t, mode);
    const r = run({ FACTORY_SESSION_TIMEOUT_SECS: "6" });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(
      r.stderr,
      mode === "waiting"
        ? /needs an answer/
        : mode === "timeout"
          ? /timed out/
          : /no usable result/,
    );
    assert.doesNotMatch(r.stderr, /PRIVATE/);
    const data = JSON.parse(readFileSync(receipt("pending")));
    assert.equal(data.status, mode === "waiting" ? "waiting" : "ambiguous");
    assert.match(run({ FACTORY_ATTEMPT: "2" }).stderr, /pending receipt/);
    assert.equal(calls().length, 1);
  });
}

// Run with FACTORY_BIN set after building. The real Factory worker can only
// reach the synthetic executable in fixture(), even if T3 is installed.
for (const mode of ["completed", "waiting"]) {
  test("Factory CLI → adapter → fake T3 · " + mode, { skip: !process.env.FACTORY_BIN }, (t) => {
    const { dir, settings, binding, calls } = fixture(t, mode);
    const sessions = join(dir, "sessions.json");
    writeFileSync(sessions, JSON.stringify({ t3: [process.execPath, adapter, settings] }), {
      mode: 0o600,
    });
    const { workspace, agent, repo, environment, model } = binding;
    writeFileSync(
      join(dir, "factory.yaml"),
      JSON.stringify({
        version: 1,
        workspaces: [
          {
            id: workspace,
            name: "Studio",
            boards: [{ id: "results", name: "Results", review: true }],
            factories: [
              {
                id: "support",
                name: "Support",
                agents: [
                  {
                    id: agent,
                    name: "Writer",
                    repo,
                    environment,
                    model,
                    provider: "t3",
                    instructions: "Resolve this",
                    outputs: ["results"],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    function factory(...args) {
      const r = spawnSync(resolve(process.env.FACTORY_BIN), ["--json", "-w", workspace, ...args], {
        cwd: dir,
        encoding: "utf8",
        timeout: 8000,
        env: { PATH: process.env.PATH, HOME: dir, FACTORY_SESSIONS: sessions },
      });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    }
    const { id } = factory("run", agent, "Export drops a row.");
    factory("work");
    const task = factory("tasks", id);
    assert.equal(calls().length, 1);
    assert.equal(calls()[0].prompt, "Resolve this\n\nExport drops a row.\n");
    assert.equal(task.status, mode === "completed" ? "completed" : "failed");
    if (mode === "completed") assert.equal(task.output, "Reviewed result");
    else assert.match(task.error, /needs an answer/);
    const receipt = JSON.parse(
      readFileSync(
        join(settings + ".runs", workspace, id, mode === "completed" ? "1.json" : "pending.json"),
      ),
    );
    assert.equal(receipt.attempt, 1);
    assert.equal(receipt.status, mode);
    assert.equal(receipt.threadId, "thread:123");
  });
}
