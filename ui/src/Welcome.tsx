import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, ChevronRight, LoaderCircle, Plus, RefreshCw } from 'lucide-react'
import { request } from './api'
import { BringWork } from './BringWork'
import { chat, type ChatProvider } from './chat-api'
import { useCliInstall } from './CliInstall'
import { useEditor } from './editor'
import { useReloadDraft } from './drafts'
import { uniqueId } from './graph'
import { chatProviderIcon, type SubscriptionId } from './providers'
import { describe } from './store'
import { withT3Targets } from './t3'
import { T3Settings } from './T3Settings'
import { WorkspaceLogo } from './WorkspaceLogo'
import './welcome.css'

type Step = 'welcome' | 'agents-setup' | 'bring-work'
type Go = (step: Step | 'chat', workspace?: string, draft?: string) => void

function ChooseWorkspace({ go }: { go: Go }) {
  const { workspace, snapshot, save, busy, notice } = useEditor()
  const [name, setName] = useState('')
  useReloadDraft(['welcome-workspace'], name, setName)
  const [adding, add] = useState(false)
  const creating = adding || !!name
  const id = uniqueId(name, snapshot.config.workspaces, 'workspace')
  async function create() {
    if (!name.trim() || busy) return
    const config = structuredClone(snapshot.config)
    config.workspaces.push({
      id,
      name: name.trim(),
      boards: [],
      factories: [{ id: 'main', name: 'Main', agents: [], layout: {} }],
    })
    if (await save(config, 'edit', snapshot.config)) go('agents-setup', id)
  }
  return (
    <>
      <h1>Choose your workspace</h1>
      <p>Keep your factories, channels and teammates together.</p>
      <div className="welcome-list">
        <button className="welcome-row" disabled={busy} onClick={() => go('agents-setup')}>
          <WorkspaceLogo workspace={workspace} />
          <span>
            <strong>Continue with {workspace.name}</strong>
            <small>Use the workspace already on this host</small>
          </span>
          <ChevronRight />
        </button>
        {!creating && (
          <button className="welcome-row" onClick={() => add(true)}>
            <Plus />
            <span>
              <strong>Create a workspace</strong>
              <small>Start with an empty canvas</small>
            </span>
            <ChevronRight />
          </button>
        )}
      </div>
      {creating && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <label>
            Workspace name
            <input
              autoFocus
              maxLength={96}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Marketing"
            />
          </label>
          {name.trim() && <small>Workspace ID · {id}</small>}
          {notice?.error && (
            <p role="alert" className="error">
              {notice.message}
            </p>
          )}
          <footer>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                add(false)
                setName('')
              }}
            >
              Cancel
            </button>
            <button className="primary" disabled={busy || !name.trim()}>
              Create and continue <ArrowRight />
            </button>
          </footer>
        </form>
      )}
    </>
  )
}

const clients = [
  ['codex', 'Codex'],
  ['claude', 'Claude Code'],
  ['t3-connect', 'T3 Code'],
] as const
function ConnectAgents({ go }: { go: Go }) {
  const { workspace } = useEditor()
  const [providers, setProviders] = useState<ChatProvider[]>()
  const [showT3, toggle] = useState(false)
  const [attempt, refresh] = useState(0)
  const [loading, load] = useState(false)
  const [error, fail] = useState('')
  const [waiting, wait] = useState<SubscriptionId>()
  const [loginError, setLoginError] = useState('')
  const check = () => refresh((n) => n + 1)
  const install = useCliInstall(check)
  useEffect(() => {
    let active = true
    load(true)
    void chat(workspace.id, { operation: 'providers' })
      .then((r) => withT3Targets(workspace.id, r.providers ?? []))
      .then((rows) => {
        if (!active) return
        fail('')
        setProviders(rows)
        if (rows.some((row) => row.id === 't3-connect' && row.available)) toggle(false)
        setLoginError('')
        wait((id) => (rows.some((row) => row.id === id && row.available) ? undefined : id))
      })
      .catch((e) => {
        if (active) fail(describe(e))
      })
      .finally(() => {
        if (active) load(false)
      })
    return () => {
      active = false
    }
  }, [workspace.id, attempt])
  useEffect(() => {
    if (!waiting) return
    const timeout = setTimeout(() => {
      wait(undefined)
      setLoginError('Still signed out. Finish signing in, then refresh.')
    }, 300000)
    return () => clearTimeout(timeout)
  }, [waiting])
  useEffect(() => {
    if (!waiting || loading) return
    const timer = setTimeout(check, 3500)
    return () => clearTimeout(timer)
  }, [waiting, loading, attempt])
  async function login(client: SubscriptionId) {
    wait(client)
    setLoginError('')
    try {
      await request({ action: 'login_cli', client })
    } catch (e) {
      wait(undefined)
      setLoginError(describe(e))
    }
  }
  const ready = providers?.some((row) => row.available && clients.some(([id]) => id === row.id))
  const otherProviders = providers?.filter((row) => row.available && !clients.some(([id]) => id === row.id))
  return (
    <>
      <h1>{ready ? 'You’re ready to build' : 'Connect your agents'}</h1>
      <p>One signed-in agent is enough to start building in {workspace.name}.</p>
      <div className="welcome-label">
        Agents
        <button className="icon" aria-label="Refresh agents" disabled={loading} onClick={check}>
          <RefreshCw className={loading ? 'spin' : ''} />
        </button>
      </div>
      <div className="welcome-list">
        {clients.map(([id, name]) => {
          const row = providers?.find((p) => p.id === id)
          let detail = row?.detail || 'Unavailable'
          if (!providers) detail = error ? 'Check connection' : 'Checking…'
          else if (row?.available) {
            const account = row.accountLabel || (id === 'codex' ? 'ChatGPT' : name)
            detail = account + ' · ' + row.models.length + (row.models.length === 1 ? ' model' : ' models')
          } else if (id === 't3-connect') detail = row?.detail || 'Connect a T3 server to this workspace'
          else if (waiting === id) detail = 'Finish signing in on this machine, then return here.'
          else if (row?.installCli) detail = 'Not installed on this machine'
          else if (row?.loginCli)
            detail = id === 'codex' ? 'Use your ChatGPT subscription' : 'Use your Claude subscription'
          return (
            <div className="welcome-row" key={id}>
              <img alt="" src={chatProviderIcon(id)} />
              <span>
                <strong>{name}</strong>
                <small>{detail}</small>
              </span>
              {row?.available ? (
                <strong className="welcome-ready">
                  <Check />
                  Ready
                </strong>
              ) : id === 't3-connect' ? (
                <button className="secondary" aria-expanded={showT3} onClick={() => toggle(!showT3)}>
                  {showT3 ? 'Hide' : 'Connect'}
                </button>
              ) : row?.installCli ? (
                install(row)
              ) : (
                row?.loginCli && (
                  <button className="secondary" disabled={!!waiting} onClick={() => void login(id)}>
                    {waiting === id ? <LoaderCircle className="spin" /> : null}Sign in to {name}
                  </button>
                )
              )}
            </div>
          )
        })}
      </div>
      {!!otherProviders?.length && (
        <small>Also available in Chat · {otherProviders.map((p) => p.name).join(', ')}</small>
      )}
      {showT3 && <T3Settings onConnected={check} />}
      {waiting && (
        <p role="status">
          Check the browser on the Factory host. If it didn’t open, run{' '}
          <code>{waiting === 'codex' ? 'codex login' : 'claude auth login --claudeai'}</code> there and
          refresh.
        </p>
      )}
      {(error || loginError) && (
        <p className="error" role="alert">
          {error || loginError}
        </p>
      )}
      <footer>
        <button onClick={() => go('welcome')}>
          <ArrowLeft />
          Workspace
        </button>
        <button className="primary" onClick={() => go('bring-work')}>
          {ready || otherProviders?.length || !providers ? 'Continue' : 'Continue without an agent'}
          <ArrowRight />
        </button>
      </footer>
    </>
  )
}

export function Welcome({ step, go }: { step: Step; go: Go }) {
  const { workspace, busy } = useEditor()
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    document.title = 'Getting started · Factory'
    body.current?.focus()
    body.current?.scrollTo(0, 0)
  }, [step])
  const index = ['welcome', 'agents-setup', 'bring-work'].indexOf(step)
  return (
    <div className="welcome" tabIndex={-1} ref={body}>
      <header>
        <img width="110" src="/assets/factory-dark.svg" alt="Factory" />
        <button disabled={busy} onClick={() => go('chat')}>
          Skip setup
        </button>
      </header>
      <section>
        <ol aria-label="Getting started">
          {['Workspace', 'Agents', 'Your work'].map((label, i) => (
            <li key={label} aria-current={index === i ? 'step' : undefined}>
              <span>{i < index ? <Check /> : i + 1}</span>
              {label}
            </li>
          ))}
        </ol>
        {step === 'welcome' ? (
          <ChooseWorkspace go={go} />
        ) : step === 'agents-setup' ? (
          <ConnectAgents go={go} />
        ) : (
          <>
            <h1>Bring in your work</h1>

            <BringWork onDraft={(text) => go('chat', workspace.id, text)} onSkip={() => go('chat')} />
            <button className="welcome-back" onClick={() => go('agents-setup')}>
              <ArrowLeft />
              Agents
            </button>
          </>
        )}
      </section>
    </div>
  )
}
