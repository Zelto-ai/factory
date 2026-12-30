import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from './Modal'
import { Select } from './Select'
import {
  Check,
  ChevronDown,
  Cpu,
  ChevronRight,
  Gauge,
  LockKeyhole,
  Plus,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react'
import { chatProviderIcon } from './providers'
import { shortT3Model } from './t3'
import type { ChatProvider } from './chat-api'
import './model-picker.css'

type Props = {
  providers: ChatProvider[]
  /** Connections the user sets up outside the picker, such as in workspace settings. */
  connections?: { id: string; name: string; connect: () => void }[]
  installCli: (provider: ChatProvider) => ReactNode
  provider?: ChatProvider
  model: string
  effort?: string
  disabled: boolean
  locked: boolean
  storageKey: string
  choose: (provider: string, model: string, effort?: string) => void
  refresh: () => void
}
type Row = { provider: ChatProvider; model: string; key: string; name: string }
const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
const keyOf = (provider: string, model: string) => JSON.stringify([provider, model])
function modelName(provider: ChatProvider, model: string) {
  if (provider.id === 't3-connect') {
    const target = provider.targets?.get(model)
    return target
      ? [target.model, target.provider, target.project, target.environment].join(' · ')
      : shortT3Model(model)
  }
  if (provider.id === 'orca') return 'Orca · ' + model
  if (model === 'default') return provider.name + ' default'
  const name = provider.catalog?.find((m) => m.id === model)?.name || model
  return name.replace(/^gpt-/, 'GPT-')
}
export const effortNames: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  auto: 'Auto',
  minimal: 'Minimal',
  none: 'None',
  ultra: 'Ultra',
  persistent: 'Persistent',
  ultrathink: 'Ultrathink',
}
export function ProviderIcon({ id }: { id: string }) {
  const src = chatProviderIcon(id)
  return src ? <img src={src} alt="" /> : <Cpu aria-hidden="true" />
}
function providerRank(id: string) {
  return id === 'codex' ? 0 : id === 'claude' ? 1 : 2
}
function providerLabel(provider?: ChatProvider) {
  if (!provider?.available) return 'Unavailable'
  if (provider.accountLabel) return provider.accountLabel
  if (provider.id === 't3-connect' || provider.connected) return 'Workspace connection'
  if (provider.id === 'openrouter') return 'OpenRouter API'
  if (provider.id === 'codex') return 'ChatGPT'
  if (provider.id === 'claude') return 'Claude login'
  return 'On this host'
}
function readStars(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(value) ? value.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}
function normalize(value: string) {
  return value
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s._:/-]+/g, '')
}
export function rankedModels(rows: Row[], search: string, stars: string[]) {
  const query = normalize(search)
  if (!query) return rows
  const terms = search.toLowerCase().trim().split(/\s+/).map(normalize)
  return rows
    .map((row) => {
      const fields = [row.name, row.model, row.provider.name, row.provider.id].map(normalize)
      const match = terms.every((word) => fields.some((field) => field.includes(word)))
      const score = fields.slice(0, 2).includes(query)
        ? 0
        : fields.some((field) => field.startsWith(query))
          ? 2
          : 4
      return { row, score: match ? score - Number(stars.includes(row.key)) : Infinity }
    })
    .filter((r) => Number.isFinite(r.score))
    .sort((a, b) => a.score - b.score)
    .map((r) => r.row)
}

function PickerDialog({
  anchor,
  onDismiss,
  ...props
}: Props & { anchor: HTMLButtonElement; onDismiss: () => void }) {
  const { provider, model, effort, locked, storageKey, choose, refresh } = props
  const known = [...props.providers].sort((a, b) => providerRank(a.id) - providerRank(b.id))
  // Until something is ready, every provider stays in the rail to guide setup.
  // The current provider also stays so a conversation can explain what it needs.
  const ready = known.some((p) => p.available)
  const providers = ready ? known.filter((p) => p.available || p.id === provider?.id) : known
  const connections = props.connections ?? []
  const additional = known.filter((p) => !providers.includes(p) && !connections.some((c) => c.id === p.id))
  const canAdd = ready && additional.length + connections.length > 0
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useId()
  const starKey = storageKey + '.favorites'
  const [stars, setStars] = useState(() => readStars(starKey))
  const [search, query] = useState('')
  const [tab, select] = useState(provider?.id || providers[0]?.id)
  const current = keyOf(provider?.id || '', model)
  const [cursor, point] = useState(current)
  const all = providers.flatMap((p) =>
    p.models.map((m) => ({ provider: p, model: m, name: modelName(p, m), key: keyOf(p.id, m) })),
  )
  const selected = known.find((p) => p.id === tab)
  const adding = canAdd && (tab === 'add' || additional.some((p) => p.id === tab))
  const targets = selected?.targets
  const [repository, setRepository] = useState(provider?.targets?.get(model)?.key ?? '')
  const locations = [...new Map([...(targets?.values() ?? [])].map((t) => [t.key, t])).values()]
  const location = locations.find((t) => t.key === repository) ?? locations[0]
  const environments = new Map(locations.map((t) => [t.environmentId, t.environment]))
  const projectsIn = (environment: string) =>
    locations
      .filter((t) => t.environmentId === environment)
      .sort((a, b) => byName.compare(a.project, b.project))
  const blocked = (p: ChatProvider) => locked && p.id !== provider?.id
  const scoped = all.filter((row) => !blocked(row.provider))
  const searching = !!search.trim()
  const unavailable = !searching && selected && (!selected.available || blocked(selected))
  const rows = unavailable
    ? []
    : searching
      ? rankedModels(scoped, search, stars)
      : tab === 'stars'
        ? scoped.filter((row) => stars.includes(row.key))
        : scoped.filter(
            (row) =>
              row.provider.id === tab && (!location || targets?.get(row.model)?.key === location.key),
          )
  const index = Math.max(
    0,
    rows.findIndex((row) => row.key === cursor),
  )
  const active = rows[index]
  const meta = provider?.catalog?.find((m) => m.id === model)
  const efforts = meta?.efforts || []
  const expanded = !!efforts.length
  function toggle(key: string) {
    const next = stars.includes(key) ? stars.filter((k) => k !== key) : [...stars, key]
    setStars(next)
    try {
      localStorage.setItem(starKey, JSON.stringify(next))
    } catch {
      /* Session only */
    }
  }
  function pick(row: Row) {
    if (!row.provider.available || blocked(row.provider)) return
    choose(row.provider.id, row.model, row.key === current ? effort : undefined)
    onDismiss()
  }
  function changeTab(id: string) {
    select(id)
    query('')
    point(current)
    if (!matchMedia('(pointer: coarse)').matches) input.current?.focus()
  }
  useLayoutEffect(() => {
    const el = dialog.current!
    function position() {
      const rect = (anchor.closest('.chat-actions') ?? anchor).getBoundingClientRect()
      const view = window.visualViewport
      const width = view?.width ?? innerWidth
      const height = view?.height ?? innerHeight
      const mobile = width < 560
      const size = Math.min(mobile ? width - 16 : expanded && width >= 680 ? 612 : 438, width - 16)
      // Include Favorites and every provider when the viewport has room.
      const railHeight = 40 * (providers.length + 1 + Number(canAdd)) + 16
      const h = Math.min(Math.max(mobile ? 444 : 388, railHeight + 90), height - 20)
      el.style.width = size + 'px'
      el.style.height = h + 'px'
      el.style.left = (view?.offsetLeft || 0) + Math.max(8, Math.min(rect.left, width - size - 8)) + 'px'
      el.style.top =
        (view?.offsetTop || 0) +
        (mobile ? height - h - 10 : Math.max(10, Math.min(height - h - 10, rect.top - h - 8))) +
        'px'
    }
    position()
    if (anchor.classList.contains('effort-trigger'))
      el.querySelector<HTMLButtonElement>('.model-effort [aria-pressed=true]')?.focus()
    else if (!matchMedia('(pointer: coarse)').matches) input.current?.focus()
    window.addEventListener('resize', position)
    window.visualViewport?.addEventListener('resize', position)
    return () => {
      window.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('resize', position)
    }
  }, [anchor, expanded, providers.length, canAdd])
  useLayoutEffect(() => {
    dialog.current?.querySelector('nav [aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
  }, [tab, searching])
  useLayoutEffect(() => {
    dialog.current?.querySelector('[data-cursor=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active?.key, tab, search])
  const empty = searching
    ? 'No matching models'
    : tab === 'stars'
      ? 'Star a model to keep it here.'
      : 'No models found.'
  return createPortal(
    <Modal
      dialogRef={dialog}
      className="model-menu"
      data-expanded={expanded}
      aria-label="Choose a model"
      onDismiss={onDismiss}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
            onDismiss()
        }
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) {
          if (e.key === 'Escape') e.preventDefault()
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          onDismiss()
          return
        }
        if (e.target !== input.current) return
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          if (rows.length)
            point(rows[(index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].key)
        } else if (e.key === 'Enter') {
          e.preventDefault()
          if (active) pick(active)
        } else if (e.key === 'ArrowLeft' && !search) {
          e.preventDefault()
          dialog.current?.querySelector<HTMLButtonElement>('nav [aria-pressed=true]')?.focus()
        }
      }}
    >
      <div className="model-search">
        <Search aria-hidden="true" />
        <input
          ref={input}
          placeholder="Search models…"
          aria-label="Search models"
          role="combobox"
          autoComplete="off"
          aria-expanded="true"
          aria-controls={list}
          aria-activedescendant={active ? list + '-' + index : undefined}
          value={search}
          onChange={(e) => {
            query(e.target.value)
            point('')
          }}
        />
        <button type="button" aria-label="Refresh models" title="Refresh models" onClick={refresh}>
          <RefreshCw />
        </button>
        <button type="button" aria-label="Close model picker" onClick={onDismiss}>
          <X />
        </button>
      </div>
      <div className="model-body">
        {!searching && (
          <nav
            aria-label="Providers"
            onKeyDown={(e) => {
              const buttons = [...e.currentTarget.querySelectorAll('button')]
              const at = buttons.indexOf(e.target as HTMLButtonElement)
              if (e.key === 'ArrowRight') {
                e.preventDefault()
                input.current?.focus()
              }
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                buttons[(at + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
              }
            }}
          >
            <button
              type="button"
              title="Favorites"
              aria-label="Favorites"
              aria-pressed={tab === 'stars'}
              onClick={() => changeTab('stars')}
            >
              <Star />
            </button>
            {providers.map((p) => (
              <button
                type="button"
                key={p.id}
                title={p.name}
                aria-label={p.name}
                aria-pressed={tab === p.id}
                onClick={() => changeTab(p.id)}
              >
                <ProviderIcon id={p.id} />
                <i className={blocked(p) ? 'locked' : p.available ? 'ready' : ''} />
              </button>
            ))}
            {canAdd && (
              <button
                type="button"
                title="Add connection"
                aria-label="Add connection"
                aria-pressed={adding}
                onClick={() => changeTab('add')}
              >
                <Plus />
              </button>
            )}
          </nav>
        )}
        <div className="model-results">
          <div className="model-group">
            <strong>
              {searching
                ? 'Search results'
                : selected?.name || (tab === 'add' ? 'Add connection' : 'Favorites')}
            </strong>
            {!searching &&
              selected &&
              (blocked(selected) ? (
                <small>
                  <LockKeyhole />
                  Locked
                </small>
              ) : (
                <small>{providerLabel(selected)}</small>
              ))}
          </div>
          {!searching && location && selected && !blocked(selected) && (
            <div className="model-target">
              <label>
                Environment
                <Select
                  label="Environment"
                  value={location.environmentId}
                  options={[...environments].map(([value, label]) => ({ value, label }))}
                  onChange={(id) => {
                    // Keep the project when the other environment has one with the same name.
                    const next = projectsIn(id)
                    const same = next.find((t) => byName.compare(t.project, location.project) === 0)
                    setRepository((same ?? next[0]).key)
                  }}
                />
              </label>
              <label>
                Project
                <Select
                  label="Project"
                  searchable
                  value={location.key}
                  options={projectsIn(location.environmentId).map((t) => ({
                    value: t.key,
                    label: t.project,
                  }))}
                  onChange={setRepository}
                />
              </label>
            </div>
          )}
          {tab === 'add' && !searching ? (
            <div className="model-list" role="group" aria-label="Available connections">
              {[
                ...additional.map((p) => ({ id: p.id, name: p.name, connect: () => changeTab(p.id) })),
                ...connections,
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="model-connection"
                  onClick={() => {
                    if (connections.some((c) => c.id === item.id)) onDismiss()
                    item.connect()
                  }}
                >
                  <ProviderIcon id={item.id} />
                  <span>{item.name}</span>
                  <ChevronRight />
                </button>
              ))}
            </div>
          ) : (
            <div
              id={list}
              role={unavailable ? 'group' : 'listbox'}
              aria-label="Models"
              className="model-list"
            >
              {unavailable ? (
                <div className="model-empty">
                  {blocked(selected) ? (
                    <p>
                      Start a new chat to use {selected.name}. This conversation stays with {provider?.name}
                      .
                    </p>
                  ) : (
                    <>
                      <p>{selected.detail}</p>
                      {props.installCli(selected)}
                    </>
                  )}
                </div>
              ) : rows.length ? (
                rows.map((row, i) => (
                  <div
                    key={row.key}
                    className="model-row"
                    data-cursor={index === i}
                    onPointerMove={(e) => {
                      if (e.pointerType === 'mouse') point(row.key)
                    }}
                  >
                    <button
                      type="button"
                      id={list + '-' + i}
                      title={row.provider.id === 't3-connect' ? row.name : row.model}
                      role="option"
                      aria-selected={current === row.key}
                      disabled={!row.provider.available}
                      onClick={() => pick(row)}
                    >
                      {(searching || tab === 'stars') && <ProviderIcon id={row.provider.id} />}
                      <span>
                        {!searching && location && targets?.has(row.model)
                          ? targets.get(row.model)!.model + ' · ' + targets.get(row.model)!.provider
                          : row.name}
                      </span>
                      {!row.provider.available ? (
                        <small>Unavailable</small>
                      ) : (
                        row.key === current && <Check />
                      )}
                    </button>
                    <button
                      type="button"
                      className="model-star"
                      aria-pressed={stars.includes(row.key)}
                      aria-label={'Favorite ' + row.name}
                      onClick={() => toggle(row.key)}
                    >
                      <Star />
                    </button>
                  </div>
                ))
              ) : (
                <p className="model-empty">{empty}</p>
              )}
            </div>
          )}
        </div>
      </div>
      {provider && expanded && (
        <div className="model-effort" role="group" aria-label="Reasoning effort">
          <strong>
            <Gauge />
            Reasoning
          </strong>
          <small>{modelName(provider, model)}</small>
          <div>
            {['', ...efforts].map((level, i) => (
              <button
                key={level}
                type="button"
                aria-pressed={(effort || '') === level}
                onClick={() => choose(provider.id, model, level || undefined)}
              >
                {level && (
                  <span aria-hidden="true" className="effort-bars">
                    {efforts.map((rank, k) => (
                      <i key={rank} style={{ height: 4 + 2 * k, opacity: k < i ? 1 : 0.25 }} />
                    ))}
                  </span>
                )}
                {level ? effortNames[level] || level : 'Default'}
                {!level && meta?.defaultEffort && (
                  <small>{effortNames[meta.defaultEffort] || meta.defaultEffort}</small>
                )}
                {(effort || '') === level && <Check />}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="model-hint">
        <span>
          {locked ? (
            <>
              <LockKeyhole /> {provider?.name} conversation
            </>
          ) : (
            [provider?.name, providerLabel(provider)].filter(Boolean).join(' · ')
          )}
        </span>
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> Move <kbd>↵</kbd> Select
        </span>
      </div>
    </Modal>,
    document.body,
  )
}

export function ModelPicker(props: Props) {
  const { provider, model, effort, disabled, providers } = props
  const [anchor, open] = useState<HTMLButtonElement>()
  const trigger = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        !e.isComposing &&
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === 'm' &&
        !document.querySelector('dialog[open]') &&
        trigger.current &&
        !trigger.current.disabled
      ) {
        e.preventDefault()
        open(trigger.current)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  const label = provider
    ? modelName(provider, model)
    : providers.length
      ? 'Select a model'
      : 'Checking models…'
  const meta = provider?.catalog?.find((m) => m.id === model)
  return (
    <>
      <button
        type="button"
        ref={trigger}
        aria-keyshortcuts="Control+Shift+M Meta+Shift+M"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        className="chat-picker"
        title={
          (provider?.detail || 'Choose model') +
          ' · ' +
          (navigator.platform.includes('Mac') ? '⌘' : 'Ctrl') +
          ' Shift M'
        }
        aria-label={'Choose model, ' + label}
        disabled={disabled || !providers.length}
        onClick={(e) => open(e.currentTarget)}
      >
        {provider && <ProviderIcon id={provider.id} />}
        <span>{label}</span>
        <ChevronDown />
      </button>
      {!!meta?.efforts.length && (
        <button
          type="button"
          className="chat-picker effort-trigger"
          disabled={disabled}
          title="Reasoning effort"
          aria-label={'Reasoning effort, ' + (effort || 'default')}
          onClick={(e) => open(e.currentTarget)}
        >
          <Gauge />
          <span>{effort ? effortNames[effort] || effort : 'Default'}</span>
          <ChevronDown />
        </button>
      )}
      {anchor && <PickerDialog {...props} anchor={anchor} onDismiss={() => open(undefined)} />}
    </>
  )
}
