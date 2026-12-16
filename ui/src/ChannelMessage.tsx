import { useReloadDraft } from './drafts'
import { useState } from 'react'
import { Artifacts, taskArtifacts, reportTitle } from './Artifacts'
import { displayStatus } from './api'
import { TaskStatus } from './TaskStatus'
import { taskTitle } from './task-presentation'
import { Portrait } from './Portrait'
import {
  Bookmark,
  Check,
  ClipboardCheck,
  Ellipsis,
  MessageSquare,
  Pin,
  SmilePlus,
  Tag,
  X,
} from 'lucide-react'
import { useEditor } from './editor'
import { useAuth, useViewer } from './Auth'
import { Icon } from './controls'
import { discuss, type ChannelMessage as Message, type DiscussionRequest } from './discussion'
import { emoji, RichText } from './MessageComposer'
import { describe } from './store'

export function Avatar({
  name,
  member,
}: {
  name: string
  member?: { id: string; picture?: string; workspace: string }
}) {
  const initials = name
    .split(/\s+/)
    .map((x) => x[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
  return (
    <span
      className="room-face"
      style={{
        background: ['#8763c4', '#177e79', '#b34e71', '#327ab6', '#a26835', '#367f52'][
          (name.charCodeAt(0) + name.length) % 6
        ],
      }}
    >
      {member ? <Portrait {...member}>{initials}</Portrait> : initials}
    </span>
  )
}
export function ChannelMessage({
  msg,
  board,
  thread,
  refresh,
  reply,
  label,
}: {
  msg: Message
  board: string
  thread?: number
  refresh: () => void
  reply: (id: number) => void
  label: (text: string) => void
}) {
  const { workspace, open, tasks, notify } = useEditor()
  const { user } = useAuth()
  const viewer = useViewer(workspace.id)
  const [menu, setMenu] = useState('')
  const [draft, edit] = useState('')
  const [version, versionAtStart] = useState(0)
  const [busy, setBusy] = useState(false)
  const own = user.id === msg.author
  const admin = user.owner || user.roles[workspace.id] === 'admin'
  const task = msg.task && tasks.find((t) => t.id === msg.task)
  const root = msg.thread || msg.id
  const date = new Date(msg.created * 1000)
  const id = msg.id
  useReloadDraft(
    ['message-edit', board, id, msg.version],
    menu === 'edit' && own && version === msg.version ? draft : msg.text,
    (text) => {
      if (viewer || !own || msg.deleted) return
      edit(text)
      versionAtStart(msg.version)
      setMenu('edit')
    },
    msg.text,
  )
  async function run(request: DiscussionRequest) {
    if (busy) return
    setBusy(true)
    try {
      await discuss(workspace.id, request)
      setMenu('')
      refresh()
    } catch (e) {
      notify(describe(e), true)
    } finally {
      setBusy(false)
    }
  }
  const react = (emoji: string) =>
    run({
      board,
      operation: 'react',
      id,
      emoji,
      active: !msg.reactions.some((r) => r.emoji === emoji && r.mine),
    })
  const toggle = (key: string) => setMenu(menu === key ? '' : key)
  return (
    <article
      className="room-message"
      data-active={!!menu}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && menu) {
          e.stopPropagation()
          setMenu('')
        }
      }}
    >
      <Avatar
        name={msg.name}
        member={{ id: msg.author, picture: own ? user.picture : msg.picture, workspace: workspace.id }}
      />
      <div className="msg-main">
        {msg.pinned && (
          <small className="msg-pin">
            <Pin />
            Pinned to this channel
          </small>
        )}
        <div className="msg-author">
          <strong>{msg.name}</strong>
          <time title={date.toLocaleString()}>
            {date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
          </time>
          {msg.edited && !msg.deleted && <small>(edited)</small>}
          {msg.following && <Bookmark aria-label="Following thread" />}
        </div>
        {msg.deleted ? (
          <i>Message deleted</i>
        ) : menu === 'edit' ? (
          <form
            className="room-edit"
            onSubmit={(e) => {
              e.preventDefault()
              void run({ operation: 'edit', board, id, version, text: draft })
            }}
          >
            <textarea
              autoFocus
              aria-label="Edit message"
              value={draft}
              onChange={(e) => edit(e.target.value)}
            />
            <button type="button" onClick={() => setMenu('')}>
              Cancel
            </button>
            <button className="primary" disabled={busy || !draft.trim()}>
              Save edit
            </button>
          </form>
        ) : (
          <RichText text={reportTitle(msg.text, msg.artifacts)} />
        )}
        {!msg.deleted && msg.image && (
          <a download={'attachment-' + id} href={msg.image}>
            <img className="room-image" src={msg.image} alt="Message attachment" />
          </a>
        )}
        {!msg.deleted && menu !== 'edit' && (
          <Artifacts items={[...(msg.artifacts ?? []), ...(task ? taskArtifacts(task) : [])]} />
        )}
        {task && (
          <button className="linked-task" onClick={() => open({ kind: 'task', id: task.id })}>
            <ClipboardCheck />
            <span className="linked-task-title">{taskTitle(task)}</span>
            <TaskStatus status={displayStatus(task, workspace)} />
          </button>
        )}
        {!msg.deleted && (
          <div className="msg-tags">
            {msg.labels.map((l) => (
              <span key={l}>
                <button onClick={() => label(l)}>
                  <Tag />
                  {l}
                </button>
                {!viewer && (
                  <Icon
                    label={'Remove label ' + l}
                    onClick={() => run({ operation: 'label', board, id, label: l, active: false })}
                  >
                    <X />
                  </Icon>
                )}
              </span>
            ))}
            {msg.reactions.map((r) => (
              <button
                key={r.emoji}
                aria-pressed={r.mine}
                disabled={busy || viewer}
                onClick={() => react(r.emoji)}
              >
                {r.emoji} {r.count}
              </button>
            ))}
            {!!msg.reactions.length && !viewer && (
              <Icon label="Add reaction" onClick={() => toggle('reaction')}>
                <SmilePlus />
              </Icon>
            )}
          </div>
        )}
        {!thread && (msg.replies > 0 || msg.thread) && (
          <button className="msg-replies" onClick={() => reply(root)}>
            <MessageSquare />
            {msg.thread ? 'View thread' : msg.replies === 1 ? '1 reply' : msg.replies + ' replies'}
            {msg.unread > 0 ? ' · ' + msg.unread + ' new' : ''}
          </button>
        )}
        {!msg.deleted && menu !== 'edit' && (
          <div className="msg-actions">
            {!viewer && (
              <>
                <button aria-label="React with thumbs up" onClick={() => react('👍')}>
                  👍
                </button>
                <Icon label="React" onClick={() => toggle('reaction')}>
                  <SmilePlus />
                </Icon>
              </>
            )}
            {!thread && (
              <Icon label="Reply in thread" onClick={() => reply(root)}>
                <MessageSquare />
              </Icon>
            )}
            {!viewer && (
              <Icon label="Message actions" onClick={() => toggle('more')}>
                <Ellipsis />
              </Icon>
            )}
          </div>
        )}
        {menu === 'reaction' && (
          <div className="room-pop emoji">
            {emoji.map((e) => (
              <button key={e} onClick={() => react(e)}>
                {e}
              </button>
            ))}
          </div>
        )}
        {menu === 'more' && (
          <div className="room-pop">
            <button onClick={() => run({ operation: 'pin', board, id, active: !msg.pinned })}>
              {msg.pinned ? 'Unpin message' : 'Pin to channel'}
            </button>
            <button onClick={() => run({ operation: 'follow', board, id: root, active: !msg.following })}>
              {msg.following ? 'Unfollow thread' : 'Follow thread'}
            </button>
            <button
              onClick={() => {
                edit('')
                setMenu('label')
              }}
            >
              Add label
            </button>
            {own && (
              <button
                onClick={() => {
                  edit(msg.text)
                  versionAtStart(msg.version)
                  setMenu('edit')
                }}
              >
                Edit message
              </button>
            )}
            {(own || admin) && (
              <button
                className="danger"
                onClick={() => {
                  if (confirm('Delete this message?'))
                    void run({ operation: 'delete', board, id, version: msg.version })
                }}
              >
                Delete message
              </button>
            )}
            <button onClick={() => setMenu('')}>Close</button>
          </div>
        )}
        {menu === 'label' && (
          <form
            className="room-edit"
            onSubmit={(e) => {
              e.preventDefault()
              void run({ operation: 'label', board, id, label: draft.trim(), active: true })
            }}
          >
            <input autoFocus aria-label="Label name" value={draft} onChange={(e) => edit(e.target.value)} />
            <button disabled={busy || !draft.trim()}>
              <Check />
              Add label
            </button>
            <button type="button" onClick={() => setMenu('')}>
              Cancel
            </button>
          </form>
        )}
      </div>
    </article>
  )
}
