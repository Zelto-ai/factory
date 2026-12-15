import { agentProviderIcon, isLocal, localProviders } from './providers'
import { useState } from 'react'
import { ArrowRight, CirclePlay, Inbox, Send, Workflow, Zap } from 'lucide-react'
import type { Agent } from './api'
import { useEditor } from './editor'
import { Queue } from './Tasks'
import './agent-runs.css'

type Step = 'Settings' | 'Boards' | 'Triggers'
export function AgentGuide({
  agent,
  go,
  ready,
}: {
  agent: Agent
  go: (tab: Step) => void
  ready: boolean
}) {
  const { workspace } = useEditor()
  const inputs = agent.watches
  const triggers = agent.triggers.filter((t) => t.enabled)
  const direct = !inputs.length
  const boardName = (ids: string[]) =>
    ids.length > 1 ? ids.length + ' boards' : workspace.boards.find((b) => b.id === ids[0])?.name
  const from =
    boardName(inputs) ||
    (triggers.length ? (triggers.length === 1 ? triggers[0].kind : 'Triggers') : 'Run once')
  const providerIcon = agentProviderIcon(agent.provider)
  const worker =
    agent.provider === 'unconfigured'
      ? 'Choose provider'
      : agent.provider === 't3-connect'
        ? 'T3 Code'
        : agent.provider === 'mock'
          ? 'Template'
          : isLocal(agent.provider)
            ? localProviders[agent.provider].split(' · ')[0]
            : agent.provider
  const to = boardName(agent.outputs) || 'Runs only'
  return (
    <details
      className="agent-guide"
      open={!ready || !agent.enabled || (!inputs.length && !agent.outputs.length)}
    >
      <summary>
        <Workflow />
        How this agent works
      </summary>
      <div className="agent-path">
        <button type="button" title={from} onClick={() => go(direct ? 'Triggers' : 'Boards')}>
          {direct ? <Zap /> : <Inbox />}
          <small>Start</small>
          <span>{from}</span>
        </button>
        <ArrowRight />
        <button type="button" title={worker} onClick={() => go('Settings')}>
          {providerIcon ? <img width={16} height={16} src={providerIcon} alt="" /> : <Workflow />}
          <small>Work</small>
          <span>{worker}</span>
        </button>
        <ArrowRight />
        <button type="button" title={to} onClick={() => go('Boards')}>
          <Send />
          <small>{agent.agentRouting ? 'Choose from' : 'Send to'}</small>
          <span>{to}</span>
        </button>
      </div>
      <p>
        {!ready
          ? 'Choose a provider in Settings and finish connecting it.'
          : !agent.enabled
            ? 'Enable this agent in Settings, then save your changes.'
            : direct && !triggers.length
              ? 'Press ▶ to run once. For automatic runs, watch a board or enable a schedule or webhook.'
              : !agent.outputs.length
                ? 'Open Boards and choose an output to pass work to another agent.'
                : agent.agentRouting
                  ? 'The agent picks destinations for each task. Open Runs to see what it sent.'
                  : 'Watch a board to pick up tasks. Each output gets a copy. Use Runs to check the result.'}
      </p>
    </details>
  )
}
export function AgentRuns({ agent }: { agent: Agent }) {
  const { tasks, factory } = useEditor()
  const [limit, more] = useState(20)
  const runs = tasks.filter((t) => t.agent === agent.id && t.factory === factory.id)
  return (
    <section className="agent-runs" aria-label="Agent runs">
      {runs.length ? (
        <>
          <div className="row">
            <strong>{runs.length === 1 ? '1 run' : runs.length + ' runs'}</strong>
            <small>Recently updated</small>
          </div>
          <Queue tasks={runs.slice(0, limit)} runs />
          {runs.length > limit && (
            <button type="button" className="secondary" onClick={() => more(limit + 20)}>
              Show more
            </button>
          )}
        </>
      ) : (
        <div className="empty-list">
          <CirclePlay />
          <strong>No runs yet</strong>
          <p>
            {agent.enabled
              ? 'Start a task with Run once or send work to a board this agent watches.'
              : 'Enable this agent in Settings to start its first run.'}
          </p>
        </div>
      )}
    </section>
  )
}
