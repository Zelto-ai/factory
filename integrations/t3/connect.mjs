// Embedded after discover.mjs. The Rust host supplies one JSON request over stdin.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
const params = JSON.parse(readFileSync(0, "utf8"));
const file = params.file;
const now = () => Math.floor(Date.now() / 1000);
const nonce = () => randomBytes(32).toString("base64url");
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const load = () => JSON.parse(readFileSync(file, "utf8"));
function currentConnection() {
  try {
    return load();
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
function save(value, destination = file) {
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const tmp = destination + "." + nonce();
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  renameSync(tmp, destination);
}
// A pending OAuth listener lives in its own process. Serialize only the final
// comparison and atomic rename, never a network request. SQLite releases its
// lock on process exit, including crashes. Rust disconnect takes the same lock.
function replaceConnection(matches, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const lock = new DatabaseSync(file + ".lock");
  try {
    lock.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    if (!matches(currentConnection()))
      throw Error("T3 connection changed. Check the latest status in workspace settings.");
    save(value);
  } finally {
    lock.close();
  }
}
function endpoint(value) {
  const u = new URL(value);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname != "/mcp" ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
    )
  )
    throw Error("Use an HTTPS or local T3 MCP URL ending in /mcp.");
  return u;
}
async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: "POST",
    body,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(55000),
  });
  if (!res.ok)
    throw Error(
      res.status === 401
        ? "T3 authorization expired. Connect again."
        : "T3 refused the request. Check MCP access and permissions.",
    );
  return res;
}
async function rpcClient({ url, token }) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: "Bearer " + token,
  };
  let seq = 0;
  async function rpc(method, args, notify = false) {
    const id = notify ? undefined : ++seq;
    const res = await post(
      endpoint(url),
      JSON.stringify({ jsonrpc: "2.0", id, method, params: args }),
      headers,
    );
    if (res.headers.has("mcp-session-id"))
      headers["Mcp-Session-Id"] = res.headers.get("mcp-session-id");
    if (notify) {
      await res.body?.cancel();
      return;
    }
    let value;
    if (res.headers.get("content-type")?.includes("text/event-stream")) {
      let pending = "",
        size = 0;
      outer: for await (const chunk of res.body.pipeThrough(
        new TextDecoderStream(),
      )) {
        size += chunk.length;
        if (size > 8e6) throw Error("T3 response too large.");
        pending += chunk;
        const events = pending.split(/\r?\n\r?\n/);
        pending = events.pop();
        for (const event of events) {
          const data = event
            .split(/\r?\n/)
            .filter((s) => s.startsWith("data:"))
            .map((s) => s.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          const parsed = JSON.parse(data);
          if (parsed.id === id) {
            value = parsed;
            break outer;
          }
        }
      }
    } else value = await res.json();
    if (value?.id !== id || value.error || value.result?.isError)
      throw Error(
        "T3 could not complete " +
          (args.name || method) +
          ". Check the permissions granted to Factory.",
      );
    return value.result;
  }
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "Factory", version: "0.1.0" },
  });
  headers["MCP-Protocol-Version"] = init.protocolVersion;
  await rpc("notifications/initialized", {}, true);
  return async (name, args) => {
    const result = await rpc("tools/call", { name, arguments: args });
    return (
      result.structuredContent ??
      JSON.parse(result.content.find((c) => c.type === "text").text)
    );
  };
}
async function connect() {
  const url = endpoint(params.url);
  const prior = currentConnection();
  if (
    (prior?.token && prior.expires > now()) ||
    (prior?.pendingUntil > now() && prior.url !== url.href)
  )
    throw Error("T3 connection name is in use. Choose a different name.");
  const state = nonce(),
    verifier = nonce();
  const pending = (record) => record?.state === state && record.pendingUntil > now();
  let used = false,
    redirect,
    client;
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const callback = new URL(req.url, redirect);
    const q = callback.searchParams;
    if (
      req.method !== "GET" ||
      req.headers.host !== new URL(redirect).host ||
      callback.pathname !== "/callback" ||
      q.get("state") !== state ||
      used ||
      (q.has("iss") && q.get("iss") !== url.origin)
    ) {
      res.writeHead(400).end("Invalid authorization response.");
      return;
    }
    used = true;
    try {
      if (!q.get("code") || !pending(currentConnection())) throw Error();
      const response = await post(
        url.origin + "/oauth/mcp/token",
        new URLSearchParams({
          client_id: client,
          code: q.get("code"),
          redirect_uri: redirect,
          grant_type: "authorization_code",
          code_verifier: verifier,
          resource: url.href,
        }),
      );
      const { access_token: token, expires_in } = await response.json();
      if (!text(token) || !(expires_in > 0)) throw Error();
      const record = {
        url: url.href,
        token,
        expires: now() + Number(expires_in),
        since: now(),
      };
      const catalog = await discover(await rpcClient(record), "", params.efforts);
      replaceConnection(pending, { ...record, ...catalog });
      res.end("Factory is connected. Return to workspace settings.");
    } catch {
      let error =
        "T3 connection failed. Check access, approve the requested tools and try again.";
      try {
        replaceConnection(pending, { error, url: url.href });
      } catch (e) {
        if (e.message.startsWith("T3 connection changed."))
          error = "This approval link is no longer active. Use the latest link in Factory workspace settings.";
      }
      res.writeHead(400).end(error);
    } finally {
      server.close();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  redirect = "http://127.0.0.1:" + server.address().port + "/callback";
  try {
    const response = await post(
      url.origin + "/oauth/mcp/register",
      JSON.stringify({
        client_name: ["Factory", params.workspace, params.connection].join(
          " · ",
        ),
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
      }),
      { "Content-Type": "application/json" },
    );
    client = (await response.json()).client_id;
    if (!text(client)) throw Error();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client,
      redirect_uri: redirect,
      state,
      resource: url.href,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    // Keep the current approval working until registration succeeds. A prior
    // callback or another restart may already have won while we were waiting.
    replaceConnection(
      (current) => JSON.stringify(current) === JSON.stringify(prior),
      { url: url.href, state, pendingUntil: now() + 300 },
    );
    emit({
      connected: false,
      pending: true,
      url: url.href,
      environments: [],
      authorizationUrl: url.origin + "/oauth/mcp/authorize?" + query,
    });
    setTimeout(() => server.close(), 300000).unref();
  } catch (e) {
    server.close();
    throw e;
  }
}
try {
  if (params.operation === "connect") await connect();
  else {
    const record = load();
    if (!record.token || record.expires <= now())
      throw Error("T3 authorization expired. Connect again.");
    if (params.operation === "run" && params.created < record.since)
      throw Error("Submit a new task after connecting T3.");
    if (
      params.operation === "run" &&
      params.runtimeMode &&
      params.runtimeMode !== "approval-required" &&
      createHash("sha256").update(record.token).digest("hex") !==
        params.connectionKey
    )
      throw Error("T3 connection changed. Authorize this agent again.");
    const call = await rpcClient(record);
    if (params.operation === "refresh") {
      const catalog = await discover(call, "", params.efforts);
      replaceConnection((current) => current?.token === record.token, { ...record, ...catalog });
      emit({ connected: true, url: record.url, ...catalog });
    } else if (params.operation === "run" || params.operation === "settle") {
      const connection = createHash("sha256")
        .update(record.token)
        .digest("hex");
      const checkpoint = params.receipt
        ? {
            write(ids) {
              save({ ...ids, connection }, params.receipt);
            },
            read(clientRequestId) {
              const saved = JSON.parse(readFileSync(params.receipt, "utf8"));
              if (
                saved.connection !== connection ||
                saved.clientRequestId !== clientRequestId ||
                saved.environmentId !== params.environment
              )
                throw Error(
                  "T3 run belongs to a different connection or task. Check the original thread.",
                );
              return saved;
            },
          }
        : undefined;
      if (params.operation === "settle")
        emit({ settled: await settleThread(call, params, checkpoint) });
      else emit({ answer: await run(call, record, params, checkpoint) });
    }
  }
} catch (e) {
  emit({
    failure: /^(T3 |Submit a new|Select a current|Use an HTTPS)/.test(e.message)
      ? e.message
      : "Could not contact T3. Check the MCP URL and reconnect from workspace settings.",
  });
}
