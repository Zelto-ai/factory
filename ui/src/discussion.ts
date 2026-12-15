import { request, type Artifact } from './api'
export interface ChannelMessage {
  artifacts?: Artifact[]
  image?: string
  id: number
  thread: number | null
  author: string
  picture?: string
  name: string
  text: string
  task: string | null
  version: number
  /** Unix seconds. */
  created: number
  edited: number | null
  deleted: boolean
  pinned: boolean
  labels: string[]
  following: boolean
  replies: number
  /** Unread replies on a thread root. */
  unread: number
  reactions: { emoji: string; count: number; mine: boolean }[]
}

export interface MessageQuery {
  /** Numeric root ID to load a thread. */
  thread?: number
  before?: number
  /** 1–100, default 50. */
  limit?: number
  search?: string
  pinned?: boolean
  following?: boolean
  label?: string
}

export interface MessagePage {
  workspace: string
  board: string
  user: string
  role: 'admin' | 'viewer' | 'editor' | 'owner'
  messages: ChannelMessage[]
  root: ChannelMessage | null
  /** Supply this cursor as before to read older messages. */
  before: number | null
  latest: number
  unread: Record<string, number>
  read: number
}

export interface PostOptions {
  image?: string
  /** Reply to an existing root message. */
  thread?: number
  /** Link a task on the same channel. */
  task?: string
  /** Reuse this key for retries of the same post. */
  key?: string
}

export type DiscussionRequest = { board: string } & (
  | ({ operation: 'post'; text: string } & PostOptions)
  | { operation: 'edit'; id: number; version: number; text: string }
  | { operation: 'delete'; id: number; version: number }
  | { operation: 'react'; id: number; emoji: string; active: boolean }
  | { operation: 'follow' | 'pin'; id: number; active: boolean }
  | { operation: 'label'; id: number; label: string; active: boolean }
  | { operation: 'read'; through: number }
)

export function discuss(workspace: string, command: DiscussionRequest) {
  return request<{ message: ChannelMessage | null; read: number }>({
    action: 'discussion',
    workspace,
    request: { ...command },
  })
}
