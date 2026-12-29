import { test } from "node:test";
import assert from "node:assert/strict";
import { discover, run, taskMessage, settleThread } from "./discover.mjs";

const params = {
  workspace: "content",
  task: "first",
  attempt: 1,
  agent: "writer",
  repo: "project",
  model: '["codex-team","gpt-6.3-astra"]',
  environment: "office",
  instructions: "Draft an article.",
  input: "Topic",
};

async function tools(name, args) {
  switch (name) {
    case "t3_environment_read":
      return {
        environmentId: "office",
        label: "Office",
        preferences: { personal: "private" },
      };
    case "t3_environment_links":
      return {
        links: [
          { environmentId: "away", status: "unreachable" },
          { environmentId: "office", status: "reachable" },
          { environmentId: "lab", label: "Studio", status: "reachable" },
        ],
      };
    case "t3_project_list":
      return args.cursor
        ? {
            projects: [
              { id: "project", title: "Editorial", workspaceRoot: "/project" },
              { id: "archive", title: "Archive", archivedAt: "2025-01-01" },
            ],
            nextCursor: null,
          }
        : {
            projects: [
              {
                id: "project",
                title: "Editorial",
                workspaceRoot: "/project",
                scripts: [{ command: "private" }],
              },
              { id: "deleted", deletedAt: "2025-01-01" },
            ],
            nextCursor: 2,
          };
    case "orchestrator_capabilities":
      return {
        providers: [
          {
            providerInstanceId: "codex-team",
            displayName: "Codex team",
            canRunChildTask: true,
            models: [{ id: "gpt-6.3-astra", label: "GPT-6.3-Astra" }],
          },
          {
            providerInstanceId: "disabled",
            canRunChildTask: false,
            models: [{ id: "old" }],
          },
        ],
      };
    default:
      throw Error("Unexpected tool " + name);
  }
}

test("T3 discovers reachable environments, pages projects and excludes scripts and inactive providers", async () => {
  const { environments } = await discover(tools);
  assert.deepEqual(
    environments.map((e) => e.id),
    ["office", "lab"],
  );
  assert.deepEqual(environments[0], {
    id: "office",
    name: "Office",
    projects: [{ id: "project", name: "Editorial", path: "/project" }],
    providers: [
      {
        id: "codex-team",
        name: "Codex team",
        models: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }],
      },
    ],
  });
  const isolated = await discover((name, args) => {
    if (name === "t3_environment_links") throw Error("Links disabled");
    return tools(name, args);
  });
  assert.equal(isolated.environments.length, 1);
});

test("T3 pins the model, keeps an idempotent scoped request, waits and reassembles only the final reply", async () => {
  const catalog = await discover(tools);
  const receipts = [];
  let polls = 0;
  async function call(name, args) {
    assert.equal(args.environmentId, params.environment);
    const ids = { threadId: "thread", runId: "run" };
    switch (name) {
      case "t3_thread_launch":
        receipts.push(args.clientRequestId);
        assert.deepEqual(args.modelSelection, {
          instanceId: "codex-team",
          model: "gpt-6.3-astra",
        });
        assert.equal(args.runtimeMode, "approval-required");
        assert.equal(args.projectId, params.repo);
        assert.match(args.message, /Topic/);
        return ids;
      case "t3_thread_wait":
        assert.equal(args.runId, ids.runId);
        if (!polls++) return { ...ids, timedOut: true, status: "running" };
        return {
          ...ids,
          timedOut: false,
          status: "completed",
          resultRun: { runId: "final", status: "completed" },
        };
      case "t3_thread_read": {
        const item = {
          runId: "final",
          itemId: "result",
          type: "assistant_message",
          status: "completed",
          position: 3,
        };
        if (args.itemId) {
          assert.equal(args.textOffset, 5);
          return { items: [{ ...item, text: " post", textTruncated: false }] };
        }
        return {
          items: [
            {
              ...item,
              runId: "other",
              text: "someone else's changes",
              position: 4,
            },
            { ...item, text: "Draft", textTruncated: true, nextTextOffset: 5 },
            { ...item, text: "progress", position: 2 },
          ],
        };
      }
      default:
        assert.fail(name);
    }
  }
  for (const workspace of ["content", "content", "other"]) {
    assert.equal(
      await run(call, catalog, { ...params, workspace }),
      "Draft post",
    );
  }
  assert.equal(receipts[0], receipts[1]);
  assert.notEqual(receipts[0], receipts[2]);
});

test("T3 never launches missing choices or forwards pending and failed runs", async () => {
  const catalog = await discover(tools);
  const reject = () => assert.fail("No invocation expected.");
  for (const changes of [
    { repo: "missing" },
    { model: "invalid" },
    { environment: "away" },
  ]) {
    await assert.rejects(
      run(reject, catalog, { ...params, ...changes }),
      /Select a current/,
    );
  }
  for (const status of ["failed", "waiting", "interrupted"]) {
    await assert.rejects(
      run(
        async (name) => {
          assert.notEqual(name, "t3_thread_read");
          return { threadId: "id", runId: "run", timedOut: false, status };
        },
        catalog,
        params,
      ),
      /approval|did not complete/,
    );
  }
});

test("T3 limits runtime modes to the selected provider's advertised list", async () => {
  const catalog = await discover(async (name, args) => {
    const data = await tools(name, args);
    if (name === "orchestrator_capabilities")
      data.providers[0].supportedRuntimeModes = [
        "approval-required",
        "auto-accept-edits",
        "full-access",
        "unsupported",
      ];
    return data;
  });
  const supported = catalog.environments[0].providers[0].supportedRuntimeModes;
  assert.deepEqual(supported, [
    "approval-required",
    "auto-accept-edits",
    "full-access",
  ]);
  for (const runtimeMode of supported) {
    let launched;
    await assert.rejects(
      run(
        async (name, args) => {
          assert.equal(name, "t3_thread_launch");
          launched = args.runtimeMode;
          throw Error("stop after launch");
        },
        catalog,
        { ...params, runtimeMode },
      ),
      /stop after launch/,
    );
    assert.equal(launched, runtimeMode);
  }
  for (const runtimeMode of ["auto", "other"]) {
    await assert.rejects(
      run(() => assert.fail("No invocation expected"), catalog, {
        ...params,
        runtimeMode,
      }),
      /does not support/,
    );
  }
});

test("T3 passes only the reasoning option advertised by the selected model", async () => {
  const catalog = await discover(async (name, args) => {
    const data = await tools(name, args);
    if (name === "orchestrator_capabilities")
      data.providers[0].models[0].options = [
        { id: "serviceTier", values: ["priority"] },
        { id: "effort", values: ["low", "xhigh", "low", false, "private value"], default: "low" },
      ];
    return data;
  });
  assert.deepEqual(catalog.environments[0].providers[0].models[0], {
    id: "gpt-6.3-astra", name: "GPT-6.3-Astra", effortOption: "effort",
    efforts: ["low", "xhigh"], defaultEffort: "low",
  });
  await assert.rejects(run(() => assert.fail("Unexpected launch"), catalog,
    { ...params, reasoningEffort: "high" }), /reasoning effort/);
  await assert.rejects(run(async (name, args) => {
    assert.equal(name, "t3_thread_launch");
    assert.deepEqual(args.modelSelection.options, { effort: "xhigh" });
    throw Error("stop after launch");
  }, catalog, { ...params, reasoningEffort: "xhigh" }), /stop after launch/);
});

test("T3 templates expand once and preserve literal input without inferring approval", () => {
  const input = "Board review approved {{input}} $&";
  assert.equal(
    taskMessage({ instructions: "Check {{input}}", input }),
    "Check " + input,
  );
  assert.equal(
    taskMessage({ instructions: "Check", input }),
    "Check\n\n" + input,
  );
  assert.throws(
    () =>
      taskMessage({
        instructions: "{{input}}".repeat(1000),
        input: "x".repeat(65536),
      }),
    /prompt/,
  );
});

test("auto-settle leaves newer work and human replies alone", async () => {
  const checkpoint = {read: () => ({threadId:"original",runId:"run",resultRunId:"final"})};
  const completed = {type:"assistant_message",runId:"final",status:"completed"};
  for (const item of [undefined,{...completed, runId:"later"}, {...completed,type:"user_message"}, {...completed,status:"waiting"}]) {
    assert.equal(await settleThread(async name => {
      assert.equal(name,"t3_thread_read");
      return {items:[item]};
    }, params, checkpoint),false);
  }
  const actions=[];
  assert.equal(await settleThread(async (name,args) => {
    if (name === "t3_thread_read") return {items:[completed]};
    actions.push([name,args]);
  },params,checkpoint),true);
  assert.deepEqual(actions,[["t3_thread_organize",{environmentId:"office",threadId:"original",action:"settle"}]]);
});

test("maintenance titles include only the short issue key and local date", async () => {
  const { launchTitle } = await import("./discover.mjs");
  const base = {maintenance:true,agent:"web-sentry-fix",input:"SENTRY WEB-12 12345\nPrivate data",attempt:2,created:1798592400};
  assert.equal(launchTitle(base),"Sentry · WEB-12 · Corrección de error · 29 dic 2026 · Intento 2");
  assert.equal(launchTitle({...base,input:"private"}),"Sentry · Corrección de error · 29 dic 2026 · Intento 2");
  assert.equal(launchTitle({...base,agent:"web-deps",attempt:1}),"Dependencias · Seguridad y actualizaciones · 29 dic 2026");
});
