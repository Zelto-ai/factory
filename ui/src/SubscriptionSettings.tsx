import { useEffect, useState } from 'react'
import { chat, type ChatProvider } from './chat-api'
import { useCliInstall } from './CliInstall'
import { useEditor } from './editor'
import { modelName } from './ModelPicker'
import { chatProviderIcon, subscriptionNames, type SubscriptionId } from './providers'
import { profileProvider } from './SubscriptionAgent'
import { describe } from './store'

export function SubscriptionSettings({ provider }: { provider: SubscriptionId }) {
  const { workspace } = useEditor()
  const [host, setHost] = useState<ChatProvider>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision((n) => n + 1)
  const install = useCliInstall(refresh)
  const name = subscriptionNames[provider]
  const claude = provider === 'claude'
  useEffect(() => {
    let active = true
    setHost(undefined)
    setError('')
    chat(workspace.id, { operation: 'providers' })
      .then(({ providers }) => {
        const row = providers?.find((p) => p.id === provider)
        if (!active) return
        if (row) setHost(row)
        else setError(name + ' is not enabled on this host.')
      })
      .catch((e) => {
        if (active) setError(describe(e))
      })
    return () => {
      active = false
    }
  }, [workspace.id, provider, revision])

  return (
    <div className="setup-body agent-connection-settings">
      <h1 tabIndex={-1}>
        <img alt="" width="32" height="32" src={chatProviderIcon(provider)} />
        {name}
      </h1>
      <p>
        Use your {claude ? 'Claude' : 'ChatGPT'} subscription in Chat and on the canvas. Factory uses the
        CLI signed in on this machine. If the subscription is unavailable, the run stops without switching
        to an API key.
      </p>
      <section className="t3-connection" aria-label={name + ' connection'}>
        <div className="t3-heading">
          <h2>{host?.accountLabel || 'Host account'}</h2>
          <span data-ready={!!host?.available}>
            {host?.available ? 'Signed in' : host || error ? 'Needs setup' : 'Checking…'}
          </span>
        </div>
        {host && <small>{host.detail}</small>}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {host?.available && !!host.models.length && (
          <details className="t3-env">
            <summary>Available models ({host.models.length})</summary>
            {host.models.map((model) => (
              <p key={model}>{modelName(host, model)}</p>
            ))}
          </details>
        )}
        {!!host?.profiles?.length && (
          <details className="t3-env">
            <summary>Agent profiles ({host.profiles.length})</summary>
            {host.profiles.map((profile) => {
              const account = profileProvider(host, profile)
              return (
                <p key={profile}>
                  <strong>{profile}</strong> ·{' '}
                  {account?.available
                    ? account.models.map((id) => modelName(account, id)).join(', ')
                    : account?.detail || 'Unavailable'}
                </p>
              )
            })}
          </details>
        )}
        <div className="setup-actions">
          {host && install(host)}
          <button className="secondary" disabled={!host && !error} onClick={refresh}>
            Refresh
          </button>
        </div>
      </section>
      <details open={!!error || (!!host && !host.available)}>
        <summary>Sign in on this machine</summary>
        <p>
          In a terminal on the Factory host, run <code>{claude ? 'claude auth login' : 'codex login'}</code>
          . Sign in with {claude ? 'your Claude account' : 'ChatGPT'}, then refresh here.
        </p>
        {claude && (
          <p>
            On a private host, start Factory with <code>FACTORY_CLAUDE=1</code> to enable Claude Code.
          </p>
        )}
        <small>
          Changing the CLI account affects other workspaces using this host login. Each canvas agent
          requires separate authorization.
        </small>
      </details>
      <p>
        In {workspace.name}, choose {name} in an agent’s settings. Set a working folder to use project
        tools, or connect a reviewed channel for text-only work. Save and authorize the agent before running
        it.
      </p>
    </div>
  )
}
