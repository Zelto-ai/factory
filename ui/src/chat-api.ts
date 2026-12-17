import { request, type Artifact, type Workspace } from './api'

export type ChatProvider = {
  id: string
  name: string
  profiles?: string[]
  profileCatalogs?: Record<string, Pick<ChatProvider, 'available' | 'models' | 'catalog' | 'detail'>>
  accountLabel?: string
  installCli?: 'codex' | 'claude'
  loginCli?: 'codex' | 'claude'
  models: string[]
  targets?: Map<string, import('./t3').T3Target>
  catalog?: { id: string; name: string; efforts: string[]; defaultEffort?: string }[]
  connected?: boolean
  available: boolean
  detail: string
}
export type ChatTurn = {
  artifacts?: Artifact[]
  id: string
  text: string
  answer: string
  provider: string
  model: string
  effort?: string
  changes: string[]
  status: 'pending' | 'answered' | 'proposed' | 'applied' | 'cancelled' | 'failed' | 'superseded'
  factory?: string
  created: number
  details?: string
}
export type ChatThread = {
  id: string
  title: string
  updated: number
  provider?: string
  model?: string
  status?: ChatTurn['status']
  factory?: string
}
export type ChatState = {
  command?: string
  preview?: Workspace
  revision?: string
  updated?: boolean
  threads?: ChatThread[]
  providers?: ChatProvider[]
  thread?: ChatThread
  turns?: ChatTurn[]
}
export type ChatPermission = 'plan_only' | 'ask_first' | 'auto_accept_edits' | 'auto_apply'
export type ChatRequest =
  | { operation: 'providers' | 'list' }
  | { operation: 'read' | 'delete'; thread: string }
  | { operation: 'cancel' | 'preview' | 'apply'; thread: string; turn: string; revision?: string }
  | {
      operation: 'send'
      thread?: string
      text: string
      provider: string
      model: string
      effort?: string
      permission?: ChatPermission
    }

export function chat(workspace: string, data: ChatRequest) {
  return request<ChatState>({ action: 'chat', workspace, request: data })
}
