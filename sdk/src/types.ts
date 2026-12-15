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

export interface Agent {
  id: string;
  name: string;
  instructions: string;
  provider: string;
  model: string;
  repo: string;
  environment: string;
  watches: string[];
  outputs: string[];
  enabled: boolean;
  triggers: Trigger[];
}

export type AgentInput = Pick<Agent, "id" | "name"> &
  Partial<Omit<Agent, "triggers">> & { triggers?: TriggerInput[] };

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

export interface Task {
  /** Workspace user ID handling this pending channel task. */
  assignee?: string;
  id: string;
  workspace: string;
  board: string;
  agent: string;
  factory: string;
  parent: string;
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

export interface Channels {
  workspace: string;
  user: string;
  subscriptions: string[];
  available: Task[];
  assigned: Task[];
  others: Task[];
  members: { id: string; name: string }[];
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
  schedules: { workspace: string; trigger: string; next: string }[];
  paused: string[];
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

export interface User {
  id: string;
  name: string;
  email: string;
  owner: boolean;
  roles: Record<string, WorkspaceRole>;
}

export interface Session {
  initialized: boolean;
  local: boolean;
  user: User | null;
}

export interface Credentials {
  email: string;
  password: string;
}

export interface WorkspaceMembers {
  subscriptions: { board: string; user: string }[];
  members: (Pick<User, "id" | "name" | "email"> & {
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
export type BoardRequest =
  | {operation: "setup" | "status"}
  | {operation: "inspect"; scope:string; remote:string; channel?:string}
  | (BoardTarget & {operation:"create";apply?:boolean} & (
    | {provider:"slack"; slack_channel:string; slack_workspace?:string}
    | {provider:"linear"|"github"|"jira"|"raw"; connector:string}))
  | (BoardTarget & {operation:"remove";id:string;apply?:boolean});
export type NativeSync = {id:string;channel:string;state:string;reason?:string;accept?:string;connect?:{connector:string};slack?:{channel:string;workspace?:string}};
export type BoardResult = {operation:string;installed?:boolean;node?:boolean;npm?:boolean;version?:string;result?:string;identity?:string;channels?:string[];syncs?:NativeSync[];sync?:NativeSync;plan?:Record<string,unknown>;warning?:string};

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

export type ChatRequest =
  | {operation:"providers" | "list"}
  | {operation:"read" | "delete"; thread:string}
  | {operation:"cancel" | "apply" | "preview"; thread:string; turn:string; revision?:string}
  | {operation:"send"; text:string; provider:string; model:string; effort?:string; thread?:string;auto_apply?:boolean};
export type ChatThread = {id:string;title:string;updated:number};
export type ChatTurn = {id:string;text:string;answer:string;provider:string;model:string;effort?:string;changes:string[];status:"pending"|"answered"|"proposed"|"applied"|"cancelled"|"failed"|"superseded";factory?:string;created:number;details?:string};
export type ChatState = {preview?:Workspace; revision?:string; updated?:boolean;threads?: ChatThread[]; thread?:ChatThread; turns?:ChatTurn[]; providers?: {id:string;name:string;accountLabel?:string;models:string[];catalog?:{id:string;name:string;efforts:string[];defaultEffort?:string}[];available:boolean;detail:string}[]};

export type AgentGrants = { agents: {agent:string;provider:string;model:string;fingerprint:string;granted:boolean;reason:string;triggers:{id:string;kind:string;target:string;enabled:boolean}[]}[] };
export type Command =
  | {action:"agent_grants";workspace:string;base?:Workspace}
  | {action:"grant_agent";workspace:string;agent:string;fingerprint:string;confirm:boolean}
  | {action:"revoke_agent";workspace:string;agent:string}
  | {action:"chat";workspace:string;request:ChatRequest}
  | { action: "listener"; request: ListenerRequest }
  | {action:"board_sync";request:BoardRequest}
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
  | { action: "install_agent"; client: "codex" | "claude" | "t3"; write?: boolean }
  | { action: "connection" }
  | { action: "schema" }
  | { action: "validate"; config: ConfigInput }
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
    }
  | {
      action: "run";
      workspace: string;
      agent: string;
      input: string;
      key?: string;
    }
  | ({ workspace: string; task: string; version: number } & (
      | { action: "pick" | "release" }
      | { action: "assign"; user: string }
      | { action: "approve" | "reject" | "retry"; text?: string }
      | { action: "changes" | "answer"; text: string }
    ));

interface Results {
  state: State;
  agent_grants:AgentGrants;
  grant_agent:AgentGrants;
  revoke_agent:AgentGrants;
  chat: ChatState;
  board_sync: BoardResult;
  listener: ListenerResult;
  install_agent: { name: string; skill: string; verified: boolean; registered: boolean; server: { command: string; args: string[] } };
  connection: { mcpServers: Record<string, { command: string; args: string[] }> };
  schema: Record<string, unknown>;
  validate: { valid: true };
  save: { config: Config };
  preview: { times: string[] };
  simulate: { output: string };
  pause: { paused: boolean };
  resume: { paused: boolean };
  doctor: WorkspaceReport;
  template: { workspace: Workspace };
  channels: Channels;
  reviews: ReviewInbox;
  subscribe: BoardSubscription;
  unsubscribe: BoardSubscription;
  members: WorkspaceMembers;
  invite: { token: string };
  revoke: { ok: true };
  set_role: { ok: true };
  remove_member: { ok: true };
}

export type ResultFor<C extends Command> = C extends { action: keyof Results }
  ? Results[C["action"]]
  : Task;
