import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { promisify } from "node:util";
import { Factory } from "../../sdk/dist/index.js";
import { modelServer } from "./mock.mjs";

const binary = resolve(process.env.FACTORY_BIN ?? "target/debug/factory");

test(
  "Pi agents run in the app through CLI, MCP and the SDK over HTTP",
  { timeout: 60000 },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), "Factory Pi "));
    const model = await modelServer();
    const env = {
      HOME: cwd,
      PATH: cwd,
      FACTORY_PI_OLLAMA_PORT: model.port,
      FACTORY_OPENROUTER_MODELS: "example/test",
    };
    // A packaged app must not depend on any PATH executable.
    if (!binary.includes(".app/Contents/Helpers/"))
      await symlink(process.execPath, join(cwd, "node"));
    const children = [];
    const child = (args) => {
      const proc = spawn(binary, args, { cwd, env });
      children.push({ proc, closed: once(proc, "close") });
      return proc;
    };
    t.after(async () => {
      for (const { proc, closed } of children) {
        proc.kill();
        await closed;
      }
      model.close();
      await rm(cwd, { recursive: true, force: true });
    });
    const cli = async (...args) =>
      JSON.parse(
        (
          await promisify(execFile)(
            binary,
            ["--json", "-w", "studio", ...args],
            { cwd, env },
          )
        ).stdout,
      );
    const start = async () => {
      const server = child(["--config", join(cwd, "factory.yaml"), "desktop"]);
      const [line] = await once(
        createInterface({ input: server.stdout }),
        "line",
      );
      const { port } = JSON.parse(line);
      assert.ok(port, line);
      return new Factory({ baseUrl: "http://127.0.0.1:" + port });
    };
    const client = await start();
    const owner = {
      name: "Pi test",
      email: "owner@example.org",
      password: "local test password",
    };
    await client.setup(owner);
    const ws = client.workspace("studio");
    const mcp = child(["mcp"]);
    const lines = createInterface({ input: mcp.stdout })[
      Symbol.asyncIterator
    ]();
    let seq = 0;
    async function rpc(method, params, notify = false) {
      const id = notify ? undefined : ++seq;
      mcp.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n",
      );
      if (notify) return;
      const reply = JSON.parse((await lines.next()).value);
      assert.equal(reply.id, id);
      assert.ok(!reply.error && !reply.result.isError, JSON.stringify(reply));
      return reply.result;
    }
    await rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "pi-test", version: "1" },
    });
    await rpc("notifications/initialized", {}, true);
    const call = async (name, args) =>
      (
        await rpc("tools/call", {
          name: "factory_" + name,
          arguments: { workspace: "studio", ...args },
        })
      ).structuredContent;
    const tool = (await rpc("tools/list", {})).tools.find(
      (tool) => tool.name === "factory_agent_connection",
    );
    assert.match(JSON.stringify(tool.inputSchema), /"pi"/);
    assert.doesNotMatch(JSON.stringify(tool.inputSchema), /api_key/);
    const modelId = "ollama/tiny:latest";
    assert.deepEqual((await ws.connectPi()).models, [modelId]);
    for (const id of ["cli", "mcp", "sdk"]) {
      const edits = [
        {
          op: "add_agent",
          factory: "support",
          id,
          name: id,
          instructions: "Write a report for {{input}}",
          outputs: ["specs"],
        },
        {
          op: "configure_agent",
          id,
          provider: "factory-pi",
          model: modelId,
          enabled: true,
        },
      ];
      const design = (revision) =>
        id === "cli"
          ? cli(
              "design",
              JSON.stringify(edits),
              ...(revision ? ["--revision", revision] : []),
            )
          : id === "mcp"
            ? call("design", { edits, revision })
            : ws.design(edits, revision);
      const preview = await design();
      assert.equal(preview.applied, false);
      assert.equal((await design(preview.revision)).applied, true);
      const { agents } =
        id === "cli"
          ? await cli("agent-grants")
          : id === "mcp"
            ? await call("agent_grants")
            : await client.agentGrants("studio");
      const { fingerprint, granted } = agents.find((a) => a.agent === id);
      assert.equal(granted, false);
      if (id === "cli")
        await cli("grant-agent", id, "--fingerprint", fingerprint, "--confirm");
      else if (id === "mcp")
        await call("grant_agent", { agent: id, fingerprint, confirm: true });
      else await client.grantAgent("studio", id, fingerprint, true);
      const input = "Question from " + id;
      const run = () =>
        id === "cli"
          ? cli("run", id, input, "--key", id)
          : id === "mcp"
            ? call("run", { agent: id, input, key: id })
            : ws.run(id, input, { key: id });
      const ref = await run();
      assert.equal((await run()).id, ref.id);
      const task = await client.waitFor(ref, { intervalMs: 60 });
      assert.equal(task.output, "Pi draft for review", JSON.stringify(task));
      const request = model.requests.at(-1);
      assert.equal(request.model, "tiny:latest");
      assert.equal(request.tools, undefined);
      assert.match(request.messages[0].content, /Write a report/);
      assert.ok(JSON.stringify(request.messages[1]).includes(input));
    }
    assert.equal(model.requests.length, 3);
    assert.equal(
      (await client.state()).tasks.filter(
        (t) => t.status === "review" && t.board === "specs",
      ).length,
      3,
    );
    const turn = await cli(
      "chat",
      "send",
      "Can you help?",
      "--provider",
      "pi",
      "--model",
      modelId,
    );
    assert.match(JSON.stringify(turn), /Pi chat ready/);
    await assert.rejects(
      cli(
        "chat",
        "send",
        "No",
        "--provider",
        "pi",
        "--model",
        "ollama/not-installed",
      ),
    );
    assert.equal(model.requests.length, 4);
    children[0].proc.stdin.end();
    await children[0].closed;
    const restarted = await start();
    await restarted.login({ email: owner.email, password: owner.password });
    assert.ok(
      (await restarted.agentGrants("studio")).agents.every((a) => a.granted),
    );
    assert.equal(
      (await restarted.state()).tasks.filter((t) => t.status === "review")
        .length,
      3,
    );
    await call("agent_connection", { provider: "pi", operation: "disconnect" });
    await cli("agent-connection", "pi", "connect");
    assert.ok(
      (await restarted.agentGrants("studio")).agents.every((a) => !a.granted),
    );
    await restarted.workspace("studio").agentConnection("pi", "disconnect");
    const key = "fixture-only-private";
    assert.deepEqual(
      (await restarted.workspace("studio").connectPi(key)).models,
      ["openrouter/example/test"],
    );
    assert.ok(
      !JSON.stringify(await cli("agent-connection", "pi")).includes(key),
    );
    assert.ok(
      !(await readFile(join(cwd, "factory.yaml"), "utf8")).includes(key),
    );
    await assert.rejects(
      restarted.workspace("studio").connectPi("changed-key"),
    );
  },
);

// Replace fetch only in the disposable test process. Production has no
// configurable cloud endpoint or proxy override for the workspace key.
test("Pi sends the key only to OpenRouter and rejects partial responses", () => {
  const entry = new URL("./dist/worker.mjs", import.meta.url).href;
  const script = `
    import assert from "node:assert/strict"
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), "https://openrouter.ai/api/v1/chat/completions")
      assert.equal(init.redirect, "error")
      assert.equal(new Headers(init.headers).get('authorization'), "Bearer fixture-only")
      const body = JSON.parse(init.body)
      assert.equal(body.model, "example/test")
      assert.ok(!init.body.includes("fixture-only"))
      assert.equal(body.tools, undefined)
      const choice = {index:0,delta:{role:"assistant",content:"A report"},finish_reason:process.argv[1]}
      return new Response("data: " + JSON.stringify({choices:[choice]}) + "\\n\\ndata: [DONE]\\n\\n", {
        headers:{"content-type":"text/event-stream"}
      })
    }
    await import(${JSON.stringify(entry)})
  `;
  for (const reason of ["stop", "length"]) {
    const worker = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script, reason],
      {
        env: {},
        encoding: "utf8",
        timeout: 10000,
        input: JSON.stringify({
          key: "fixture-only",
          model: "example/test",
          systemPrompt: "Summarize",
          input: "Report",
        }),
      },
    );
    assert.equal(worker.status, reason === "stop" ? 0 : 1, worker.stderr);
    assert.equal(worker.stdout, reason === "stop" ? "A report" : "");
    assert.equal(worker.stderr, "");
  }
});
