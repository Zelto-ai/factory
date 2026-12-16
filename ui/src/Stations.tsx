import { MetricCard } from './CanvasMetrics'
import { Artifacts, taskArtifacts, reportTitle } from './Artifacts'
import { agentProviderIcon, isLocal, localProviders } from './providers'
import { readAvatar } from './avatars'
import { AgentIcon } from './AgentIcon'
import { ImageNode } from './CanvasImage'
import { useViewer } from './Auth'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { ArrowUpRight, Clock3, Hash, Inbox, Pause, Play, Plus, ShieldCheck, Webhook } from 'lucide-react'
import type { Agent, Board, Task, Trigger, Workspace } from './api'
import { displayStatus, statusText } from './api'
import { useEditor, type TriggerOwner } from './editor'
import { peers, type Annotation, type Station } from './graph'
import { Icon } from './controls'

export type FlowStation = Node<{ station: Station }, 'station'>
export const sides = [Position.Top, Position.Right, Position.Bottom, Position.Left]
export function stationName(station: Station) {
  if (station.type === 'agent') return station.agent.name
  if (station.type === 'board') return station.board.name
  if (station.annotation.type === 'metric') return station.annotation.label
  if (station.annotation.type === 'image') return station.annotation.alt || 'Image'
  if (station.annotation.type === 'pen') return 'Drawing'
  return station.annotation.text
}
function Handles() {
  return sides.map((side) => <Handle key={side} type="source" id={side} position={side} />)
}

export function taskTitle(task: Task) {
  const title = reportTitle(
    task.input.trim() || task.output.trim() || task.id,
    taskArtifacts(task),
  ).replace(/\s+/g, ' ')
  const prefix = title.match(/^.{120}(?=.)/u)?.[0]
  return prefix ? prefix.trimEnd() + '…' : title
}
export function needsAttention(task: Task) {
  return (
    task.status === 'review' || task.status === 'answer' || (task.status === 'failed' && !task.acknowledged)
  )
}

export function isActiveTask(task: Task, workspace: Workspace) {
  return needsAttention(task) || task.status === 'running' || displayStatus(task, workspace) === 'queued'
}

function BoardCard({ board }: { board: Board }) {
  const { workspace, factory, tasks, panel, open, switchFactory } = useEditor()
  const viewer = useViewer(workspace.id)
  const shared = peers(workspace, board.id, factory.id)
  const active = tasks.filter((t) => t.board === board.id && isActiveTask(t, workspace))
  const preview = active.find(needsAttention) ?? active[0]
  const title = preview && taskTitle(preview)
  const status = preview && displayStatus(preview, workspace)
  return (
    <div className={'board-node' + (panel?.kind === 'board' && panel.id === board.id ? ' selected' : '')}>
      <Handles />
      <TriggerTags owner={{ kind: 'board', id: board.id }} triggers={board.triggers} />
      <div className="board-top">
        {board.review ? <ShieldCheck aria-label="Channel review required" /> : <Hash />}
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
            <span className={'status ' + status}>{statusText[status]}</span>
            <Artifacts items={taskArtifacts(preview)} compact />
            <span>{active.length} active</span>
          </div>
          <button
            type="button"
            className="current-task nodrag"
            title={title}
            onClick={(e) => {
              e.stopPropagation()
              open({ kind: 'task', id: preview.id })
            }}
          >
            <span>{title}</span>
            <ArrowUpRight />
          </button>
        </>
      ) : (
        <div className="quiet">
          <Inbox /> No active tasks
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
  const { factory, panel, tasks, open, paused, workspace } = useEditor()
  const viewer = useViewer(workspace.id)
  const providerIcon = agentProviderIcon(agent.provider)
  const providerName =
    agent.provider === 't3-connect'
      ? 'T3 Code'
      : isLocal(agent.provider)
        ? localProviders[agent.provider]
        : agent.provider
  const work = tasks.filter((t) => t.agent === agent.id && !t.acknowledged)
  // An older failure stays in Runs after a later attempt succeeds.
  const attention =
    work.find((t) => t.status === 'answer' || t.status === 'review') ??
    (work[0]?.status === 'failed' ? work[0] : undefined)
  const running = work.some((t) => t.status === 'running')
  const status = !agent.enabled || paused ? 'Paused' : running ? 'Running' : ''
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
        <AgentIcon {...readAvatar(factory, agent.id)} />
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
      <span
        className="agent-provider"
        title={
          agent.provider === 'unconfigured'
            ? 'Choose provider in agent settings'
            : 'Provider: ' + providerName
        }
      >
        {agent.provider === 'unconfigured' ? (
          'Set up'
        ) : providerIcon ? (
          <img alt={providerName} src={providerIcon} width={28} height={28} />
        ) : (
          agent.provider
        )}
      </span>
      <div className="agent-name">
        <button
          className="node-title"
          title={agent.name}
          onClick={() => open({ kind: 'agent', id: agent.id })}
        >
          {agent.name}
        </button>
        {status && (
          <small>
            <b>{status}</b>
          </small>
        )}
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
  if (item.type === 'metric')
    return (
      <>
        <Handles />
        <MetricCard item={item} />
      </>
    )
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
