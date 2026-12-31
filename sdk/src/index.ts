import {
  commentTargetExists,
  validComment,
  validReply,
  validText,
  displayComment,
  type CommentChange,
} from "./comments.js";
import type {
  DesignEdit,
  AgentCloneInput,
  AgentInput,
  CanvasComment,
  CanvasCommentInput,
  CanvasReplyInput,
  CanvasCommentPosition,
  CanvasImage,
  CanvasMetricInput,
  MetricRequest,
  Board,
  BoardRequest,
  ChatRequest,
  McpAccessRequest,
  GrokBotSetup,
  McpAccessResult,
  AgentConnectionProvider,
  AgentConnectionOperation,
  T3Request,
  Command,
  Config,
  ConfigInput,
  Credentials,
  DiscussionRequest,
  FactoryInput,
  ListenerRequest,
  UpdateRequest,
  StorageRequest,
  AuthenticatorSetup,
  MessageQuery,
  PasskeyAssertion,
  PasskeyCreationOptions,
  PasskeyRegistration,
  PasskeyRequestOptions,
  PostOptions,
  RecoveryCodes,
  ResultFor,
  Revision,
  SecurityRequest,
  SecurityStatus,
  Session,
  State,
  Task,
  TaskRef,
  Template,
  WorkspaceInput,
  WorkspaceRole,
  WorkspaceUpdate,
} from "./types.js";

import {
  agentIcons,
  record,
  suggestAgentAvatar,
  validColor,
  type AgentAvatar,
} from "./avatars.js";
export {
  agentAvatar,
  agentColors,
  agentIcons,
  suggestAgentAvatar,
  type AgentAvatar,
} from "./avatars.js";

export type * from "./types.js";

type AuthRequest =
  | ({ action: "setup"; name: string } & Credentials)
  | ({ action: "login" } & Credentials)
  | ({ action: "accept"; token: string; name?: string } & Credentials)
  | { action: "passkey_options"; origin?: string }
  | { action: "passkey"; credential: PasskeyAssertion }
  | { action: "logout" };

/** Encode selected T3 catalog IDs for an agent. Does not enable or run it. */
export function t3Selection(ids: {
  runtimeMode?: import("./types.js").T3RuntimeMode;
  reasoningEffort?: string;
  environment: string;
  project: string;
  provider: string;
  model: string;
}) {
  return {
    provider: "t3-connect",
    ...(ids.reasoningEffort ? { reasoningEffort: ids.reasoningEffort } : {}),
    ...(ids.runtimeMode ? { runtimeMode: ids.runtimeMode } : {}),
    environment: ids.environment,
    repo: ids.project,
    model: JSON.stringify([ids.provider, ids.model]),
  } as const;
}

export interface FactoryOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** Deadline for each request, in milliseconds. Defaults to 15 seconds. */
  timeoutMs?: number;
}

export interface Submission {
  /** Acknowledge this failed revision only when its replacement is accepted. */
  source?: Revision;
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
  /** The password is correct. Sign in again with an authenticator or recovery code. */
  readonly codeRequired: boolean;

  constructor(message: string, status = 0, codeRequired = false) {
    super(message);
    this.name = "FactoryError";
    this.status = status;
    this.codeRequired = codeRequired;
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

function layoutMap(factory: FactoryInput, key: string) {
  const layout = (factory.layout ??= {});
  if (!record(layout)) throw new FactoryError("Expected a layout object.");
  const entries = layout[key] === undefined ? {} : layout[key];
  if (!record(entries)) throw new FactoryError(`Expected a ${key} object.`);
  // The ID "__proto__" is valid, so use a dictionary without setters.
  const map: Record<string, unknown> = Object.create(null);
  return (layout[key] = Object.assign(map, entries));
}

function placeAgent(
  factory: FactoryInput,
  { id, x, y }: AgentCloneInput,
) {
  if (typeof id !== "string" || !/^[a-z0-9_-]{1,96}$/.test(id))
    throw new FactoryError("Use 1–96 lowercase letters, digits, underscores or hyphens for the ID.");
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new FactoryError("Choose finite canvas coordinates.");
  const positions = layoutMap(factory, "positions");
  const key = "agent:" + id;
  if (Object.hasOwn(positions, key))
    throw new FactoryError(`A position already exists for '${key}'.`);
  positions[key] = { x, y };
}

function writeAvatar(
  factory: FactoryInput,
  id: string,
  avatar: AgentAvatar | null,
) {
  const layout = (factory.layout ??= {});
  if (!record(layout)) throw new FactoryError("Expected a layout object.");
  const map = layout.agentAvatars === undefined ? {} : layout.agentAvatars;
  if (!record(map)) throw new FactoryError("Expected an agentAvatars object.");
  const old = Object.hasOwn(map, id) ? map[id] : {};
  if (!record(old)) throw new FactoryError("Expected an agent avatar object.");
  const entry = { ...old };
  if (avatar === null) {
    delete entry.icon;
    delete entry.color;
  } else {
    if (!agentIcons.includes(avatar.icon) || !validColor(avatar.color))
      throw new FactoryError(
        "Expected an agent icon and a six-digit hex color.",
      );
    entry.icon = avatar.icon;
    entry.color = avatar.color.toLowerCase();
  }
  const next = { ...map, [id]: entry };
  if (!Object.keys(entry).length) delete next[id];
  layout.agentAvatars = next;
}

function requestTimeout(command?: Command | AuthRequest): number {
  if (command?.action === "chat" && command.request.operation === "apply")
    return 300_000;
  switch (command?.action) {
    case "install_cli":
      return 300_000;
    case "board_sync":
    case "t3":
      return 150_000;
    case "install_agent":
      return 60_000;
    default:
      return 15_000;
  }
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
  readonly #timeout: number | undefined;
  #token?: string;
  #identity = 0;
  #cached?: { tag: string; state: State };

  constructor(options: FactoryOptions = {}) {
    this.#url = (options.baseUrl ?? "http://127.0.0.1:4141").replace(
      /\/+$/,
      "",
    );
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#timeout = options.timeoutMs;
  }

  #reset(token?: string) {
    this.#identity++;
    this.#cached = undefined;
    this.#token = token;
  }

  async #request<T>(
    path: "state" | "command" | "session" | `pictures/${string}`,
    command?: Command | AuthRequest,
    signal?: AbortSignal,
  ): Promise<T> {
    const identity = this.#identity;
    const previous = path === "state" ? this.#cached : undefined;
    const headers = new Headers();
    if (this.#token) headers.set("Authorization", "Bearer " + this.#token);
    if (command) headers.set("Content-Type", "application/json");
    if (previous) headers.set("If-None-Match", previous.tag);
    const response = await this.#fetch(this.#url + "/api/v1/" + path, {
      method: command ? "POST" : "GET",
      headers,
      body: command ? JSON.stringify(command) : undefined,
      signal: deadline(this.#timeout ?? requestTimeout(command), signal),
      redirect: "error",
    });
    if (response.status === 401 && identity === this.#identity) this.#reset();
    if (response.status === 304 && previous) return previous.state as T;
    if (response.ok && path.startsWith("pictures/")) {
      if (response.headers.get("Content-Type") !== "image/png")
        throw new FactoryError("Factory returned an invalid picture.");
      return new Uint8Array(await response.arrayBuffer()) as T;
    }
    const body = await response.text();
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      const message =
        response.ok || path === "session" || command?.action === "invite" || command?.action === "mcp_access"
          ? "Factory returned invalid JSON."
          : body.slice(0, 240);
      throw new FactoryError(message || response.statusText, response.status);
    }
    if (!response.ok) {
      throw new FactoryError(
        data?.error || `Factory returned HTTP ${response.status}`,
        response.status,
        data?.code_required === true,
      );
    }
    if (path === "session" && command && command.action !== "logout" && command.action !== "passkey_options") {
      // Browsers handle HttpOnly cookies automatically. Node fetch exposes
      // Set-Cookie but has no cookie jar. Only accept Factory's own session.
      const cookie = response.headers.get("Set-Cookie");
      const token = cookie?.match(
        /^factory_session_\d+=([a-f0-9]{64})(?:;|$)/,
      )?.[1];
      this.#reset(token);
    }
    if (path === "state" && identity === this.#identity) {
      const tag = response.headers.get("ETag");
      this.#cached = tag ? { tag, state: data } : undefined;
    }
    return data;
  }

  /** Read a current member's PNG bytes using a revision from members() or messages(). */
  memberPicture(workspace: string, user: string, revision: string, signal?: AbortSignal) {
    if (!workspace || workspace === "." || workspace === ".." ||
        ![user, revision].every(value => /^[a-f0-9]{64}$/.test(value)))
      throw new FactoryError("Supply a workspace ID, member ID, and picture revision.");
    return this.#request<Uint8Array>(
      `pictures/${encodeURIComponent(workspace)}/${user}/${revision}`, undefined, signal,
    );
  }

  /** Get the signed-in account and its current inline picture, if any. */
  profile() {
    return this.command({ action: "profile" });
  }

  /** Change your picture to a static PNG data URL, up to 256 × 256 and 96 KiB. */
  setProfilePicture(picture: string) {
    if (!picture) throw new FactoryError("Provide an image or call removeProfilePicture().");
    return this.command({ action: "profile", picture });
  }

  removeProfilePicture() {
    return this.command({ action: "profile", picture: "" });
  }

  session(signal?: AbortSignal) {
    return this.#request<Session>("session", undefined, signal);
  }

  /** Create the instance owner. Available only before initial setup. */
  setup({ name, email, password }: Credentials & { name: string }) {
    return this.#request<Session>("session", {
      action: "setup",
      name,
      email,
      password,
    });
  }

  /** When an error has codeRequired, call again with the person's code. */
  login({ email, password, code }: Credentials) {
    return this.#request<Session>("session", {
      action: "login",
      email,
      password,
      code,
    });
  }

  /** Get a single-use challenge for navigator.credentials.get(). Pass the session's passkeyOrigin when signing in there instead of on localhost. */
  passkeyLoginOptions(origin?: string) {
    return this.#request<PasskeyRequestOptions>("session", { action: "passkey_options", origin });
  }

  /** Sign in with the response to passkeyLoginOptions(). Needs no password or code. */
  loginWithPasskey(credential: PasskeyAssertion) {
    return this.#request<Session>("session", { action: "passkey", credential });
  }

  #security<T>(request: SecurityRequest, password?: string) {
    return this.#request<T>("command", { action: "security", request, password });
  }

  /** List your passkeys and whether an authenticator app is on. */
  security() {
    return this.#security<SecurityStatus>({ operation: "status" });
  }

  /** Get single-use options for navigator.credentials.create() on http://localhost, or at the session's passkeyOrigin. */
  passkeyOptions(password: string, origin?: string) {
    return this.#security<PasskeyCreationOptions>({ operation: "passkey_options", origin }, password);
  }

  /** Save the response to passkeyOptions(). */
  addPasskey(name: string, credential: PasskeyRegistration) {
    return this.#security<SecurityStatus>({ operation: "add_passkey", name, credential });
  }

  renamePasskey(id: string, name: string) {
    return this.#security<SecurityStatus>({ operation: "rename_passkey", id, name });
  }

  removePasskey(id: string, password: string) {
    return this.#security<SecurityStatus>({ operation: "remove_passkey", id }, password);
  }

  /** Get a key and QR code. The app stays off until confirmAuthenticator(). */
  startAuthenticator(password: string) {
    return this.#security<AuthenticatorSetup>({ operation: "start_authenticator" }, password);
  }

  /** Turn on the authenticator app. Returns recovery codes once. */
  confirmAuthenticator(code: string) {
    return this.#security<RecoveryCodes>({ operation: "confirm_authenticator", code });
  }

  /** Replace every recovery code. Returns the new ones once. */
  replaceRecoveryCodes(password: string) {
    return this.#security<RecoveryCodes>({ operation: "recovery_codes" }, password);
  }

  removeAuthenticator(password: string) {
    return this.#security<SecurityStatus>({ operation: "remove_authenticator" }, password);
  }

  /** Accept a single-use invitation. New users must supply a display name. */
  accept({
    token,
    name,
    email,
    password,
    code,
  }: Credentials & { token: string; name?: string }) {
    return this.#request<Session>("session", {
      action: "accept",
      token,
      name,
      email,
      password,
      code,
    });
  }

  async logout() {
    try {
      return await this.#request<Session>("session", { action: "logout" });
    } finally {
      this.#reset();
    }
  }

  /** Raw v1 command with a return type inferred from the action. */
  command<C extends Command>(
    command: C,
    signal?: AbortSignal,
  ): Promise<ResultFor<C>> {
    return this.#request("command", command, signal);
  }

  async state(signal?: AbortSignal): Promise<State> {
    // Never let a caller mutate the private snapshot behind the validator.
    return structuredClone(
      await this.#request<State>("state", undefined, signal),
    );
  }

  /** Owner only. Manage workspace routine keys and project-wide full control keys. */
  mcpAccess(workspace: string, request: McpAccessRequest = { operation: "list" }) {
    return this.command({ action: "mcp_access", workspace, request });
  }

  /** Owner only. Copy setup.prompt to Grok Bot. Keep token out of chat and logs. */
  async createGrokBot(
    workspace: string,
    options: Omit<Extract<McpAccessRequest, { operation: "create_grok_bot" }>, "operation">,
  ): Promise<McpAccessResult & { setup: GrokBotSetup; id: string; token: string }> {
    const access = await this.mcpAccess(workspace, { ...options, operation: "create_grok_bot" });
    const { setup, id, token } = access;
    if (!setup || !id || !token) throw new Error("Missing Grok Bot setup response.");
    return { ...access, setup, id, token };
  }

  /** Owner only. Contains absolute host paths and no credentials. */
  connection() {
    return this.command({ action: "connection" });
  }

  /** Owner only. Install a missing host CLI without configuring MCP or signing in. */
  installCli(client: "codex" | "claude") {
    return this.command({ action: "install_cli", client });
  }

  /** Installs a local skill and configures the owner's MCP client. */
  installAgent(client: "codex" | "claude" | "t3", write = false) {
    return this.command({ action: "install_agent", client, write });
  }

  agentGrants(workspace:string,base?:Config["workspaces"][number]) {
    return this.command({action:"agent_grants",workspace,base});
  }

  grantAgent(workspace:string,agent:string,fingerprint:string,confirm:true) {
    return this.command({action:"grant_agent",workspace,agent,fingerprint,confirm});
  }

  revokeAgent(workspace:string,agent:string) {
    return this.command({action:"revoke_agent",workspace,agent});
  }

  /** Connect the built-in Pi harness to local Ollama or use a private OpenRouter key. */
  connectPi(workspace: string, apiKey?: string, signal?: AbortSignal) {
    return apiKey === undefined ? this.agentConnection(workspace, "pi", "connect", signal)
      : this.command({ action: "agent_connection", workspace, provider: "pi", operation: "connect", api_key: apiKey }, signal);
  }

  /** Owner only. Manage a workspace agent connection. */
  agentConnection(workspace: string, provider: AgentConnectionProvider, operation: AgentConnectionOperation = "status", signal?: AbortSignal) {
    return this.command({ action: "agent_connection", workspace, provider, operation }, signal);
  }

  t3(workspace: string, request: T3Request = { operation: "status" }, signal?: AbortSignal) {
    return this.command({ ...request, action: "t3", workspace }, signal);
  }

  chat(workspace: string, request: ChatRequest) {
    return this.command({action:"chat",workspace,request});
  }

  /** Owner only. Starting can claim remote tasks and publish approved results. */
  listener(request: ListenerRequest, signal?: AbortSignal) {
    return this.command({ action: "listener", request }, signal);
  }

  /**
   * Owner only. Read the version, check for a signed release, install it or set the mode.
   * Installing returns at once. The server finishes running tasks and restarts, so
   * poll `updates()` until `version` changes or `state` is "failed".
   */
  updates(request: UpdateRequest = { operation: "status" }, signal?: AbortSignal) {
    return this.command({ action: "update", request }, signal);
  }

  /** Owner only. Read or choose how soon task changes are confirmed on the host's disk. */
  storage(request: StorageRequest = { operation: "status" }, signal?: AbortSignal) {
    return this.command({ action: "storage", request }, signal);
  }

  boardSync(request: BoardRequest) {
    return this.command({action:"board_sync",request});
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
    const { config: base } = await this.#request<State>("state");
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
    const { tasks } = await this.#request<State>("state", undefined, signal);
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

  /** @deprecated Only for pre-migration agent reviews. Edit and approve or reject a channel arrival. */
  changes(task: Revision, text: string) {
    return this.command({ action: "changes", ...revision(task), text });
  }

  answer(task: Revision, text: string) {
    return this.command({ action: "answer", ...revision(task), text });
  }

  sendBack(task: Revision, text: string) {
    return this.command({ action: "send_back", ...revision(task), text });
  }

  /** Clear a failed revision from active work and retain its history. */
  acknowledge(task: Revision) {
    return this.command({ action: "acknowledge", ...revision(task) });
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

  async #edit(change: (workspace: WorkspaceInput) => void) {
    const config = await this.#client.edit((draft) =>
      change(find(draft.workspaces, this.id, "workspace")),
    );
    return find(config.workspaces, this.id, "workspace");
  }

  /** Update display details while preserving the workspace ID, boards and factories. */
  update({ name, logo }: WorkspaceUpdate) {
    return this.#edit((workspace) => {
      if (name !== undefined) workspace.name = name;
      if (logo === null) delete workspace.logo;
      else if (logo !== undefined) workspace.logo = logo;
    });
  }

  connectPi(apiKey?: string, signal?: AbortSignal) {
    return this.#client.connectPi(this.id, apiKey, signal);
  }

  /** Owner only. Manage an agent connection in this workspace. */
  agentConnection(provider: AgentConnectionProvider, operation: AgentConnectionOperation = "status", signal?: AbortSignal) {
    return this.#client.agentConnection(this.id, provider, operation, signal);
  }

  t3(request: T3Request = { operation: "status" }, signal?: AbortSignal) {
    return this.#client.t3(this.id, request, signal);
  }

  /** Discover edits with no arguments, preview a batch, or apply the exact reviewed revision. */
  design(edits: DesignEdit[] = [], revision?: string) {
    return this.#client.command({ action: "design", workspace: this.id, edits, revision });
  }

  /** Read current values and recent history, or submit a keyed measurement. */
  metrics(request: MetricRequest = { operation: "list" }) {
    return this.#client.command({ action: "metrics", workspace: this.id, request });
  }

  /** Read local channel messages without advancing your read marker. */
  messages(board: string, query: MessageQuery = {}) {
    return this.#client.command({
      ...query,
      action: "messages",
      workspace: this.id,
      board,
    });
  }

  /** Write a local discussion change as the signed-in user. */
  discussion(request: DiscussionRequest) {
    return this.#client.command({ action: "discussion", workspace: this.id, request });
  }

  /** Post a message or reply. This does not enqueue an agent task. */
  async post(board: string, text: string, options: PostOptions = {}) {
    const { message } = await this.discussion({
      ...options,
      operation: "post",
      board,
      text,
    });
    if (!message) throw new FactoryError("Missing posted message.");
    return message;
  }

  /** All actionable channel tasks, including boards you do not follow. */
  channels() {
    return this.#client.command({ action: "channels", workspace: this.id });
  }

  #channelRevision(task: Revision) {
    if (task.workspace !== this.id)
      throw new FactoryError("The task belongs to another workspace.");
    return revision(task);
  }

  /** Take an available task. Use the returned version for the next decision. */
  async pick(task: Revision) {
    return this.#client.command({ action: "pick", ...this.#channelRevision(task) });
  }

  /** Return this revision to the available queue. */
  async release(task: Revision) {
    return this.#client.command({ action: "release", ...this.#channelRevision(task) });
  }

  /** Assign to an eligible workspace member by ID. Requires admin access. */
  async assign(task: Revision, user: string) {
    return this.#client.command({ action: "assign", ...this.#channelRevision(task), user });
  }

  /** Pending approvals and pre-upgrade answers for the signed-in account. */
  reviews(user?: string) {
    return this.#client.command({ action: "reviews", workspace: this.id, user });
  }

  /** Owners and admins can also subscribe a workspace member by user ID. */
  subscribe(board: string, user?: string) {
    return this.#client.command({
      action: "subscribe",
      workspace: this.id,
      board,
      user,
    });
  }

  /** Stop following a board without changing tasks or review requirements. */
  unsubscribe(board: string, user?: string) {
    return this.#client.command({
      action: "unsubscribe",
      workspace: this.id,
      board,
      user,
    });
  }

  members() {
    return this.#client.command({ action: "members", workspace: this.id });
  }

  /** Returns a sensitive, one-time token. No email is sent. */
  invite(email: string, role: WorkspaceRole) {
    return this.#client.command({
      action: "invite",
      workspace: this.id,
      email,
      role,
    });
  }

  revoke(inviteId: string) {
    return this.#client.command({
      action: "revoke",
      workspace: this.id,
      id: inviteId,
    });
  }

  setRole(userId: string, role: WorkspaceRole) {
    return this.#client.command({
      action: "set_role",
      workspace: this.id,
      id: userId,
      role,
    });
  }

  removeMember(userId: string) {
    return this.#client.command({
      action: "remove_member",
      workspace: this.id,
      id: userId,
    });
  }

  async createBoard(board: Board) {
    const workspace = await this.#edit((w) => (w.boards ??= []).push(board));
    return find(workspace.boards, board.id, "board");
  }

  /** Apply a review requirement to future arrivals on this channel. */
  async setBoardReview(boardId: string, review: boolean) {
    if (typeof review !== "boolean")
      throw new FactoryError("Set review to true or false.");
    const workspace = await this.#edit((w) => {
      const board = find(w.boards ?? [], boardId, "board");
      if (review) board.review = true;
      else delete board.review;
    });
    return find(workspace.boards, boardId, "board");
  }

  async createFactory(factory: FactoryInput) {
    const workspace = await this.#edit((w) =>
      (w.factories ??= []).push(factory),
    );
    return find(workspace.factories, factory.id, "factory");
  }

  /** All readable canvas pins, including resolved ones and pins whose target was removed. */
  async comments(factoryId: string): Promise<CanvasComment[]> {
    const { config } = await this.#client.state();
    const ws = find(config.workspaces, this.id, "workspace");
    const { layout } = find(ws.factories, factoryId, "factory");
    return record(layout) && Array.isArray(layout.comments)
      ? layout.comments.filter(validComment).map(displayComment)
      : [];
  }

  /** Add a free pin or an offset relative to an existing canvas node. */
  addComment(factoryId: string, input: CanvasCommentInput) {
    return this.#changeComment(factoryId, { operation: "add", input });
  }

  /** Append to an existing thread, preserving the opening comment. */
  replyComment(factoryId: string, id: string, input: CanvasReplyInput) {
    return this.#changeComment(factoryId, { operation: "reply", id, input });
  }

  /** Change the text of the opening comment or one reply. */
  editComment(factoryId: string, id: string, text: string, replyId?: string) {
    return this.#changeComment(factoryId, {
      operation: "edit",
      id,
      text,
      replyId,
    });
  }

  /** Move a whole thread. To detach from a node, pass target: null. */
  moveComment(factoryId: string, id: string, position: CanvasCommentPosition) {
    return this.#changeComment(factoryId, { operation: "move", id, position });
  }

  resolveComment(factoryId: string, id: string) {
    return this.#changeComment(factoryId, { operation: "resolve", id });
  }

  reopenComment(factoryId: string, id: string) {
    return this.#changeComment(factoryId, { operation: "reopen", id });
  }

  /** Remove a pin and return its prior contents. */
  deleteComment(factoryId: string, id: string) {
    return this.#changeComment(factoryId, { operation: "delete", id });
  }

  async #changeComment(factoryId: string, change: CommentChange) {
    let result: CanvasComment;
    await this.#edit((ws) => {
      const factory = find(ws.factories ?? [], factoryId, "factory");
      const layout = (factory.layout ??= {});
      if (!record(layout)) throw new FactoryError("Expected a layout object.");
      if (layout.comments === undefined) layout.comments = [];
      if (!Array.isArray(layout.comments))
        throw new FactoryError("Expected a comments array.");
      const items: unknown[] = layout.comments;
      if (change.operation === "add") {
        const {
          id = "comment-" + crypto.randomUUID(),
          text,
          x = 0,
          y = 0,
          author = "SDK",
          target,
        } = change.input;
        const value = {
          id,
          text,
          x,
          y,
          author,
          created: Math.floor(Date.now() / 1000),
          resolved: false,
          ...(target === undefined ? {} : { target }),
        };
        if (!validComment(value))
          throw new FactoryError(
            "Check the comment ID, text (1–4000 characters), author (up to 128 characters) and coordinates.",
          );
        if (items.some((item) => record(item) && item.id === id))
          throw new FactoryError("Choose an unused comment ID.");
        if (target !== undefined && !commentTargetExists(ws, factory, target))
          throw new FactoryError(
            "Choose an existing board, agent or annotation on this canvas.",
          );
        items.push(value);
        result = displayComment(value);
        return;
      }
      const matches = items.filter(
        (item) => record(item) && item.id === change.id,
      );
      if (!matches.length) throw new FactoryError("Unknown comment ID.");
      const [item] = matches;
      if (matches.length !== 1 || !validComment(item))
        throw new FactoryError(
          "This comment ID is ambiguous or malformed. Check the layout.",
        );
      switch (change.operation) {
        case "delete":
          items.splice(items.indexOf(item), 1);
          break;
        case "resolve":
        case "reopen":
          item.resolved = change.operation === "resolve";
          break;
        case "reply": {
          if (item.resolved)
            throw new FactoryError("Reopen the comment before replying.");
          const {
            id = "reply-" + crypto.randomUUID(),
            text,
            author = "SDK",
          } = change.input;
          const reply = {
            id,
            text,
            author,
            created: Math.floor(Date.now() / 1000),
          };
          if (!validReply(reply))
            throw new FactoryError(
              "Check the reply ID, text (1–4000 characters) and author (up to 128 characters).",
            );
          if (item.replies === undefined) item.replies = [];
          if (!Array.isArray(item.replies))
            throw new FactoryError("Expected a replies array.");
          if (item.replies.some((r) => record(r) && r.id === id))
            throw new FactoryError("Choose an unused reply ID.");
          item.replies.push(reply);
          break;
        }
        case "edit": {
          if (!validText(change.text))
            throw new FactoryError("Use 1–4000 characters of comment text.");
          if (change.replyId === undefined) item.text = change.text;
          else {
            if (item.resolved)
              throw new FactoryError("Reopen the comment before editing a reply.");
            const matches = Array.isArray(item.replies)
              ? item.replies.filter((r) => record(r) && r.id === change.replyId)
              : [];
            if (matches.length !== 1 || !validReply(matches[0]))
              throw new FactoryError(
                "Choose a unique, valid reply ID in this thread.",
              );
            matches[0].text = change.text;
          }
          break;
        }
        case "move": {
          const { x, y, target } = change.position;
          if (!Number.isFinite(x) || !Number.isFinite(y))
            throw new FactoryError(
              "Use finite numbers for both comment coordinates.",
            );
          if (target === null) delete item.target;
          else if (target !== undefined) {
            if (
              typeof target !== "string" ||
              !commentTargetExists(ws, factory, target)
            )
              throw new FactoryError(
                "Choose an existing board, agent or annotation on this canvas.",
              );
            item.target = target;
          }
          item.x = x;
          item.y = y;
          break;
        }
      }
      result = displayComment(item);
    });
    return result!;
  }

  /** Insert or update one image by ID, or remove it with null. */
  setImage(factoryId: string, id: string, image: Omit<CanvasImage, "id"> | null) {
    return this.#setAnnotation(factoryId, id, "image", image);
  }

  /** Replace a widget and its agent link. Omit agentId to unlink. Pass null to remove the widget. */
  async setMetricWidget(factoryId: string, id: string, widget: CanvasMetricInput | null) {
    if (!id.trim()) throw new FactoryError("Choose a widget ID.");
    if (widget) {
      if (!["counter", "kpi", "chart", "goal"].includes(widget.display))
        throw new FactoryError("Choose counter, kpi, chart or goal.");
      if (typeof widget.metric !== "string" || !/^[a-z0-9_-]{1,96}$/.test(widget.metric))
        throw new FactoryError("Use a valid workspace metric ID.");
      if (widget.groupId !== undefined && !/^[a-z0-9_-]{1,96}$/.test(widget.groupId))
        throw new FactoryError("Choose a valid metric group ID.");
      if (!widget.label.trim() || widget.label.length > 80)
        throw new FactoryError("Choose a metric label with 1–80 characters.");
      if (!Number.isFinite(widget.x) || !Number.isFinite(widget.y))
        throw new FactoryError("Choose finite canvas coordinates.");
      if (widget.display === "goal" && !(Number.isFinite(widget.target) && widget.target > 0))
        throw new FactoryError("Choose a positive goal target.");
      if (widget.agentId === undefined && (widget.operation !== undefined || widget.guidance !== undefined))
        throw new FactoryError("Choose an agent to set a recording operation or guidance.");
      if (widget.operation !== undefined && !["record", "increment"].includes(widget.operation))
        throw new FactoryError("Choose record or increment.");
      if (widget.guidance !== undefined &&
          (typeof widget.guidance !== "string" || [...widget.guidance].length > 500))
        throw new FactoryError("Use up to 500 characters for metric guidance.");
    }
    return this.#setAnnotation(factoryId, id, "metric", widget);
  }

  #setAnnotation(
    factoryId: string,
    id: string,
    type: "image" | "metric",
    annotation: Omit<CanvasImage, "id"> | CanvasMetricInput | null,
  ) {
    return this.#edit((workspace) => {
      const factory = find(workspace.factories ?? [], factoryId, "factory");
      const layout = (factory.layout ??= {});
      if (typeof layout !== "object" || Array.isArray(layout))
        throw new FactoryError("Expected a layout object.");
      const value = layout as { annotations?: unknown[] };
      const items = (value.annotations ??= []);
      if (!Array.isArray(items)) throw new FactoryError("Expected an annotations array.");
      if (type === "metric" && annotation && "metric" in annotation && annotation.agentId !== undefined) {
        find(factory.agents ?? [], annotation.agentId, "agent in this factory");
        if (items.some((item) => record(item) && item.type === "metric" && item.id !== id &&
            item.agentId === annotation.agentId && item.metric === annotation.metric))
          throw new FactoryError("This agent already records this metric on another widget.");
      }
      const index = items.findIndex((item) =>
        !!item && typeof item === "object" && "id" in item && item.id === id
      );
      if (index >= 0 && (items[index] as {type?:unknown}).type !== type)
        throw new FactoryError("The annotation ID is already in use.");
      if (annotation === null) {
        if (index < 0) throw new FactoryError(`Unknown ${type}.`);
        items.splice(index, 1);
      } else {
        const next = { ...annotation, type, id };
        if (index < 0) items.push(next);
        else {
          const updated: Record<string, unknown> = { ...(items[index] as object), ...next };
          if (type === "metric") {
            if (updated.display !== "goal") delete updated.target;
            for (const field of ["agentId", "operation", "guidance"]) {
              if (!Object.hasOwn(next, field)) delete updated[field];
            }
          }
          items[index] = updated;
        }
      }
    });
  }

  /** Clone settings and appearance. The worker and triggers start disabled with no board connections. */
  async cloneAgent(factoryId: string, agentId: string, clone: AgentCloneInput) {
    const saved = await this.#edit((workspace) => {
      const factory = find(workspace.factories ?? [], factoryId, "factory");
      const source = find(factory.agents ?? [], agentId, "agent");
      const agents = (workspace.factories ?? []).flatMap((f) => f.agents ?? []);
      if (agents.some((a) => a.id === clone.id))
        throw new FactoryError("Choose an unused agent ID in this workspace.");
      if (typeof clone.name !== "string" || !clone.name.trim())
        throw new FactoryError("Choose a clone name.");
      placeAgent(factory, clone);
      const avatars = layoutMap(factory, "agentAvatars");
      if (Object.hasOwn(avatars, clone.id))
        throw new FactoryError("An avatar already exists for this agent ID.");
      if (Object.hasOwn(avatars, agentId))
        avatars[clone.id] = structuredClone(avatars[agentId]);
      const used = new Set(
        [...(workspace.boards ?? []), ...agents].flatMap((item) =>
          (item.triggers ?? []).map((trigger) => trigger.id),
        ),
      );
      const worker = structuredClone(source);
      worker.id = clone.id;
      worker.name = clone.name;
      worker.enabled = false;
      worker.watches = [];
      worker.outputs = [];
      for (const trigger of worker.triggers ?? []) {
        const stem = clone.id + "-" + trigger.id;
        let id = stem.slice(0, 96);
        for (let n = 2; used.has(id); n++) {
          const suffix = "-" + n;
          id = stem.slice(0, 96 - suffix.length) + suffix;
        }
        trigger.id = id;
        trigger.enabled = false;
        used.add(id);
      }
      (factory.agents ??= []).push(worker);
    });
    return find(find(saved.factories, factoryId, "factory").agents, clone.id, "agent");
  }

  /** Update one agent's appearance. Pass null to restore mint Gable. */
  setAgentAvatar(
    factoryId: string,
    agentId: string,
    avatar: AgentAvatar | null,
  ) {
    return this.#edit((w) => {
      const factory = find(w.factories ?? [], factoryId, "factory");
      find(factory.agents ?? [], agentId, "agent");
      writeAvatar(factory, agentId, avatar);
    });
  }

  async createAgent(
    factoryId: string,
    agent: AgentInput,
    avatar?: AgentAvatar,
  ) {
    const workspace = await this.#edit((w) => {
      const factory = find(w.factories ?? [], factoryId, "factory");
      writeAvatar(
        factory,
        agent.id,
        avatar ?? suggestAgentAvatar(w.id, factory, agent.id),
      );
      (factory.agents ??= []).push(agent);
    });
    const factory = find(workspace.factories, factoryId, "factory");
    return find(factory.agents, agent.id, "agent");
  }

  /** Remove an agent and its triggers. Detaching unused channels keeps their workspace history. */
  removeAgent(
    factoryId: string,
    agentId: string,
    { detachBoards = false }: { detachBoards?: boolean } = {},
  ) {
    return this.#client.command({
      action: "remove_agent",
      workspace: this.id,
      factory: factoryId,
      agent: agentId,
      detach_boards: detachBoards,
    });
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

  #replacement(source?: Revision) {
    if (!source) return;
    const { task: id, version } = this.#channelRevision(source);
    return { id, version };
  }

  async enqueue(board: string, input: string, options: Submission = {}) {
    return this.#client.command(
      {
        action: "enqueue",
        workspace: this.id,
        board,
        input,
        key: options.key,
        source: this.#replacement(options.source),
      },
      options.signal,
    );
  }

  async run(agent: string, input: string, options: Submission = {}) {
    return this.#client.command(
      {
        action: "run",
        workspace: this.id,
        agent,
        input,
        key: options.key,
        source: this.#replacement(options.source),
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
    return this.#client.command(
      { action: "doctor", workspace: this.id },
      signal,
    );
  }

  pause() {
    return this.#client.command({ action: "pause", workspace: this.id });
  }

  resume() {
    return this.#client.command({ action: "resume", workspace: this.id });
  }
}
