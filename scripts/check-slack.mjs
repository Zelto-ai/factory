// Signed synthetic Slack Events API deliveries against a disposable, local project.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const cwd = mkdtempSync(join(tmpdir(), "factory-slack-"));
const bin = resolve(process.env.FACTORY_BIN ?? "target/debug/factory");
const secret = randomBytes(32).toString("hex");
const options = { cwd, env: { PATH: process.env.PATH, FACTORY_HOOK_INBOX_SLACK: secret } };
const run = (...args) => execFileSync(bin, args, options);
let server;
try {
  run("init");
  const file = join(cwd, "factory.yaml");
  const starter = readFileSync(file, "utf8");
  writeFileSync(file, starter.replace("{id: inbox, name: Support inbox}", `id: inbox
        name: Support inbox
        triggers:
          - id: inbox-slack
            kind: slack
            channel: C01234567
            secret_env: FACTORY_HOOK_INBOX_SLACK
            enabled: true`));
  run("pause", "-w", "studio");
  server = spawn(bin, ["serve", "--local-no-auth", "--port", "0"], options);
  const signal = AbortSignal.timeout(15000);
  const [ready] = await once(createInterface({ input: server.stderr }), "line", { signal });
  assert.match(ready, /^Factory is ready at /);
  const url = ready.split(" ").at(-1);
  const tasks = async () => (await (await fetch(url + "/api/v1/state", { signal })).json()).tasks;

  async function post(payload, key = secret, status = 200) {
    const body = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", key).update(`v0:${ts}:${body}`).digest("hex");
    const res = await fetch(url + "/hooks/studio/inbox-slack", {
      method: "POST", body, signal,
      headers: { "Content-Type": "application/json", "X-Slack-Request-Timestamp": ts,
        "X-Slack-Signature": "v0=" + signature },
    });
    assert.equal(res.status, status);
    return res.text();
  }

  const event = { type: "message", channel: "C01234567", text: "Missing invoice row" };
  const sample = { type: "event_callback", event_id: "one", event };
  await post(sample, "invalid", 401);
  assert.equal(await post({ type: "url_verification", challenge: "hello" }), "hello");
  await post({ ...sample, event_id: "two", event: { ...event, channel: "C99999999" } });
  await post({ ...sample, event_id: "three", event: { ...event, bot_id: "B123" } });
  assert.deepEqual(await tasks(), []);
  const responses = await Promise.all([post(sample), post(sample), post(sample)]);
  assert.equal(new Set(responses).size, 1);
  const queued = await tasks();
  assert.equal(queued.length, 1);
  assert.equal(queued[0].board, "inbox");
  assert.equal(queued[0].attempt, 0);
  assert.ok(!queued[0].agent);
  run("resume", "-w", "studio");
  while (!(await tasks()).some(t => t.status === "review")) await sleep(100, undefined, { signal });
  await post(sample);
  const reviewed = await tasks();
  assert.equal(reviewed.length, 2);
  const writer = reviewed.find(t => t.id === queued[0].id);
  assert.equal(writer.agent, "writer");
  assert.equal(writer.attempt, 1);
  assert.equal(writer.status, "completed");
  const review = reviewed.find(t => t.parent === writer.id);
  assert.equal(review.board, "specs");
  assert.equal(review.status, "review");
  assert.ok(!review.agent);
  assert.equal(review.output, writer.output);
  console.log("Slack verification, filtering, pause, replay and review passed");
} finally {
  if (server?.exitCode === null) {
    const closed = once(server, "close");
    server.kill("SIGINT");
    await closed;
  }
  rmSync(cwd, { recursive: true, force: true });
}
