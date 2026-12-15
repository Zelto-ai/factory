// Optional sidecar. Local SQLite remains the authority for Factory execution.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";

const lease = 120;
const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

class AccessError extends Error {}

export function factoryApi(port, signal) {
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw Error("Use a Factory port between 1 and 65535.");
  }
  // Keep the validator and its read-only snapshot together per connection.
  let cached, token;
  const base = `http://127.0.0.1:${Number(port)}/api/v1/`;
  async function send(path, body, previous) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (previous) headers["If-None-Match"] = previous.tag;
    if (token) headers.Authorization = "Bearer " + token;
    const timeout = AbortSignal.timeout(10_000);
    return fetch(base + path, {
      method: body ? "POST" : "GET",
      headers,
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: body?.action === "logout" ? timeout : AbortSignal.any([signal, timeout]),
    });
  }
  async function request(path, body) {
    const previous = body ? undefined : cached;
    const res = await send(path, body, previous);
    if (res.status === 401 || res.status === 403) {
      cached = undefined;
      throw new AccessError(
        res.status === 403
          ? "Factory denied access. Check the bridge account's workspace permissions."
          : token
            ? "Factory session expired or revoked. Restart the bridge to sign in again."
            : "Factory requires sign-in. Set FACTORY_EMAIL and FACTORY_PASSWORD.",
      );
    }
    if (res.status === 304 && previous) return previous.state;
    if (!res.ok) throw Error(`Factory ${path} failed (HTTP ${res.status}).`);
    const value = await res.json();
    if (!body) {
      const tag = res.headers.get("ETag");
      cached = tag ? { tag, state: value } : undefined;
    }
    return value;
  }
  return {
    async login(email, password) {
      if (email === undefined && password === undefined) return;
      if (!email || !password)
        throw new AccessError("Set both FACTORY_EMAIL and FACTORY_PASSWORD.");
      const res = await send("session", { action: "login", email, password });
      const cookie = res.headers.get("Set-Cookie");
      const value = cookie?.match(/^factory_session_(\d+)=([a-f0-9]{64})(?:;|$)/);
      if (!res.ok || value?.[1] !== String(Number(port))) {
        throw new AccessError(
          `Factory sign-in failed (HTTP ${res.status}). Check your account and port.`,
        );
      }
      token = value[2];
      cached = undefined;
    },
    async logout() {
      if (!token) return;
      try {
        if (!(await send("session", { action: "logout" })).ok) throw Error();
      } catch {
        console.error("Factory sign-out failed. The session may remain active until expiry.");
      } finally {
        token = undefined;
        cached = undefined;
      }
    },
    state: () => request("state"),
    enqueue: (data) => request("command", { action: "enqueue", ...data }),
  };
}

function checkRoute(state, route) {
  const { workspace, board, channel, publish } = route;
  const ws = state.config.workspaces.find((w) => w.id === workspace);
  if (!ws) throw new AccessError("Unknown Factory workspace. Check workspace access.");
  const boards = new Set(ws.boards.map((b) => b.id));
  const watched = new Set(ws.factories.flatMap((f) => f.agents.flatMap((a) => a.watches)));
  if (!boards.has(board) || !watched.has(board)) {
    throw Error("Choose a Factory input board with a worker.");
  }
  for (const [source, target] of publish) {
    if (!boards.has(source) || watched.has(source))
      throw Error("Publish only from unwatched output boards.");
    if (channel === target) throw Error("Input and output channels must differ.");
  }
  return !state.paused.includes(workspace);
}

// A completed task and all its immediate successors are committed together.
// Only explicitly mapped, unwatched output queues count as terminal leaves.
export function inspect(state, route, root) {
  if (!checkRoute(state, route)) return { pending: true };
  const tasks = state.tasks.filter((t) => t.workspace === route.workspace);
  const start = tasks.find((t) => t.id === root);
  if (!start) throw Error("Cannot find the Factory task.");
  const children = new Map();
  for (const task of tasks) {
    if (!task.parent) continue;
    if (!children.has(task.parent)) children.set(task.parent, []);
    children.get(task.parent).push(task);
  }
  const outputs = [];
  let pending = false;
  const queue = [start];
  for (const task of queue) {
    if (task.status === "failed" || task.status === "rejected") {
      return { failure: `Factory task ${task.id} ${task.status}.` };
    }
    if (task.status === "completed") {
      const next = children.get(task.id) ?? [];
      const expected = task.snapshot?.outputs;
      if (
        !expected ||
        expected.length !== next.length ||
        next.some((t) => !expected.includes(t.board))
      ) {
        throw Error("Incomplete Factory task history.");
      }
      queue.push(...next);
    } else if (task.status === "queued" && !task.agent && route.publish.has(task.board)) {
      outputs.push(task);
    } else {
      pending = true;
    }
  }
  return { pending, outputs };
}

export async function processNext({ team, api, route, signal, pollMs = 2000 }) {
  if (!checkRoute(await api.state(), route)) return "paused";
  let claim = await team.tasks.claim({ channel: route.channel, lease }, { signal });
  if (!claim) return "idle";
  const source = claim.task;
  // Board IDs are numeric and board-local. The root event (thread) identifies
  // the source across boards, including independent local test databases.
  const key = "vercel:" + digest(source.thread, source.channel, source.id);
  try {
    signal.throwIfAborted();
    if (!source.text.trim()) {
      await claim.fail("Factory requires a nonempty text task.");
      return "failed";
    }
    const root = await api.enqueue({
      workspace: route.workspace,
      board: route.board,
      input: source.text,
      key,
    });
    if (
      root.workspace !== route.workspace ||
      root.board !== route.board ||
      root.input !== source.text
    ) {
      throw Error("Reclaimed task changed. Check the source and route.");
    }
    for (;;) {
      const result = inspect(await api.state(), route, root.id);
      if (!result.pending || Date.parse(claim.until) - Date.now() < 60_000) {
        claim = await claim.renew(lease);
        if (claim.task.revision !== source.revision)
          throw Error("Board task changed during processing.");
      }
      if (result.pending) {
        await sleep(pollMs, undefined, { signal });
        continue;
      }
      const failure =
        result.failure ||
        (result.outputs.some((out) => out.input.length > 10_000) &&
          "Output exceeds Board's 10,000-character message limit. See Factory for the full result.");
      if (failure) {
        await claim.fail(failure);
        return "failed";
      }
      for (const task of result.outputs) {
        signal.throwIfAborted();
        const channel = route.publish.get(task.board);
        // Idempotent writes stay waiting until complete releases them together.
        await team.tasks.create(channel, {
          id: "factory-" + digest(key, route.workspace, task.id, channel),
          text: task.input,
          noSync: true,
          labels: {
            "factory.source": source.id,
            "factory.task": task.id,
            "factory.workspace": route.workspace,
          },
          needs: [source.id],
        });
      }
      signal.throwIfAborted();
      await claim.complete(`Factory task ${root.id} completed.`);
      return "completed";
    }
  } catch (error) {
    // Losing the lease fences this call. Otherwise leave the source retryable.
    await claim.release().catch(() => {});
    throw error;
  }
}

const usage = `Usage: node bridge.mjs --channel support --workspace studio --board inbox
    [--publish resolved=done] [--port 4141] [--once]
    [--local .factory/board | --remote General]

Default: local Board, two workers. --once claims at most one task and waits
for its outcome. Repeat --publish to map additional terminal boards.
Supply FACTORY_EMAIL and FACTORY_PASSWORD through the environment.`;

export function options(args) {
  const { values } = parseArgs({
    args,
    options: {
      channel: { type: "string" },
      workspace: { type: "string" },
      board: { type: "string" },
      publish: { type: "string", multiple: true },
      port: { type: "string", default: "4141" },
      remote: { type: "string" },
      local: { type: "string" },
      once: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return { help: true };
  const { channel, workspace, board, remote, local } = values;
  const isChannel = (s) => s && s.length <= 2048 && /^[a-z0-9_-]+(\/[a-z0-9_-]+)*$/.test(s);
  if (!workspace || !board || !isChannel(channel)) throw Error(usage);
  if (remote !== undefined && (local !== undefined || !remote.trim())) throw Error(usage);
  const publish = new Map();
  for (const pair of values.publish ?? []) {
    const [source, target, ...rest] = pair.split("=");
    if (!source || !isChannel(target) || rest.length || publish.has(source)) throw Error(usage);
    publish.set(source, target);
  }
  return { ...values, route: { channel, workspace, board, publish } };
}

async function main() {
  const opts = options(process.argv.slice(2));
  if (opts.help) return console.log(usage);
  if (opts.remote && process.env.BOARD_URL)
    throw Error("Unset BOARD_URL before selecting a remote board.");
  const stop = new AbortController();
  const { signal } = stop;
  for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => stop.abort());
  const api = factoryApi(opts.port, signal);
  try {
    await api.login(process.env.FACTORY_EMAIL, process.env.FACTORY_PASSWORD);
  } finally {
    delete process.env.FACTORY_EMAIL;
    delete process.env.FACTORY_PASSWORD;
  }
  try {
    checkRoute(await api.state(), opts.route);
    await runWorkers(opts, api, stop);
  } finally {
    await api.logout();
  }
}

async function runWorkers(opts, api, stop) {
  const { signal } = stop;
  const team = opts.remote
    ? board({ name: opts.remote, ensure: false })
    : board({ backend: local({ dir: opts.local ?? ".factory/board" }) });
  async function worker() {
    while (!signal.aborted) {
      try {
        const status = await processNext({ team, api, route: opts.route, signal });
        if (opts.once || !["idle", "paused"].includes(status)) console.log(status);
        if (opts.once) {
          if (status === "failed") process.exitCode = 1;
          return;
        }
        if (status === "idle" || status === "paused") await sleep(3000, undefined, { signal });
      } catch (error) {
        if (signal.aborted) return;
        if (opts.once || error instanceof AccessError) {
          stop.abort();
          throw error;
        }
        console.error("Bridge error. Retrying in 5s.", error.message);
        await sleep(5000, undefined, { signal }).catch(() => {});
      }
    }
  }
  // Wait for both workers to release outstanding claims before signing out.
  const results = await Promise.allSettled(Array.from({ length: opts.once ? 1 : 2 }, worker));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

if (import.meta.main)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
