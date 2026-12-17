import { directMode } from './SubscriptionAgent'
import { agentProviderIcon, isDirect, isLocal, localProviders } from './providers'
import { useEffect, useState } from 'react'
import type { Agent, Task } from './api'
import { useAuth } from './Auth'
import { CopyText } from './controls'
import { useEditor } from './editor'
import { useT3Agent, runtimeModes } from './T3Agent'
import './running-task.css'

function Elapsed({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor(now / 1000) - start)
  const hours = Math.floor(seconds / 3600)
  return (
    <time>
      {hours > 0 && hours + 'h '}
      {Math.floor(seconds / 60) % 60}m {seconds % 60}s
    </time>
  )
}

export function RunningTask({ task, agent }: { task: Task; agent: Agent }) {
  const { workspace, notify } = useEditor()
  const { active, target } = useT3Agent(agent, useAuth().user.owner)
  const start =
    [...task.history]
      .reverse()
      .find((event) => event.status === 'running' && event.text.endsWith(' · attempt ' + task.attempt))
      ?.at ?? task.updated
  const targetThread = task.t3Thread
  const link =
    targetThread &&
    [targetThread.environmentId, targetThread.threadId].every((id) => /^[a-zA-Z0-9_:-]+$/.test(id))
      ? 't3-thread://v2/' + targetThread.environmentId + '/' + targetThread.threadId
      : undefined
  const providerIcon = agentProviderIcon(agent.provider)
  const provider = active
    ? 'T3 Code'
    : isLocal(agent.provider)
      ? localProviders[agent.provider]
      : agent.provider === 'mock'
        ? 'Template'
        : agent.provider === 't3'
          ? 'Legacy local session'
          : agent.provider
  const model = active
    ? [target.provider?.name || target.providerId, target.model?.name || target.modelId]
        .filter(Boolean)
        .join(' · ')
    : agent.model
  const outputs = agent.outputs.map((id) => workspace.boards.find((board) => board.id === id)?.name ?? id)
  // Match the launch title in integrations/t3/discover.mjs, including retries.
  const title = `Factory ${task.agent} · ${task.id} · ${task.attempt}`
  const rows = [
    ['Started', new Date(start * 1000).toLocaleTimeString()],
    [agent.provider === 'factory-orca' ? 'Orca agent' : 'Model', model],
    [
      'Approval',
      active
        ? runtimeModes[agent.runtimeMode ?? 'approval-required'].label
        : isDirect(agent.provider)
          ? directMode(agent)
          : '',
    ],
    ['Reasoning effort', agent.effort],
    [
      'Session',
      isDirect(agent.provider) && agent.repo ? (agent.persistentSession ? 'Persistent' : 'Fresh') : '',
    ],
    ['MCP tools', agent.useMcp ? 'Enabled' : ''],
    [
      isDirect(agent.provider) ? 'Host profile' : 'Environment',
      target.environment?.name || agent.environment,
    ],
    [isDirect(agent.provider) ? 'Working folder' : 'Repository', target.project?.name || agent.repo],
    ['Outputs', outputs.join(', ')],
  ]
  return (
    <div className="running-task" role="region" aria-label="Run details">
      <div className="row apart">
        <strong>
          {providerIcon && <img src={providerIcon} alt="" width={20} height={20} />}
          {provider}
        </strong>
        <Elapsed start={start} />
      </div>
      {active && task.history.at(-1)?.text === 'Reconnecting to T3 Code' && (
        <small>Resuming the original task after a worker restart. Waiting for T3 Code.</small>
      )}
      <dl>
        <dt>Attempt</dt>
        <dd>{task.attempt}</dd>
        {rows.map(
          ([label, value]) =>
            value && (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
      {active && (
        <div className="run-thread">
          <div className="row apart">
            {link ? (
              <a className="link" href={link}>
                Open thread in T3 Code ↗
              </a>
            ) : (
              <strong>Find this run in T3 Code</strong>
            )}
            <CopyText label="Copy thread title" value={title} notify={notify} />
          </div>
          <span>Search for this title to see tool calls and requests for approval.</span>
          <code>{title}</code>
        </div>
      )}
      {agent.instructions && (
        <details>
          <summary>Agent instructions</summary>
          <pre>{agent.instructions}</pre>
        </details>
      )}
    </div>
  )
}
