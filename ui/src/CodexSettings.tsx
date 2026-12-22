import { useEffect, useState } from 'react'
import { chat, type ChatProvider } from './chat-api'
import { useCliInstall } from './CliInstall'
import { quote } from './ConnectAgent'
import { Snippet } from './Snippet'
import { useEditor } from './editor'
import { chatProviderIcon } from './providers'
import { describe } from './store'

export function CodexSettings() {
  const { workspace, openChat } = useEditor()
  const [provider, setProvider] = useState<ChatProvider>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision((n) => n + 1)
  const install = useCliInstall(refresh)

  useEffect(() => {
    let current = true
    setProvider(undefined)
    setError('')
    chat(workspace.id, { operation: 'providers' })
      .then(({ providers }) => {
        const codex = providers?.find((p) => p.id === 'codex')
        if (!codex) throw Error('The server did not report a Codex status.')
        if (current) setProvider(codex)
      })
      .catch((e) => {
        if (current) setError(describe(e))
      })
    return () => {
      current = false
    }
  }, [workspace.id, revision])

  const login = provider?.cliPath && quote(provider.cliPath) + ' login'
  const state = error
    ? 'Unavailable'
    : !provider
      ? 'Checking…'
      : provider.available
        ? 'Ready'
        : provider.installCli
          ? 'Not installed'
          : 'Sign-in required'
  return (
    <div className="setup-body agent-connection-settings codex-settings">
      <h1 tabIndex={-1}>
        <img alt="" width="32" height="32" src={chatProviderIcon('codex')} />
        Codex
      </h1>
      <p>
        Codex runs on the machine hosting Factory. All workspaces on this server share the same ChatGPT
        sign-in. Canvas agents still need individual authorization.
      </p>
      <section
        className="t3-connection"
        aria-label="Codex setup"
        data-state={provider?.available ? 'connected' : undefined}
      >
        <div className="t3-heading">
          <h2>Codex CLI</h2>
          <span role="status">{state}</span>
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {provider?.installCli ? (
          <>
            <small>
              Factory downloads and verifies Codex, then installs it in <code>~/.local/bin</code> for the
              user running the server. You’ll sign in separately.
            </small>
            {install(provider)}
          </>
        ) : provider && !provider.available && login ? (
          <>
            <small>
              Run this command in a terminal on the Factory host as the user running Factory. Choose Sign in
              with ChatGPT, then check the connection here.
            </small>
            <Snippet value={login} label="Copy sign-in command" />
            <details>
              <summary>Server without a browser?</summary>
              <p>
                Enable device code login in ChatGPT security settings or ask your workspace admin. Run this
                on the server, then open the link on your device and enter the code there.
              </p>
              <Snippet value={login + ' --device-auth'} label="Copy device sign-in command" />
            </details>
          </>
        ) : (
          provider && (
            <>
              <small>{provider.detail}</small>
              {provider.cliPath && (
                <small>
                  <code>{provider.cliPath}</code>
                </small>
              )}
            </>
          )
        )}
        {(provider || error) && (
          <div className="setup-actions">
            <button className="secondary" type="button" onClick={refresh}>
              Check again
            </button>
            {provider?.available && (
              <button className="primary" type="button" onClick={() => openChat()}>
                Open Chat
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
