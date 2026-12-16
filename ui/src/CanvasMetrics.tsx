import { type ReactNode, createContext, useContext, useEffect, useRef, useState } from 'react'
import { ChartNoAxesCombined, Hash, LineChart, Target, TrendingUp, Trash2, X } from 'lucide-react'
import { AgentIcon } from './AgentIcon'
import { readAvatar } from './avatars'
import { Select } from './Select'
import { CopyText, Icon, Inspector } from './controls'
import { useEditor } from './editor'
import {
  annotationKey,
  readLayout,
  removeStation,
  unlinkMetric,
  uniqueId,
  type MetricWidget,
  type Point,
} from './graph'
import { describe } from './store'
import { type Metric, useMetrics } from './metrics'
import './canvas-metrics.css'
import { GroupCard, GroupTools, members, previewLayout, groupEdit } from './MetricGroup'

type Catalog = ReturnType<typeof useMetrics>
const MetricContext = createContext<Catalog | undefined>(undefined)
export function CanvasMetrics({ children }: { children: ReactNode }) {
  const { graph, workspace } = useEditor()
  const active = [...graph.nodes.values()].some(
    (s) => s.type === 'annotation' && s.annotation.type === 'metric',
  )
  const catalog = useMetrics(workspace.id, active)
  return <MetricContext.Provider value={active ? catalog : undefined}>{children}</MetricContext.Provider>
}

const views = {
  counter: { label: 'Counter', icon: Hash },
  kpi: { label: 'KPI', icon: TrendingUp },
  chart: { label: 'Chart', icon: LineChart },
  goal: { label: 'Goal', icon: Target },
}
const numbers = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 })
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 5 })
const format = (value: number) =>
  numbers.format(value).length > 12 ? compact.format(value) : numbers.format(value)

function Sparkline({ history }: Pick<Metric, 'history'>) {
  if (history.length < 2) return <small>Record another value to see the trend</small>
  const values = history.map((p) => p.value)
  const low = Math.min(...values),
    high = Math.max(...values)
  const points = values.map((value, i) => {
    const y = low === high ? 19 : 35 - ((value - low) / (high - low)) * 32
    return [3 + (i * 224) / (values.length - 1), y]
  })
  return (
    <svg
      className="metric-chart"
      viewBox="0 0 230 38"
      role="img"
      aria-label={
        history.length + ' measurements from ' + format(values[0]) + ' to ' + format(values.at(-1)!)
      }
    >
      <path d="M3 19H227" stroke="var(--edge)" strokeDasharray="3 4" />
      <polyline
        points={points.map((p) => p.join(',')).join(' ')}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <circle cx="227" cy={points.at(-1)![1]} r="3" fill="currentColor" />
    </svg>
  )
}

function Reading({ item, metric }: { item: MetricWidget; metric: Metric }) {
  const { value, previous, history, updated } = metric
  const progress = value / (item.target || 1)
  const change = previous == null ? undefined : value - previous
  return (
    <>
      <div className="metric-value">
        <strong title={String(value)}>{format(value)}</strong>
        {item.display === 'goal' && <small>of {format(item.target!)}</small>}
      </div>
      {item.display === 'chart' ? (
        <Sparkline history={history} />
      ) : item.display === 'goal' ? (
        <div className="metric-goal">
          <progress max={1} value={Math.min(1, Math.max(0, progress))} aria-label="Goal progress" />
          <small>{format(Math.round(progress * 100))}%</small>
        </div>
      ) : item.display === 'kpi' ? (
        <small>
          {change == null ? (
            'No previous measurement'
          ) : (
            <>
              <b>
                {change > 0 ? '+' : ''}
                {format(change)}
              </b>{' '}
              vs previous value
            </>
          )}
        </small>
      ) : (
        <small>
          Updated{' '}
          {new Date(updated * 1000).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })}
        </small>
      )}
    </>
  )
}

export function MetricCard({ item, individual }: { item: MetricWidget; individual?: boolean }) {
  const { factory } = useEditor()
  const agent = item.agentId && factory.agents.find((a) => a.id === item.agentId)
  const catalog = useContext(MetricContext)
  const group = individual ? [item] : members(factory, item)
  if (group.length > 1)
    return <GroupCard group={group} metrics={catalog?.metrics ?? []} error={catalog?.error} />
  const metric = catalog?.metrics.find((m) => m.id === item.metric)
  const Symbol = views[item.display].icon
  return (
    <div className="metric-card">
      <div className="metric-heading">
        <Symbol size={17} />
        <span title={item.label}>{item.label}</span>
      </div>
      {metric ? (
        <Reading item={item} metric={metric} />
      ) : (
        <div className="metric-value">
          <strong>—</strong>
          {item.display === 'goal' && <small>of {format(item.target!)}</small>}
        </div>
      )}
      {item.agentId && (
        <small className="metric-recorder">
          {agent ? (
            <>
              <AgentIcon {...readAvatar(factory, agent.id)} />
              <span title={agent.name}>{agent.name}</span>
              {!agent.enabled && <b>Paused</b>}
            </>
          ) : (
            <span className="warning">Missing agent · {item.agentId}</span>
          )}
        </small>
      )}
      {catalog?.error ? (
        <small className="warning">Updates unavailable</small>
      ) : (
        !metric && <small>{catalog?.pending ? 'Loading…' : 'No measurements yet'}</small>
      )}
    </div>
  )
}

function Measurement({ id, catalog }: { id: string; catalog: Catalog }) {
  const [operation, choose] = useState<'record' | 'increment'>('record')
  const [amount, setAmount] = useState('')
  const [pending, setPending] = useState(false)
  const [error, fail] = useState('')
  const key = useRef(crypto.randomUUID())
  function changed() {
    key.current = crypto.randomUUID()
    fail('')
  }
  return (
    <form
      className="metric-measure"
      onSubmit={async (e) => {
        e.preventDefault()
        if (pending || !amount) return
        setPending(true)
        try {
          await catalog.write({ id, operation, value: Number(amount), key: key.current })
          changed()
          setAmount('')
        } catch (err) {
          fail(describe(err))
        } finally {
          setPending(false)
        }
      }}
    >
      <fieldset disabled={pending}>
        <Select
          label="Update method"
          value={operation}
          onChange={(value) => {
            changed()
            choose(value === 'record' ? 'record' : 'increment')
          }}
          options={[
            { value: 'record', label: 'Set value' },
            { value: 'increment', label: 'Add to value' },
          ]}
        />
        <input
          type="number"
          aria-label="Metric value"
          value={amount}
          onChange={(e) => {
            changed()
            setAmount(e.target.value)
          }}
          required
          step="any"
          placeholder="Value"
        />
        <button className="secondary" disabled={!amount}>
          {pending ? 'Saving…' : 'Record'}
        </button>
      </fieldset>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
    </form>
  )
}

export function MetricEditor({
  item,
  at,
  viewer,
  close,
  group,
  added,
}: {
  item?: MetricWidget
  at: Point
  viewer: boolean
  close: () => void
  group?: MetricWidget[]
  added?: () => void
}) {
  const [adding, setAdding] = useState(false)
  const { factory, change, snapshot, busy, notify, dirty, workspace } = useEditor()
  const shared = useContext(MetricContext)
  const initialCatalog = useMetrics(workspace.id, !shared)
  const catalog = shared ?? initialCatalog
  const [base] = useState(snapshot.config)
  const ref = useRef<HTMLDialogElement>(null)
  const [source, pick] = useState(item?.metric ?? '')
  const [name, rename] = useState(item?.label ?? '')
  const [customId, setId] = useState<string>()
  const [display, show] = useState<MetricWidget['display']>(item?.display ?? 'counter')
  const [target, goal] = useState(String(item?.target ?? ''))
  const [value, initial] = useState('0')
  const [agentId, link] = useState(item?.agentId ?? '')
  const [operation, setOperation] = useState(item?.operation ?? 'record')
  const [guidance, setGuidance] = useState(item?.guidance ?? '')
  const [saving, setSaving] = useState(false)
  const [error, fail] = useState('')
  const [widgetId] = useState(() => item?.id ?? crypto.randomUUID())
  const id = source || (customId ?? (name.trim() ? uniqueId(name, [], 'metric') : ''))
  const existing = catalog.metrics.find((m) => m.id === id)
  const duplicate = !source && !!existing
  const agent = factory.agents.find((a) => a.id === agentId)
  const alreadyLinked =
    agentId &&
    readLayout(factory).annotations.some(
      (a) => a.type === 'metric' && a.id !== widgetId && a.metric === id && a.agentId === agentId,
    )
  const guidanceTooLong = [...guidance].length > 500
  const blocked = !!agentId && (!agent || alreadyLinked || guidanceTooLong)
  const template = '{{metrics.' + id + '}}'
  const valid = name.trim() && /^[a-z0-9_-]{1,96}$/.test(id) && (display !== 'goal' || Number(target) > 0)
  const stale = base !== snapshot.config
  const changed =
    !item ||
    name.trim() !== item.label ||
    display !== item.display ||
    agentId !== (item.agentId ?? '') ||
    (!!agentId &&
      (operation !== (item.operation ?? 'record') || guidance.trim() !== (item.guidance ?? ''))) ||
    (display === 'goal' && Number(target) !== item.target)
  useEffect(() => {
    if (!item) return
    dirty(changed)
    return () => dirty(false)
  }, [!!item, changed, dirty])
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])
  async function save(remove = false) {
    if (viewer || busy || saving || stale || (!remove && (!valid || duplicate || blocked))) return
    setSaving(true)
    fail('')
    try {
      if (!source) {
        await catalog.write({
          operation: 'record',
          id,
          value: Number(value),
          key: widgetId,
          createOnly: true,
        })
        // If layout persistence fails, the new workspace measurement still
        // exists. Retrying the placement must not record a second value.
        pick(id)
      }
      const grouped =
        group &&
        (await previewLayout(workspace, factory, [
          {
            op: 'add_metric',
            widgetId,
            id,
            label: name.trim(),
            display,
            ...(display === 'goal' ? { target: Number(target) } : {}),
            ...(agentId ? { agent: agentId, operation, guidance: guidance.trim() || undefined } : {}),
          },
          groupEdit(group, [...group.map((w) => w.id), widgetId]),
        ]))
      const ok = await change((f) => {
        if (grouped) {
          f.layout = grouped
          return
        }
        if (remove) return removeStation(f, annotationKey(widgetId))
        const layout = (f.layout ??= {})
        const annotations = (layout.annotations ??= [])
        const widget: MetricWidget = {
          type: 'metric',
          id: widgetId,
          metric: id,
          label: name.trim(),
          display,
          x: Math.round(at.x),
          y: Math.round(at.y),
        }
        if (display === 'goal') widget.target = Number(target)
        if (agentId) {
          widget.agentId = agentId
          widget.operation = operation
          if (guidance.trim()) widget.guidance = guidance.trim()
        }
        if (!item) annotations.push(widget)
        else {
          const saved = annotations.find((a) => a?.id === widgetId && a.type === 'metric')
          if (saved?.type !== 'metric') throw Error('Reopen this metric to edit it.')
          unlinkMetric(saved)
          Object.assign(saved, widget)
          if (display !== 'goal') delete saved.target
        }
      }, base)
      if (ok) {
        if (item) dirty(false)
        notify(
          remove
            ? 'Widget removed. Metric history kept.'
            : item
              ? 'Widget saved'
              : group
                ? 'Metric added to card'
                : 'Metric added to canvas',
        )
        if (added) added()
        else close()
      } else fail('Could not save the widget. Reopen the canvas and choose the existing metric.')
    } catch (err) {
      fail(describe(err))
      catalog.refresh()
    } finally {
      setSaving(false)
    }
  }
  const fields = (
    <>
      {item && (
        <>
          <GroupTools
            item={item}
            viewer={viewer}
            disabled={changed || saving || busy || stale}
            metrics={catalog.metrics}
            add={() => setAdding(true)}
            done={close}
          />
          <MetricCard item={item} individual />
          {!viewer && <Measurement id={id} catalog={catalog} />}
          {existing && (
            <details>
              <summary>Recent measurements</summary>
              <div className="metric-history">
                {[...existing.history].reverse().map((p, i) => (
                  <div key={i}>
                    <time>{new Date(p.at * 1000).toLocaleString()}</time>
                    <span>{p.value}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
      {catalog.error && (
        <div role="alert" className="error">
          {catalog.error}{' '}
          <button className="link" onClick={catalog.refresh}>
            Try again
          </button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {!viewer && (
          <fieldset disabled={saving || busy || stale}>
            {!item && (
              <label>
                Workspace metric
                <Select
                  label="Workspace metric"
                  value={source}
                  onChange={(value) => {
                    pick(value)
                    setId(undefined)
                    rename(value.replace(/[-_]/g, ' '))
                    fail('')
                  }}
                  options={[
                    { value: '', label: 'Create new metric' },
                    ...catalog.metrics.map((m) => ({ value: m.id, label: m.id + ' · ' + format(m.value) })),
                  ]}
                />
              </label>
            )}
            <label>
              Metric name
              <input
                autoFocus={!item}
                required
                maxLength={80}
                value={name}
                placeholder="Pages published"
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            {!source && (
              <div className="metric-fields">
                <label>
                  Metric ID
                  <input
                    value={id}
                    required
                    maxLength={96}
                    pattern="[a-z0-9_\-]+"
                    placeholder="pages-published"
                    onChange={(e) => setId(e.target.value)}
                  />
                </label>
                <label>
                  Initial value
                  <input
                    type="number"
                    step="any"
                    value={value}
                    required
                    onChange={(e) => initial(e.target.value)}
                  />
                </label>
              </div>
            )}
            {duplicate && (
              <small className="warning">
                That ID is already in use. Choose the existing metric above or change the ID.
              </small>
            )}
            <div className="metric-styles" role="group" aria-label="Display">
              {(Object.keys(views) as Array<keyof typeof views>).map((key) => {
                const { label, icon: Symbol } = views[key]
                return (
                  <button key={key} type="button" aria-pressed={display === key} onClick={() => show(key)}>
                    <Symbol />
                    {label}
                  </button>
                )
              })}
            </div>
            {display === 'goal' && (
              <label>
                Goal target
                <input
                  type="number"
                  step="any"
                  required
                  value={target}
                  onChange={(e) => goal(e.target.value)}
                  placeholder="100"
                />
              </label>
            )}
            <div className="metric-link">
              <label>
                Linked agent
                <Select
                  label="Linked agent"
                  value={agentId}
                  onChange={link}
                  options={[
                    { value: '', label: 'No linked agent' },
                    ...(agentId && !agent
                      ? [{ value: agentId, label: 'Missing agent · ' + agentId, disabled: true }]
                      : []),
                    ...factory.agents.map((a) => ({
                      value: a.id,
                      label: a.name + (a.enabled ? '' : ' (paused)'),
                      icon: <AgentIcon {...readAvatar(factory, a.id)} />,
                    })),
                  ]}
                />
              </label>
              {!agentId && (
                <small>
                  {factory.agents.length
                    ? 'Choose an agent to report this metric when it runs.'
                    : 'Add an agent to this factory to automate updates.'}
                </small>
              )}
              {agentId && !agent && (
                <small className="warning">Choose another agent or remove the link.</small>
              )}
              {alreadyLinked && (
                <small className="warning">This agent already reports this metric on another widget.</small>
              )}
              {agent && !alreadyLinked && (
                <>
                  <label>
                    Agent update
                    <Select
                      label="Agent update"
                      value={operation}
                      onChange={(value) => setOperation(value === 'increment' ? 'increment' : 'record')}
                      options={[
                        { value: 'record', label: 'Set the latest value' },
                        { value: 'increment', label: 'Add to the current value' },
                      ]}
                    />
                  </label>
                  <label>
                    What to measure (optional)
                    <textarea
                      rows={2}
                      value={guidance}
                      aria-invalid={guidanceTooLong}
                      onChange={(e) => setGuidance(e.target.value)}
                      placeholder={
                        operation === 'increment'
                          ? 'New pages published during this run'
                          : 'Organic clicks in the last 7 days'
                      }
                    />
                  </label>
                  {guidanceTooLong && (
                    <small role="alert" className="warning">
                      Describe the measurement in 500 characters or fewer.
                    </small>
                  )}
                  <small>
                    {agent.enabled ? '' : 'This agent is paused. '}
                    Factory adds this request to the agent’s prompt and automatically saves{' '}
                    {operation === 'increment'
                      ? 'the amount it reports as an increase.'
                      : 'the value it reports.'}{' '}
                    Tool permissions stay the same.
                  </small>
                </>
              )}
            </div>
          </fieldset>
        )}
        {valid && (
          <div className="metric-template">
            <small>Use in agent instructions</small>
            <div>
              <code>{template}</code>
              <CopyText value={template} label="Copy metric variable" notify={notify} />
            </div>
          </div>
        )}
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        {stale && <small className="warning">The factory changed. Reopen this widget to edit it.</small>}
        {!viewer && (
          <footer>
            {item && (
              <button
                type="button"
                className="danger subtle"
                disabled={saving || busy || stale}
                onClick={() => void save(true)}
              >
                <Trash2 />
                Remove from canvas
              </button>
            )}
            <button
              className="primary"
              disabled={
                !valid ||
                !changed ||
                blocked ||
                duplicate ||
                saving ||
                busy ||
                stale ||
                (!source && (!!catalog.error || catalog.pending))
              }
            >
              {item ? 'Save widget' : group ? 'Add to card' : 'Add to canvas'}
            </button>
          </footer>
        )}
      </form>
    </>
  )
  if (item)
    return (
      <Inspector icon={<ChartNoAxesCombined />} title={item.label} onClose={close}>
        <div className="metric-dialog metric-inspector">{fields}</div>
        {adding && (
          <MetricEditor
            at={item}
            group={members(factory, item)}
            viewer={viewer}
            close={() => setAdding(false)}
            added={close}
          />
        )}
      </Inspector>
    )
  return (
    <dialog
      className="metric-dialog"
      aria-label={group ? 'Add metric to card' : 'Add metric'}
      ref={ref}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!saving) close()
      }}
    >
      <div className="metric-title">
        <ChartNoAxesCombined size={18} />
        <h2>{group ? 'Add metric to card' : 'Add metric'}</h2>
        <Icon label="Close metric" onClick={close} disabled={saving}>
          <X />
        </Icon>
      </div>
      {fields}
    </dialog>
  )
}
