import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bookmark,
  CheckCheck,
  ChevronDown,
  ClipboardList,
  Hash,
  Inbox,
  MessageSquare,
  Pin,
  Plus,
  Search,
  Settings2,
  Triangle,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { useAuth, useViewer } from './Auth'
import { Artifacts, taskArtifacts } from './Artifacts'
import { displayStatus, request, type Board } from './api'
import { Icon } from './controls'
import { SegmentedControl } from './SegmentedControl'
import { useEditor } from './editor'
import { InboxContext } from './Reviews'
import { actionable, ChannelsPage, useAssignment } from './Channels'
import { describe } from './store'
import { TaskRow } from './TaskRow'
import { EmptyState } from './Feedback'
import { taskTitle } from './task-presentation'
import { discuss, type MessagePage, type ChannelMessage as Msg } from './discussion'
import { ChannelMessage, Avatar } from './ChannelMessage'
import { MessageComposer, type Drafts } from './MessageComposer'
import { BoardInspector } from './BoardInspector'
import './room.css'

type StreamProps = {
  board: Board
  thread?: number
  drafts: Drafts
  revision: number
  refresh: () => void
  reply: (id?: number) => void
  unread: (counts: Record<string, number>) => void
}
function Feed({ board, thread, drafts, revision, refresh, reply, unread }: StreamProps) {
  const { workspace, open, tasks, notify, panel } = useEditor()
  const { user, members, local, viewer, busy, move, ownerOnly } = useAssignment()
  const { subscriptions, refresh: reload } = useContext(InboxContext)
  const [tab, choose] = useState('Messages')
  const [label, filter] = useState('')
  const [query, search] = useState('')
  const [page, show] = useState<MessagePage>()
  const [error, fail] = useState('')
  const [past, history] = useState<Msg[]>([])
  const [loading, more] = useState(false)
  const [cursor, setCursor] = useState<number | null>()
  const [updating, saving] = useState(false)
  const timeline = useRef<HTMLDivElement>(null)
  const stay = useRef(true)
  const last = useRef(0)
  const subscribed = subscriptions?.includes(board.id)
  const channelTasks = tasks.filter((t) => t.board === board.id && !t.acknowledged)
  const taskMode = tab === 'Tasks'
  const options = {
    action: 'messages' as const,
    workspace: workspace.id,
    board: board.id,
    thread,
    search: query.trim() || undefined,
    label: label || undefined,
    pinned: tab === 'Pins' || undefined,
    following: tab === 'Following' || undefined,
  }
  const signature = JSON.stringify(options)
  useEffect(() => {
    show(undefined)
    history([])
    setCursor(undefined)
    stay.current = true
    last.current = 0
  }, [signature])
  useEffect(() => {
    let alive = true,
      pending = false
    const cancel = new AbortController()
    async function read() {
      if (pending || document.hidden) return
      pending = true
      try {
        const result = await request<MessagePage>(
          JSON.parse(signature),
          AbortSignal.any([cancel.signal, AbortSignal.timeout(12000)]),
        )
        if (!alive) return
        show(result)
        fail('')
        if (!thread) {
          unread(result.unread)
          if (
            result.latest > result.read &&
            tab === 'Messages' &&
            !query &&
            !label &&
            stay.current &&
            document.hasFocus()
          ) {
            await discuss(workspace.id, { operation: 'read', board: board.id, through: result.latest })
            if (alive) unread({ ...result.unread, [board.id]: 0 })
          }
        }
      } catch (e) {
        if (alive) fail(describe(e))
      } finally {
        pending = false
      }
    }
    const timer = setInterval(read, 3000)
    const start = setTimeout(read, query ? 230 : 0)
    document.addEventListener('visibilitychange', read)
    return () => {
      alive = false
      cancel.abort()
      clearTimeout(start)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [signature, revision, tab])
  useLayoutEffect(() => {
    const box = timeline.current
    if (!box || !page || taskMode) return
    if (stay.current && !query && !label && tab === 'Messages' && page.latest !== last.current)
      box.scrollTop = box.scrollHeight
    last.current = page.latest
  }, [page, taskMode])
  const before = cursor === undefined ? page?.before : cursor
  async function older() {
    if (loading || !before) return
    more(true)
    try {
      const result = await request<MessagePage>({ ...options, before })
      const box = timeline.current
      const height = box?.scrollHeight || 0
      history((prev) => [...result.messages, ...prev])
      setCursor(result.before)
      requestAnimationFrame(() => {
        if (box) box.scrollTop += box.scrollHeight - height
      })
    } catch (e) {
      notify(describe(e), true)
    } finally {
      more(false)
    }
  }
  async function follow() {
    saving(true)
    try {
      await request({
        action: subscribed ? 'unsubscribe' : 'subscribe',
        workspace: workspace.id,
        board: board.id,
      })
      reload()
    } catch (e) {
      notify(describe(e), true)
    } finally {
      saving(false)
    }
  }
  const messages = Array.from(new Map([...past, ...(page?.messages || [])].map((m) => [m.id, m])).values())
  const linked = new Set(messages.map((m) => m.task))
  const stream = [
    ...messages.map((m) => ({ created: m.created, message: m })),
    ...(!thread && !query && !label && tab === 'Messages'
      ? channelTasks
          .filter(
            (t) =>
              !linked.has(t.id) &&
              (actionable(t) ||
                (displayStatus(t, workspace) === 'delivered' && taskArtifacts(t).length > 0)),
          )
          .map((t) => ({ created: t.created, task: t }))
      : []),
  ].sort((a, b) => a.created - b.created)
  const message = (msg: Msg) => (
    <ChannelMessage
      key={msg.id}
      msg={msg}
      board={board.id}
      thread={thread}
      refresh={refresh}
      reply={reply}
      label={(text) => {
        filter(text)
        choose('Messages')
      }}
    />
  )
  const date = (time: number) =>
    new Date(time * 1000).toLocaleDateString(undefined, { month: 'long', day: 'numeric', weekday: 'long' })
  const done = () => {
    search('')
    filter('')
    choose('Messages')
    stay.current = true
    last.current = 0
    refresh()
  }
  return (
    <section
      className={'room-stream' + (thread ? ' room-thread' : '')}
      aria-label={thread ? 'Thread' : 'Channel conversation'}
    >
      {thread ? (
        <div className="room-title">
          <h2>Thread</h2>
          <span># {board.name}</span>
          <Icon label="Close thread" onClick={() => reply()}>
            <X />
          </Icon>
        </div>
      ) : (
        <>
          <div className="room-title">
            <Hash />
            <h2>{board.name}</h2>
            <div className="room-search">
              <Search />
              <input
                type="search"
                aria-label="Search messages"
                placeholder="Search messages"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  choose('Messages')
                }}
              />
            </div>
            {!local && (
              <Icon
                label={subscribed ? 'Unsubscribe' : 'Subscribe'}
                aria-pressed={subscribed}
                disabled={updating || !subscriptions}
                onClick={follow}
              >
                <Bookmark fill={subscribed ? 'currentColor' : 'none'} />
              </Icon>
            )}
            <Icon
              label="Channel settings"
              onClick={() => open({ kind: 'board', id: board.id, reviews: true })}
            >
              <Settings2 />
            </Icon>
          </div>
          <SegmentedControl
            className="room-tabs"
            label="Channel views"
            selected={tab}
            segments={['Messages', 'Tasks', 'Pins', 'Following'].map((s, i) => {
              const Symbol = [MessageSquare, ClipboardList, Pin, Bookmark][i]
              return {
                id: s,
                content: (
                  <>
                    <Symbol />
                    {s}
                    {i === 1 && channelTasks.length > 0 ? ' ' + channelTasks.length : ''}
                  </>
                ),
                select: () => {
                  choose(s)
                  search('')
                  filter('')
                },
              }
            })}
          />
        </>
      )}
      {label && (
        <button className="msg-filter" onClick={() => filter('')}>
          Label · {label} <X />
        </button>
      )}
      {error && (
        <p role="alert">
          {error}
          <button onClick={refresh}>Retry</button>
        </p>
      )}
      <div
        ref={timeline}
        className="room-log"
        onScroll={(e) => {
          const b = e.currentTarget
          stay.current = b.scrollHeight - b.scrollTop - b.clientHeight < 72
        }}
      >
        {taskMode ? (
          <div className="room-tasks">
            {!viewer && (
              <button className="secondary" onClick={() => open({ kind: 'run', board: board.id })}>
                <Plus />
                Add task
              </button>
            )}
            {channelTasks.map((t) => (
              <div key={t.id}>
                <TaskRow
                  view="channel"
                  task={t}
                  workspace={workspace}
                  onOpen={() => open({ kind: 'task', id: t.id })}
                />
                <Artifacts items={taskArtifacts(t)} />
              </div>
            ))}
            {!channelTasks.length && <p>No tasks in this channel yet.</p>}
          </div>
        ) : (
          <>
            {page?.root && (
              <>
                {message(page.root)}
                <div className="room-divider">
                  {page.root.replies} {page.root.replies === 1 ? 'reply' : 'replies'}
                </div>
              </>
            )}
            {before ? (
              <button disabled={loading} className="room-older" onClick={older}>
                Load older messages
              </button>
            ) : (
              !thread &&
              tab === 'Messages' &&
              !query &&
              !label &&
              page && (
                <div className="room-intro">
                  <h3># {board.name}</h3>
                  <p>
                    This is the start of the {board.name} channel.{' '}
                    {board.review ? 'New tasks here need approval before pickup.' : ''}
                  </p>
                </div>
              )
            )}
            {page && !thread && !stream.length && (query || label || tab !== 'Messages') && (
              <EmptyState className="room-empty" icon={<CheckCheck />}>
                {tab === 'Pins'
                  ? 'No pinned messages'
                  : tab === 'Following'
                    ? 'No followed threads here'
                    : 'No matching messages'}
              </EmptyState>
            )}
            {stream.map((item, i) => {
              const day = date(item.created)
              return (
                <div key={'message' in item ? 'm' + item.message.id : 't' + item.task.id}>
                  {!thread && (i === 0 || day !== date(stream[i - 1].created)) && (
                    <div className="room-divider">
                      <span>
                        {day ===
                        new Date().toLocaleDateString(undefined, {
                          month: 'long',
                          day: 'numeric',
                          weekday: 'long',
                        })
                          ? 'Today'
                          : day}
                      </span>
                    </div>
                  )}
                  {'message' in item ? (
                    message(item.message)
                  ) : (
                    <div className="room-message system-task">
                      <Avatar name="Factory" />
                      <div className="msg-main">
                        <div className="msg-author">
                          <strong>Factory</strong>
                          <small>APP</small>
                          <time>
                            {new Date(item.created * 1000).toLocaleTimeString(undefined, {
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                          </time>
                        </div>
                        <div className={'room-card ' + displayStatus(item.task, workspace)}>
                          <b>
                            {item.task.status === 'review'
                              ? 'Review requested'
                              : item.task.status === 'answer'
                                ? 'Question for the team'
                                : 'Delivered'}
                          </b>
                          <p>{taskTitle(item.task)}</p>
                          <Artifacts items={taskArtifacts(item.task)} />
                          <div className="row">
                            <button
                              className="secondary"
                              onClick={() => open({ kind: 'task', id: item.task.id })}
                            >
                              View task
                            </button>
                            {actionable(item.task) && !item.task.assignee && !viewer && !ownerOnly && (
                              <button
                                className="primary"
                                disabled={busy || (panel?.kind === 'task' && panel.id === item.task.id)}
                                onClick={async () => {
                                  if (await move(item.task, 'pick'))
                                    open({ kind: 'task', id: item.task.id })
                                }}
                              >
                                Pick up
                              </button>
                            )}
                            {item.task.assignee && (
                              <small>
                                {item.task.assignee === user.id
                                  ? 'Assigned to me'
                                  : 'Assigned to ' +
                                    (members?.find((m) => m.id === item.task.assignee)?.name ||
                                      'a teammate')}
                              </small>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </>
        )}
      </div>
      {!taskMode && (!thread || (page?.root && !page.root.deleted)) && (
        <MessageComposer
          board={board.id}
          thread={thread}
          drafts={drafts}
          members={members || [user]}
          done={done}
        />
      )}
    </section>
  )
}

const queues = ['Available', 'Assigned to me', 'Team']
export function ChannelRoom({
  drafts,
  channel,
  thread,
  sidebar,
  hide,
  inert,
}: {
  drafts: Drafts
  channel?: string
  thread?: string
  sidebar: boolean
  hide: () => void
  inert: boolean
}) {
  const { workspace, tasks, open, openChannels, panel } = useEditor()
  const { user } = useAuth()
  const viewer = useViewer(workspace.id)
  const { subscriptions } = useContext(InboxContext)
  const [revision, bump] = useState(0)
  const [unread, counts] = useState<Record<string, number>>({})
  const [folded, fold] = useState(false)
  const [search, setSearch] = useState('')
  const query = search.trim().replace(/^#/, '').toLowerCase()
  function addChannel() {
    setSearch('')
    fold(false)
    open({ kind: 'create', item: 'board' })
  }
  const selected = channel ?? workspace.boards[0]?.id
  const board = workspace.boards.find((b) => b.id === selected)
  const index = queues.findIndex((_, i) => selected === '!' + i)
  const pick = (id: string, root?: number) =>
    openChannels(workspace.id, id, root ? String(root) : undefined)
  const pending = tasks.filter(actionable)
  const assigned = pending.filter((t) => t.assignee === user.id).length
  const available = pending.filter((t) => !t.assignee).length
  const order = workspace.boards
    .filter((b) => b.name.toLowerCase().includes(query) || b.id.includes(query))
    .sort((a, b) => Number(!!subscriptions?.includes(b.id)) - Number(!!subscriptions?.includes(a.id)))
  const shared = board && {
    board,
    drafts,
    revision,
    refresh: () => bump((n) => n + 1),
    reply: (id?: number) => pick(board.id, id),
    unread: counts,
  }
  return (
    <>
      {sidebar && (
        <>
          <button className="scrim" aria-label="Close navigation" onClick={hide} />
          <nav className="sidebar channel-sidebar" aria-label="Channel navigation">
            <div className="room-workspace">
              <strong>{workspace.name}</strong>
              <Icon label="Hide sidebar" onClick={hide}>
                <X />
              </Icon>
            </div>
            {queues.map((q, i) => {
              const Symbol = [Inbox, UserRound, UsersRound][i]
              const count = [available, assigned, pending.length - available - assigned][i]
              return (
                <button
                  className="room-nav"
                  key={q}
                  aria-current={index === i ? 'page' : undefined}
                  onClick={() => pick('!' + i)}
                >
                  <Symbol />
                  {q}
                  {count > 0 && <b>{count}</b>}
                </button>
              )
            })}
            <div className="room-section">
              <button aria-label="Channel list" aria-expanded={!folded} onClick={() => fold(!folded)}>
                <ChevronDown />
                Channels
              </button>
              {!viewer && (
                <Icon label="Add channel" onClick={addChannel}>
                  <Plus />
                </Icon>
              )}
            </div>
            {!folded && workspace.boards.length > 0 && (
              <div className="room-search">
                <Search />
                <input
                  type="search"
                  aria-label="Find a channel"
                  placeholder="Find a channel"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return
                    if (event.key === 'Escape' && search) {
                      event.preventDefault()
                      setSearch('')
                    }
                    if (event.key === 'Enter' && query && order.length === 1) {
                      setSearch('')
                      pick(order[0].id)
                    }
                  }}
                />
              </div>
            )}
            <div className="sidebar-scroll">
              {!folded && query && !order.length && <p className="no-channels">No matching channels</p>}
              {!folded &&
                order.map((b) => (
                  <button
                    key={b.id}
                    className="room-nav"
                    aria-current={board?.id === b.id ? 'page' : undefined}
                    onClick={() => {
                      setSearch('')
                      pick(b.id)
                    }}
                  >
                    <Hash />
                    <span>{b.name}</span>
                    {subscriptions?.includes(b.id) && (
                      <Bookmark className="follow-icon" aria-label="Subscribed" />
                    )}
                    {!!unread[b.id] && <b>{unread[b.id]}</b>}
                  </button>
                ))}
            </div>
            {user.owner && (
              <button
                className="room-nav native-board"
                aria-current={selected === '!board' ? 'page' : undefined}
                onClick={() => pick('!board')}
              >
                <Triangle fill="currentColor" />
                Vercel Board
              </button>
            )}
          </nav>
        </>
      )}
      {index !== -1 ? (
        <ChannelsPage inert={inert} tab={index} select={(i) => pick('!' + i)} />
      ) : (
        <div className="room-body" inert={inert}>
          {user.owner && selected === '!board' ? (
            <BoardInspector />
          ) : shared ? (
            <>
              <Feed key={shared.board.id} {...shared} />
              {!panel && thread && /^[1-9]\d*$/.test(thread) && (
                <Feed key={'thread' + thread} {...shared} thread={Number(thread)} />
              )}
            </>
          ) : (
            <div className="room-empty">
              <Hash />
              <h2>{selected ? 'Channel unavailable' : 'No channels yet'}</h2>
              {!!workspace.boards.length ? (
                <button className="secondary" onClick={() => pick(workspace.boards[0].id)}>
                  <ArrowLeft />
                  Open first channel
                </button>
              ) : (
                !viewer && (
                  <button className="primary" onClick={addChannel}>
                    <Plus />
                    Create first channel
                  </button>
                )
              )}
            </div>
          )}
        </div>
      )}
    </>
  )
}
