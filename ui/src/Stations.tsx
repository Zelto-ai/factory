import { ImageNode } from './CanvasImage'
import { useViewer } from './Auth'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { ArrowUpRight, Clock3, Hash, Inbox, Pause, Play, Plus, ShieldCheck, Webhook } from 'lucide-react'
import type { Agent, Board, Task, Trigger } from './api'
import { statusText } from './api'
import { useEditor, type TriggerOwner } from './editor'
import { peers, type Annotation, type Station } from './graph'
import { Icon } from './controls'

export type FlowStation = Node<{ station: Station }, 'station'>
export const sides = [Position.Top, Position.Right, Position.Bottom, Position.Left]
export function stationName(station: Station) {
  if (station.type === 'agent') return station.agent.name
  if (station.type === 'board') return station.board.name
  if (station.annotation.type === 'image') return station.annotation.alt || 'Image'
  if (station.annotation.type === 'pen') return 'Drawing'
  return station.annotation.text
}
function Handles() {
  return sides.map((side) => <Handle key={side} type="source" id={side} position={side} />)
}

export function taskTitle(task: Task) {
  const title = (task.input.trim() || task.output.trim() || task.id).replace(/\s+/g, ' ')
  const prefix = title.match(/^.{120}(?=.)/u)?.[0]
  return prefix ? prefix.trimEnd() + '…' : title
}
export function needsAttention(task: Task) {
  return task.status === 'review' || task.status === 'answer' || task.status === 'failed'
}

function BoardCard({ board }: { board: Board }) {
  const { workspace, factory, tasks, panel, open, switchFactory } = useEditor()
  const viewer = useViewer(workspace.id)
  const shared = peers(workspace, board.id, factory.id)
  const queue = tasks.filter((t) => t.board === board.id)
  const active = queue.filter((t) => !['completed', 'rejected'].includes(t.status))
  const reviews = active.filter(needsAttention)
  const preview = reviews[0] || active[0] || queue[0]
  return (
    <div className={'board-node' + (panel?.kind === 'board' && panel.id === board.id ? ' selected' : '')}>
      <Handles />
      <TriggerTags owner={{ kind: 'board', id: board.id }} triggers={board.triggers} />
      <div className="board-top">
        <Hash />
        <button
          className="node-title"
          title={board.name}
          type="button"
          onClick={() => open({ kind: 'board', id: board.id })}
        >
          {board.name}
        </button>
        {!viewer && (
          <Icon
            label={'New task in ' + board.name}
            className="nodrag"
            onClick={(e) => {
              e.stopPropagation()
              open({ kind: 'run', board: board.id })
            }}
          >
            <Plus />
          </Icon>
        )}
      </div>
      {preview ? (
        <>
          <div className="queue-stats">
            <span className={'status ' + preview.status}>{statusText[preview.status]}</span>
            <span>{active.length} active</span>
          </div>
          <button
            type="button"
            className="current-task nodrag"
            title={taskTitle(preview)}
            onClick={(e) => {
              e.stopPropagation()
              open({ kind: 'task', id: preview.id })
            }}
          >
            <span>{taskTitle(preview)}</span>
            <ArrowUpRight />
          </button>
        </>
      ) : (
        <div className="quiet">
          <Inbox /> No tasks yet
        </div>
      )}
      {shared.length > 0 && (
        <div className="destinations">
          {shared.slice(0, 2).map((f) => (
            <button
              type="button"
              key={f.id}
              className="portal nodrag"
              title={'Open ' + f.name + ' at ' + board.name}
              onClick={(e) => {
                e.stopPropagation()
                switchFactory(f.id, { kind: 'board', id: board.id })
              }}
            >
              <ArrowUpRight />
              <span>{f.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function Robot({ seed }: { seed: string }) {
  const number = [...seed].reduce((total, c) => total + c.charCodeAt(0), 0)
  const eyes = [
    'M16 26h5v8h-5zM31 26h5v8h-5z',
    'M14 27h9v5h-9zM29 27h9v5h-9z',
    'M16 26h5v8h-5zM29 28h8v4h-8z',
  ]
  return (
    <svg viewBox="0 0 52 52" className="robot" aria-hidden="true">
      <path
        fill="currentColor"
        d="M23 3h6v6h-1v5h9v3h5v6h4v13h-4v5h-6v4H16v-4h-6v-5H6V23h4v-6h5v-3h9V9h-1z"
      />
      <path fill="#0a2861" d="M15 22h22v2h3v12h-3v2H15v-2h-3V24h3z" />
      <path fill="currentColor" d={eyes[number % eyes.length]} />
      <path fill="#0a2861" opacity=".3" d="M10 36h3v3h26v-3h3v5h-6v4H16v-4h-6z" />
    </svg>
  )
}

export function scheduleLabel(cron: string) {
  const match = /^(\d+) (\d+) \* \* (\*|1-5|[0-6])$/.exec(cron)
  if (match) {
    const [, minute, hour, day] = match
    const label =
      day === '*'
        ? 'Daily'
        : day === '1-5'
          ? 'Weekdays'
          : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Number(day)]
    return label + ' ' + hour.padStart(2, '0') + ':' + minute.padStart(2, '0')
  }
  if (cron === '0 * * * *') return 'Hourly'
  if (cron === '* * * * *') return 'Every minute'
  const interval = /^\*\/(\d+) \* \* \* \*$/.exec(cron)
  return interval ? 'Every ' + interval[1] + ' min' : cron
}

function TriggerTags({ owner, triggers }: { owner: TriggerOwner; triggers?: Trigger[] }) {
  if (!triggers?.length) return null
  return (
    <div className="trigger-tags">
      {triggers.slice(0, 3).map((t) => (
        <TriggerBadge t={t} key={t.id} owner={owner} />
      ))}
      {triggers.length > 3 && <span className="trigger-badge">+{triggers.length - 3}</span>}
    </div>
  )
}

function TriggerBadge({ t, owner }: { t: Trigger; owner: TriggerOwner }) {
  const { snapshot, workspace, open } = useEditor()
  const viewer = useViewer(workspace.id)
  const next = snapshot.schedules.find(
    (entry) => entry.workspace === workspace.id && entry.trigger === t.id,
  )?.next
  const title =
    t.kind === 'schedule'
      ? scheduleLabel(t.cron) + ' · ' + t.timezone
      : t.kind === 'slack'
        ? 'Slack'
        : 'Webhook'
  return (
    <button
      type="button"
      aria-label={
        (viewer ? 'View ' : 'Edit ') +
        t.kind +
        ' trigger ' +
        t.id +
        (t.kind === 'schedule' ? ' · ' + scheduleLabel(t.cron) : '')
      }
      onClick={(e) => {
        e.stopPropagation()
        open({ ...owner, trigger: t.id })
      }}
      className={'trigger-badge nodrag' + (!t.enabled ? ' inactive' : '')}
      title={title + (t.enabled ? (next ? ' · Next ' + new Date(next).toLocaleString() : '') : ' · Paused')}
    >
      {t.kind === 'schedule' ? <Clock3 /> : t.kind === 'slack' ? <Hash /> : <Webhook />}
      <span>{title.split(' · ')[0]}</span>
      {!t.enabled && <Pause aria-label="Paused" fill="currentColor" />}
    </button>
  )
}

function AgentDisc({ agent }: { agent: Agent }) {
  const { panel, tasks, open, paused, workspace } = useEditor()
  const viewer = useViewer(workspace.id)
  const work = tasks.filter((t) => t.agent === agent.id)
  const attention = work.find(needsAttention)
  const running = work.some((t) => t.status === 'running')
  const schedule = agent.triggers.find((t) => t.kind === 'schedule')
  return (
    <div
      className={
        'agent-node' +
        (panel?.kind === 'agent' && panel.id === agent.id ? ' selected' : '') +
        (running ? ' running' : '')
      }
    >
      <TriggerTags owner={{ kind: 'agent', id: agent.id }} triggers={agent.triggers} />
      <Handles />
      <div className="orb">
        <Robot seed={agent.id} />
      </div>
      {!viewer && (
        <Icon
          className="play-agent nodrag"
          label={'Run ' + agent.name + ' once'}
          disabled={!agent.enabled || paused}
          onClick={(e) => {
            e.stopPropagation()
            open({ kind: 'run', agent: agent.id, input: schedule?.task })
          }}
        >
          <Play fill="currentColor" />
        </Icon>
      )}
      <div className="agent-name">
        <button
          className="node-title"
          title={agent.name}
          onClick={() => open({ kind: 'agent', id: agent.id })}
        >
          {agent.name}
        </button>
        <small>
          {!agent.enabled || paused ? 'Paused' : running ? 'Running' : agent.provider}
          {agent.approval && (
            <span>
              <ShieldCheck /> Review
            </span>
          )}
        </small>
        {attention && (
          <button
            type="button"
            className={'attention nodrag ' + attention.status}
            onClick={(e) => {
              e.stopPropagation()
              open({ kind: 'task', id: attention.id })
            }}
          >
            {statusText[attention.status]} <ArrowUpRight />
          </button>
        )}
      </div>
    </div>
  )
}

function AnnotationNode({ item }: { item: Annotation }) {
  if (item.type === 'image') return <ImageNode item={item} />
  if (item.type === 'pen') {
    const width = Math.max(...item.points.map((p) => p[0])) + 6
    const height = Math.max(...item.points.map((p) => p[1])) + 6
    return (
      <svg className="drawing" aria-label="Drawing" width={width} height={height}>
        <polyline points={item.points.map((p) => p.join(',')).join(' ')} />
      </svg>
    )
  }
  return <div className={'annotation ' + item.type}>{item.text}</div>
}

export function StationNode({ data: { station } }: NodeProps<FlowStation>) {
  if (station.type === 'agent') return <AgentDisc agent={station.agent} />
  if (station.type === 'board') return <BoardCard board={station.board} />
  return <AnnotationNode item={station.annotation} />
}
