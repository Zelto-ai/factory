import { Select } from './Select'
import { useEffect, useState } from 'react'
import { request } from './api'
import type { ChatProvider } from './chat-api'
import { useEditor } from './editor'
import { chatProviderIcon, connectionNames, type ConnectionId, type SubscriptionId } from './providers'
import { describe } from './store'

const instructions = {
  cursor:
    'Install cursor-agent on the Factory host, sign in and set FACTORY_CURSOR=1. Factory uses Ask mode with the sandbox enabled.',
  orca: 'Start Orca on the Factory host and register its CLI. Set FACTORY_ORCA=1 and point FACTORY_ORCA_WORKTREE to an open worktree with a chat agent.',
  hermes:
    'Install Hermes Agent on the Factory host, sign in and set FACTORY_HERMES=1. Factory runs Hermes in safe mode with tools disabled.',
}

export function AgentConnectionSettings({ provider }: { provider: Exclude<ConnectionId, SubscriptionId> }) {
  const { workspace, refresh } = useEditor()
  const name = connectionNames[provider]
  const pi = provider === 'pi'
  const [backend, setBackend] = useState('openrouter')
  const [apiKey, setApiKey] = useState('')
  const cloud = pi && backend === 'openrouter'
  const [status, setStatus] = useState<ChatProvider>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(true)
  async function send(operation: 'status' | 'connect' | 'refresh' | 'disconnect', signal?: AbortSignal) {
    if (
      operation === 'disconnect' &&
      !window.confirm(
        'Disconnect ' +
          name +
          ' from ' +
          workspace.name +
          '? This revokes access for future canvas tasks. Existing chats and running tasks are preserved.',
      )
    )
      return
    setPending(true)
    setError('')
    try {
      const result = await request<ChatProvider>(
        {
          action: 'agent_connection',
          workspace: workspace.id,
          provider,
          operation,
          ...(operation === 'connect' && cloud ? { api_key: apiKey.trim() } : {}),
        },
        signal,
      )
      if (!signal?.aborted) {
        setStatus(result)
        if (operation === 'connect') setApiKey('')
        if (operation === 'connect' || operation === 'disconnect') await refresh()
      }
    } catch (e) {
      if (!signal?.aborted) setError(describe(e))
    } finally {
      if (!signal?.aborted) setPending(false)
    }
  }
  useEffect(() => {
    const controller = new AbortController()
    void send('status', controller.signal)
    return () => controller.abort()
  }, [workspace.id, provider])
  const state = !status
    ? pending
      ? 'Checking…'
      : 'Unavailable'
    : !status.connected
      ? 'Disconnected'
      : status.available
        ? 'Connected'
        : 'Needs attention'
  return (
    <div className="setup-body agent-connection-settings">
      <h1 tabIndex={-1}>
        <img alt="" width="32" height="32" src={chatProviderIcon(provider)} />
        {name}
      </h1>
      <p>
        {pi ? (
          <>
            Factory runs Pi agents directly. Choose a model in Chat or on the canvas. Save each agent with a
            reviewed output channel, then authorize it for new tasks.
          </>
        ) : (
          <>
            Connect {workspace.name} to {name} on this host. Choose{' '}
            {provider === 'orca' ? 'an installed agent' : 'a model'} in Chat or on the canvas. Each canvas
            agent needs separate authorization.
          </>
        )}
      </p>
      <section className="t3-connection" aria-label={name + ' connection'}>
        <div className="t3-heading">
          <h2>{workspace.name}</h2>
          <span data-ready={!!status?.connected && status.available}>{state}</span>
        </div>
        {pi && !status?.connected && (
          <>
            <label>
              Model service
              <Select
                disabled={pending}
                label="Model service"
                value={backend}
                onChange={(value) => {
                  setBackend(value)
                  setApiKey('')
                }}
                options={[
                  { value: 'openrouter', label: 'OpenRouter' },
                  { value: 'ollama', label: 'Ollama · Local' },
                ]}
              />
            </label>
            {cloud && (
              <>
                <label>
                  OpenRouter API key
                  <input
                    type="password"
                    autoComplete="off"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                </label>
                <small>
                  Stored privately for this workspace on the Factory host. OpenRouter and its providers
                  receive input and may charge for requests. The key is checked on first use.
                </small>
              </>
            )}
          </>
        )}
        {status && (!cloud || status.connected) && <small>{status.detail}</small>}
        {(!cloud || status?.connected) && !!status?.models.length && (
          <details className="t3-env">
            <summary>
              {provider === 'orca' ? 'Installed agents' : 'Available models'} ({status.models.length})
            </summary>
            {status.models.map((model) => (
              <p key={model}>{model === 'default' ? name + ' default' : model}</p>
            ))}
          </details>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="setup-actions">
          <button className="secondary" disabled={pending} onClick={() => void send('refresh')}>
            Refresh
          </button>
          {status?.connected ? (
            <button className="secondary" disabled={pending} onClick={() => void send('disconnect')}>
              Disconnect
            </button>
          ) : (
            <button
              className="primary"
              disabled={pending || (cloud ? !apiKey.trim() : !status?.available)}
              onClick={() => void send('connect')}
            >
              Connect {name}
            </button>
          )}
        </div>
      </section>
      {provider !== 'pi' && (
        <details open={!!status && !status.available && !status.connected}>
          <summary>Host setup</summary>
          <p>{instructions[provider]} Restart Factory after changing its environment, then refresh here.</p>
          <small>
            Messages and task inputs may leave this host or use paid credits. Connecting checks the CLI
            without sending a message.
          </small>
        </details>
      )}
    </div>
  )
}
