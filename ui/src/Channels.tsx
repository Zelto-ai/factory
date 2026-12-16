import { useContext, useState } from 'react'
import {
  Hash,
  Inbox,
  Search,
  Settings2,
  Hand,
  UserRound,
  ShieldCheck,
  MessageSquare,
  UsersRound,
  CheckCheck,
} from 'lucide-react'
import { useAuth, useViewer } from './Auth'
import type { Task } from './api'
import { useEditor } from './editor'
import { InboxContext } from './Reviews'
import { SegmentedControl } from './SegmentedControl'
import { taskTitle } from './task-presentation'
import './channels.css'

export const actionable = (task: Task) =>
  Boolean(task.board) && (task.status === 'review' || task.status === 'answer')

export function useAssignment() {
  const { workspace, busy, command, notify } = useEditor()
  const { user, local } = useAuth()
  const viewer = useViewer(workspace.id)
  const ownerOnly =
    !user.owner &&
    workspace.factories.some((f) => f.agents.some((a) => !['mock', 'unconfigured'].includes(a.provider)))
  const { members } = useContext(InboxContext)
  async function move(task: Task, action: 'pick' | 'release' | 'assign', member?: string) {
    const ref = { task: task.id, version: task.version }
    const result = await command<Task>(
      workspace.id,
      action === 'assign' ? { action, user: member!, ...ref } : { action, ...ref },
    )
    if (result)
      notify(
        action === 'pick'
          ? 'Assigned to you'
          : action === 'release'
            ? 'Returned to Available'
            : 'Assignment updated',
      )
    return result
  }
  return {
    user,
    local,
    members,
    move,
    busy,
    ownerOnly,
    viewer,
    admin: user.owner || user.roles[workspace.id] === 'admin',
    name: (id: string) => (id === user.id ? 'You' : members?.find((m) => m.id === id)?.name || 'Teammate'),
  }
}

export function ChannelsLink() {
  const { tasks, channels, openChannels } = useEditor()
  const { user } = useAuth()
  const count = tasks.filter((t) => actionable(t) && t.assignee === user.id).length
  return (
    <button
      className={'nav-item' + (channels ? ' current' : '')}
      aria-current={channels ? 'page' : undefined}
      aria-label="Channels"
      onClick={() => openChannels()}
    >
      <Hash />
      <span>Channels</span>
      {count > 0 && <b className="count">{count}</b>}
    </button>
  )
}

export function TaskAssignment({ task }: { task: Task }) {
  const { members, name, viewer, admin, busy, user, local, ownerOnly, move } = useAssignment()
  if (!actionable(task)) return null
  const mine = task.assignee === user.id
  const canManage = !viewer && !ownerOnly
  return (
    <div className="assignment">
      <div className="row apart">
        <strong>
          {mine ? 'Assigned to me' : task.assignee ? 'Assigned to ' + name(task.assignee) : 'Available'}
        </strong>
        {canManage &&
          (!task.assignee ? (
            <button className="secondary" disabled={busy} onClick={() => move(task, 'pick')}>
              <Hand />
              Pick up
            </button>
          ) : (
            (mine || admin) && (
              <button className="secondary" disabled={busy} onClick={() => move(task, 'release')}>
                Release
              </button>
            )
          ))}
      </div>
      {ownerOnly && (
        <small>Only the installation owner can act in this workspace because it uses host commands.</small>
      )}
      {canManage && admin && !local && !!members?.some((m) => m.id !== user.id) && (
        <label>
          Assign to
          <select
            disabled={busy}
            value={task.assignee || ''}
            onChange={(e) => move(task, 'assign', e.target.value)}
          >
            <option value="" disabled>
              Choose a teammate
            </option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.id === user.id ? ' (you)' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}

const filters = ['Available', 'Assigned to me', 'Team'] as const
export function ChannelsPage({
  inert,
  tab,
  select,
}: {
  inert: boolean
  tab: number
  select: (tab: number) => void
}) {
  const { workspace, tasks, open, panel } = useEditor()
  const { subscriptions, error, refresh } = useContext(InboxContext)
  const { user, viewer, local, ownerOnly, name, busy, move } = useAssignment()
  const [scope, filter] = useState('')
  const [query, search] = useState('')
  const boards = new Map(workspace.boards.map((b) => [b.id, b]))
  const pending = tasks.filter((t) => actionable(t) && boards.has(t.board))
  const visible = pending.filter(
    (t) =>
      (!scope || (scope === '*' ? subscriptions?.includes(t.board) : t.board === scope)) &&
      [t.input, t.output, t.id, boards.get(t.board)?.name].some((s) =>
        s?.toLowerCase().includes(query.toLowerCase().trim()),
      ),
  )
  const groups = [
    visible.filter((t) => !t.assignee),
    visible.filter((t) => t.assignee === user.id),
    visible.filter((t) => t.assignee && t.assignee !== user.id),
  ]
  const rows = groups[tab]
  return (
    <div className="channels-page" inert={inert}>
      <div className="channels-content">
        <div className="channel-heading">
          <div>
            <h2>Tasks</h2>
            <p>Pick up a review from any factory in {workspace.name}.</p>
          </div>
        </div>
        <div className="channel-toolbar">
          <div className="channel-filter">
            <Hash />
            <select value={scope} onChange={(e) => filter(e.target.value)} aria-label="Filter channels">
              <option value="">All channels</option>
              {!local && <option value="*">Subscribed</option>}
              {workspace.boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div className="channel-filter">
            <Search />
            <input
              type="search"
              aria-label="Search channel tasks"
              placeholder="Search tasks…"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
        </div>
        <SegmentedControl
          className="channel-tabs"
          label="Task assignments"
          selected={filters[tab]}
          segments={filters.map((label, i) => {
            const Icon = [Inbox, UserRound, UsersRound][i]
            return {
              id: label,
              content: (
                <>
                  <Icon />
                  {label}
                  <span>{groups[i].length}</span>
                </>
              ),
              select: () => select(i),
            }
          })}
        />
        {error && (
          <p role="alert">
            {error} <button onClick={refresh}>Try again</button>
          </p>
        )}
        {(viewer || ownerOnly) && (
          <p className="channel-note">
            {viewer
              ? 'Read only. Editors can pick up tasks.'
              : 'Only the installation owner can act in this workspace because it uses host commands.'}
          </p>
        )}
        <div className="channel-feed">
          {rows.map((t) => (
            <div
              className="channel-task"
              key={t.id}
              data-selected={panel?.kind === 'task' && panel.id === t.id}
            >
              <button className="channel-detail" onClick={() => open({ kind: 'task', id: t.id })}>
                <span className="channel-meta">
                  <span className={'status ' + t.status}>
                    {t.status === 'review' ? (
                      <>
                        <ShieldCheck />
                        Review
                      </>
                    ) : (
                      <>
                        <MessageSquare />
                        Answer
                      </>
                    )}
                  </span>
                  <span>
                    <Hash />
                    {boards.get(t.board)?.name}
                  </span>
                </span>
                <strong>{taskTitle(t)}</strong>
                <small>
                  {t.assignee && name(t.assignee) + ' · '}
                  {new Date(t.updated * 1000).toLocaleString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </small>
              </button>
              {!viewer && !ownerOnly && !t.assignee && (
                <button
                  className="secondary"
                  disabled={busy || (panel?.kind === 'task' && panel.id === t.id)}
                  onClick={async () => {
                    if (await move(t, 'pick')) {
                      select(1)
                    }
                  }}
                >
                  <Hand />
                  Pick up
                </button>
              )}
            </div>
          ))}
          {!rows.length && (
            <div className="channel-empty">
              <CheckCheck />
              <strong>
                {query || scope
                  ? 'No matching tasks'
                  : tab === 0
                    ? 'Nothing to pick up'
                    : tab === 1
                      ? 'No tasks assigned to you'
                      : 'No tasks assigned to teammates'}
              </strong>
              {query || scope ? (
                <button
                  className="link"
                  onClick={() => {
                    filter('')
                    search('')
                  }}
                >
                  Clear filters
                </button>
              ) : tab === 1 ? (
                <button className="link" onClick={() => select(0)}>
                  Browse available tasks
                </button>
              ) : (
                <p>Reviews appear here when work reaches a channel that requires approval.</p>
              )}
            </div>
          )}
        </div>
        <div className="channel-heading">
          <h3>Workspace channels</h3>
        </div>
        <div className="channel-directory">
          {workspace.boards.map((b) => (
            <button key={b.id} onClick={() => open({ kind: 'board', id: b.id, reviews: true })}>
              <Hash />
              <span>
                {b.name}
                <small>
                  {b.review ? 'Review required' : 'Automatic pickup'}
                  {subscriptions?.includes(b.id) && ' · Subscribed'}
                </small>
              </span>
              <Settings2 />
            </button>
          ))}
        </div>
        {!boards.size && <p>Add a board to the workspace to create a channel.</p>}
      </div>
    </div>
  )
}
