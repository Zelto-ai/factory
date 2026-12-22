import { useCliInstall } from './CliInstall'
import { Select } from './Select'
import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw, X } from 'lucide-react'
import { request } from './api'
import { chat, type ChatProvider } from './chat-api'
import { useEditor } from './editor'
import { agentProviderIcon, isConnection, isLocal, localProviders } from './providers'
import type { T3Status } from './t3'

const setup: Record<string, string> = {
  'factory-ollama': 'Start Ollama on the Factory host and install a local model.',
  'factory-antigravity': 'Sign in to agy on the host and start Factory with FACTORY_ANTIGRAVITY=1.',
  'factory-grok': 'Sign in to the Grok CLI and start Factory with FACTORY_GROK=1.',
  'factory-openrouter': 'Configure OpenRouter on the Factory host with an API key and allowed models.',
}
const label = (id: string) =>
  id === 't3-connect'
    ? 'T3 Code'
    : id === 'mock'
      ? 'Local template'
      : id === 'unconfigured'
        ? 'Choose provider'
        : id === 't3'
          ? 'Legacy local session'
          : isLocal(id)
            ? localProviders[id]
            : id
// The empty string is reserved for the setup action, never a session alias.
const add = ''
export function AgentProvider({
  value,
  owner,
  choose,
}: {
  value: string
  owner: boolean
  choose: (provider: string) => void
}) {
  const { workspace, snapshot, openSettings } = useEditor()
  const [adding, setAdding] = useState(false)
  const [revision, refresh] = useState(0)
  const installCli = useCliInstall(() => refresh((n) => n + 1))
  const [host, setHost] = useState<ChatProvider[]>()
  const [connected, setConnected] = useState<boolean>()
  const [failed, fail] = useState(false)
  const [guide, show] = useState('')
  useEffect(() => {
    if (!owner) return
    let active = true
    setHost(undefined)
    fail(false)
    chat(workspace.id, { operation: 'providers' })
      .then(({ providers }) => {
        if (active) setHost(providers ?? [])
      })
      .catch(() => {
        if (active) {
          fail(true)
          setHost([])
        }
      })
    request<T3Status>({ action: 't3', operation: 'status', workspace: workspace.id })
      .then((s) => {
        if (active) setConnected(s.connected)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [workspace.id, owner, revision])
  const configured = new Set(
    snapshot.providers.filter(
      (id) => !['manual', 'mock', 'unconfigured', 't3', 't3-connect'].includes(id) && !isLocal(id),
    ),
  )
  if (owner) {
    for (const item of snapshot.workspaceProviders ?? [])
      if (item.workspace === workspace.id && item.connected && item.provider !== 't3-connect')
        configured.add(item.provider)
    if (
      connected ??
      snapshot.workspaceProviders?.some(
        (p) => p.workspace === workspace.id && p.provider === 't3-connect' && p.connected,
      )
    )
      configured.add('t3-connect')
    for (const p of host ?? [])
      if (isLocal('factory-' + p.id) && (p.connected || (p.available && p.models.length)))
        configured.add('factory-' + p.id)
  }
  const options = [...new Set([value, ...configured])]
  const additional = ['t3-connect', ...Object.keys(localProviders), 'mock'].filter(
    (id) => !configured.has(id) && !(id === 'mock' && value === id),
  )
  function select(id: string) {
    show('')
    setAdding(id === add)
    if (id !== add) choose(id)
  }
  return (
    <div className="agent-provider-select">
      <label>
        Provider
        <span className="provider-field">
          <Select
            label="Provider"
            value={value}
            onChange={select}
            options={[
              ...options.map((id) => {
                const image = agentProviderIcon(id)
                return {
                  value: id,
                  label: label(id),
                  disabled: !configured.has(id),
                  icon: image ? <img src={image} alt="" width={18} height={18} /> : undefined,
                }
              }),
              ...(owner ? [{ value: add, label: '＋ Add provider' }] : []),
            ]}
          />
        </span>
      </label>
      {adding && (
        <div className="local-model provider-setup" role="region" aria-label="Add provider">
          <div className="row">
            <strong>Add provider</strong>
            <button type="button" aria-label="Refresh providers" onClick={() => refresh((n) => n + 1)}>
              <RefreshCw />
            </button>
            <button type="button" aria-label="Close provider setup" onClick={() => setAdding(false)}>
              <X />
            </button>
          </div>
          {failed && <small>Some providers could not be checked. Refresh to try again.</small>}
          {!host && <small>Checking this host…</small>}
          {additional.map((id) => {
            const name = id.replace(/^factory-/, '')
            const image = agentProviderIcon(id)
            const provider = host?.find((p) => p.id === name)
            return (
              <div key={id}>
                <button
                  type="button"
                  className="provider-choice"
                  onClick={() => {
                    if (id === 't3-connect') openSettings('t3')
                    else if (isConnection(name)) openSettings(name)
                    else if (id === 'mock') select(id)
                    else show(guide === id ? '' : id)
                  }}
                >
                  {image && <img src={image} width="18" height="18" alt="" />}
                  {label(id)}
                  <ChevronRight />
                </button>
                {guide === id && (
                  <>
                    <small>
                      {setup[id]} {provider?.detail} Refresh providers when ready.
                    </small>
                    {provider?.installCli && installCli(provider)}
                  </>
                )}
              </div>
            )
          })}
          {guide && configured.has(guide) && (
            <button type="button" className="primary" onClick={() => select(guide)}>
              Use {label(guide)}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
