import type { Layout } from './graph'

export interface Named {
  id: string
  name: string
}
export interface Config {
  version: number
  workspaces: Workspace[]
}
export interface Workspace extends Named {
  logo?: string
  boards: Board[]
  factories: Factory[]
  templates?: (Named & { source: Factory; boards: Board[] })[]
}
export interface Board extends Named {
  review?: boolean
  triggers?: Trigger[]
}
export interface Factory extends Named {
  binding?: {
    template: string
    maintenance: boolean
    repository: string
    sentry: string
    time: string
    timezone: string
  }
  agents: Agent[]
  layout: Layout | null
}
export type T3RuntimeMode = 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access'
export interface Agent extends Named {
  autoSettle?: boolean
  runtimeMode?: T3RuntimeMode
  reasoningEffort?: string
  instructions: string
  provider: string
  model: string
  repo: string
  environment: string
  watches: string[]
  outputs: string[]
  agentRouting?: boolean
  enabled: boolean
  triggers: Trigger[]
}
export interface Trigger {
  id: string
  kind: 'schedule' | 'webhook' | 'slack'
  enabled: boolean
  cron: string
  timezone: string
  task: string
  secret_env: string
  channel: string
}
export type Status = 'queued' | 'running' | 'answer' | 'review' | 'completed' | 'rejected' | 'failed'
export interface Artifact {
  kind: 'pull_request' | 'linear_issue' | 'document' | 'image' | 'file' | 'deployment' | 'link'
  url: string
  title?: string
}
export interface Task {
  maintenance?: boolean
  acknowledged?: boolean
  replaces?: string
  metric_links?: Record<string, { operation: 'record' | 'increment'; guidance: string }>
  measurements?: Record<string, number>
  artifacts?: Artifact[]
  input_artifacts?: Artifact[]
  t3Thread?: { environmentId: string; threadId: string }
  id: string
  workspace: string
  board: string
  agent: string
  factory: string
  input: string
  output: string
  error: string
  status: Status
  assignee?: string
  parent: string
  revision_of?: string
  deliveries?: { board: string; text: string; artifacts?: Artifact[] }[]
  destinations?: Record<string, string>
  feedback: string
  created: number
  updated: number
  attempt: number
  version: number
  snapshot?: Agent | null
  history: { at: number; status: string; text: string }[]
}
export interface Snapshot {
  workspaceProviders?: { workspace: string; provider: string; connected: boolean }[]
  config: Config
  tasks: Task[]
  providers: string[]
  paused: string[]
  schedules: { workspace: string; trigger: string; next: string }[]
  /** Version of the running server. */
  version?: string
}

// A handoff on an output-only channel has reached its destination. Keep
// the underlying queue intact so a future consumer can still pick it up.
export function displayStatus(task: Task, workspace: Workspace): Status | 'delivered' | 'acknowledged' {
  if (task.acknowledged) return 'acknowledged'
  if (
    task.status === 'queued' &&
    task.parent &&
    task.board &&
    !task.agent &&
    workspace.boards.some((b) => b.id === task.board) &&
    !workspace.factories.some((f) => f.agents.some((a) => a.watches.includes(task.board)))
  )
    return 'delivered'
  return task.status
}
export const statusText: Record<ReturnType<typeof displayStatus>, string> = {
  acknowledged: 'Acknowledged',
  delivered: 'Delivered',
  queued: 'Queued',
  running: 'Running',
  answer: 'Needs an answer',
  review: 'Needs review',
  completed: 'Completed',
  rejected: 'Rejected',
  failed: 'Failed',
}

export type Decision = 'approve' | 'reject' | 'changes' | 'answer' | 'retry'
export type Work =
  | { action: 'pick' | 'release'; task: string; version: number }
  | { action: 'assign'; task: string; version: number; user: string }
  | {
      action: 'enqueue'
      key?: string
      board: string
      input: string
      source?: { id: string; version: number }
    }
  | { action: 'run'; key?: string; agent: string; input: string; source?: { id: string; version: number } }
  | { action: 'simulate'; agent: string; input: string }
  | { action: Decision | 'send_back' | 'acknowledge'; task: string; text: string; version: number }

export type Template = 'content' | 'support'
export type McpExpiry = '30d' | '90d' | '1y' | 'never'
export type McpAccessRequest =
  | { operation: 'list' }
  | { operation: 'create'; write: boolean; expires?: McpExpiry }
  | { operation: 'create_full_control'; expires?: McpExpiry }
  | {
      operation: 'create_grok_bot'
      origin: string
      permission: 'preview' | 'save' | 'full'
      expires: McpExpiry
    }
  | { operation: 'revoke'; id: string }

export type SecurityRequest =
  | {
      operation: 'status' | 'start_authenticator' | 'recovery_codes' | 'remove_authenticator'
    }
  | { operation: 'passkey_options'; origin?: string }
  | {
      operation: 'add_passkey'
      name: string
      credential: import('./passkeys').PasskeyRegistration
    }
  | { operation: 'rename_passkey'; id: string; name: string }
  | { operation: 'remove_passkey'; id: string }
  | { operation: 'confirm_authenticator'; code: string }

type Command =
  | { action: 'security'; request: SecurityRequest; password?: string; expected_account: string }
  | { action: 'profile'; picture: string; expected_account: string }
  | {
      action: 'messages'
      workspace: string
      board: string
      thread?: number
      before?: number
      limit?: number
      search?: string
      pinned?: boolean
      following?: boolean
      label?: string
    }
  | {
      action: 'metrics'
      workspace: string
      request:
        | { operation: 'list' }
        | {
            operation: 'record' | 'increment'
            id: string
            value: number
            key: string
            createOnly?: boolean
          }
    }
  | { action: 'discussion'; workspace: string; request: Record<string, unknown> }
  | { action: 'channels' | 'reviews'; workspace: string }
  | { action: 'subscribe' | 'unsubscribe'; workspace: string; board: string; user?: string }
  | { action: 'chat'; workspace: string; request: import('./chat-api').ChatRequest }
  | { action: 'members'; workspace: string }
  | { action: 'invite'; workspace: string; email: string; role: string }
  | { action: 'set_role'; workspace: string; id: string; role: string }
  | { action: 'revoke' | 'remove_member'; workspace: string; id: string }
  | { action: 'template'; template: Template }
  | { action: 'install_cli'; client: 'codex' | 'claude' }
  | { action: 'install_agent'; client: 'codex' | 'claude' | 't3'; write: boolean }
  | { action: 'board_sync' | 'listener'; request: Record<string, unknown> }
  | { action: 'agent_grants'; workspace: string; base: Workspace }
  | { action: 'grant_agent'; workspace: string; agent: string; fingerprint: string; confirm: true }
  | { action: 'revoke_agent'; workspace: string; agent: string }
  | {
      action: 'agent_connection'
      api_key?: string
      workspace: string
      provider: import('./providers').ConnectionId
      operation: 'status' | 'connect' | 'refresh' | 'disconnect'
    }
  | { action: 't3'; workspace: string; connection?: string; operation: 'status' | 'refresh' | 'disconnect' }
  | { action: 't3'; workspace: string; connection?: string; operation: 'connect'; url: string }
  | { action: 'mcp_access'; workspace: string; request: McpAccessRequest }
  | { action: 'connection' }
  | {
      action: 'storage'
      request: { operation: 'status' } | { operation: 'mode'; mode: 'standard' | 'raspberry' }
    }
  | {
      action: 'update'
      request: { operation: 'status' | 'check' | 'install' } | { operation: 'mode'; mode: string }
    }
  | { action: 'schema' }
  | { action: 'validate'; config: Config }
  | { action: 'design'; workspace: string; revision?: string; edits: Record<string, unknown>[] }
  | { action: 'save'; base: Config; config: Config }
  | { action: 'preview'; cron: string; timezone: string }
  | { action: 'pause' | 'resume' | 'doctor'; workspace: string }
  | (Work & { workspace: string })

export async function request<T>(command: Command, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
    signal: signal ?? AbortSignal.timeout(15000),
  })
  return decode(response)
}

export async function requestState(etag: string | null) {
  const response = await fetch('/api/v1/state', {
    headers: etag ? { 'If-None-Match': etag } : {},
    signal: AbortSignal.timeout(15000),
  })
  if (response.status === 304 && etag) return null
  return { etag: response.headers.get('ETag'), snapshot: await decode<Snapshot>(response) }
}

async function decode<T>(response: Response): Promise<T> {
  if (response.status === 401) window.dispatchEvent(new Event('factory:unauthorized'))
  if (!response.ok) {
    const message = await response.text()
    if (message.includes('unknown field `runtimeMode`')) {
      throw new Error(
        'This Factory server needs an update to save T3 approval modes. Your changes are still in the editor.',
      )
    }
    if (message.includes('unknown variant `send_back`')) {
      throw new Error(
        'Update the Factory server to send tasks back to agents. Your feedback is still here. Try again after the update.',
      )
    }
    let detail
    try {
      detail = JSON.parse(message).error
    } catch {
      /* Non-JSON transport error. */
    }
    if (detail === 'Factory definition exceeds 4 MiB.')
      throw new Error(
        'The project YAML exceeds 4 MiB. Remove an image or use a smaller file and try again.',
      )
    throw new Error(detail || message.slice(0, 240) || 'Factory returned HTTP ' + response.status)
  }
  return response.json()
}
