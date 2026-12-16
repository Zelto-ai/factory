import { MetricInput } from './MetricInput'
import { useReloadDraft } from './drafts'
import { useEffect, useState } from 'react'
import { ChevronDown, Clock3, Hash, Plus, Trash2, Webhook } from 'lucide-react'
import { request, type Trigger } from './api'
import { useEditor, type TriggerOwner } from './editor'
import { scheduleLabel } from './Stations'
import { CopyText, Toggle } from './controls'
import { uniqueId } from './graph'
import { describe } from './store'

const presets = [
  ['0 9 * * *', 'Daily at 9 AM'],
  ['0 9 * * 1-5', 'Weekdays at 9 AM'],
  ['0 9 * * 1', 'Mondays at 9 AM'],
  ['0 * * * *', 'Every hour'],
  ['*/15 * * * *', 'Every 15 minutes'],
]
const zones = Intl.supportedValuesOf?.('timeZone') || []
const kinds = {
  schedule: { label: 'Schedule', icon: Clock3 },
  webhook: { label: 'Webhook', icon: Webhook },
  slack: { label: 'Slack', icon: Hash },
}
type FieldProps = { value: Trigger; update: (patch: Partial<Trigger>) => void }

function Schedule({ value, update }: FieldProps) {
  const [custom, setCustom] = useState(!presets.some(([key]) => key === value.cron))
  const [preview, setPreview] = useState<string[]>([])
  const [error, setError] = useState('')
  const { cron, timezone } = value
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setPreview([])
    const timer = setTimeout(async () => {
      try {
        const { times } = await request<{ times: string[] }>(
          { action: 'preview', cron, timezone },
          controller.signal,
        )
        if (!controller.signal.aborted) setPreview(times)
      } catch (error) {
        if (!controller.signal.aborted) setError(describe(error))
      }
    }, 280)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [cron, timezone])
  return (
    <>
      <label>
        Repeat
        <select
          value={custom ? '' : cron}
          onChange={(e) => {
            const selected = e.target.value
            setCustom(!selected)
            if (selected) update({ cron: selected })
          }}
        >
          {presets.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
          <option value="">Custom cron</option>
        </select>
      </label>
      {custom && (
        <label>
          Cron expression
          <input
            required
            maxLength={100}
            spellCheck={false}
            value={cron}
            onChange={(e) => update({ cron: e.target.value })}
          />
          <small>Minute · hour · day · month · weekday</small>
        </label>
      )}
      <label>
        Time zone
        <select value={timezone} onChange={(e) => update({ timezone: e.target.value })}>
          {[...new Set([timezone, 'UTC', Intl.DateTimeFormat().resolvedOptions().timeZone, ...zones])].map(
            (zone) => (
              <option key={zone}>{zone}</option>
            ),
          )}
        </select>
      </label>
      {error && (
        <small role="alert" className="error">
          {error}
        </small>
      )}
      {preview.length > 0 && (
        <details className="times">
          <summary>
            {value.enabled ? 'Next run' : 'Preview'} · {formatTime(preview[0], timezone)}
          </summary>
          {preview.slice(1).map((time) => (
            <time dateTime={time} key={time}>
              {formatTime(time, timezone)}
            </time>
          ))}
        </details>
      )}
      <MetricInput
        label="Task brief"
        placeholder="Optional"
        value={value.task}
        update={(task) => update({ task })}
      />
    </>
  )
}

function formatTime(value: string, timeZone: string) {
  try {
    return new Date(value).toLocaleString(undefined, {
      timeZone,
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
      day: 'numeric',
      month: 'short',
    })
  } catch {
    return value
  }
}

function WebhookFields({ value, update }: FieldProps) {
  const { workspace, notify } = useEditor()
  const url =
    (import.meta.env.DEV ? 'http://127.0.0.1:4141' : location.origin) +
    '/hooks/' +
    workspace.id +
    '/' +
    value.id
  const slack = value.kind === 'slack'
  return (
    <>
      {slack && (
        <label>
          Slack channel ID
          <input
            required
            placeholder="C01234567"
            pattern="[CGD][A-Z0-9]+"
            value={value.channel}
            onChange={(e) => update({ channel: e.target.value.trim() })}
          />
        </label>
      )}
      <label>
        Signing secret variable
        <input
          required
          spellCheck={false}
          autoComplete="off"
          pattern="FACTORY_HOOK_[A-Z0-9_]+"
          placeholder="FACTORY_HOOK_TICKET"
          value={value.secret_env}
          onChange={(e) => update({ secret_env: e.target.value.trim() })}
        />
        <small>Enter the environment variable name only. Set its secret value on the Factory server.</small>
      </label>
      <div>
        <p>Endpoint</p>
        <div className="copy-field">
          <code>{url}</code>
          <CopyText value={url} label="Copy endpoint" notify={notify} />
        </div>
      </div>
      {slack ? (
        <small>
          Use Slack Events API signatures and forward only this hook path from your public HTTPS endpoint.
        </small>
      ) : (
        <details className="hook-help">
          <summary>How to sign a delivery</summary>
          <p>POST JSON with a unique event ID and task text.</p>
          <code>{'{"id":"ticket-45","text":"Fix search"}'}</code>
          <p>
            Set X-Factory-Timestamp to Unix seconds. Set X-Factory-Signature to sha256= followed by the hex
            HMAC-SHA256 of this string using the signing secret.
          </p>
          <code>{'{timestamp}.' + workspace.id + '.' + value.id + '.{raw JSON}'}</code>
        </details>
      )}
    </>
  )
}

export function Triggers({
  triggers,
  setTriggers,
  owner,
  initial,
  onRestore,
}: {
  onRestore?: () => void
  initial?: string
  triggers: Trigger[]
  setTriggers: (next: Trigger[]) => void
  owner: TriggerOwner
}) {
  const { workspace, factory } = useEditor()
  const [original] = useState(triggers)
  const [restored, setRestored] = useState(false)
  const [expanded, setExpanded] = useState<number | undefined>(() =>
    initial ? triggers.findIndex((t) => t.id === initial) : undefined,
  )
  // Keep only scheduling text. Never recover credentials or arm a new trigger.
  function schedules(items: Trigger[]) {
    return JSON.stringify(
      items
        .filter((t) => t.kind === 'schedule')
        .map(({ id, cron, timezone, task }) => ({ id, cron, timezone, task })),
    )
  }
  useReloadDraft(
    ['schedules', factory.id, owner.kind, owner.id],
    schedules(triggers),
    (raw) => {
      const saved = JSON.parse(raw)
      if (!Array.isArray(saved)) return
      const next = [...original]
      let changed = -1
      const slots = original.flatMap((t, i) => (t.kind === 'schedule' ? [i] : []))
      if (saved.length < slots.length) return
      for (const [position, item] of saved.entries()) {
        if (!item || ![item.id, item.cron, item.timezone, item.task].every((v) => typeof v === 'string'))
          return
        const { id, cron, timezone, task } = item
        const index = slots[position]
        if (index === undefined) {
          changed = next.length
          next.push({
            kind: 'schedule',
            id,
            cron,
            timezone,
            task,
            enabled: false,
            channel: '',
            secret_env: '',
          })
        } else {
          const existing = next[index]
          if (id !== existing.id && original.some((t) => t.id === id)) return
          if (
            id === existing.id &&
            cron === existing.cron &&
            timezone === existing.timezone &&
            task === existing.task
          )
            continue
          changed = index
          next[index] = { ...existing, id, cron, timezone, task }
        }
      }
      if (changed >= 0) {
        setRestored(true)
        setTriggers(next)
        setExpanded(changed)
        onRestore?.()
      }
    },
    schedules(original),
  )
  function add(kind: Trigger['kind']) {
    const taken = [
      ...workspace.factories.flatMap((f) => f.agents.flatMap((a) => a.triggers)),
      ...workspace.boards.flatMap((b) => b.triggers ?? []),
      ...triggers,
    ]
    const id = uniqueId(owner.id + '-' + kind, taken, kind)
    setExpanded(triggers.length)
    setTriggers([
      ...triggers,
      {
        id,
        kind,
        enabled: false,
        timezone: 'UTC',
        cron: kind === 'schedule' ? presets[0][0] : '',
        task: '',
        secret_env: kind === 'schedule' ? '' : 'FACTORY_HOOK_' + id.toUpperCase().replace(/-/g, '_'),
        channel: '',
      },
    ])
  }
  function change(index: number, patch: Partial<Trigger>) {
    setTriggers(triggers.map((t, i) => (i === index ? { ...t, ...patch } : t)))
  }
  return (
    <section className="trigger-list">
      <p>
        {owner.kind === 'board'
          ? 'Events create a task on this workspace board. One available agent claims it, even if multiple factories watch the board.'
          : 'Triggers start a task directly on this agent, even without a board.'}{' '}
        New triggers start paused.
      </p>
      {triggers.map((trigger, i) => {
        const TypeIcon = kinds[trigger.kind].icon
        const update = (patch: Partial<Trigger>) => change(i, patch)
        return (
          <div key={i} className="trigger-card">
            <button
              className="trigger-head"
              type="button"
              aria-expanded={expanded === i}
              onClick={() => setExpanded(i === expanded ? undefined : i)}
            >
              <TypeIcon />
              <span>
                {kinds[trigger.kind].label}
                <small>{trigger.kind === 'schedule' ? scheduleLabel(trigger.cron) : trigger.id}</small>
              </span>
              <strong className={trigger.enabled ? 'live' : ''}>{trigger.enabled ? 'On' : 'Paused'}</strong>
              <ChevronDown />
            </button>
            <div hidden={expanded !== i} className="trigger-body" onInvalidCapture={() => setExpanded(i)}>
              <Toggle
                label={'Enable ' + kinds[trigger.kind].label.toLowerCase()}
                checked={trigger.enabled}
                onChange={(enabled) => update({ enabled })}
              />
              <label>
                Trigger ID
                <input
                  required
                  maxLength={96}
                  pattern="[a-z0-9_\-]+"
                  value={trigger.id}
                  onChange={(e) => update({ id: e.target.value })}
                />
              </label>
              {trigger.kind === 'schedule' ? (
                <Schedule key={restored ? 'restored' : 'original'} value={trigger} update={update} />
              ) : (
                <WebhookFields value={trigger} update={update} />
              )}
              <button
                type="button"
                className="danger subtle"
                onClick={() => {
                  setExpanded(undefined)
                  setTriggers(triggers.filter((_, index) => index !== i))
                }}
              >
                <Trash2 /> Remove trigger
              </button>
            </div>
          </div>
        )
      })}
      <div className="add-triggers">
        {(Object.keys(kinds) as Trigger['kind'][])
          .filter((kind) => owner.kind === 'board' || kind !== 'slack')
          .map((kind) => (
            <button type="button" key={kind} className="secondary" onClick={() => add(kind)}>
              <Plus />
              {kinds[kind].label}
            </button>
          ))}
      </div>
    </section>
  )
}
