import { ReasoningEffort } from './ReasoningEffort'
import { Select } from './Select'
import { useEffect, useState } from 'react'
import { request, type Agent } from './api'
import { useCliInstall } from './CliInstall'
import { chat, type ChatProvider } from './chat-api'
import { useEditor } from './editor'
import { isConnection, localProviders } from './providers'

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
  onReady,
  reviewOnly = false,
}: {
  agent: Agent
  saved: boolean
  update: (patch: Partial<Agent>) => void
  onAccess: (granted: boolean) => void
  onReady?: (provider?: string) => void
  reviewOnly?: boolean
}) {
  const { workspace: base, notify, openSettings } = useEditor()
  const workspace = base.id
  const [host, setHost] = useState<ChatProvider | null>()
  const [permission, setPermission] = useState<Permission>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [refresh, reload] = useState(0)
  const installCli = useCliInstall(() => reload((n) => n + 1))
  const name = localProviders[agent.provider].split(' · ')[0]
  const providerId = agent.provider.slice('factory-'.length)
  const connection = isConnection(providerId) ? providerId : undefined
  const orca = agent.provider === 'factory-orca'
  const field = orca ? 'Orca agent' : 'Model'
  const model = host?.catalog?.find((entry) => entry.id === agent.model)
  const supported = !agent.reasoningEffort || model?.efforts.includes(agent.reasoningEffort)
  const active = permission?.triggers.filter((t) => t.enabled) ?? []
  useEffect(() => {
    let current = true
    setError('')
    setHost(undefined)
    chat(workspace, { operation: 'providers' })
      .then(({ providers }) => {
        if (current) setHost(providers?.find((p) => 'factory-' + p.id === agent.provider) ?? null)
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

  useEffect(() => {
    onReady?.(
      host?.available && host.models.includes(agent.model) && 'factory-' + host.id === agent.provider
        ? agent.provider
        : undefined,
    )
    return () => onReady?.(undefined)
  }, [host, agent.provider, agent.model, onReady])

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
  if (reviewOnly && !error && !permission) return <small>Checking agent access…</small>
  if (reviewOnly && !error && (!saved || !permission || permission.granted)) return null
  return (
    <div className="local-model">
      {!reviewOnly && (
        <>
          {connection && <strong>{name}</strong>}
          {connection && host === null ? (
            <small>
              Connect {name} in workspace settings to choose {orca ? 'an agent' : 'a model'}.
            </small>
          ) : (
            <label>
              {field}
              <Select
                label={field}
                value={agent.model}
                onChange={(model) => update({ model, reasoningEffort: undefined })}
                placeholder={agent.model || (orca ? 'Select an agent' : 'Select a model')}
                options={(host?.models ?? []).map((value) => ({
                  value,
                  label: value === 'default' ? name + ' default' : value,
                }))}
              />
            </label>
          )}
          {agent.model === 'default' && host?.catalog?.some((entry) => entry.efforts.length) && (
            <small>Choose a specific model to set reasoning effort.</small>
          )}
          {host !== undefined && (
            <ReasoningEffort model={model} value={agent.reasoningEffort} update={update} />
          )}
          {host?.available && !host.models.includes(agent.model) && agent.model && (
            <small>This selection is unavailable. Choose a listed {field.toLowerCase()}.</small>
          )}
          {(orca || agent.provider === 'factory-openrouter' || agent.provider === 'factory-pi') &&
            host?.available && <small>{host.detail}</small>}
          {!(connection && host === null) && !host?.available && (
            <small>{host?.detail ?? 'Checking this host…'}</small>
          )}
          {host && !host.available && installCli(host)}
          {connection && (
            <>
              <button type="button" className="secondary" onClick={() => reload((n) => n + 1)}>
                Refresh choices
              </button>
              <button type="button" className="link" onClick={() => openSettings(connection)}>
                {name} connection settings
              </button>
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {(error || ((!connection || reviewOnly) && host && !host.available)) && (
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
              {permission.granted ? 'Authorized on this host' : 'Host authorization required'}
            </strong>
            <small>
              New tasks
              {agent.watches.length
                ? ' from ' + agent.watches.join(', ') + ' or direct runs'
                : ' from direct runs'}{' '}
              {agent.provider === 'factory-pi'
                ? agent.model.startsWith('ollama/')
                  ? 'run in Factory with Pi and local Ollama'
                  : 'run in Factory with Pi and send input to OpenRouter and its providers, which may use paid credits'
                : agent.provider === 'factory-ollama'
                  ? 'run on this host with Ollama'
                  : agent.provider === 'factory-codex'
                    ? 'send input to Codex and use this host’s ChatGPT allowance'
                    : agent.provider === 'factory-openrouter'
                      ? 'send input to OpenRouter and the selected model provider and may spend API credits before review'
                      : 'send input to ' + name + ' and may use paid credits or tools before review'}
              . Results go to your review channels.
            </small>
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
              !agent.outputs.length ||
              !agent.outputs.every((id) => base.boards.some((b) => b.id === id && b.review)) ? (
              <small>{permission.reason}</small>
            ) : (
              <button
                className="primary"
                type="button"
                disabled={pending || !host?.available || !host.models.includes(agent.model) || !supported}
                onClick={authorize}
              >
                Authorize {name} for new tasks
              </button>
            )}
          </>
        )
      )}
    </div>
  )
}
