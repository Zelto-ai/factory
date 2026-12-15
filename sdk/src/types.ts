/** IDs resolve within one workspace, including boards shared by factories. */
export interface Board {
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
  approval: boolean;
  enabled: boolean;
  triggers: Trigger[];
}

export type AgentInput = Pick<Agent, "id" | "name"> &
  Partial<Omit<Agent, "triggers">> & { triggers?: TriggerInput[] };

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

export interface WorkspaceInput {
  id: string;
  name: string;
  boards?: Board[];
  factories?: FactoryInput[];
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

export type Command =
  | { action: "template"; template: Template }
  | { action: "doctor"; workspace: string }
  | { action: "state" }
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
      | { action: "approve" | "reject" | "retry"; text?: string }
      | { action: "changes" | "answer"; text: string }
    ));

export type ResultFor<C extends Command> = C extends { action: "state" }
  ? State
  : C extends { action: "schema" }
    ? Record<string, unknown>
    : C extends { action: "validate" }
      ? { valid: true }
      : C extends { action: "save" }
        ? { config: Config }
        : C extends { action: "preview" }
          ? { times: string[] }
          : C extends { action: "simulate" }
            ? { output: string }
            : C extends { action: "pause" | "resume" }
              ? { paused: boolean }
              : C extends { action: "doctor" }
                ? WorkspaceReport
                : C extends { action: "template" }
                  ? { workspace: Workspace }
                  : Task;
