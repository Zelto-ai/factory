import { useEffect, useState } from 'react'
import { request, type Agent } from './api'
import { chat, type ChatProvider } from './chat-api'
import { useEditor } from './editor'

export const localProviders: Record<string, string> = {
  'factory-codex': 'Codex · ChatGPT',
  'factory-ollama': 'Ollama · Local',
}
export const isLocal = (provider: string) => Object.hasOwn(localProviders, provider)
type Permission = {
  agent: string
  fingerprint: string
  granted: boolean
  reason: string
  model: string
  provider: string
  triggers: { id: string; kind: string; target: string; enabled: boolean }[]
}
type Grants = { agents: Permission[] }

export function LocalModel({
  agent,
  saved,
  update,
  onAccess,
}: {
  agent: Agent
  saved: boolean
  update: (patch: Partial<Agent>) => void
  onAccess: (granted: boolean) => void
}) {
  const { workspace: base, notify } = useEditor()
  const workspace = base.id
  const [host, setHost] = useState<ChatProvider>()
  const [permission, setPermission] = useState<Permission>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [refresh, reload] = useState(0)
  const t3 = agent.provider === 't3-connect'
  const codex = agent.provider === 'factory-codex'
  const active = permission?.triggers.filter((t) => t.enabled) ?? []
  useEffect(() => {
    let current = true
    setError('')
    setHost(undefined)
    if (t3) return
    chat(workspace, { operation: 'providers' })
      .then(({ providers }) => {
        if (current) setHost(providers?.find((p) => 'factory-' + p.id === agent.provider))
      })
      .catch((e) => {
        if (current) setError(e.message)
      })
    return () => {
      current = false
    }
  }, [workspace, agent.provider, refresh])

  useEffect(() => {
    let current = true
    setPermission(undefined)
    onAccess(false)
    if (saved)
      request<Grants>({ action: 'agent_grants', workspace, base })
        .then(({ agents }) => {
          if (!current) return
          const row = agents.find(
            (a) => a.agent === agent.id && a.provider === agent.provider && a.model === agent.model,
          )
          setPermission(row)
          onAccess(!!row?.granted)
          if (!row) setError('Agent changed. Reopen its settings.')
        })
        .catch((e) => {
          if (current) setError(e.message)
        })
    return () => {
      current = false
      onAccess(false)
    }
  }, [base, workspace, agent.id, agent.provider, agent.model, saved, onAccess, refresh])

  async function authorize() {
    if (!saved || !permission || pending) return
    setPending(true)
    setError('')
    try {
      const { agents } = await request<Grants>(
        permission.granted
          ? { action: 'revoke_agent', workspace, agent: agent.id }
          : {
              action: 'grant_agent',
              workspace,
              agent: agent.id,
              confirm: true,
              fingerprint: permission.fingerprint,
            },
      )
      const next = agents.find((a) => a.agent === agent.id)
      setPermission(next)
      onAccess(!!next?.granted)
      notify(next?.granted ? 'Authorized for new tasks' : 'Access revoked')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  if (t3 && !error && (!saved || !permission || permission.granted)) return null
  return (
    <div className="local-model">
      {!t3 && (
        <>
          <label>
            Model
            <select
              aria-label="Model"
              required
              value={agent.model}
              onChange={(e) => update({ model: e.target.value })}
            >
              {!host?.models.includes(agent.model) && (
                <option value={agent.model}>{agent.model || 'Select a model'}</option>
              )}
              {host?.models.map((m) => (
                <option key={m} value={m}>
                  {m === 'default' ? 'Codex default' : m}
                </option>
              ))}
            </select>
          </label>
          {!host?.available && <small>{host?.detail ?? 'Checking this host…'}</small>}
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {(error || (host && !host.available)) && (
        <button type="button" disabled={pending} onClick={() => reload((n) => n + 1)}>
          Check again
        </button>
      )}
      {!saved ? (
        <small>Save the agent to review access. Saving alone won’t start model runs.</small>
      ) : (
        permission && (
          <>
            <strong>
              {t3
                ? 'Allow new runs'
                : permission.granted
                  ? 'Authorized on this host'
                  : 'Host authorization required'}
            </strong>
            {t3 ? (
              <small>The selected mode will also apply to triggers and watched boards.</small>
            ) : (
              <small>
                New tasks
                {agent.watches.length
                  ? ' from ' + agent.watches.join(', ') + ' or direct runs'
                  : ' from direct runs'}{' '}
                {codex
                  ? 'send input to Codex and use this host’s ChatGPT allowance'
                  : 'run on this host with Ollama'}
                . Results go to your review channels.
              </small>
            )}
            {active.length > 0 && (
              <small>
                Active triggers
                {active.map((t) => (
                  <span key={t.id}>
                    {' '}
                    · {t.kind} / {t.id} → {t.target}
                  </span>
                ))}
              </small>
            )}
            {permission.granted ? (
              <button type="button" disabled={pending} onClick={authorize}>
                Revoke access
              </button>
            ) : !agent.enabled ||
              (!t3 &&
                (!agent.outputs.length ||
                  !agent.outputs.every((id) => base.boards.some((b) => b.id === id && b.review)))) ? (
              <small>{permission.reason}</small>
            ) : (
              <button
                className="primary"
                type="button"
                disabled={pending || (!t3 && (!host?.available || !host.models.includes(agent.model)))}
                onClick={authorize}
              >
                Authorize {t3 ? 'T3 Code' : codex ? 'Codex' : 'Ollama'} for new tasks
              </button>
            )}
          </>
        )
      )}
    </div>
  )
}
