import { FormField } from './FormField'
import { MetricInput } from './MetricInput'
import { useReloadDraft } from './drafts'
import { AgentProvider } from './AgentProvider'
import { isConnection, isLocal, isDirect } from './providers'
import { fingerprint } from './store'
import { CloneAgent } from './CloneAgent'
import { AgentRuns } from './AgentRuns'
import { AgentIcon, AvatarPicker } from './AgentIcon'
import { readAvatar, saveAvatar } from './avatars'
import { useEffect, useId, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, ChevronRight, Hash, Play, Search, Trash2 } from 'lucide-react'
import { useAuth } from './Auth'
import { useT3Agent } from './T3Agent'
import { changeFolder } from './SubscriptionAgent'
import { LocalModel } from './LocalModel'
import type { Agent } from './api'
import './board-picker.css'
import { Icon, Inspector, Submit, Toggle } from './controls'
import { SegmentedControl } from './SegmentedControl'
import { useEditor } from './editor'
import { detachableBoards, removeAgent, readLayout, type MetricWidget } from './graph'
import { Triggers } from './Triggers'
import { needsAttention, taskTitle } from './task-presentation'

const tabs = ['Settings', 'Boards', 'Triggers', 'Runs'] as const

export function AgentPanel({ agent, trigger }: { agent: Agent; trigger?: string }) {
  const { factory, graph, snapshot, workspace, change, open, notify, dirty, tasks, paused, busy } =
    useEditor()
  const [base, setBase] = useState(snapshot.config)
  const owner = useAuth().user.owner
  const [waiting, setWaiting] = useState(false)
  const [readyConnection, setReadyConnection] = useState<string>()
  const [authorized, setAuthorized] = useState(false)
  const [value, setValue] = useState(agent)
  const scope = ['agent', factory.id, agent.id]
  useReloadDraft([...scope, 'name'], value.name, (name) => update({ name }), agent.name)
  useReloadDraft(
    [...scope, 'instructions'],
    value.instructions,
    (instructions) => update({ instructions }),
    agent.instructions,
  )
  const formId = useId()
  const previousName = useRef(agent.name)
  const [tab, setTab] = useState<(typeof tabs)[number]>(trigger ? 'Triggers' : 'Settings')
  const initial = readAvatar(factory, agent.id)
  const [avatar, setAvatar] = useState(initial)
  const changed =
    avatar.icon !== initial.icon ||
    avatar.color !== initial.color ||
    fingerprint(agent) !== fingerprint(value)
  const pending = tasks.filter((t) => t.agent === agent.id && needsAttention(t))
  const local = isLocal(value.provider)
  const unconfigured = value.provider === 'unconfigured'
  const t3 = useT3Agent(value, owner)
  const needsGrant = local
  const stale = base !== snapshot.config
  const connectedAgent = isConnection(value.provider.replace(/^factory-/, '')) && local
  const missingConnection =
    (t3.active && !t3.ready) || (connectedAgent && owner && readyConnection !== value.provider)
  const pausing =
    agent.provider === value.provider &&
    !value.enabled &&
    agent.model === value.model &&
    agent.repo === value.repo &&
    agent.environment === value.environment
  // Freeform session fields only belong to the provider they were typed for.
  const session = [...scope, value.provider]
  const manualFields = !local && !t3.active && !unconfigured && value.provider === agent.provider
  useReloadDraft(
    [...session, 'model'],
    manualFields ? value.model : agent.model,
    (model) => update({ model }),
    agent.model,
  )
  useReloadDraft(
    [...session, 'repo'],
    manualFields || (isDirect(value.provider) && value.provider === agent.provider)
      ? value.repo
      : agent.repo,
    (repo) => update(isDirect(value.provider) ? changeFolder(repo) : { repo }),
    agent.repo,
  )
  useReloadDraft(
    [...session, 'environment'],
    manualFields ? value.environment : agent.environment,
    (environment) => update({ environment }),
    agent.environment,
  )
  const cannotSave = !changed || stale || !value.name.trim() || (missingConnection && !pausing)
  useEffect(() => {
    if (waiting && stale) {
      if (!changed) setBase(snapshot.config)
      setWaiting(false)
    }
  }, [waiting, stale, changed, snapshot.config])
  useEffect(() => {
    dirty(changed)
    return () => dirty(false)
  }, [dirty, changed])
  function update(patch: Partial<Agent>) {
    setValue((old) => ({ ...old, ...patch }))
  }

  async function save() {
    if (cannotSave) return
    const ok = await change((f) => {
      saveAvatar(f, agent.id, avatar)
      f.agents = f.agents.map((a) => (a.id === agent.id ? value : a))
    }, base)
    if (ok) {
      dirty(false)
      notify('Saved ' + value.name)
      if (needsGrant && owner) {
        setWaiting(true)
        setTab('Settings')
      } else open()
    }
  }
  const dialog = useRef<HTMLDialogElement>(null)
  const [detach, setDetach] = useState(false)
  const unused = detachableBoards(factory, agent)
  async function remove() {
    dialog.current?.close()
    if (await change((f) => removeAgent(f, agent, detach, graph), base)) {
      dirty(false)
      open()
    }
  }
  const linked = readLayout(factory).annotations.filter(
    (item): item is MetricWidget => item.type === 'metric' && item.agentId === agent.id,
  )
  const [filter, setFilter] = useState('')
  const query = filter.trim().replace(/^#/, '').toLowerCase()
  const boards = workspace.boards.filter(
    (b) => b.name.toLowerCase().includes(query) || b.id.includes(query),
  )
  function toggle(field: 'watches' | 'outputs', id: string) {
    const current = value[field]
    update({ [field]: current.includes(id) ? current.filter((key) => key !== id) : [...current, id] })
  }
  return (
    <Inspector
      onClose={() => open()}
      title={value.name || agent.name}
      titleEditor={
        <input
          className="agent-title"
          aria-label="Agent name"
          title="Rename agent"
          form={formId}
          required
          placeholder="Agent name"
          value={value.name}
          onFocus={(e) => {
            previousName.current = value.name
            e.currentTarget.select()
          }}
          onChange={(e) => update({ name: e.target.value })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              update({ name: previousName.current })
              e.currentTarget.blur()
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (!cannotSave && !busy) e.currentTarget.form?.requestSubmit()
            }
          }}
        />
      }
      icon={<AgentIcon {...avatar} />}
      actions={
        <Icon
          label="Run once"
          disabled={!agent.enabled || paused || changed || (needsGrant && !authorized) || missingConnection}
          onClick={() =>
            open({
              kind: 'run',
              agent: agent.id,
              input: agent.triggers.find((t) => t.kind === 'schedule')?.task,
            })
          }
        >
          <Play />
        </Icon>
      }
    >
      <form
        id={formId}
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <SegmentedControl
          className="tabs agent-tabs"
          label="Agent inspector views"
          selected={tab}
          segments={tabs.map((t) => ({
            id: t,
            content: (
              <>
                {t}
                {t === 'Triggers' && value.triggers.length > 0 && <span>{value.triggers.length}</span>}
              </>
            ),
            select: () => setTab(t),
          }))}
        />
        {tab === 'Runs' && <AgentRuns agent={agent} />}
        {stale && (
          <p className="error" role="alert">
            The factory definition changed. Reopen this agent before saving.
          </p>
        )}
        <section hidden={tab !== 'Settings'} onInvalidCapture={() => setTab('Settings')}>
          {pending.length > 0 && (
            <button
              type="button"
              className="pending"
              onClick={() => open({ kind: 'task', id: pending[0].id })}
            >
              <span>
                {pending.length === 1 ? 'Needs attention' : pending.length + ' need attention'}
                <small>{taskTitle(pending[0])}</small>
              </span>
              <ChevronRight />
            </button>
          )}
          <AvatarPicker value={avatar} onChange={setAvatar} />
          <div className="agent-provider-group">
            <AgentProvider
              key={workspace.id}
              value={value.provider}
              owner={owner}
              choose={(provider) => {
                const reset =
                  provider === 't3-connect' || t3.active || isDirect(value.provider) || isDirect(provider)
                update({
                  provider,
                  ...(reset
                    ? {
                        environment: '',
                        repo: '',
                        runtimeMode: undefined,
                        effort: undefined,
                        useMcp: undefined,
                        persistentSession: undefined,
                        autoSettle: undefined,
                      }
                    : {}),
                  ...(reset || local || isLocal(provider)
                    ? {
                        model:
                          isLocal(provider) &&
                          !['factory-ollama', 'factory-orca', 'factory-pi', 'factory-openrouter'].includes(
                            provider,
                          )
                            ? 'default'
                            : '',
                      }
                    : {}),
                })
              }}
            />
            <small>
              {value.provider === 'mock'
                ? 'Local template. Use {{input}} for the task text.'
                : unconfigured
                  ? 'Choose a provider before enabling this agent. Set up human reviews on the output channel.'
                  : t3.active
                    ? 'Use the T3 connection for this workspace.'
                    : isDirect(value.provider)
                      ? 'Uses your subscription on the Factory host. Authorize this agent after saving.'
                      : local
                        ? 'Connect reviewed output channels before authorizing this model.'
                        : 'Runs the configured local session command.'}
            </small>
          </div>
          <MetricInput
            label="Instructions"
            rows={5}
            placeholder="What should this agent do?"
            value={value.instructions}
            update={(instructions) => update({ instructions })}
          />
          {linked.length > 0 && (
            <div className="run-measurements">
              <h3>Metrics to report</h3>
              {linked.map((item) => (
                <div key={item.id}>
                  <span>
                    {item.label}
                    {item.guidance && <small>{item.guidance}</small>}
                  </span>
                  <small>{item.operation === 'increment' ? 'Add' : 'Set'}</small>
                </div>
              ))}
            </div>
          )}
          {t3.active && t3.fields(update)}
          {needsGrant && owner && (
            <LocalModel
              key={value.provider}
              agent={value}
              saved={!changed && !stale}
              update={update}
              onAccess={setAuthorized}
              onReady={setReadyConnection}
            />
          )}
          <Toggle
            label="Agent enabled"
            disabled={unconfigured || (missingConnection && !value.enabled)}
            checked={value.enabled}
            onChange={(enabled) => update({ enabled })}
          />
          {!local && !t3.active && !unconfigured && (
            <details className="execution">
              <summary>Model, repo and environment</summary>
              <small>
                Factory passes these values to configured session commands. The command handles repository
                checkout and isolation.
              </small>
              <FormField label="Model">
                {(field) => (
                  <input
                    {...field}
                    value={value.model}
                    onChange={(e) => update({ model: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="Repository">
                {(field) => (
                  <input {...field} value={value.repo} onChange={(e) => update({ repo: e.target.value })} />
                )}
              </FormField>
              <FormField label="Environment">
                {(field) => (
                  <input
                    {...field}
                    value={value.environment}
                    onChange={(e) => update({ environment: e.target.value })}
                  />
                )}
              </FormField>
            </details>
          )}
          <CloneAgent agent={agent} disabled={changed || stale} />
          <button
            type="button"
            className="danger subtle"
            disabled={busy || stale}
            onClick={() => {
              setDetach(false)
              dialog.current?.showModal()
            }}
          >
            <Trash2 />
            Remove agent
          </button>
        </section>
        <section hidden={tab !== 'Boards'} className="board-picker">
          {workspace.boards.length === 0 ? (
            <p>Create a board to connect this agent to a queue.</p>
          ) : (
            <>
              <div className="bp-counts" aria-live="polite">
                <span>
                  <ArrowDownToLine />
                  Watching {value.watches.length}
                </span>
                <span>
                  <ArrowUpFromLine />
                  Outputs {value.outputs.length}
                </span>
              </div>
              <Toggle
                label="Let the agent choose outputs"
                checked={!!value.agentRouting}
                onChange={(agentRouting) => update({ agentRouting })}
                hint={
                  value.agentRouting
                    ? 'The agent can send separate tasks to any selected channel or skip it.'
                    : 'Every selected channel gets a copy of the same result.'
                }
              />
              {value.agentRouting && value.provider === 'mock' && (
                <small>
                  Templates must return JSON with a summary and tasks. Use an AI provider to choose
                  destinations automatically.
                </small>
              )}
              <div className="bp-search">
                <Search />
                <input
                  type="search"
                  aria-label="Search boards"
                  placeholder="Search boards"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault()
                    if (e.key === 'Escape' && filter) {
                      e.preventDefault()
                      setFilter('')
                    }
                  }}
                />
              </div>
              <table aria-label="Agent board connections">
                <thead>
                  <tr>
                    <th>Board</th>
                    <th>Watch</th>
                    <th>Output</th>
                  </tr>
                </thead>
                <tbody>
                  {boards.map((board) => (
                    <tr key={board.id}>
                      <th scope="row">
                        <div>
                          <Hash />
                          <span>{board.name}</span>
                        </div>
                      </th>
                      {(['watches', 'outputs'] as const).map((field) => {
                        const watch = field === 'watches'
                        const Icon = watch ? ArrowDownToLine : ArrowUpFromLine
                        const active = value[field].includes(board.id)
                        const label = watch ? 'Watch ' + board.name : 'Output to ' + board.name
                        return (
                          <td key={field}>
                            <button
                              type="button"
                              aria-label={label}
                              title={
                                active
                                  ? (watch ? 'Stop watching ' : 'Stop sending to ') + board.name
                                  : label
                              }
                              aria-pressed={active}
                              onClick={() => toggle(field, board.id)}
                            >
                              <Icon />
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              {!boards.length && <p role="status">No matching boards</p>}
              <small>Watch a channel to pick up its tasks.</small>
            </>
          )}
        </section>
        <div hidden={tab !== 'Triggers'} onInvalidCapture={() => setTab('Triggers')}>
          <Triggers
            initial={trigger}
            onRestore={() => setTab('Triggers')}
            triggers={value.triggers}
            setTriggers={(triggers) => update({ triggers })}
            owner={{ kind: 'agent', id: agent.id }}
          />
        </div>
        {(tab !== 'Runs' || changed) && (
          <footer>
            <span className="meta">{agent.id}</span>
            <Submit busy={busy} disabled={cannotSave}>
              Save agent
            </Submit>
          </footer>
        )}
      </form>
      <dialog
        ref={dialog}
        className="new-agent-dialog"
        aria-labelledby="remove-agent-title"
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="inspector-head">
          <Trash2 />
          <h2 id="remove-agent-title">Remove agent?</h2>
        </div>
        <section>
          <p>
            Removing <strong>{agent.name}</strong> disconnects its boards and stops its triggers. Workspace
            channels and task history stay intact.
          </p>
          {changed && <p className="warning">Unsaved edits to this agent will be discarded.</p>}
          {unused.length > 0 && (
            <Toggle
              label="Also remove unused boards from this canvas"
              checked={detach}
              onChange={setDetach}
              hint={workspace.boards
                .filter((b) => unused.includes(b.id))
                .map((b) => b.name)
                .join(' · ')}
            />
          )}
        </section>
        <footer>
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="button" className="danger" disabled={busy || stale} onClick={remove}>
            Remove agent
          </button>
        </footer>
      </dialog>
    </Inspector>
  )
}
