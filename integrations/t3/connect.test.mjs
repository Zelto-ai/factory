import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const binary = resolve(process.env.FACTORY_BIN ?? "target/debug/factory");

test(
  "T3 Connect authorizes an isolated workspace, refreshes its catalog and disconnects",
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
    let title = "Editorial";
    let launches = 0;
    let chatting = false;
    const ids = { threadId: "thread", runId: "run" };
    const tools = {
      t3_thread_launch: (args) => {
        assert.equal(args.environmentId, "studio");
        assert.equal(args.projectId, "project");
        assert.deepEqual(args.modelSelection, {
          instanceId: "codex",
          model: "model",
        });
        assert.match(args.message, chatting ? /New podcast/ : /Article/);
        launches++;
        return ids;
      },
      t3_thread_wait: () => ({ ...ids, status: "completed", timedOut: false }),
      t3_thread_read: () => ({
        items: [
          {
            type: "assistant_message",
            status: "completed",
            runId: ids.runId,
            text: chatting
              ? JSON.stringify({
                  answer: "Ready to review.",
                  changes: [
                    { op: "add_factory", id: "podcast", name: "Podcast" },
                  ],
                })
              : "Draft returned from T3",
            position: 2,
          },
        ],
      }),
      t3_environment_read: () => ({ environmentId: "studio", label: "Studio" }),
      t3_environment_links: () => ({ links: [] }),
      t3_project_list: () => ({
        projects: [
          {
            title,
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
            displayName: "Codex",
            canRunChildTask: true,
            models: [{ id: "model", label: "Test model" }],
          },
        ],
      }),
    };
    let challenge, redirect;
    let tokenRequests = 0;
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
          const registration = JSON.parse(body);
          return json({ ...registration, client_id: "test-client" }, 201);
        }
        if (req.url === "/oauth/mcp/token") {
          const form = new URLSearchParams(body);
          if (form.get("grant_type") === "authorization_code") {
            assert.equal(form.get("code"), "test-code");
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
          return json({
            token_type: "Bearer",
            access_token: "fake-access-token",
            refresh_token: "fake-refresh-token",
            expires_in: 3600,
          });
        }
        if (req.url !== "/mcp") return json({ error: "not found" }, 404);
        assert.equal(req.headers.authorization, "Bearer fake-access-token");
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
        const result = tools[params.name](params.arguments);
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
    const auth = new URL(
      (await action("connect", "--url", url)).authorizationUrl,
    );
    assert.equal(auth.origin, new URL(url).origin);
    assert.equal(auth.searchParams.get("client_id"), "test-client");
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    challenge = auth.searchParams.get("code_challenge");
    redirect = auth.searchParams.get("redirect_uri");
    const callback = new URL(redirect);
    callback.searchParams.set("code", "test-code");
    callback.searchParams.set("state", "wrong");
    assert.equal((await fetch(callback)).status, 400);
    assert.equal(tokenRequests, 0);
    callback.searchParams.set("state", auth.searchParams.get("state"));
    const response = await fetch(callback, { redirect: "manual" });
    assert.ok(response.status < 400, await response.text());
    assert.equal(tokenRequests, 1);
    const status = await action("status");
    assert.equal(status.connected, true);
    assert.equal(status.environments[0].projects[0].name, title);
    assert.equal(status.environments[0].providers[0].models[0].id, "model");
    title = "Renamed";
    await action("refresh");
    assert.equal(
      (await action("status")).environments[0].projects[0].name,
      title,
    );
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
              environment: "studio",
              model: '["codex","model"]',
              outputs: ["output"],
              instructions: "Draft the article.",
            },
          ],
        },
      ],
    };
    writeFileSync(
      join(home, "factory.yaml"),
      JSON.stringify({
        version: 1,
        workspaces: [workspace, { ...workspace, id: "other" }],
      }),
    );
    assert.equal(
      JSON.parse(await cli("t3", "status", "-w", "other", "--json")).connected,
      false,
    );
    const task = JSON.parse(
      await cli("run", "-w", "content", "writer", "Article", "--json"),
    );
    await cli("work", "-w", "content", "--limit", "1");
    const completed = JSON.parse(
      await cli("tasks", "-w", "content", task.id, "--json"),
    );
    assert.equal(completed.status, "completed", completed.error);
    assert.equal(completed.output, "Draft returned from T3");
    const tasks = JSON.parse(await cli("tasks", "-w", "content", "--json"));
    assert.equal(
      tasks.filter(
        (t) =>
          t.parent === task.id && t.board === "output" && t.status === "review",
      ).length,
      1,
    );
    assert.equal(launches, 1);
    chatting = true;
    const model = JSON.stringify(["studio", "project", "codex", "model"]);
    const catalog = JSON.parse(
      await cli("chat", "providers", "-w", "content", "--json"),
    );
    const provider = catalog.providers.find((p) => p.id === "t3-connect");
    assert.ok(
      provider?.models.includes(model),
      "Connected T3 models should appear in Chat",
    );
    const chat = JSON.parse(
      await cli(
        "chat",
        "send",
        "-w",
        "content",
        "--provider",
        "t3-connect",
        "--model",
        model,
        "New podcast",
        "--json",
      ),
    );
    assert.equal(chat.turns[0].status, "proposed", chat.turns[0].answer);
    assert.equal(chat.turns[0].answer, "Ready to review.");
    assert.equal(launches, 2);
    await action("disconnect");
    assert.equal((await action("status")).connected, false);
    assert.doesNotMatch(
      readFileSync(join(home, "factory.yaml"), "utf8"),
      /fake-access-token|fake-refresh-token|test-client/,
    );
  },
);
