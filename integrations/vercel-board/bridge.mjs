// Optional sidecar. Local SQLite remains the authority for Factory execution.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";

const lease = 120;
const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

class AccessError extends Error {}

// A trusted host can operate its own project without a browser account. The
// binary and project are operator choices, never values from a Board message.
export function factoryCli(binary, config, signal) {
  async function request(body) {
    signal.throwIfAborted();
    const input = JSON.stringify(body);
    if (Buffer.byteLength(input) > 1024 * 1024) throw Error("Factory command exceeds 1 MiB.");
    const timeout = AbortSignal.timeout(15_000);
    const child = spawn(binary, ["--config", config, "--json", "command"], {
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        FACTORY_SESSIONS: process.env.FACTORY_SESSIONS,
      },
      signal: AbortSignal.any([signal, timeout]),
      killSignal: "SIGKILL",
    });
    const chunks = [];
    let size = 0;
    const limit = 64 * 1024 * 1024;
    const code = await new Promise((resolve, reject) => {
      child.once("error", () => {
        if (signal.aborted) reject(signal.reason);
        else if (timeout.aborted) reject(Error("Factory command timed out."));
        else reject(new AccessError("Cannot launch Factory. Check --factory-bin."));
      });
      child.once("close", resolve);
      child.stdout.once("error", () => reject(Error("Cannot read the Factory response.")));
      child.stdout.on("data", (chunk) => {
        size += chunk.length;
        if (size > limit) child.kill("SIGKILL");
        else chunks.push(chunk);
      });
      child.stdin.once("error", () => reject(Error("Cannot send the Factory command.")));
      child.stdin.end(input);
    });
    signal.throwIfAborted();
    if (size > limit) throw Error("Factory response exceeds 64 MiB.");
    if (code !== 0) throw Error(`Factory ${body.action} failed. Check the local project and binary.`);
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw Error("Factory returned an invalid command response.");
    }
  }
  return {
    state: () => request({ action: "state" }),
    enqueue: ({ workspace, board, input, key }) =>
      request({ action: "enqueue", workspace, board, input, key }),
  };
}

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
          (await res.json().catch(() => null))?.code_required
            ? "This account needs an authenticator code. Use a dedicated bridge account without one, or the local CLI."
            : `Factory sign-in failed (HTTP ${res.status}). Check your account and port.`,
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
      // A selective run may skip all destinations or send several different
      // tasks to one board. Board review can change the text after delivery.
      const allowed = task.snapshot?.outputs;
      const expected = task.snapshot?.agentRouting
        ? (task.deliveries ?? []).map((delivery) => delivery.board)
        : allowed;
      const actual = next.map((t) => t.board).sort();
      if (
        !allowed ||
        expected.length !== next.length ||
        expected.toSorted().some((board, i) => board !== actual[i] || !allowed.includes(board))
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

// Preserve the original report. Append only references explicitly attached to
// this leaf, never the parent summary or another delivery's artifacts.
function outputText(task) {
  const links = new Set();
  const extra = [];
  for (const { url, title } of task.input_artifacts ?? []) {
    if (links.has(url)) continue;
    links.add(url);
    // A reference to PR #33 does not also link to #3.
    const linked = task.input
      .split(url)
      .slice(1)
      .some((tail) => /^(?:$|[\s)>\]}`]|[.,;:!?](?:\s|$))/.test(tail));
    if (linked) continue;
    const label = title?.replace(/[\\`*_[\]<>~]/g, "\\$&");
    extra.push(label ? `- ${label} · <${url}>` : `- <${url}>`);
  }
  return extra.length ? task.input + "\n\n" + extra.join("\n") : task.input;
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
      const outputs = (result.outputs ?? []).map((task) => ({ task, text: outputText(task) }));
      const failure =
        result.failure ||
        (outputs.some((out) => out.text.length > 10_000) &&
          "Output exceeds Board's 10,000-character message limit. See Factory for the full result.");
      if (failure) {
        await claim.fail(failure);
        return "failed";
      }
      for (const { task, text } of outputs) {
        signal.throwIfAborted();
        const channel = route.publish.get(task.board);
        // Idempotent writes stay waiting until complete releases them together.
        await team.tasks.create(channel, {
          id: "factory-" + digest(key, route.workspace, task.id, channel),
          text,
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

// A sync imports messages, not tasks. Start at the head on each launch and
// leave the durable one-task-per-thread constraint to Board. Re-reading a
// partially processed page is safe even if another importer won the race.
export async function watchSource({ team, api, route, signal, source }) {
  const channel = team.channel(route.channel);
  let { cursor } = await channel.messages({ limit: 1 });
  return async function poll() {
    if (!checkRoute(await api.state(), route)) return "paused";
    const page = await channel.messages({ after: cursor, limit: 100 });
    let promoted = 0;
    for (const message of page.messages) {
      signal.throwIfAborted();
      if (
        message.channel !== route.channel ||
        message.from !== source ||
        message.re !== null ||
        message.deleted ||
        message.task ||
        !message.text.trim()
      ) continue;
      try {
        await team.tasks.create({ re: message.id });
        promoted++;
      } catch (error) {
        if (!["already_a_task", "message_deleted"].includes(error.code)) throw error;
      }
    }
    cursor = page.cursor;
    return promoted ? `Promoted ${promoted} synced thread(s).` : "idle";
  };
}

const usage = `Usage: node bridge.mjs --channel support --workspace studio --board inbox
    [--publish resolved=done] [--once]
    [--port 4141 | --factory-bin factory --config /path/to/factory.yaml]
    [--local .factory/board | --remote General [--scope my-team]]
    [--sync-source <exact message.from key>]

Default: local Board, two workers. --once claims at most one task and waits
for its outcome. Repeat --publish to map additional terminal boards.
--sync-source also makes tasks of new synced roots while running. Use a
trusted channel. With --remote specify --scope. Incompatible with --once.
For HTTP supply FACTORY_EMAIL and FACTORY_PASSWORD through the environment.
--factory-bin and --config use local operator rights instead.`;

export function options(args, env = process.env) {
  const { values } = parseArgs({
    args,
    options: {
      channel: { type: "string" },
      workspace: { type: "string" },
      board: { type: "string" },
      publish: { type: "string", multiple: true },
      port: { type: "string" },
      "factory-bin": { type: "string" },
      config: { type: "string" },
      remote: { type: "string" },
      scope: { type: "string" },
      "sync-source": { type: "string" },
      local: { type: "string" },
      once: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return { help: true };
  const binary = values["factory-bin"];
  if (binary !== undefined || values.config !== undefined) {
    if (!binary?.trim() || !values.config || !isAbsolute(values.config))
      throw Error("Supply --factory-bin and an absolute --config path together.");
    if (values.port !== undefined || env.FACTORY_EMAIL !== undefined || env.FACTORY_PASSWORD !== undefined)
      throw Error("Remove --port, FACTORY_EMAIL and FACTORY_PASSWORD for local operator mode.");
  }
  const { channel, workspace, board, remote, local, scope, "sync-source": source } = values;
  const isChannel = (s) => s && s.length <= 2048 && /^[a-z0-9_-]+(\/[a-z0-9_-]+)*$/.test(s);
  if (!workspace || !board || !isChannel(channel)) throw Error(usage);
  if (remote !== undefined && (local !== undefined || !remote.trim())) throw Error(usage);
  if (scope !== undefined && (!remote || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(scope)))
    throw Error(usage);
  if (source !== undefined) {
    if (values.once) throw Error("--sync-source watches new threads. Remove --once.");
    if (remote && !scope) throw Error("Choose the Vercel team with --scope for automatic intake.");
    if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)?$/.test(source) || source === "board")
      throw Error("Use an exact sync key from the imported message's from field.");
  }
  const publish = new Map();
  for (const pair of values.publish ?? []) {
    const [source, target, ...rest] = pair.split("=");
    if (!source || !isChannel(target) || rest.length || publish.has(source)) throw Error(usage);
    publish.set(source, target);
  }
  return { ...values, port: values.port ?? "4141", binary, source, route: { channel, workspace, board, publish } };
}

async function main() {
  const opts = options(process.argv.slice(2));
  if (opts.help) return console.log(usage);
  if (opts.remote && process.env.BOARD_URL)
    throw Error("Unset BOARD_URL before selecting a remote board.");
  const stop = new AbortController();
  const { signal } = stop;
  for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => stop.abort());
  const api = opts.binary
    ? factoryCli(opts.binary, opts.config, signal)
    : factoryApi(opts.port, signal);
  try {
    await api.login?.(process.env.FACTORY_EMAIL, process.env.FACTORY_PASSWORD);
  } finally {
    delete process.env.FACTORY_EMAIL;
    delete process.env.FACTORY_PASSWORD;
  }
  try {
    checkRoute(await api.state(), opts.route);
    await runWorkers(opts, api, stop);
  } finally {
    await api.logout?.();
  }
}

async function runWorkers(opts, api, stop) {
  const { signal } = stop;
  const team = opts.remote
    ? board({ name: opts.remote, team: opts.scope, ensure: false })
    : board({ backend: local({ dir: opts.local ?? ".factory/board" }) });
  const context = { team, api, route: opts.route, signal };
  const jobs = Array.from({ length: opts.once ? 1 : 2 }, () => () => processNext(context));
  if (opts.source) {
    jobs.push(await watchSource({ ...context, source: opts.source }));
    console.log(`Watching new synced roots from ${opts.source} in ${opts.channel}.`);
  }
  async function worker(next) {
    while (!signal.aborted) {
      try {
        const status = await next();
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
  const results = await Promise.allSettled(jobs.map(worker));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

if (import.meta.main)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
