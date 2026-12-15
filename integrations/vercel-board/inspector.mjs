// The SDK serves its own inspector bundle, handles profiles and enforces its
// page-only request checks. Factory supplies the loopback transport and lifetime.
import { existsSync, readFileSync, writeSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { board } from "@vercel/board";
import { inspector } from "@vercel/board/inspect";

const host = "127.0.0.1";
const methods = new Set(["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"]);
const forwarded = [
  "accept", "content-type", "content-length", "origin", "sec-fetch-site",
  "x-board-filename", "x-board-profile", "x-inspect-token",
];

function deny(res, status) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify({ error: { code: "inspector_error", message: "Board request failed." } }));
}

function allowed(req, address) {
  const { method, headers, headersDistinct, url } = req;
  if (headersDistinct.host?.length !== 1 || headers.host !== address ||
      !methods.has(method) || !url.startsWith("/") || url.startsWith("//") || url.includes("\\")) {
    return false;
  }
  const origin = "http://" + address;
  if (headers.origin !== undefined && headers.origin !== origin) return false;
  const site = headers["sec-fetch-site"];
  const read = method === "GET" || method === "HEAD";
  // A new tab opened by Factory navigates from another loopback port.
  // Subresources and Board reads/writes must come from the inspector itself.
  if (site && site !== "same-origin" &&
      !(read && (site === "none" || site === "same-site") && headers["sec-fetch-mode"] === "navigate")) {
    return false;
  }
  return read || headers.origin === origin;
}

export async function serveInspector(team) {
  const handle = inspector({ board: team, basePath: "/" });
  const server = createServer({ headersTimeout: 10000, requestTimeout: 120000 }, async (req, res) => {
    const address = host + ":" + server.address()?.port;
    if (!allowed(req, address)) return deny(res, 403);
    const abort = new AbortController();
    res.once("close", () => { if (!res.writableFinished) abort.abort(); });
    try {
      const headers = new Headers();
      for (const name of forwarded) {
        if (req.headers[name] !== undefined) headers.set(name, req.headers[name]);
      }
      // Cookies for localhost are shared across ports. Never pass those, or
      // browser-supplied Authorization, proxy headers or routing overrides.
      const request = new Request("http://" + address + req.url, {
        headers, method: req.method, signal: abort.signal,
        ...(["GET", "HEAD"].includes(req.method) ? {} : { body: Readable.toWeb(req), duplex: "half" }),
      });
      const response = await handle(request);
      if (response.status >= 500) {
        await response.body?.cancel();
        return deny(res, response.status);
      }
      res.writeHead(response.status, {
        ...Object.fromEntries(response.headers),
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "cross-origin-resource-policy": "same-origin",
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
      });
      if (req.method === "HEAD" || !response.body) {
        await response.body?.cancel();
        res.end();
      } else {
        await pipeline(Readable.fromWeb(response.body), res);
      }
    } catch {
      if (res.headersSent) res.destroy();
      else deny(res, 502);
    }
  });
  server.maxConnections = 64;
  server.listen(0, host);
  await once(server, "listening");
  return server;
}

async function launch() {
  process.umask(0o077);
  const { local, scope, remote, parent } = JSON.parse(readFileSync(0, "utf8"));
  const backend = local ? (await import("@vercel/board/backend-local")).local({ dir: "./data" }) : null;
  const team = backend ? board({ backend }) : board({ team: scope, name: remote, ensure: false });
  const lifetime = 30 * 60 * 1000;
  let server;
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 2000).unref();
    server?.close();
    server?.closeAllConnections();
    await backend?.close();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const deadline = Date.now() + lifetime;
  setTimeout(stop, lifetime);
  setInterval(() => {
    if ((parent && process.ppid !== parent) || existsSync("stop")) void stop();
  }, 250);
  // Refuse a missing board or unauthenticated handle. No board is provisioned.
  // Parent and deadline checks also cover a stalled remote preflight.
  await team.me();
  if (stopping) return;
  server = await serveInspector(team);
  // stdout is the locked, private lifetime file supplied by Factory. Never
  // print SDK diagnostics, credentials, callbacks or the board's response.
  writeSync(1, JSON.stringify({
    port: server.address().port,
    expiresAt: Math.floor(deadline / 1000),
    local,
    ...(local ? {} : { scope, remote }),
  }) + "\n");
}

if (import.meta.main) launch().catch(() => process.exit(1));
