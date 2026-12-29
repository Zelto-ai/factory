import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const binary = resolve(process.env.FACTORY_BIN ?? "target/debug/factory");

test(
  "T3 Connect isolates overlapping catalogs and routes Chat and workers to the selected account",
  { timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "factory-t3 oauth-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    symlinkSync(process.execPath, join(home, "node"));
    const cli = async (...args) => {
      const { stdout, stderr } = await exec(binary, args, {
        cwd: home,
        env: { HOME: home, PATH: home },
        timeout: 10000,
      });
      assert.doesNotMatch(
        stdout + stderr,
        /fake-access-token|fake-refresh-token|private-command/,
      );
      return stdout;
    };
    const action = async (operation, ...args) =>
      JSON.parse(
        await cli("t3", operation, "-w", "content", ...args, "--json"),
      );
    // These accounts intentionally expose identical remote environment, project and model IDs.
    const titles = {
      personal: "Editorial",
      team: "Launch team",
      laptop: "Design",
    };
    const launches = [];
    const settled = [];
    const modes = [];
    const prompts = [];
    let signingIn, interrupt;
    const catalogRequests = [];
    let chatting = false;
    let routedReply;
    const ids = { threadId: "thread", runId: "run" };
    const tools = {
      t3_thread_launch: (args, account) => {
        assert.equal(args.environmentId, "studio");
        assert.equal(args.projectId, "project");
        assert.deepEqual(args.modelSelection, {
          instanceId: "codex",
          model: "model",
          ...(!chatting ? { options: { reasoningEffort: "high" } } : {}),
        });
        assert.match(args.message, chatting ? /New podcast/ : /Article/);
        modes.push(args.runtimeMode);
        prompts.push(args.message);
        launches.push(account);
        return ids;
      },
      t3_thread_organize: (args, account) => {
        assert.deepEqual(args, {environmentId:"studio",threadId:ids.threadId,action:"settle"});
        settled.push(account);
        return {ok:true};
      },
      t3_thread_wait: () => ({ ...ids, status: "completed", timedOut: false }),
      t3_thread_read: (_, account) => ({
        items: [
          {
            type: "assistant_message",
            status: "completed",
            runId: ids.runId,
            text: chatting
              ? JSON.stringify({
                  answer: "Ready to review on " + account,
                  changes: [
                    { op: "add_factory", id: "podcast", name: "Podcast" },
                  ],
                })
              : routedReply ?? "Draft from " + account,
            position: 2,
          },
        ],
      }),
      t3_environment_read: () => ({ environmentId: "studio", label: "Studio" }),
      t3_environment_links: () => ({ links: [] }),
      t3_project_list: (_, account) => ({
        projects: [
          {
            title: titles[account],
            id: "project",
            workspaceRoot: "/projects/team",
            scripts: [{ command: "private-command" }],
          },
        ],
        nextCursor: null,
      }),
      orchestrator_capabilities: () => ({
        providers: [
          {
            providerInstanceId: "codex",
            supportedRuntimeModes: ["approval-required", "auto"],
            displayName: "Codex",
            canRunChildTask: true,
            models: [{ id: "model", label: "Test model", options: [{ id: "reasoningEffort", values: ["low", "high", "unknown"] }] }],
          },
        ],
      }),
    };
    let challenge, redirect;
    let tokenRequests = 0;
    let rejectRegistration = false;
    let registrationGate, tokenGate;
    function gate() {
      const reached = Promise.withResolvers();
      const release = Promise.withResolvers();
      return {
        reached: reached.promise,
        release: release.resolve,
        wait() {
          reached.resolve();
          return release.promise;
        },
      };
    }
    let failure;
    const server = createServer(async (req, res) => {
      function json(value, status = 200) {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      }
      try {
        let body = "";
        for await (const data of req) body += data;
        if (req.url === "/oauth/mcp/register") {
          if (rejectRegistration) return json({ error: "unavailable" }, 503);
          if (registrationGate) await registrationGate.wait();
          const registration = JSON.parse(body);
          return json({ ...registration, client_id: "test-client" }, 201);
        }
        if (req.url === "/oauth/mcp/token") {
          const form = new URLSearchParams(body);
          if (form.get("grant_type") === "authorization_code") {
            assert.equal(form.get("code"), "test-code-" + signingIn);
            assert.equal(form.get("redirect_uri"), redirect);
            assert.equal(
              createHash("sha256")
                .update(form.get("code_verifier"))
                .digest("base64url"),
              challenge,
            );
          } else {
            assert.equal(form.get("grant_type"), "refresh_token");
            assert.equal(form.get("refresh_token"), "fake-refresh-token");
          }
          tokenRequests++;
          if (tokenGate) await tokenGate.wait();
          return json({
            token_type: "Bearer",
            access_token: "fake-access-token-" + signingIn,
            refresh_token: "fake-refresh-token",
            expires_in: 3600,
          });
        }
        if (req.url !== "/mcp") return json({ error: "not found" }, 404);
        const account = Object.keys(titles).find(
          (key) =>
            req.headers.authorization === "Bearer fake-access-token-" + key,
        );
        assert.ok(account, "Expected one of the issued account credentials");
        if (req.method === "DELETE") return res.writeHead(204).end();
        const { id, method, params } = JSON.parse(body);
        const reply = (result) => json({ jsonrpc: "2.0", id, result });
        if (method === "initialize") {
          res.setHeader("mcp-session-id", "session");
          return reply({
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "T3", version: "1" },
          });
        }
        assert.equal(req.headers["mcp-session-id"], "session");
        if (method === "notifications/initialized")
          return res.writeHead(202).end();
        if (method === "tools/list")
          return reply({
            tools: Object.keys(tools).map((name) => ({
              name,
              inputSchema: { type: "object" },
            })),
          });
        assert.equal(method, "tools/call");
        assert.ok(Object.hasOwn(tools, params.name));
        if (params.name === "t3_project_list") catalogRequests.push(account);
        if (params.name === "t3_thread_wait" && interrupt) {
          const stop = interrupt;
          interrupt = undefined;
          stop();
          return res.end();
        }
        const result = tools[params.name](params.arguments, account);
        if (params.name === "t3_thread_read") {
          // The MCP HTTP transport can send event streams and text-only tool results.
          const event = {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result) }],
            },
          };
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(": keepalive\n\n");
          return res.end("data: " + JSON.stringify(event) + "\n\n");
        }
        return reply({
          structuredContent: result,
          content: [{ type: "text", text: JSON.stringify(result) }],
        });
      } catch (error) {
        failure = error;
        json({ error: "fixture mismatch" }, 500);
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
      server.closeAllConnections();
      if (failure) throw failure;
    });
    await cli("init", "--template", "content");
    const url = "http://127.0.0.1:" + server.address().port + "/mcp";
    async function begin(name) {
      return new URL(
        (
          await action(
            "connect",
            "--url",
            url,
            ...(name ? ["--connection", name] : []),
          )
        ).authorizationUrl,
      );
    }
    async function approve(account, auth, expectedStatus = 200) {
      signingIn = account;
      const before = tokenRequests;
      assert.equal(auth.origin, new URL(url).origin);
      assert.equal(auth.searchParams.get("client_id"), "test-client");
      assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
      challenge = auth.searchParams.get("code_challenge");
      redirect = auth.searchParams.get("redirect_uri");
      const callback = new URL(redirect);
      callback.searchParams.set("code", "test-code-" + account);
      callback.searchParams.set("state", "wrong");
      assert.equal((await fetch(callback)).status, 400);
      assert.equal(tokenRequests, before);
      callback.searchParams.set("state", auth.searchParams.get("state"));
      const response = await fetch(callback, { redirect: "manual" });
      assert.equal(response.status, expectedStatus, await response.text());
      assert.equal(tokenRequests, before + 1);
    }
    await t.test("a restarted pending sign-in invalidates its old callback", async () => {
      const first = await begin();
      await assert.rejects(
        action("connect", "--url", url.replace("127.0.0.1", "localhost")),
        /another URL/,
      );
      const second = await begin();
      assert.notEqual(first.searchParams.get("state"), second.searchParams.get("state"));
      assert.notEqual(first.searchParams.get("code_challenge"), second.searchParams.get("code_challenge"));
      const stale = new URL(first.searchParams.get("redirect_uri"));
      stale.searchParams.set("state", first.searchParams.get("state"));
      stale.searchParams.set("code", "ignored");
      const response = await fetch(stale);
      assert.equal(response.status, 400);
      assert.match(await response.text(), /latest link/);
      assert.equal(tokenRequests, 0);
      assert.equal((await action("status")).pending, true);
      await approve("personal", second);
      await assert.rejects(begin(), /name is in use/);
    });
    const status = await action("status");
    assert.equal(status.connected, true);
    assert.equal(status.environments[0].projects[0].name, titles.personal);
    assert.equal(status.environments[0].providers[0].models[0].id, "model");
    titles.personal = "Renamed";
    await action("refresh");
    assert.equal(
      (await action("status")).environments[0].projects[0].name,
      titles.personal,
    );
    assert.equal(status.environments[0].id, "studio");
    await t.test("failed registration preserves pending approval and completed approval wins over a late registration", async () => {
      const first = await begin("Team Mac");
      rejectRegistration = true;
      await assert.rejects(begin("Team Mac"), /refused/);
      rejectRegistration = false;
      assert.equal((await action("status")).pending, true);
      registrationGate = gate();
      const restart = assert.rejects(begin("Team Mac"), /connection changed/i);
      await registrationGate.reached;
      try {
        await approve("team", first);
      } finally {
        registrationGate.release();
        registrationGate = undefined;
      }
      await restart;
      assert.equal((await action("status")).pending, false);
    });
    await t.test("a callback already exchanging a code cannot replace a newer approval", async () => {
      const first = await begin("Laptop");
      tokenGate = gate();
      const stale = approve("laptop", first, 400);
      await tokenGate.reached;
      let second;
      try {
        second = await begin("Laptop");
      } finally {
        tokenGate.release();
        tokenGate = undefined;
      }
      await stale;
      assert.equal((await action("status")).pending, true);
      await approve("laptop", second);
    });
    const all = await action("status");
    assert.equal(all.connections.length, 3);
    assert.equal(new Set(all.connections.map((c) => c.id)).size, 3);
    assert.ok(
      all.connections.every(
        (c) => c.connected && c.url === url && c.environments.length === 1,
      ),
    );
    assert.deepEqual(
      all.connections
        .map((c) => c.name)
        .filter((n) => ["Team Mac", "Laptop"].includes(n))
        .sort(),
      ["Laptop", "Team Mac"],
    );
    const findEnv = (data, account) =>
      data.environments.find((e) => e.projects[0].name === titles[account]);
    assert.deepEqual(findEnv(all, "team").providers[0].models[0].efforts, ["low", "high"]);
    const team = findEnv(all, "team").id;
    const laptop = findEnv(all, "laptop").id;
    assert.equal(new Set(["studio", team, laptop]).size, 3);
    assert.equal(findEnv(all, "personal").id, "studio");
    catalogRequests.length = 0;
    titles.team = "Editorial team";
    await action("refresh", "--connection", "Team Mac");
    const refreshed = await action("status");
    assert.deepEqual(catalogRequests, ["team"]);
    assert.equal(findEnv(refreshed, "team").id, team);
    assert.equal(findEnv(refreshed, "laptop").id, laptop);
    assert.equal(findEnv(refreshed, "personal").id, "studio");
    catalogRequests.length = 0;
    titles.personal = "Fresh editorial";
    titles.laptop = "Creative team";
    await action("refresh");
    const refreshedAll = await action("status");
    assert.deepEqual(catalogRequests.sort(), ["laptop", "personal", "team"]);
    assert.equal(findEnv(refreshedAll, "personal").id, "studio");
    assert.equal(findEnv(refreshedAll, "laptop").id, laptop);
    assert.equal(findEnv(refreshedAll, "team").id, team);
    // A second workspace with identical agent settings must not inherit the grant.
    const workspace = {
      id: "content",
      name: "Content",
      boards: [{ id: "output", name: "Output", review: true }],
      factories: [
        {
          id: "studio",
          name: "Studio",
          agents: [
            {
              id: "writer",
              name: "Writer",
              provider: "t3-connect",
              repo: "project",
              reasoningEffort: "high",
              environment: "studio",
              model: '["codex","model"]',
              outputs: ["output"],
              instructions: "Draft the article.",
            },
          ],
        },
      ],
    };
    function saveAgent(environment) {
      workspace.factories[0].agents[0].environment = environment;
      writeFileSync(
        join(home, "factory.yaml"),
        JSON.stringify({
          version: 1,
          workspaces: [workspace, { ...workspace, id: "other" }],
        }),
      );
    }
    saveAgent("studio");
    assert.equal(
      JSON.parse(await cli("t3", "status", "-w", "other", "--json")).connected,
      false,
    );
    async function worker(environment, account, restart = false) {
      chatting = false;
      const before = settled.length;
      saveAgent(environment);
      const task = JSON.parse(
        await cli("run", "-w", "content", "writer", "Article", "--json"),
      );
      if (restart) {
        // Stop the worker after a confirmed remote launch, before its first wait returns.
        const child = spawn(binary, ["work", "-w", "content", "--limit", "1"], {
          cwd: home,
          env: { HOME: home, PATH: home },
          timeout: 8000,
        });
        interrupt = () => child.kill("SIGKILL");
        assert.equal((await once(child, "exit"))[1], "SIGKILL");
        const db = new DatabaseSync(join(home, ".factory", "tasks.sqlite3"));
        try {
          assert.equal(
            db
              .prepare(
                "UPDATE factory_tasks SET lease_until=unixepoch()-1 WHERE id=? AND status='running'",
              )
              .run(task.id).changes,
            1,
          );
        } finally {
          db.close();
        }
      }
      if (restart) {
        workspace.factories[0].agents[0].reasoningEffort = "low";
        workspace.factories[0].agents[0].runtimeMode = "auto";
        saveAgent(environment);
      }
      await cli("work", "-w", "content", "--limit", "1");
      if (restart) {
        workspace.factories[0].agents[0].reasoningEffort = "high";
        delete workspace.factories[0].agents[0].runtimeMode;
        saveAgent(environment);
      }
      const completed = JSON.parse(
        await cli("tasks", "-w", "content", task.id, "--json"),
      );
      assert.equal(completed.status, "completed", completed.error);
      if (restart) {
        assert.equal(completed.attempt, 1);
        assert.equal(
          completed.history.filter((e) => e.text === "Reconnecting to T3 Code")
            .length,
          1,
        );
      }
      assert.equal(completed.output, "Draft from " + account);
      assert.deepEqual(settled.slice(before),workspace.factories[0].agents[0].autoSettle===false ? [] : [account]);
      const tasks = JSON.parse(await cli("tasks", "-w", "content", "--json"));
      assert.equal(
        tasks.filter(
          (t) =>
            t.parent === task.id &&
            t.board === "output" &&
            t.status === "review",
        ).length,
        1,
      );
    }
    const modelId = (environment) =>
      JSON.stringify([environment, "project", "codex", "model"]);
    const chatCommand = (environment) =>
      cli(
        "chat",
        "send",
        "-w",
        "content",
        "--provider",
        "t3-connect",
        "--model",
        modelId(environment),
        "New podcast",
        "--json",
      );
    async function send(environment, account) {
      chatting = true;
      const model = modelId(environment);
      const catalog = JSON.parse(
        await cli("chat", "providers", "-w", "content", "--json"),
      );
      const provider = catalog.providers.find((p) => p.id === "t3-connect");
      assert.ok(
        provider?.models.includes(model),
        "Connected T3 models should appear in Chat",
      );
      const chat = JSON.parse(await chatCommand(environment));
      assert.equal(chat.turns[0].status, "proposed", chat.turns[0].answer);
      assert.equal(chat.turns[0].answer, "Ready to review on " + account);
    }
    await worker("studio", "personal");
    await send(team, "team");
    await action("disconnect", "--connection", "Team Mac");
    const remaining = await action("status");
    assert.ok(remaining.connected);
    assert.equal(remaining.connections.length, 2);
    assert.deepEqual(
      remaining.environments.map((e) => e.id).sort(),
      ["studio", laptop].sort(),
    );
    await assert.rejects(chatCommand(team), /Choose a connected T3/);
    await worker(laptop, "laptop", true);
    await send("studio", "personal");
    await action("disconnect");
    const solo = await action("status");
    assert.ok(solo.connected);
    assert.equal(solo.connections.length, 1);
    assert.equal(solo.environments[0].id, laptop);
    await assert.rejects(chatCommand("studio"), /Choose a connected T3/);
    await send(laptop, "laptop");
    assert.deepEqual(launches, [
      "personal",
      "team",
      "laptop",
      "personal",
      "laptop",
    ]);
    assert.deepEqual(modes, Array(5).fill("approval-required"));
    const agent = workspace.factories[0].agents[0];
    agent.runtimeMode = "auto";
    saveAgent(laptop);
    const grants = async () =>
      JSON.parse(await cli("agent-grants", "-w", "content", "--json")).agents;
    assert.deepEqual(await grants(), []);
    await worker(laptop, "laptop", true);
    assert.equal(modes.at(-1), "auto");
    await send(laptop, "laptop");
    assert.equal(modes.at(-1), "approval-required");
    agent.runtimeMode = "full-access";
    saveAgent(laptop);
    const unsupported = JSON.parse(await cli("run", "-w", "content", "writer", "Article", "--json"));
    await cli("work", "-w", "content", "--limit", "1");
    const denied = JSON.parse(await cli("tasks", "-w", "content", unsupported.id, "--json"));
    assert.equal(denied.status, "failed");
    assert.match(denied.error, /T3 agent|approval mode/);
    // A real channel decision, including the edited text, reaches the MCP launch.
    assert.ok(
      prompts.every((p) => !p.includes("Factory channel review approved")),
    );
    chatting = false;
    delete agent.runtimeMode;
    agent.instructions = "Process {{input}} only.";
    agent.watches = ["proposals"];
    workspace.boards.push({ id: "proposals", name: "Proposals", review: true });
    saveAgent(laptop);
    const proposal = JSON.parse(
      await cli(
        "enqueue",
        "-w",
        "content",
        "proposals",
        "Unreviewed draft",
        "--json",
      ),
    );
    await cli(
      "approve",
      "-w",
      "content",
      proposal.id,
      "Article edit $&",
      "--version",
      String(proposal.version),
    );
    await cli("work", "-w", "content", "--limit", "1");
    const message = prompts.at(-1);
    assert.match(message, /Factory channel review approved/);
    assert.ok(message.includes(proposal.id));
    assert.match(message, /^Process Article edit \$& only\.$/m);
    assert.match(message, /For deliverables,.*"artifacts"/);
    assert.doesNotMatch(message, /Unreviewed draft|\{\{input\}\}/);
    assert.equal(message.split("Article edit").length, 2);
    const finished = JSON.parse(
      await cli("tasks", "-w", "content", proposal.id, "--json"),
    );
    const revise = async () =>
      JSON.parse(
        await cli(
          "send-back",
          "-w",
          "content",
          proposal.id,
          "--version",
          String(finished.version),
          "Add a source",
          "--json",
        ),
      );
    const revision = await revise();
    assert.equal(revision.revision_of, proposal.id);
    assert.equal((await revise()).id, revision.id);
    await cli("work", "-w", "content", "--limit", "1");
    const revised = prompts.at(-1);
    assert.match(revised, /Process Article edit/);
    assert.match(revised, /Draft from laptop/);
    assert.match(revised, /Add a source/);
    assert.ok(revised.includes(proposal.id));
    agent.runtimeMode = "auto";
    saveAgent(laptop);
    assert.deepEqual(await grants(), []);
    await worker(laptop, "laptop", true);
    assert.equal(modes.at(-1), "auto");
    agent.agentRouting = true;
    agent.outputs = ["reports", "help"];
    workspace.boards.push({ id: "reports", name: "Reports" }, { id: "help", name: "Human help", review: true });
    workspace.factories[0].layout = {
      annotations: [{
        id: "page-counter", type: "metric", metric: "pages", label: "Published pages",
        x: 0, y: 0, display: "counter", agentId: "writer", operation: "increment",
        guidance: "Only count published pages from this run.",
      }],
    };
    saveAgent(laptop);
    routedReply = JSON.stringify({ summary: "Article checked", metrics: {pages: 2}, tasks: [
      {board:"reports",text:"Title updated"},
      {board:"help",text:"Can you confirm the author?"}
    ]});
    const routed = JSON.parse(await cli("run", "-w", "content", "writer", "Article", "--json"));
    await cli("work", "-w", "content", "--limit", "1");
    assert.match(prompts.at(-1), /"help":"Human help"/);
    const report = JSON.parse(await cli("tasks", "-w", "content", routed.id, "--json"));
    assert.equal(report.output, "Article checked");
    assert.deepEqual(report.deliveries, JSON.parse(routedReply).tasks);
    assert.match(prompts.at(-1), /Only count published pages from this run/);
    assert.match(prompts.at(-1), /"operation":"increment"/);
    assert.deepEqual(report.measurements, { pages: 2 });
    const recorded = JSON.parse(await cli("metrics", "-w", "content", "list", "--json"));
    assert.equal(recorded.metrics[0].value, 2);
    assert.equal(recorded.metrics[0].history.length, 1);
    delete workspace.factories[0].layout;
    workspace.boards.splice(-2);
    delete agent.outputs;
    delete agent.agentRouting;
    delete agent.watches;
    workspace.boards.pop();
    agent.instructions = "Draft the article.";
    agent.runtimeMode = "auto";
    saveAgent(laptop);
    agent.autoSettle = false;
    routedReply = undefined;
    agent.outputs = ["output"];
    await worker(laptop, "laptop");
    await action("disconnect", "--connection", "Laptop");
    assert.deepEqual(await grants(), []);
    assert.equal((await action("status")).connected, false);
    assert.doesNotMatch(
      readFileSync(join(home, "factory.yaml"), "utf8"),
      /fake-access-token|fake-refresh-token|test-client/,
    );
  },
);
