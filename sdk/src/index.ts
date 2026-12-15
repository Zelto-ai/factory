import type {
  AgentInput,
  Board,
  Command,
  Config,
  ConfigInput,
  FactoryInput,
  ResultFor,
  Revision,
  State,
  Task,
  TaskRef,
  Template,
  WorkspaceInput,
} from "./types.js";

export type * from "./types.js";

export interface FactoryOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** Deadline for each request, in milliseconds. Defaults to 15 seconds. */
  timeoutMs?: number;
}

export interface Submission {
  /** Reuse for retries of the same submission, scoped to this workspace and destination. */
  key?: string;
  signal?: AbortSignal;
}

export interface WaitOptions {
  /** Match a specific task revision or state. Defaults to any human or terminal state. */
  until?: (task: Task) => boolean;
  timeoutMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
}

export class FactoryError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = "FactoryError";
    this.status = status;
  }
}

function find<T extends { id: string }>(
  items: T[],
  id: string,
  kind: string,
): T {
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new FactoryError(`Unknown ${kind} '${id}'.`);
  return item;
}

function deadline(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** Local Factory service. Each write is sent once, including on timeout. */
export class Factory {
  readonly #url: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeout: number;
  #cached?: { tag: string; state: State };

  constructor(options: FactoryOptions = {}) {
    this.#url = (options.baseUrl ?? "http://127.0.0.1:4141").replace(
      /\/+$/,
      "",
    );
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#timeout = options.timeoutMs ?? 15_000;
  }

  async #request<T>(command?: Command, signal?: AbortSignal): Promise<T> {
    const url = this.#url + (command ? "/api/v1/command" : "/api/v1/state");
    const previous = command ? undefined : this.#cached;
    const response = await this.#fetch(url, {
      method: command ? "POST" : "GET",
      headers: command
        ? { "Content-Type": "application/json" }
        : previous
          ? { "If-None-Match": previous.tag }
          : undefined,
      body: command ? JSON.stringify(command) : undefined,
      signal: deadline(this.#timeout, signal),
      redirect: "error",
    });
    if (response.status === 304 && previous) return previous.state as T;
    const body = await response.text();
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      const message = response.ok
        ? "Factory returned invalid JSON."
        : body.slice(0, 240);
      throw new FactoryError(message || response.statusText, response.status);
    }
    if (!response.ok) {
      throw new FactoryError(
        data?.error || `Factory returned HTTP ${response.status}`,
        response.status,
      );
    }
    if (!command) {
      const tag = response.headers.get("ETag");
      this.#cached = tag ? { tag, state: data } : undefined;
    }
    return data;
  }

  /** Raw v1 command with a return type inferred from the action. */
  command<C extends Command>(
    command: C,
    signal?: AbortSignal,
  ): Promise<ResultFor<C>> {
    return this.#request(command, signal);
  }

  async state(signal?: AbortSignal): Promise<State> {
    // Never let a caller mutate the private snapshot behind the validator.
    return structuredClone(await this.#request<State>(undefined, signal));
  }

  schema() {
    return this.command({ action: "schema" });
  }

  validate(config: ConfigInput) {
    return this.command({ action: "validate", config });
  }

  async preview(cron: string, timezone = "UTC") {
    return (await this.command({ action: "preview", cron, timezone })).times;
  }

  /** Saves only if base still matches the definition on disk. */
  async save(base: Config, config: ConfigInput) {
    return (await this.command({ action: "save", base, config })).config;
  }

  /** Mutate a detached draft. A stale edit fails without replaying the callback. */
  async edit(
    change: (draft: ConfigInput) => void | Promise<void>,
  ): Promise<Config> {
    const { config: base } = await this.#request<State>();
    const draft = structuredClone(base);
    await change(draft);
    return this.save(base, draft);
  }

  /** Fetch a starter workspace for inspection or customization without saving it. */
  async template(template: Template) {
    return (await this.command({ action: "template", template })).workspace;
  }

  async createWorkspace(workspace: WorkspaceInput) {
    const config = await this.edit((draft) => {
      draft.workspaces.push(workspace);
    });
    return find(config.workspaces, workspace.id, "workspace");
  }

  workspace(id: string) {
    return new WorkspaceClient(this, id);
  }

  async task(ref: TaskRef, signal?: AbortSignal) {
    const { tasks } = await this.#request<State>(undefined, signal);
    const task = tasks.find(
      (t) => t.workspace === ref.workspace && t.id === ref.id,
    );
    if (!task)
      throw new FactoryError(
        `Unknown task '${ref.id}' in workspace '${ref.workspace}'.`,
      );
    return structuredClone(task);
  }

  /** Poll up to 30s by default. A board without a consumer can stay queued indefinitely. */
  async waitFor(ref: TaskRef, options: WaitOptions = {}): Promise<Task> {
    const interval = options.intervalMs ?? 400;
    if (!Number.isSafeInteger(interval) || interval <= 0)
      throw new RangeError("intervalMs must be a positive integer.");
    const signal = deadline(options.timeoutMs ?? 30_000, options.signal);
    const until =
      options.until ??
      ((task) => task.status !== "queued" && task.status !== "running");
    do {
      signal.throwIfAborted();
      const current = await this.task(ref, signal);
      if (until(current)) return current;
      await delay(interval, signal);
    } while (true);
  }

  /** Pass the revision you reviewed. A stale approval never applies to a newer draft. */
  approve(task: Revision, text?: string) {
    return this.command({ action: "approve", ...revision(task), text });
  }

  reject(task: Revision, text?: string) {
    return this.command({ action: "reject", ...revision(task), text });
  }

  changes(task: Revision, text: string) {
    return this.command({ action: "changes", ...revision(task), text });
  }

  answer(task: Revision, text: string) {
    return this.command({ action: "answer", ...revision(task), text });
  }

  retry(task: Revision) {
    return this.command({ action: "retry", ...revision(task) });
  }
}

function revision({ workspace, id, version }: Revision) {
  return { workspace, task: id, version };
}

export class WorkspaceClient {
  readonly #client: Factory;
  readonly id: string;

  constructor(client: Factory, id: string) {
    this.#client = client;
    this.id = id;
  }

  async #edit(add: (workspace: WorkspaceInput) => void) {
    const config = await this.#client.edit((draft) =>
      add(find(draft.workspaces, this.id, "workspace")),
    );
    return find(config.workspaces, this.id, "workspace");
  }

  async createBoard(board: Board) {
    const workspace = await this.#edit((w) => (w.boards ??= []).push(board));
    return find(workspace.boards, board.id, "board");
  }

  async createFactory(factory: FactoryInput) {
    const workspace = await this.#edit((w) =>
      (w.factories ??= []).push(factory),
    );
    return find(workspace.factories, factory.id, "factory");
  }

  async createAgent(factoryId: string, agent: AgentInput) {
    const workspace = await this.#edit((w) => {
      const factory = find(w.factories ?? [], factoryId, "factory");
      (factory.agents ??= []).push(agent);
    });
    const factory = find(workspace.factories, factoryId, "factory");
    return find(factory.agents, agent.id, "agent");
  }

  async tasks(board?: string): Promise<Task[]> {
    const { tasks, config } = await this.#client.state();
    find(config.workspaces, this.id, "workspace");
    return tasks.filter(
      (task) =>
        task.workspace === this.id &&
        (board === undefined || task.board === board),
    );
  }

  enqueue(board: string, input: string, options: Submission = {}) {
    return this.#client.command(
      {
        action: "enqueue",
        workspace: this.id,
        board,
        input,
        key: options.key,
      },
      options.signal,
    );
  }

  run(agent: string, input: string, options: Submission = {}) {
    return this.#client.command(
      {
        action: "run",
        workspace: this.id,
        agent,
        input,
        key: options.key,
      },
      options.signal,
    );
  }

  async simulate(agent: string, input: string) {
    return (
      await this.#client.command({
        action: "simulate",
        workspace: this.id,
        agent,
        input,
      })
    ).output;
  }

  /** Inspect a workspace on the server without starting any work. */
  doctor(signal?: AbortSignal) {
    return this.#client.command({ action: "doctor", workspace: this.id }, signal);
  }

  pause() {
    return this.#client.command({ action: "pause", workspace: this.id });
  }

  resume() {
    return this.#client.command({ action: "resume", workspace: this.id });
  }
}
