import { useReloadDraft } from './drafts'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Undo2 } from 'lucide-react'
import type { Task } from './api'
import { useAuth } from './Auth'
import { Submit } from './controls'
import { useEditor } from './editor'
import { isDirect, isLocal, localProviders } from './providers'
import { directMode } from './SubscriptionAgent'
import { LocalModel } from './LocalModel'
import { runtimeModes, useT3Agent } from './T3Agent'
import { displayStatus, statusText, type Agent } from './api'

function Target({ agent }: { agent: Agent }) {
  const { target } = useT3Agent(agent, true)
  return (
    <small>
      {[target.environment?.name, target.project?.name, target.model?.name ?? target.modelId]
        .filter(Boolean)
        .join(' · ')}
    </small>
  )
}

export function SendBack({ run, failed }: { run: Task; failed?: Task }) {
  const { workspace, tasks, dirty, busy, paused, command, switchFactory } = useEditor()
  const { user } = useAuth()
  const [editing, setEditing] = useState(!!failed)
  const [authorized, setAuthorized] = useState(false)
  const [text, setText] = useState(failed?.feedback ?? '')
  useReloadDraft(
    ['send-back', run.id, run.version, failed?.id],
    editing ? text : (failed?.feedback ?? ''),
    (value) => {
      setEditing(true)
      setText(value)
    },
    failed?.feedback ?? '',
  )

  const factory = workspace.factories.find((f) => f.id === run.factory)
  const agent = factory?.agents.find((a) => a.id === run.agent)
  const needsAccess = agent && isLocal(agent.provider)
  const revisions = failed ? [] : tasks.filter((t) => t.revision_of === run.id)
  const canSend =
    user.owner ||
    !workspace.factories.some((f) =>
      f.agents.some((a) => !['mock', 'manual', 'unconfigured'].includes(a.provider)),
    )
  useEffect(() => {
    dirty(editing && text !== (failed?.feedback ?? ''))
    return () => dirty(false)
  }, [dirty, text, editing, failed?.feedback])
  const show = (task: Task) => switchFactory(task.factory, { kind: 'task', id: task.id })
  async function submit() {
    if ((needsAccess && !authorized) || !agent?.enabled || !canSend || busy || !text.trim()) return
    const revision = await command<Task>(workspace.id, {
      action: 'send_back',
      task: run.id,
      version: run.version,
      text: text.trim(),
    })
    if (revision) {
      dirty(false)
      show(revision)
    }
  }
  return (
    <>
      {revisions.map((t) => (
        <button key={t.id} className="handoff" onClick={() => show(t)}>
          <span>
            Revision · {statusText[displayStatus(t, workspace)]}
            <small>{t.feedback}</small>
          </span>
          <ArrowUpRight />
        </button>
      ))}
      {canSend &&
        (editing ? (
          <form
            className="decision"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <h3>Send back to {agent?.name ?? run.agent}</h3>
            <small>
              The agent gets the original input, its previous output and your feedback in a new run.
            </small>
            {agent?.provider === 't3-connect' && (
              <>
                <strong>T3 Code · {runtimeModes[agent.runtimeMode ?? 'approval-required'].label}</strong>
                <small>{runtimeModes[agent.runtimeMode ?? 'approval-required'].description}</small>
                <Target agent={agent} />
              </>
            )}
            {agent && isDirect(agent.provider) && (
              <>
                <strong>
                  {localProviders[agent.provider]} · {directMode(agent)}
                </strong>
                <small>
                  {[agent.environment, agent.repo, agent.model, agent.useMcp && 'MCP enabled']
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </>
            )}
            {!!agent?.outputs.length && (
              <small>
                {agent.agentRouting ? 'Agent chooses from ' : 'Outputs to '}
                {agent.outputs
                  .map((id) => '#' + (workspace.boards.find((b) => b.id === id)?.name ?? id))
                  .join(', ')}
              </small>
            )}
            {agent && needsAccess && (
              <LocalModel
                key={agent.id}
                agent={agent}
                saved
                reviewOnly
                update={() => {}}
                onAccess={setAuthorized}
              />
            )}
            <label>
              What should change?
              <textarea
                required
                autoFocus={!failed}
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Describe what to revise or check…"
              />
            </label>
            {paused && <small>Queued until this workspace resumes.</small>}
            <div className="row">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditing(false)
                  setText(failed?.feedback ?? '')
                }}
              >
                Cancel
              </button>
              <Submit
                busy={busy}
                disabled={!text.trim() || !agent?.enabled || (needsAccess && !authorized)}
              >
                Send back
              </Submit>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="secondary"
            disabled={!agent?.enabled || busy}
            onClick={() => setEditing(true)}
          >
            <Undo2 />
            Send back to agent
          </button>
        ))}
      {canSend && !agent?.enabled && <small>The original agent is disabled or unavailable.</small>}
    </>
  )
}
