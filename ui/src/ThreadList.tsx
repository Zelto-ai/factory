import { useEffect, useState } from 'react'
import {
  CircleCheck,
  LoaderCircle,
  Search,
  SquarePen,
  Trash2,
  X,
  Laptop,
  CircleAlert,
  CircleDashed,
} from 'lucide-react'
import { shortT3Model } from './t3'
import { ProviderIcon } from './ModelPicker'
import { ConnectLink } from './Nav'
import { WorkspaceLogo } from './WorkspaceLogo'
import { useEditor } from './editor'
import { Icon } from './controls'
import { describe } from './store'
import { chat, type ChatThread } from './chat-api'
import './threads.css'

function age(updated: number) {
  const seconds = Math.max(0, Date.now() / 1000 - updated)
  return seconds < 60
    ? 'now'
    : seconds < 3600
      ? Math.floor(seconds / 60) + 'm'
      : seconds < 86400
        ? Math.floor(seconds / 3600) + 'h'
        : Math.floor(seconds / 86400) + 'd'
}
function Status({ t }: { t: ChatThread }) {
  if (t.status === 'pending')
    return (
      <span className="working">
        <LoaderCircle className="spin" />
        Running
      </span>
    )
  if (t.status === 'proposed')
    return (
      <span className="proposed">
        <CircleDashed />
        Review
      </span>
    )
  if (t.status === 'failed')
    return (
      <span className="error">
        <CircleAlert />
        Failed
      </span>
    )
  if (t.status === 'applied')
    return (
      <span className="saved">
        <CircleCheck />
        Applied
      </span>
    )
  return <time title={new Date(t.updated * 1000).toLocaleString()}>{age(t.updated)}</time>
}
export function ThreadList({
  thread,
  selectThread,
  hide,
  protect,
  busy,
  revision,
}: {
  thread?: string
  selectThread: (id?: string) => void
  hide: () => void
  protect: boolean
  busy: boolean
  revision?: string
}) {
  const { workspace } = useEditor()
  const [threads, set] = useState<ChatThread[]>()
  const [error, fail] = useState('')
  const [query, search] = useState('')
  const [deleting, remove] = useState(false)
  const [refresh, bump] = useState(0)
  useEffect(() => {
    if (deleting) return
    let live = true
    let timeout: ReturnType<typeof setTimeout>
    function load() {
      chat(workspace.id, { operation: 'list' })
        .then((result) => {
          if (!live) return
          const rows = result.threads || []
          set(rows)
          fail('')
          timeout = setTimeout(load, rows.some((t) => t.status === 'pending') ? 4000 : 60000)
        })
        .catch((e) => {
          if (live) fail(describe(e))
        })
    }
    load()
    const focus = () => bump((n) => n + 1)
    window.addEventListener('focus', focus)
    return () => {
      live = false
      clearTimeout(timeout)
      window.removeEventListener('focus', focus)
    }
  }, [workspace.id, thread, revision, deleting, refresh])
  async function erase(id: string) {
    if (!window.confirm('Delete this chat and its messages? Applied changes will stay on the canvas.'))
      return
    remove(true)
    try {
      const result = await chat(workspace.id, { operation: 'delete', thread: id })
      set(result.threads || [])
      if (thread === id) selectThread()
    } catch (e) {
      fail(describe(e))
    } finally {
      remove(false)
    }
  }
  const rows = threads?.filter((t) =>
    [t.title, t.factory, t.provider, t.model].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <nav className="sidebar thread-list" aria-label="Chat history">
      <div className="thread-tools">
        <label>
          <Search />
          <input
            type="search"
            aria-label="Search chats"
            placeholder="Search"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <Icon
          label="New chat"
          disabled={busy || deleting}
          onClick={() => {
            search('')
            selectThread()
          }}
        >
          <SquarePen />
        </Icon>
        <Icon label="Hide sidebar" className="thread-close" onClick={hide}>
          <X />
        </Icon>
      </div>
      <div className="sidebar-scroll">
        {error ? (
          <p role="alert">
            {error}{' '}
            <button className="link" onClick={() => bump((n) => n + 1)}>
              Retry
            </button>
          </p>
        ) : !threads ? (
          <p>Loading chats…</p>
        ) : !rows?.length ? (
          <p>{threads.length ? 'No matching chats.' : 'Your first conversation will appear here.'}</p>
        ) : null}
        {rows?.map((t) => {
          const factory = workspace.factories.find((f) => f.id === t.factory)
          return (
            <div key={t.id} className="thread-entry">
              <button
                className="thread-open"
                aria-current={thread === t.id ? 'page' : undefined}
                title={t.title}
                disabled={busy || deleting}
                onClick={() => selectThread(t.id)}
              >
                <span className="thread-info">
                  <WorkspaceLogo workspace={workspace} />
                  <span>{factory?.name || workspace.name}</span>
                  <Status t={t} />
                </span>
                <strong>{t.title}</strong>
                <span className="thread-info">
                  <Laptop />
                  <span>
                    {t.provider === 't3-connect' ? shortT3Model(t.model) : t.model || 'Default model'}
                  </span>
                  {t.provider && <ProviderIcon id={t.provider} />}
                </span>
              </button>
              <Icon
                label={'Delete ' + t.title}
                className="thread-delete"
                disabled={busy || deleting || t.status === 'pending' || (protect && thread === t.id)}
                onClick={() => void erase(t.id)}
              >
                <Trash2 />
              </Icon>
            </div>
          )
        })}
      </div>
      <ConnectLink />
    </nav>
  )
}
