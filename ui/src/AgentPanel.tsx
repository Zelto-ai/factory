import { useEffect, useState } from 'react'
import { Bot, ChevronRight, Play, Trash2 } from 'lucide-react'
import type { Agent } from './api'
import { CheckRow, Icon, Inspector, Submit, Toggle } from './controls'
import { useEditor } from './editor'
import { agentKey, removeStation } from './graph'
import { Triggers } from './Triggers'
import { needsAttention, taskTitle } from './Stations'

const tabs = ['Settings', 'Boards', 'Triggers'] as const

export function AgentPanel({ agent, trigger }: { agent: Agent; trigger?: string }) {
  const { snapshot, workspace, change, open, notify, dirty, tasks, paused } = useEditor()
  const [base] = useState(snapshot.config)
  const [value, setValue] = useState(agent)
  const [tab, setTab] = useState<(typeof tabs)[number]>(trigger ? 'Triggers' : 'Settings')
  const changed = JSON.stringify(agent) !== JSON.stringify(value)
  const pending = tasks.filter((t) => t.agent === agent.id && needsAttention(t))
  const providers = [...new Set(['mock', 'manual', ...snapshot.providers, value.provider])]
  const stale = base !== snapshot.config
  useEffect(() => {
    dirty(changed)
    return () => dirty(false)
  }, [dirty, changed])
  function update(patch: Partial<Agent>) {
    setValue((old) => ({ ...old, ...patch }))
  }

  async function save() {
    const ok = await change((f) => {
      f.agents = f.agents.map((a) => (a.id === agent.id ? value : a))
    }, base)
    if (ok) {
      dirty(false)
      notify('Saved ' + value.name)
      open()
    }
  }
  async function remove() {
    if (
      !window.confirm('Remove ' + agent.name + ' and its connections? Existing tasks keep their history.')
    )
      return
    if (await change((f) => removeStation(f, agentKey(agent.id)), base)) {
      dirty(false)
      open()
    }
  }
  function toggle(field: 'watches' | 'outputs', id: string) {
    const current = value[field]
    update({ [field]: current.includes(id) ? current.filter((key) => key !== id) : [...current, id] })
  }
  return (
    <Inspector
      title={agent.name}
      icon={<Bot />}
      actions={
        <Icon
          label="Run once"
          disabled={!agent.enabled || paused || changed}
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
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="tabs">
          {tabs.map((t) => (
            <button type="button" key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
              {t}
              {t === 'Triggers' && value.triggers.length > 0 && <span>{value.triggers.length}</span>}
            </button>
          ))}
        </div>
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
          <label>
            Name
            <input value={value.name} required onChange={(e) => update({ name: e.target.value })} />
          </label>
          <label>
            Provider
            <select value={value.provider} onChange={(e) => update({ provider: e.target.value })}>
              {providers.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <small>
              {value.provider === 'mock'
                ? 'Local template. Use {{input}} for the task text.'
                : value.provider === 'manual'
                  ? 'A human supplies the answer.'
                  : 'Runs the configured local session command.'}
            </small>
          </label>
          <label>
            Instructions
            <textarea
              rows={5}
              placeholder="What should this agent do?"
              value={value.instructions}
              onChange={(e) => update({ instructions: e.target.value })}
            />
          </label>
          <Toggle
            label="Require human approval"
            hint="Hold outputs for review before handoff."
            checked={value.approval}
            onChange={(approval) => update({ approval })}
          />
          <Toggle
            label="Agent enabled"
            checked={value.enabled}
            onChange={(enabled) => update({ enabled })}
          />
          <details className="execution">
            <summary>Model, repo and environment</summary>
            <small>
              Factory passes these values to configured session commands. The command handles repository
              checkout and isolation.
            </small>
            <label>
              Model
              <input value={value.model} onChange={(e) => update({ model: e.target.value })} />
            </label>
            <label>
              Repository
              <input value={value.repo} onChange={(e) => update({ repo: e.target.value })} />
            </label>
            <label>
              Environment
              <input value={value.environment} onChange={(e) => update({ environment: e.target.value })} />
            </label>
          </details>
          <button type="button" className="danger subtle" onClick={remove}>
            <Trash2 />
            Remove agent
          </button>
        </section>
        <section hidden={tab !== 'Boards'}>
          {workspace.boards.length === 0 && <p>Create a board to connect this agent to a queue.</p>}
          {(['watches', 'outputs'] as const).map((field) => (
            <div key={field}>
              <h3>{field === 'watches' ? 'Watch boards' : 'Output boards'}</h3>
              <p>
                {field === 'watches'
                  ? 'One available agent claims each task.'
                  : 'Each connected board receives a task.'}
              </p>
              {workspace.boards.map((board) => (
                <CheckRow
                  key={board.id}
                  label={board.name}
                  on={value[field].includes(board.id)}
                  action={() => toggle(field, board.id)}
                />
              ))}
            </div>
          ))}
        </section>
        <div hidden={tab !== 'Triggers'} onInvalidCapture={() => setTab('Triggers')}>
          <Triggers
            initial={trigger}
            triggers={value.triggers}
            setTriggers={(triggers) => update({ triggers })}
            owner={{ kind: 'agent', id: agent.id }}
          />
        </div>
        <footer>
          <span className="meta">{agent.id}</span>
          <Submit disabled={!changed || stale || !value.name.trim()}>Save agent</Submit>
        </footer>
      </form>
    </Inspector>
  )
}
