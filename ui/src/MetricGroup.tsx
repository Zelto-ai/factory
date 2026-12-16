import { useEffect, useRef, useState } from 'react'
import { ChartNoAxesCombined, Check, ChevronRight, Layers, Plus, X } from 'lucide-react'
import { type Factory, type Workspace, request } from './api'
import { AgentIcon } from './AgentIcon'
import { readAvatar } from './avatars'
import { Icon } from './controls'
import { useEditor } from './editor'
import { metricGroupId, readLayout, type MetricWidget } from './graph'
import type { Metric } from './metrics'
import { describe } from './store'
import './metric-group.css'

const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 21 })
const short = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 4 })

function widgets(factory: Factory) {
  return readLayout(factory).annotations.filter((a): a is MetricWidget => a.type === 'metric')
}
export function members(factory: Factory, item: MetricWidget) {
  return metricGroupId(item) ? widgets(factory).filter((w) => w.groupId === item.groupId) : [item]
}

function Value({
  item,
  metrics,
  compact = false,
}: {
  item: MetricWidget
  metrics: Metric[]
  compact?: boolean
}) {
  const value = metrics.find((m) => m.id === item.metric)?.value
  if (value == null) return <b title="No measurements yet">—</b>
  const text = format.format(value)
  return <b title={String(value)}>{compact && text.length > 7 ? short.format(value) : text}</b>
}

export function GroupCard({
  group,
  metrics,
  error,
}: {
  group: MetricWidget[]
  metrics: Metric[]
  error?: string
}) {
  const { factory, open } = useEditor()
  const shared =
    group.every((w) => w.agentId === group[0].agentId) &&
    factory.agents.find((a) => a.id === group[0].agentId)
  return (
    <div className="metric-card metric-group-card">
      <div className="metric-heading">
        {shared ? <AgentIcon {...readAvatar(factory, shared.id)} /> : <ChartNoAxesCombined size={17} />}
        <span>{shared ? shared.name : 'Metrics'}</span>
        {group.length > 3 && (
          <button
            type="button"
            className="nodrag nopan"
            aria-label={'Show all ' + group.length + ' metrics'}
            onClick={(e) => {
              e.stopPropagation()
              open({ kind: 'metric', id: group[0].id })
            }}
          >
            +{group.length - 3}
          </button>
        )}
      </div>
      {group.slice(0, 3).map((w) => (
        <div className="metric-group-row" key={w.id}>
          <span title={w.label}>{w.label}</span>
          <Value metrics={metrics} item={w} compact />
        </div>
      ))}
      {error && <small className="warning">Updates unavailable</small>}
    </div>
  )
}

export async function previewLayout(
  workspace: Workspace,
  factory: Factory,
  edits: Record<string, unknown>[],
) {
  const { preview } = await request<{ preview: Workspace }>({
    action: 'design',
    workspace: workspace.id,
    edits: edits.map((edit) => ({ ...edit, factory: factory.id })),
  })
  const next = preview.factories.find((f) => f.id === factory.id)
  if (!next?.layout) throw Error('Reopen this factory to update its metrics.')
  return next.layout
}
export function groupEdit(group: MetricWidget[], widgets: string[]) {
  return {
    op: 'set_metric_group',
    groupId: metricGroupId(group[0]) || crypto.randomUUID(),
    widgets: widgets.length > 1 ? widgets : [],
  }
}

function GroupDialog({
  item,
  group,
  available,
  close,
  done,
}: {
  item: MetricWidget
  group: MetricWidget[]
  available: MetricWidget[]
  close: () => void
  done: () => void
}) {
  const { workspace, factory, snapshot, change, notify } = useEditor()
  const [base] = useState(snapshot.config)
  const [order, select] = useState(group.map((w) => w.id))
  const [saving, setSaving] = useState(false)
  const [error, fail] = useState('')
  const ref = useRef<HTMLDialogElement>(null)
  const unchanged = order.length === group.length && group.every((w, i) => w.id === order[i])
  const dissolve = order.length < 2
  const agent = factory.agents.find((a) => a.id === item.agentId)
  const related = available.filter((w) => w.agentId === item.agentId && !order.includes(w.id))
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  async function save() {
    if (saving || unchanged || (dissolve && group.length === 1)) return
    setSaving(true)
    try {
      const layout = await previewLayout(workspace, factory, [groupEdit(group, order)])
      if (
        await change((f) => {
          f.layout = layout
        }, base)
      ) {
        notify(dissolve ? 'Metrics separated' : 'Metric group saved')
        done()
      } else fail('Reopen this card to edit its metrics.')
    } catch (err) {
      fail(describe(err))
    } finally {
      setSaving(false)
    }
  }
  return (
    <dialog
      className="metric-dialog metric-group-dialog"
      ref={ref}
      aria-label="Group metrics"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!saving) close()
      }}
    >
      <div className="metric-title">
        <Layers size={18} />
        <h2>Group metrics</h2>
        <Icon label="Close group editor" onClick={close} disabled={saving}>
          <X />
        </Icon>
      </div>
      <p>Choose metrics in the order you want them to appear. The card shows the first three.</p>
      {agent && related.length > 0 && (
        <button
          type="button"
          className="link metric-include"
          disabled={saving}
          onClick={() => select([...order, ...related.map((w) => w.id)])}
        >
          <AgentIcon {...readAvatar(factory, agent.id)} />
          Select all from {agent.name}
        </button>
      )}
      <div className="metric-group-choices">
        {available.map((w) => {
          const index = order.indexOf(w.id)
          return (
            <button
              key={w.id}
              type="button"
              role="checkbox"
              aria-checked={index !== -1}
              aria-label={w.label}
              disabled={saving}
              onClick={() => select(index === -1 ? [...order, w.id] : order.filter((id) => id !== w.id))}
            >
              <span>{index !== -1 && <Check size={13} />}</span>
              <span>{w.label}</span>
              {index !== -1 && <small>#{index + 1}</small>}
            </button>
          )
        })}
      </div>
      {dissolve && (
        <small>
          {group.length === 1 ? 'Choose at least two metrics.' : 'Each metric will return to its own card.'}
        </small>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <footer>
        <small>{order.length} selected</small>
        <button
          className="primary"
          disabled={saving || unchanged || (dissolve && group.length === 1)}
          onClick={() => void save()}
        >
          {dissolve && group.length > 1 ? 'Ungroup metrics' : 'Save group'}
        </button>
      </footer>
    </dialog>
  )
}

export function GroupTools({
  item,
  metrics,
  viewer,
  disabled,
  add,
  done,
}: {
  item: MetricWidget
  metrics: Metric[]
  viewer: boolean
  disabled: boolean
  add: () => void
  done: () => void
}) {
  const { factory, open } = useEditor()
  const [grouping, setGrouping] = useState(false)
  const group = members(factory, item)
  const choices = [...group, ...widgets(factory).filter((w) => !metricGroupId(w) && w.id !== item.id)]
  if (viewer && group.length === 1) return null
  return (
    <div role="group" className="metric-group-tools" aria-label="Metrics on this card">
      {group.length > 1 && (
        <>
          <h3>{group.length} metrics</h3>
          <div className="metric-group-list">
            {group.map((w) => (
              <button
                className="metric-group-row"
                key={w.id}
                type="button"
                aria-current={w.id === item.id}
                onClick={() => open({ kind: 'metric', id: w.id })}
              >
                <span>{w.label}</span>
                <Value item={w} metrics={metrics} />
                <ChevronRight size={14} />
              </button>
            ))}
          </div>
        </>
      )}
      {!viewer && (
        <div className="metric-group-actions">
          <button className="secondary" type="button" onClick={add} disabled={disabled}>
            <Plus size={15} />
            Add metric
          </button>
          {choices.length > 1 && (
            <button type="button" className="subtle" disabled={disabled} onClick={() => setGrouping(true)}>
              <Layers size={15} />
              {group.length > 1 ? 'Edit group' : 'Group metrics'}
            </button>
          )}
        </div>
      )}
      {grouping && (
        <GroupDialog
          item={item}
          group={group}
          available={choices}
          close={() => setGrouping(false)}
          done={done}
        />
      )}
    </div>
  )
}
