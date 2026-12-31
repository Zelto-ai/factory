import { createContext, useContext } from 'react'
import type { Config, Factory, Snapshot, Status, Task, Workspace } from './api'
import type { Point, Wire, stations } from './graph'
import type { useFactory } from './store'

export type Tool = 'select' | 'pan' | 'agent' | 'board' | 'note' | 'text' | 'pen' | 'comment' | 'metric'
export type TriggerOwner = { kind: 'board' | 'agent'; id: string }
export type RemoteClient = 'T3 Code' | 'Grok Bot'
export type Panel =
  | { kind: 'template'; update?: string }
  | { kind: 'create'; item: 'workspace' | 'factory' | 'board' | 'agent'; at?: Point; name?: string }
  | { kind: 'rename'; item: 'factory' | 'workspace' | 'board'; id: string }
  | { kind: 'annotation'; id?: string; type?: 'note' | 'text'; at?: Point }
  | (TriggerOwner & { trigger?: string; sync?: boolean; reviews?: boolean })
  | { kind: 'metric'; id: string }
  | { kind: 'task'; id: string }
  | { kind: 'wire'; wire: Wire }
  | {
      kind: 'run'
      agent?: string
      board?: string
      input?: string
      source?: { id: string; version: number }
    }
  | { kind: 'help'; remoteMcp?: RemoteClient }
export type ReportPage = 'activity' | 'doctor'
export type ActivityFilter = Status | 'attention' | 'delivered' | 'acknowledged'
export type SettingsPage =
  | 'settings'
  | 'members'
  | 'definition'
  | 't3'
  | 'codex'
  | 'updates'
  | 'storage'
  | import('./providers').ConnectionId
export type Selection = {
  workspace: string
  factory?: string
  status?: ActivityFilter
  page?: ReportPage | 'new' | SettingsPage | 'team' | 'chat' | 'channels'
  channel?: string
  thread?: string
}
export type Mutation = (factory: Factory, workspace: Workspace, config: Config) => void

export type Editor = ReturnType<typeof useFactory> & {
  snapshot: Snapshot
  workspace: Workspace
  factory: Factory
  tasks: Task[]
  graph: ReturnType<typeof stations>
  paused: boolean
  tool: Tool
  setTool: (next: Tool) => void
  panel?: Panel
  open: (next?: Panel) => void
  caption?: string
  currentChannel?: string
  settings?: SettingsPage
  openSettings: (page?: SettingsPage, ws?: string) => void
  report?: ReportPage
  activityStatus?: ActivityFilter
  openReport: (page: ReportPage, ws?: string, status?: ActivityFilter) => void
  channels: boolean
  openChannels: (ws?: string, channel?: string, thread?: string) => void
  chatting: boolean
  openChat: (ws?: string) => void
  navigate: (ws: string, factory?: string, panel?: Panel) => void
  switchFactory: (id: string, panel?: Panel) => void
  change: (apply: Mutation, base?: Config) => Promise<boolean | undefined>
  panTo: (id: string) => void
  nextPosition: () => Point
  palette: () => void
  dirty: (hasChanges: boolean) => void
}

export const EditorContext = createContext<Editor | null>(null)
export function useEditor() {
  const value = useContext(EditorContext)
  if (!value) throw new Error('Editor unavailable')
  return value
}

export const shortcut = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'
