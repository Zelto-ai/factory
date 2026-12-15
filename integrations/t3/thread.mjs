// Trusted session adapter. No CLI arguments come from task text or a repository path
// in factory.yaml. Only exact matches against the operator's private bindings run.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

const env = process.env;
const fields = ["workspace", "agent", "repo", "environment", "model"];
const alias = (value) => typeof value === "string" && /^[a-z0-9_-]{1,96}$/.test(value);
const flagValue = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,160}$/.test(value);
// T3 embeds a percent-encoded thread ID inside run IDs. Treat both as opaque data.
const id = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:%-]{0,255}$/.test(value);

class AdapterError extends Error {}
function ensure(condition, message) {
  if (!condition) throw new AdapterError(message);
}

function settings(path) {
  ensure(path && isAbsolute(path), "Supply an absolute path to a private T3 settings file.");
  const file = lstatSync(path);
  ensure(file.isFile() && !(file.mode & 0o077), "Protect the T3 settings file with mode 0600.");
  const config = JSON.parse(readFileSync(path, "utf8"));
  const timeout = Number(env.FACTORY_SESSION_TIMEOUT_SECS ?? 120) - 5;
  const seconds = config.timeoutSeconds ?? timeout;
  ensure(
    Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= timeout && seconds <= 86_400,
    "T3 timeoutSeconds must be at least 1 and leave Factory five seconds to record the result.",
  );
  const matches = config.bindings.filter((binding) =>
    fields.every(
      (field) =>
        typeof binding[field] === "string" &&
        binding[field] &&
        binding[field] === env["FACTORY_" + field.toUpperCase()],
    ),
  );
  ensure(
    matches.length === 1,
    "No unique T3 binding for this workspace, agent, repository, environment and model.",
  );
  const binding = matches[0];
  ensure(
    alias(binding.workspace) &&
      alias(binding.agent) &&
      isAbsolute(binding.project) &&
      flagValue(binding.base) &&
      flagValue(binding.provider) &&
      flagValue(binding.modelId),
    "Check the T3 project path, worktree base, provider and model in the private binding.",
  );
  ensure(isAbsolute(config.cli), "Set an absolute path to the T3 executable.");
  accessSync(config.cli, constants.X_OK);
  return { cli: config.cli, binding, seconds };
}

function launch(path) {
  const { cli, binding, seconds } = settings(path);
  const task = env.FACTORY_TASK_ID;
  const attempt = Number(env.FACTORY_ATTEMPT);
  ensure(
    alias(task) && Number.isSafeInteger(attempt) && attempt > 0,
    "Missing Factory task ID or attempt.",
  );
  const input = readFileSync(0);
  // A revision can include instructions, input, previous draft and feedback.
  ensure(
    input.length && input.length <= 4 * 65536 + 128,
    "Expected a bounded Factory prompt on stdin.",
  );
  const title = `Factory ${binding.agent.slice(0, 28)} · ${task} · ${attempt}`;
  const args = [
    "thread",
    "start",
    binding.project,
    "-",
    "--title",
    title,
    "--worktree",
    binding.base,
    "--provider",
    binding.provider,
    "--model",
    binding.modelId,
    "--wait",
    "--json",
  ];
  const dir = join(path + ".runs", binding.workspace, task);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pending = join(dir, "pending.json");
  const finished = join(dir, attempt + ".json");
  const receipt = { title, task, attempt, started: new Date().toISOString(), status: "starting" };
  // A crash after this durable marker may leave the T3 server working. Never
  // start another thread for this task until an operator reconciles it.
  try {
    writeFileSync(pending, JSON.stringify(receipt), { flag: "wx", mode: 0o600, flush: true });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new AdapterError(
      `T3 task ${task} has a pending receipt. Check its thread before retrying.`,
    );
  }
  if (existsSync(finished)) {
    unlinkSync(pending);
    throw new AdapterError("This T3 attempt already has a receipt.");
  }

  const cliEnv = {};
  for (const key of ["HOME", "PATH", "USER", "TMPDIR", "LANG", "T3CODE_HOME", "XDG_CONFIG_HOME"]) {
    if (env[key]) cliEnv[key] = env[key];
  }
  const result = spawnSync(cli, args, {
    cwd: dirname(path),
    env: cliEnv,
    input,
    timeout: seconds * 1000,
    killSignal: "SIGKILL",
    maxBuffer: 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let answer;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    // An interrupted wait or an incompatible CLI can omit the JSON response.
  }
  const threadId = id(answer?.threadId) ? answer.threadId : undefined;
  const runId = id(answer?.runId) ? answer.runId : undefined;
  let status = "ambiguous";
  if (!result.error && threadId && runId) {
    if (result.status === 2 && answer.status === "waiting") status = "waiting";
    if (
      result.status === 1 &&
      ["failed", "interrupted", "cancelled", "rolled_back"].includes(answer.status)
    )
      status = "failed";
    if (
      result.status === 0 &&
      answer.status === "completed" &&
      typeof answer.reply === "string" &&
      answer.reply.trim() &&
      Buffer.byteLength(answer.reply) <= 65536
    )
      status = "completed";
  }
  const updated = { ...receipt, status, threadId, runId, ended: new Date().toISOString() };
  const temp = join(dir, "result.tmp");
  writeFileSync(temp, JSON.stringify(updated), { flag: "wx", mode: 0o600, flush: true });
  renameSync(temp, pending);
  if (status === "completed" || status === "failed") renameSync(pending, finished);

  if (status === "waiting") {
    throw new AdapterError(
      `T3 thread ${threadId} needs an answer in T3 Code. Reconcile its pending receipt before retrying.`,
    );
  }
  if (status === "failed") {
    throw new AdapterError(
      `T3 thread ${threadId} failed or stopped. Check its work before retrying.`,
    );
  }
  if (status !== "completed") {
    const why = result.error?.code === "ETIMEDOUT" ? "timed out" : "returned no usable result";
    throw new AdapterError(
      `T3 ${why}. Check ${threadId ? "thread " + threadId : "title " + title} in T3 Code. The thread may still be running.`,
    );
  }
  process.stdout.write(answer.reply);
}

try {
  launch(process.argv[2]);
} catch (error) {
  const message =
    error instanceof AdapterError
      ? error.message
      : "Check T3 settings, executable and receipt directory. Inspect any pending receipt before retrying.";
  process.stderr.write(`FACTORY_ERROR: ${message}\n`);
  process.exitCode = 1;
}
