import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { serveInspector } from "./inspector.mjs";

const exec = promisify(execFile);
const marker = { "x-inspect-token": "page", "sec-fetch-site": "same-origin" };
function post(url, payload) {
  return {
    method: "POST",
    headers: { ...marker, "x-board-profile": "tester", origin: new URL(url).origin, "content-type": "application/json" },
    body: JSON.stringify(payload),
  };
}

test("SDK inspector serves its own UI and preserves native Board channel and message behavior", async (t) => {
  const backend = local({ memory: true });
  const team = board({ backend });
  const server = await serveInspector(team);
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await backend.close();
  });
  assert.equal(server.address().address, "127.0.0.1");
  const origin = "http://127.0.0.1:" + server.address().port;
  const shell = await fetch(origin + "/tasks");
  assert.match(await shell.text(), /<title>board<\/title>/);
  assert.match(shell.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(shell.headers.get("referrer-policy"), "no-referrer");
  const bundle = await fetch(origin + "/app.js");
  assert.match(bundle.headers.get("content-type"), /javascript/);
  assert.ok((await bundle.text()).length > 100000);
  const channels = origin + "/board/channels";
  const action = post(origin, { path: "studio" });
  assert.equal((await fetch(channels, action)).status, 201);
  const sent = await fetch(origin + "/board/messages", post(origin, { channel: "studio", text: "Synthetic brief" }));
  assert.equal(sent.status, 201);
  assert.equal((await sent.json()).message.text, "Synthetic brief");
  const listing = await team.channels();
  assert.equal(listing.channels[0].messages, 1);
  assert.equal(listing.channels[0].path, "studio");
  assert.equal((await fetch(channels)).status, 403);
  for (const extra of [
    { origin: "https://outside.invalid" }, { origin: "null" },
    { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" },
  ]) {
    assert.equal((await fetch(channels, { headers: { ...marker, ...extra } })).status, 403);
  }
  for (const omit of ["origin", "x-board-profile", "x-inspect-token"]) {
    const headers = { ...action.headers };
    delete headers[omit];
    assert.ok([401, 403].includes((await fetch(channels, { ...action, headers })).status));
  }
  const wrongHost = request(origin, { headers: { host: "outside.invalid" } });
  wrongHost.end();
  const [response] = await once(wrongHost, "response");
  response.resume();
  assert.equal(response.statusCode, 403);
});

// Reproduce the read-only cache check without npm, credentials or network.
// Only the test's disposable HOME references the already installed SDK.
async function seedCache(home) {
  const files = ["managed.mjs", "inspector.mjs", "bridge.mjs", "package.json", "package-lock.json"];
  const hash = createHash("sha256");
  const contents = [];
  for (const name of files) {
    const bytes = await readFile(join(import.meta.dirname, name));
    hash.update(name).update(bytes);
    contents.push([name, bytes]);
  }
  const dir = join(home, ".cache/zelto-factory", "board-" + hash.digest("hex"));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const [name, bytes] of contents) await writeFile(join(dir, name), bytes);
  await symlink(join(import.meta.dirname, "node_modules"), join(dir, "node_modules"), "dir");
}

test("Factory CLI and owner HTTP share a bounded project inspector and stop it on server exit", {
  skip: !process.env.FACTORY_BIN,
  timeout: 30000,
}, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "board-inspector-"));
  const exe = resolve(process.env.FACTORY_BIN);
  const cwd = join(home, "project");
  const options = { cwd, env: { PATH: dirname(process.execPath), HOME: home, BOARD_URL: "https://unused.invalid" }, timeout: 15000 };
  const run = async (...args) => JSON.parse((await exec(exe, ["--json", ...args], options)).stdout);
  const status = () => run("board", "inspector-status");
  const stop = () => run("board", "inspector-stop");
  const open = () => run("board", "inspector", "--local");
  t.after(async () => {
    await stop().catch(() => {});
    await rm(home, { recursive: true, force: true });
  });
  await mkdir(cwd);
  await seedCache(home);
  await run("init");
  assert.deepEqual(await status(), { operation: "inspector_status", running: false });
  const [one, two] = await Promise.all([open(), open()]);
  assert.deepEqual(one, two);
  assert.equal(one.local, true);
  assert.equal(one.running, true);
  assert.match(one.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.ok(one.expiresAt > Date.now() / 1000 && one.expiresAt <= Date.now() / 1000 + 1800);
  assert.equal((await status()).url, one.url);
  await assert.rejects(run("board", "inspector", "--scope", "demo", "--remote", "Other"), /Another board is open/);
  assert.equal((await fetch(one.url + "board/channels", post(one.url, { path: "studio" }))).status, 201);
  assert.equal((await stop()).running, false);
  assert.equal((await stop()).running, false);
  await assert.rejects(fetch(one.url));
  // BOARD_URL is intentionally invalid: a remote request must fail closed
  // before a process starts or a credential lookup is attempted.
  await assert.rejects(run("board", "inspector", "--scope", "demo", "--remote", "Example"), /Unset BOARD_URL/);
  const server = spawn(exe, ["serve", "--local-no-auth", "--port", "0"], options);
  const closed = once(server, "close");
  t.after(() => { if (server.exitCode === null) server.kill(); });
  const [ready] = await once(createInterface({ input: server.stderr }), "line");
  assert.match(ready, /^Factory is ready at http:\/\/127.0.0.1:/);
  const factory = ready.split(" ").at(-1);
  const api = await fetch(factory + "/api/v1/command", {
    method: "POST", headers: { "content-type": "application/json", origin: factory },
    body: JSON.stringify({ action: "board_sync", request: { operation: "inspector", local: true } }),
  });
  assert.equal(api.status, 200);
  const restarted = await api.json();
  assert.equal(restarted.url, (await status()).url);
  const channels = await fetch(restarted.url + "board/channels", { headers: marker });
  assert.equal((await channels.json()).channels[0].path, "studio");
  server.kill("SIGTERM");
  await closed;
  for (let i = 0; i < 30 && (await status()).running; i++) await sleep(100);
  assert.equal((await status()).running, false);
  await assert.rejects(fetch(restarted.url));

  // The actual stdio tool accepts the same nested request, and the inspector
  // belongs to that MCP process even if another CLI reads status.
  const mcp = spawn(exe, ["mcp"], options);
  const done = once(mcp, "close");
  t.after(() => { if (mcp.exitCode === null) mcp.kill(); });
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
  const send = (msg) => mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  assert.ok(JSON.parse((await lines.next()).value).result.capabilities.tools);
  send({ method: "notifications/initialized", params: {} });
  send({ id: 2, method: "tools/call", params: { name: "factory_board_sync", arguments: { request: { operation: "inspector", local: true } } } });
  const result = JSON.parse((await lines.next()).value).result;
  assert.ok(!result.isError);
  assert.equal(result.structuredContent.url, (await status()).url);
  mcp.stdin.end();
  await done;
  for (let i = 0; i < 30 && (await status()).running; i++) await sleep(100);
  assert.equal((await status()).running, false);
});
