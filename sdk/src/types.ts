/** IDs resolve within one workspace, including boards shared by factories. */
export interface Board {
  /** Hold arrivals for human approval before a watcher or publisher takes them. */
  review?: boolean;
  triggers?: TriggerInput[];
  id: string;
  name: string;
}

export type TriggerInput = { id: string; enabled?: boolean } & (
  | { kind: "schedule"; cron: string; timezone?: string; task?: string }
  | { kind: "webhook"; secret_env: string }
  | { kind: "slack"; secret_env: string; channel: string }
);

export type Trigger = TriggerInput & {
  enabled: boolean;
  cron: string;
  timezone: string;
  task: string;
  secret_env: string;
  channel: string;
};

export type T3RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

export interface Agent {
  autoSettle?: boolean;
  runtimeMode?: T3RuntimeMode;
  reasoningEffort?: string;
  id: string;
  name: string;
  instructions: string;
  provider: string;
  model: string;
  repo: string;
  environment: string;
  watches: string[];
  outputs: string[];
  agentRouting?: boolean;
  enabled: boolean;
  triggers: Trigger[];
}

export type AgentInput = Pick<Agent, "id" | "name"> &
  Partial<Omit<Agent, "triggers">> & { triggers?: TriggerInput[] };

/** A new disconnected worker with a workspace-unique ID and its own canvas position. */
export interface AgentCloneInput {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface CanvasCommentReply {
  id: string;
  text: string;
  /** Display label only. */
  author: string;
  /** Unix seconds. */
  created: number;
}

export interface CanvasComment extends CanvasCommentReply {
  /** Canvas coordinates or offsets from the target node's origin. */
  x: number;
  y: number;
  /** Canvas node key such as board:inbox, agent:writer or annotation:start. */
  target?: string;
  resolved: boolean;
  replies?: CanvasCommentReply[];
}

export type CanvasReplyInput = Pick<CanvasCommentReply, "text"> &
  Partial<Pick<CanvasCommentReply, "id" | "author">>;

export interface CanvasCommentPosition {
  x: number;
  y: number;
  /** Omit to preserve the current anchor. Pass null to return to canvas coordinates. */
  target?: string | null;
}

export type CanvasCommentInput = Pick<CanvasComment, "text"> &
  Partial<Pick<CanvasComment, "id" | "x" | "y" | "target" | "author">>;

export interface Metric {
  id: string;
  value: number;
  /** Unix seconds of the latest measurement. */
  updated: number;
  previous?: number;
  /** Up to 100 measurements, oldest first. */
  history: { value: number; at: number }[];
}

/** A key identifies one observation across all metrics in this workspace. */
export type MetricRequest =
  | { operation: "list" }
  | { operation: "record"; id: string; value: number; key: string; createOnly?: boolean }
  | { operation: "increment"; id: string; value?: number; key: string };

export type CanvasMetricInput = {
  /** Same-factory card group. Use set_metric_group via design to order members. */
  groupId?: string;
  metric: string;
  label: string;
  x: number;
  y: number;
} & (
  | { agentId?: never; operation?: never; guidance?: never }
  | {
      /** Agent from the same factory that should report this measurement. */
      agentId: string;
      /** Defaults to record, which sets the absolute value. */
      operation?: "record" | "increment";
      /** What to measure, up to 500 characters. */
      guidance?: string;
    }
) & (
  | { display: "counter" | "kpi" | "chart" }
  | { display: "goal"; target: number }
);

export type CanvasMetric = CanvasMetricInput & { type: "metric"; id: string };

export interface CanvasImage {
  id: string;
  src: `data:image/${"png" | "jpeg" | "webp"};base64,${string}`;
  alt: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FactoryInput {
  binding?: { template: string; maintenance: boolean; repository: string; sentry: string; time: string; timezone: string };
  id: string;
  name: string;
  agents?: AgentInput[];
  /** Editor-owned JSON. Preserve it when editing agent definitions. */
  layout?: unknown;
}

export interface FactoryDefinition extends FactoryInput {
  agents: Agent[];
  layout: unknown;
}

/** PNG data URLs are validated by the server (up to 256 × 256 pixels and 96 KiB). */
export type WorkspaceLogo =
  | "gate"
  | "orbit"
  | "layers"
  | "spark"
  | "film"
  | "wave"
  | `data:image/png;base64,${string}`;

export interface WorkspaceInput {
  id: string;
  name: string;
  logo?: WorkspaceLogo;
  boards?: Board[];
  factories?: FactoryInput[];
  templates?: Array<{id: string; name: string; source: FactoryDefinition; boards: Board[]}>;
}

export interface WorkspaceUpdate {
  name?: string;
  /** Omit to keep the logo, or pass null to remove it. */
  logo?: WorkspaceLogo | null;
}

export interface Workspace extends WorkspaceInput {
  boards: Board[];
  factories: FactoryDefinition[];
}

export interface ConfigInput {
  version: 1;
  workspaces: WorkspaceInput[];
}

/** The server expands defaults when returning a saved definition. */
export interface Config extends ConfigInput {
  workspaces: Workspace[];
}

export type Status =
  | "queued"
  | "running"
  | "answer"
  | "review"
  | "completed"
  | "rejected"
  | "failed";

export interface Artifact {
  url: string;
  kind: "pull_request" | "linear_issue" | "document" | "deployment" | "image" | "file" | "link";
  title?: string;
}
export type ArtifactInput = Pick<Artifact, "url"> & Partial<Omit<Artifact, "url">>;
export interface AgentReport {
  summary: string;
  artifacts?: ArtifactInput[];
  /** Only measured values for linked metric IDs. Omit missing observations. */
  metrics?: Record<string, number>;
}
export interface RoutedReport extends AgentReport {
  tasks: { board: string; text: string; artifacts?: ArtifactInput[] }[];
}
export interface Task {
  maintenance?: boolean;
  /** Failed task removed from active work, retained in history. */
  acknowledged?: boolean;
  /** Failed task this new submission replaced in the same workspace. */
  replaces?: string;
  /** Recording instructions captured for the run, keyed by workspace metric ID. */
  metric_links?: Record<string, { operation: "record" | "increment"; guidance: string }>;
  /** Reported absolute values or increments, keyed by workspace metric ID. */
  measurements?: Record<string, number>;
  artifacts?: Artifact[];
  input_artifacts?: Artifact[];
  /** Workspace user ID handling this pending channel task. */
  assignee?: string;
  id: string;
  workspace: string;
  board: string;
  agent: string;
  factory: string;
  parent: string;
  revision_of?: string;
  deliveries?: { board: string; text: string; artifacts?: Artifact[] }[];
  destinations?: Record<string, string>;
  input: string;
  output: string;
  feedback: string;
  error: string;
  status: Status;
  /** Unix seconds. */
  created: number;
  updated: number;
  attempt: number;
  version: number;
  history: { at: number; status: Status; text: string }[];
  snapshot: Agent | null;
  /** Output boards requiring review when the agent bound to this task. */
  review_outputs?: string[];
}

export interface ChannelMessage {
  artifacts?: Artifact[];
  image?: string;
  id: number;
  thread: number | null;
  author: string;
  picture?: string;
  name: string;
  text: string;
  task: string | null;
  version: number;
  /** Unix seconds. */
  created: number;
  edited: number | null;
  deleted: boolean;
  pinned: boolean;
  labels: string[];
  following: boolean;
  replies: number;
  /** Unread replies on a thread root. */
  unread: number;
  reactions: { emoji: string; count: number; mine: boolean }[];
}

export interface MessageQuery {
  /** Numeric root ID to load a thread. */
  thread?: number;
  before?: number;
  /** 1–100, default 50. */
  limit?: number;
  search?: string;
  pinned?: boolean;
  following?: boolean;
  label?: string;
}

export interface MessagePage {
  workspace: string;
  board: string;
  user: string;
  role: WorkspaceRole | "owner";
  messages: ChannelMessage[];
  root: ChannelMessage | null;
  /** Supply this cursor as before to read older messages. */
  before: number | null;
  latest: number;
  unread: Record<string, number>;
  read: number;
}

export interface PostOptions {
  image?: string;
  /** Reply to an existing root message. */
  thread?: number;
  /** Link a task on the same channel. */
  task?: string;
  /** Reuse this key for retries of the same post. */
  key?: string;
}

export type DiscussionRequest = { board: string } & (
  | ({ operation: "post"; text: string } & PostOptions)
  | { operation: "edit"; id: number; version: number; text: string }
  | { operation: "delete"; id: number; version: number }
  | { operation: "react"; id: number; emoji: string; active: boolean }
  | { operation: "follow" | "pin"; id: number; active: boolean }
  | { operation: "label"; id: number; label: string; active: boolean }
  | { operation: "read"; through: number }
);

export interface DiscussionResult {
  workspace: string;
  board: string;
  message: ChannelMessage | null;
  read: number;
}

export interface Channels {
  workspace: string;
  user: string;
  subscriptions: string[];
  available: Task[];
  assigned: Task[];
  others: Task[];
  members: { id: string; name: string; picture?: string }[];
}

export interface ReviewInbox {
  workspace: string;
  user: string;
  subscriptions: string[];
  /** Channel arrivals awaiting a decision. The draft is in output and agent is empty. */
  reviews: Task[];
  answers: Task[];
}

export interface BoardSubscription {
  workspace: string;
  board: string;
  user: string;
  subscribed: boolean;
}

export type TaskRef = Pick<Task, "workspace" | "id">;
export type Revision = Pick<Task, "workspace" | "id" | "version">;

export interface State {
  config: Config;
  tasks: Task[];
  providers: string[];
  /** Owner only. Saved workspace connections and configured host sessions.
   * No live probes. Use t3 status for the workspace's T3 target catalog. */
  workspaceProviders?: { workspace: string; provider: string; connected: boolean }[];
  schedules: { workspace: string; trigger: string; next: string }[];
  paused: string[];
  /** Version of the running server. Absent on servers without updates. */
  version?: string;
}

export type UpdateMode = "auto" | "notify" | "off";
export type UpdateRequest =
  | { operation: "status" | "check" | "install" }
  | { operation: "mode"; mode: UpdateMode };
export interface UpdateStatus {
  version: string;
  latest?: string;
  /** Release notes URL. */
  notes?: string;
  available: boolean;
  /** False for builds without a release key, such as a source checkout. */
  supported: boolean;
  mode: UpdateMode;
  state: "idle" | "downloading" | "waiting" | "restarting" | "failed";
  message: string;
  checkedAt?: number;
  /** The last attempt in this project. `ok: false` means the server went back. */
  last?: { from: string; to: string; at: number; ok: boolean; error?: string };
}

/** `raspberry` suits an SD card or another slow disk. A power cut can lose the last minute. */
export type StorageMode = "standard" | "raspberry";
export type StorageRequest =
  | { operation: "status" }
  | { operation: "mode"; mode: StorageMode };
export interface StorageStatus {
  mode: StorageMode;
  /** How long a task change can wait for the disk. A task is always confirmed before it starts. */
  confirmSeconds: number;
}

export interface WorkspaceReport {
  workspace: string;
  checks: {
    level: "ok" | "warning" | "error";
    code: string;
    target: string;
    message: string;
  }[];
}

export type Template = "content" | "support";

export type WorkspaceRole = "admin" | "editor" | "viewer";

export interface Profile {
  id: string;
  name: string;
  /** Opaque revision. Null when the account uses initials. */
  picture: string | null;
  /** Static PNG data URL, included only on an explicit read. */
  image?: string;
}

export interface User {
  picture?: string;
  id: string;
  name: string;
  email: string;
  owner: boolean;
  roles: Record<string, WorkspaceRole>;
}

export interface Session {
  initialized: boolean;
  local: boolean;
  /** Whether any account on this server has a passkey. Older servers omit it. */
  passkeys?: boolean;
  /** Public HTTPS origin where passkeys also work. Null or absent means only localhost. */
  passkeyOrigin?: string | null;
  user: User | null;
}

export interface Credentials {
  email: string;
  password: string;
  /** Current authenticator code or an unused recovery code, when the account needs one. */
  code?: string;
}

export interface SecurityStatus {
  /** Account ID these settings belong to. */
  id: string;
  passkeys: {
    id: string;
    name: string;
    /** Unix seconds. */
    created: number;
    lastUsed: number | null;
  }[];
  authenticator: { enabled: boolean; recoveryCodesRemaining: number };
  /** Page where a person can add a passkey. Null until a server has started. */
  url: string | null;
}

export interface RecoveryCodes extends SecurityStatus {
  /** Ten single-use codes. Factory returns them only once. */
  recoveryCodes: string[];
}

export interface AuthenticatorSetup {
  /** Base32 key for apps that cannot scan the QR code. */
  secret: string;
  /** otpauth:// link with the same key. */
  uri: string;
  /** The link as an SVG data URL. */
  qr: string;
}

/** Pass publicKey to PublicKeyCredential.parseCreationOptionsFromJSON(). */
export interface PasskeyCreationOptions {
  publicKey: {
    rp: { id: string; name: string };
    user: { id: string; name: string; displayName: string };
    challenge: string;
    pubKeyCredParams: { type: "public-key"; alg: number }[];
    excludeCredentials: { type: "public-key"; id: string }[];
    authenticatorSelection: {
      residentKey: "required";
      requireResidentKey: true;
      userVerification: "required";
    };
    attestation: "none";
    timeout: number;
  };
}

/** Pass publicKey to PublicKeyCredential.parseRequestOptionsFromJSON(). */
export interface PasskeyRequestOptions {
  publicKey: {
    challenge: string;
    rpId: string;
    allowCredentials: never[];
    userVerification: "required";
    timeout: number;
  };
}

/** The result of PublicKeyCredential.toJSON() after create(). */
export interface PasskeyRegistration {
  id: string;
  response: { clientDataJSON: string; attestationObject: string };
}

/** The result of PublicKeyCredential.toJSON() after get(). */
export interface PasskeyAssertion {
  id: string;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string | null;
  };
}

export type SecurityRequest =
  | {
      operation:
        | "status"
        | "start_authenticator"
        | "recovery_codes"
        | "remove_authenticator";
    }
  | { operation: "passkey_options"; origin?: string }
  | { operation: "add_passkey"; name: string; credential: PasskeyRegistration }
  | { operation: "rename_passkey"; id: string; name: string }
  | { operation: "remove_passkey"; id: string }
  | { operation: "confirm_authenticator"; code: string };

export interface WorkspaceMembers {
  subscriptions: { board: string; user: string }[];
  members: (Pick<User, "id" | "name" | "email"> & {
    picture: string | null;
    role: WorkspaceRole | "owner";
  })[];
  invites: {
    id: string;
    email: string;
    role: WorkspaceRole;
    /** Unix seconds. */
    expires: number;
  }[];
}

type BoardTarget = {scope:string;remote:string;channel:string};
export type BoardInspectorRequest =
  | { operation: "inspector"; local: true; scope?: never; remote?: never }
  | { operation: "inspector"; local?: false; scope: string; remote: string }
  | { operation: "inspector_status" | "inspector_stop" };

export type BoardRequest =
  | BoardInspectorRequest
  | {operation: "setup" | "status"}
  | {operation: "inspect"; scope:string; remote:string; channel?:string}
  | (BoardTarget & {operation:"create";apply?:boolean} & (
    | {provider:"slack"; slack_channel:string; slack_workspace?:string}
    | {provider:"linear"|"github"|"jira"|"raw"; connector:string}))
  | (BoardTarget & {operation:"remove";id:string;apply?:boolean});
export type NativeSync = {id:string;channel:string;state:string;reason?:string;accept?:string;connect?:{connector:string};slack?:{channel:string;workspace?:string}};
export interface BoardResult {
  operation: string;
  installed?: boolean;
  node?: boolean;
  npm?: boolean;
  version?: string;
  result?: string;
  identity?: string;
  channels?: string[];
  syncs?: NativeSync[];
  sync?: NativeSync;
  plan?: Record<string, unknown>;
  warning?: string;
  running?: boolean;
  local?: boolean;
  scope?: string;
  remote?: string;
  /** Private inspector URL. Keep it out of logs. */
  url?: string;
  /** Unix seconds. */
  expiresAt?: number;
}

type ListenerKey = { workspace: string; board: string };
export type ListenerRequest = ListenerKey & (
  | { operation: "status" | "stop" }
  | (BoardTarget & {
      operation: "start";
      /** Optional exact message.from key for new synced root threads. */
      sync_source?: string;
      /** Output mappings in local-board=remote-channel format. */
      publish?: string[];
    })
);
export type ListenerResult = ListenerKey & {
  running: boolean;
  state: "stopped" | "running" | "failed";
  message: string;
  scope?: string;
  remote?: string;
  channel?: string;
  sync_source?: string | null;
  publish?: string[];
};

/** Applies to one send. Omitted permission defaults to ask_first. */
export type ChatPermission = "plan_only" | "ask_first" | "auto_accept_edits" | "auto_apply";
/** Omit expires for 30 days. A permanent key remains active until revoked. */
export type McpExpiry = "30d" | "90d" | "1y" | "never";
export type McpAccessRequest =
  | { operation: "list" }
  | { operation: "create"; write?: boolean; expires?: McpExpiry }
  /** Grants owner control of every workspace and the host. */
  | { operation: "create_full_control"; expires?: McpExpiry }
  /** Only share setup.prompt in conversation. "full" grants owner access to the host and all workspaces. */
  | { operation: "create_grok_bot"; origin: string; permission?: "preview" | "save" | "full"; expires?: McpExpiry }
  | { operation: "revoke"; id: string };
export type GrokBotSetup = {
  name: string;
  endpoint: string;
  secretName: string;
  prompt: string;
  testPrompt: string;
};
export type McpAccessResult = {
  setup?: GrokBotSetup;
  workspace: string;
  path: string;
  keys: {
    id: string;
    write: boolean;
    fullControl: boolean;
    /** Client chosen when issuing the key, not an authenticated caller identity. */
    client: "grok_bot" | null;
    /** Unix time in seconds, or null for a key with no expiration. */
    expires: number | null;
    lastSeen: number | null;
    lastDiscovery: number | null;
  }[];
  /** Returned on creation only. Keep the bearer token private. */
  token?: string;
  id?: string;
};

export type ChatRequest =
  | {operation:"providers" | "list"}
  | {operation:"read" | "delete"; thread:string}
  | {operation:"cancel" | "apply" | "preview"; thread:string; turn:string; revision?:string}
  | ({operation:"send"; text:string; provider:string; model:string; effort?:string; thread?:string} & (
      | { permission?: ChatPermission; auto_apply?: false }
      | { permission?: never; /** @deprecated Prefer permission. */ auto_apply?: boolean }
    ));
export type ChatThread = { id: string; title: string; updated: number; provider?: string; model?: string; status?: ChatTurn['status']; factory?: string };
export type ChatTurn = {artifacts?:Artifact[];id:string;text:string;answer:string;provider:string;model:string;effort?:string;changes:string[];status:"pending"|"answered"|"proposed"|"applied"|"cancelled"|"failed"|"superseded";factory?:string;created:number;details?:string};
export type ChatState = {command?:string;preview?:Workspace; revision?:string; updated?:boolean;threads?: ChatThread[]; thread?:ChatThread; turns?:ChatTurn[]; providers?: {id:string;name:string;accountLabel?:string;cliPath?:string;installCli?:"codex"|"claude";connected?:boolean;models:string[];catalog?:{id:string;name:string;efforts:string[];defaultEffort?:string}[];available:boolean;detail:string}[]};

export type AgentGrants = { agents: {agent:string;provider:string;model:string;reasoningEffort?:string | null;runtimeMode?:T3RuntimeMode;fingerprint:string;granted:boolean;reason:string;triggers:{id:string;kind:string;target:string;enabled:boolean}[]}[] };
export type AgentConnectionProvider = "pi" | "cursor" | "orca" | "hermes";
export type AgentConnectionOperation = "status" | "connect" | "refresh" | "disconnect";
export type AgentConnectionStatus = {
  id: AgentConnectionProvider;
  name: string;
  connected: boolean;
  available: boolean;
  detail: string;
  models: string[];
};
export type T3Request =
  | { operation: "status"; connection?: never; url?: never }
  /** Omit connection to refresh all connections in this workspace. */
  | { operation: "refresh"; connection?: string; url?: never }
  /** Connect and disconnect target "default" when connection is omitted. */
  | { operation: "disconnect"; connection?: string; url?: never }
  | { operation: "connect"; connection?: string; url: string };

export type T3Environment = {
  id: string;
  name: string;
  projects: { id: string; name: string; path: string }[];
  providers: {
    id: string;
    name: string;
    supportedRuntimeModes?: T3RuntimeMode[];
    models: { id: string; name: string; efforts?: string[]; defaultEffort?: string }[];
  }[];
};
export type T3NamedConnection = {
  id: string;
  name: string;
  url?: string;
  connected: boolean;
  pending?: boolean;
  error?: string;
  environments: T3Environment[];
};

/** Aggregate workspace state, with per-connection catalogs and authorization status. */
export type T3Status = {
  connections: T3NamedConnection[];
  connected: boolean;
  environments: T3Environment[];
  url?: string;
  /** Private, single-user browser authorization link. */
  authorizationUrl?: string;
  pending?: boolean;
  error?: string;
};

/** Backward-compatible name for the aggregate status. */
export type T3Connection = T3Status;

export type { DesignEdit } from "./design.js";
export type DesignResult =
  | { schema: Record<string, unknown>; unixTime: number }
  | { applied: false; changes: string[]; revision: string; preview: Workspace }
  | { applied: true; changes: string[] };

export type Command =
  | { action: "design"; workspace: string; edits?: import("./design.js").DesignEdit[]; revision?: string }
  | { action: "agent_connection"; workspace: string; provider: "pi"; operation: "connect"; api_key: string }
  | { action: "agent_connection"; workspace: string; provider: AgentConnectionProvider; operation: AgentConnectionOperation }
  | ({ action: "t3"; workspace: string } & T3Request)
  | { action: "security"; request?: SecurityRequest; password?: string; expected_account?: string }
  | { action: "profile"; picture?: string; expected_account?: string }
  | {action:"agent_grants";workspace:string;base?:Workspace}
  | {action:"grant_agent";workspace:string;agent:string;fingerprint:string;confirm:boolean}
  | {action:"revoke_agent";workspace:string;agent:string}
  | {action:"chat";workspace:string;request:ChatRequest}
  | { action: "listener"; request: ListenerRequest }
  | {action:"board_sync";request:BoardRequest}
  | { action: "update"; request: UpdateRequest }
  | { action: "storage"; request: StorageRequest }
  | ({ action: "messages"; workspace: string; board: string } & MessageQuery)
  | { action: "metrics"; workspace: string; request: MetricRequest }
  | { action: "discussion"; workspace: string; request: DiscussionRequest }
  | { action: "channels"; workspace: string }
  | { action: "reviews"; workspace: string; user?: string }
  | { action: "subscribe" | "unsubscribe"; workspace: string; board: string; user?: string }
  | { action: "members"; workspace: string }
  | { action: "invite"; workspace: string; email: string; role: WorkspaceRole }
  | { action: "revoke" | "remove_member"; workspace: string; id: string }
  | { action: "set_role"; workspace: string; id: string; role: WorkspaceRole }
  | { action: "template"; template: Template }
  | { action: "doctor"; workspace: string }
  | { action: "state" }
  | { action: "install_cli"; client: "codex" | "claude" }
  | { action: "install_agent"; client: "codex" | "claude" | "t3"; write?: boolean }
  | { action: "mcp_access"; workspace: string; request: McpAccessRequest }
  | { action: "connection" }
  | { action: "schema" }
  | { action: "validate"; config: ConfigInput }
  | { action: "remove_agent"; workspace: string; factory: string; agent: string; detach_boards?: boolean }
  | { action: "save"; base: Config; config: ConfigInput }
  | { action: "preview"; cron: string; timezone: string }
  | { action: "simulate"; workspace: string; agent: string; input: string }
  | { action: "pause" | "resume"; workspace: string }
  | {
      action: "enqueue";
      workspace: string;
      board: string;
      input: string;
      key?: string;
      source?: Pick<Revision, "id" | "version">;
    }
  | {
      action: "run";
      workspace: string;
      agent: string;
      input: string;
      key?: string;
      source?: Pick<Revision, "id" | "version">;
    }
  | ({ workspace: string; task: string; version: number } & (
      | { action: "pick" | "release" }
      | { action: "assign"; user: string }
      | { action: "approve" | "reject" | "retry" | "acknowledge"; text?: string }
      | { action: "changes" | "answer" | "send_back"; text: string }
    ));

interface Results {
  design: DesignResult;
  state: State;
  agent_grants:AgentGrants;
  grant_agent:AgentGrants;
  revoke_agent:AgentGrants;
  agent_connection: AgentConnectionStatus;
  t3: T3Status;
  chat: ChatState;
  board_sync: BoardResult;
  update: UpdateStatus;
  storage: StorageStatus;
  listener: ListenerResult;
  install_cli: { client: "codex" | "claude"; installed: boolean; path: string };
  install_agent: { name: string; skill: string; verified: boolean; registered: boolean; server: { command: string; args: string[] } };
  mcp_access: McpAccessResult;
  connection: { mcpServers: Record<string, { command: string; args: string[] }> };
  schema: Record<string, unknown>;
  validate: { valid: true };
  remove_agent: { removed: string; detached: string[] };
  save: { config: Config };
  preview: { times: string[] };
  simulate: { output: string };
  pause: { paused: boolean };
  resume: { paused: boolean };
  doctor: WorkspaceReport;
  template: { workspace: Workspace };
  messages: MessagePage;
  metrics: { metrics: Metric[] };
  discussion: DiscussionResult;
  channels: Channels;
  reviews: ReviewInbox;
  subscribe: BoardSubscription;
  unsubscribe: BoardSubscription;
  members: WorkspaceMembers;
  profile: Profile;
  security: SecurityStatus | RecoveryCodes | AuthenticatorSetup | PasskeyCreationOptions;
  invite: { token: string };
  revoke: { ok: true };
  set_role: { ok: true };
  remove_member: { ok: true };
}

export type ResultFor<C extends Command> = C extends { action: keyof Results }
  ? Results[C["action"]]
  : Task;
