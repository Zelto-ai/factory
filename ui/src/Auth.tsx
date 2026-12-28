import { Popover, usePopover } from './Popover'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { ArrowRight, KeyRound, LoaderCircle, LogOut, Camera, ShieldCheck, Trash2 } from 'lucide-react'
import './auth.css'
import { AccountSecurity } from './AccountSecurity'
import { request } from './api'
import {
  currentSupport,
  getPasskey,
  passkeySite,
  type PasskeyAssertion,
  type RequestOptions,
} from './passkeys'
import { Portrait } from './Portrait'
import { resizeSquare } from './WorkspaceLogo'

export interface User {
  id: string
  name: string
  email: string
  owner: boolean
  picture?: string
  roles: Record<string, string>
}
type Session = {
  initialized: boolean
  user: User | null
  local: boolean
  passkeys?: boolean
  passkeyOrigin?: string | null
}
type Command =
  | { action: 'logout' }
  | { action: 'passkey'; credential: PasskeyAssertion }
  | {
      action: 'setup' | 'accept' | 'login'
      name?: string
      email: string
      password: string
      token?: string
      code?: string
    }

class CodeRequired extends Error {}

const Auth = createContext<{
  user: User
  logout: () => void
  local: boolean
  savePicture: (picture: string) => Promise<void>
  openSecurity: () => void
} | null>(null)
export function useAuth() {
  const auth = useContext(Auth)
  if (!auth) throw Error('Missing Factory session')
  return auth
}

// Preview UI can narrow a signed-in operator's capabilities, never elevate them.
export function ReadOnlyPreview({ children }: { children: ReactNode }) {
  const auth = useAuth()
  return (
    <Auth.Provider value={{ ...auth, user: { ...auth.user, owner: false, roles: {} } }}>
      {children}
    </Auth.Provider>
  )
}

export function useViewer(workspaceId: string) {
  const { user } = useAuth()
  const role = user.roles[workspaceId]
  return !user.owner && role !== 'editor' && role !== 'admin'
}

async function sessionRequest<T = Session>(
  command?: Command | { action: 'passkey_options'; origin?: string },
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch('/api/v1/session', {
    method: command ? 'POST' : 'GET',
    headers: command ? { 'Content-Type': 'application/json' } : undefined,
    body: command ? JSON.stringify(command) : undefined,
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(15000),
  })
  const result = await response.json()
  if (result.code_required) throw new CodeRequired(result.error)
  if (!response.ok || result.error) throw Error(result.error || 'Unable to load your session.')
  return result
}

function readInvite() {
  return new URLSearchParams(location.hash.slice(1)).get('invite')
}
function clearHash() {
  history.replaceState(null, '', location.pathname + location.search)
}
function explain(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to reach Factory. Try again.'
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [invite, setInvite] = useState(readInvite)
  const [session, setSession] = useState<Session>()
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [existing, setExisting] = useState(false)
  const [codeRequired, setCodeRequired] = useState(false)
  const [security, setSecurity] = useState(false)

  useEffect(() => {
    function invited(event?: Event) {
      // A link from the CLI or from the same server on 127.0.0.1.
      if (location.hash === '#security') {
        event?.stopImmediatePropagation()
        clearHash()
        setSecurity(true)
        return
      }
      const token = readInvite()
      if (token === null) return
      // Remove the credential before the workspace router sees the URL.
      event?.stopImmediatePropagation()
      clearHash()
      setInvite(token)
      setExisting(false)
      setCodeRequired(false)
      setError('')
    }
    function unauthorized() {
      setSession((old) => ({ ...old, initialized: true, user: null, local: false }))
      setError('Your session expired. Sign in again.')
    }
    invited()
    window.addEventListener('hashchange', invited, true)
    window.addEventListener('factory:unauthorized', unauthorized)
    return () => {
      window.removeEventListener('hashchange', invited, true)
      window.removeEventListener('factory:unauthorized', unauthorized)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    sessionRequest(undefined, signal)
      .then((state) => {
        if (!controller.signal.aborted) setSession(state)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(explain(reason))
      })
    return () => controller.abort()
  }, [attempt])

  // Membership can change in a different browser. The server always decides
  // permissions; keep the visible controls in sync with its current grants.
  useEffect(() => {
    if (!session?.user || session.local || busy || invite !== null) return
    const controller = new AbortController()
    let checking = false
    async function refresh() {
      if (document.hidden || checking) return
      checking = true
      try {
        const next = await sessionRequest(
          undefined,
          AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        )
        if (!controller.signal.aborted) {
          setSession((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
        }
      } catch {
        // The workspace poll owns connection errors. Retry on the next tick.
      } finally {
        checking = false
      }
    }
    const interval = window.setInterval(refresh, 10000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', refresh)
      controller.abort()
    }
  }, [session?.user?.id, session?.user?.picture, session?.local, busy, invite])

  async function authenticate(start: Command | (() => Promise<Command>)) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const command = typeof start === 'function' ? await start() : start
      const state = await sessionRequest(command)
      if (command.action === 'logout') {
        clearHash()
        setSecurity(false)
      }
      setSession(state)
      setInvite(null)
      setExisting(false)
      setCodeRequired(false)
    } catch (reason) {
      // The first request only tells us that this account uses a code.
      if (reason instanceof CodeRequired && !codeRequired) setCodeRequired(true)
      else setError(explain(reason))
    } finally {
      setBusy(false)
    }
  }

  if (session?.user && invite === null) {
    const account = session.user.id
    return (
      <Auth.Provider
        key={account}
        value={{
          user: session.user,
          local: session.local,
          savePicture: async (picture) => {
            const result = await request<{ id: string; picture: string | null }>({
              action: 'profile',
              expected_account: account,
              picture,
            })
            setSession((old) =>
              old?.user?.id === result.id
                ? { ...old, user: { ...old.user, picture: result.picture ?? undefined } }
                : old,
            )
          },
          logout: () => void authenticate({ action: 'logout' }),
          openSecurity: () => setSecurity(true),
        }}
      >
        {children}
        {security && !session.local && (
          <AccountSecurity
            account={account}
            passkeyOrigin={session.passkeyOrigin}
            close={() => setSecurity(false)}
          />
        )}
        {error && (
          <div className="toast error" role="alert">
            {error}
            <button onClick={() => setError('')}>Dismiss</button>
          </div>
        )}
      </Auth.Provider>
    )
  }

  const action = invite !== null ? 'accept' : session?.initialized ? 'login' : 'setup'
  const creating = action === 'setup' || (action === 'accept' && !existing)
  const title = { setup: 'Set up Factory', login: 'Sign in', accept: 'Join a workspace' }[action]
  const submit = { setup: 'Create owner account', login: 'Sign in', accept: 'Accept invitation' }[action]
  const intro = {
    setup: 'Create the owner account to manage workspaces and invite your team.',
    login: 'Enter your account details to open your workspaces.',
    accept: existing
      ? 'Sign in with the email address on your invitation.'
      : 'Create an account using the email address on your invitation.',
  }[action]

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void authenticate({
      action,
      email: String(form.get('email')).trim(),
      password: String(form.get('password')),
      ...(action !== 'login' && { name: creating ? String(form.get('name')).trim() : '' }),
      ...(invite !== null && { token: invite }),
      ...(codeRequired && { code: String(form.get('code')) }),
    })
  }

  const support =
    action === 'login' && session?.passkeys && !codeRequired
      ? currentSupport(session.passkeyOrigin)
      : 'unavailable'
  function signInWithPasskey() {
    void authenticate(async () => ({
      action: 'passkey',
      credential: await getPasskey(
        await sessionRequest<RequestOptions>({ action: 'passkey_options', ...passkeySite() }),
      ),
    }))
  }

  return (
    <main className="auth-screen">
      <div className="auth-inner">
        <img className="auth-brand" src="/assets/factory-dark.svg" alt="Factory" />
        {!session ? (
          error ? (
            <div className="auth-retry">
              <p role="alert" className="error">
                {error}
              </p>
              <button
                className="secondary"
                onClick={() => {
                  setError('')
                  setAttempt(attempt + 1)
                }}
              >
                Try again
              </button>
            </div>
          ) : (
            <div className="row" role="status">
              <LoaderCircle className="spin" />
              Loading Factory
            </div>
          )
        ) : (
          <form key={action} onSubmit={send}>
            <h1>{title}</h1>
            <p>{intro}</p>
            {action === 'accept' && (
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => {
                  setExisting(!existing)
                  setCodeRequired(false)
                  setError('')
                }}
              >
                {existing ? 'Create a new account' : 'I already have an account'}
              </button>
            )}
            {creating && (
              <label>
                Name
                <input
                  name="name"
                  maxLength={100}
                  required
                  autoComplete="name"
                  pattern=".*\S.*"
                  autoFocus
                />
              </label>
            )}
            <label>
              Email
              <input
                name="email"
                type="email"
                required
                readOnly={codeRequired}
                autoComplete="username"
                autoFocus={!creating}
                autoCapitalize="none"
              />
            </label>
            <label>
              Password
              <input
                key={creating ? 'new' : 'current'}
                type="password"
                name="password"
                required
                readOnly={codeRequired}
                minLength={12}
                maxLength={128}
                autoComplete={creating ? 'new-password' : 'current-password'}
                aria-describedby={creating ? 'password-length' : undefined}
              />
            </label>
            {creating && <small id="password-length">Use 12 to 128 characters.</small>}
            {codeRequired && (
              <>
                <label>
                  Authentication code
                  <input
                    name="code"
                    required
                    autoFocus
                    autoCapitalize="none"
                    autoComplete="one-time-code"
                    maxLength={32}
                    aria-describedby="code-help"
                  />
                </label>
                <small id="code-help">Use the 6-digit code from your app, or a recovery code.</small>
              </>
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            <button className="primary" type="submit" disabled={busy}>
              {submit} {busy ? <LoaderCircle className="spin" /> : <ArrowRight />}
            </button>
            {support === 'ready' && (
              <button className="secondary" type="button" disabled={busy} onClick={signInWithPasskey}>
                <KeyRound /> Sign in with a passkey
              </button>
            )}
            {typeof support === 'object' && (
              <a className="button secondary" href={support.open + location.search + location.hash}>
                <KeyRound /> Use a passkey on localhost
              </a>
            )}
            {codeRequired && (
              <button
                className="auth-cancel"
                disabled={busy}
                type="button"
                onClick={() => {
                  setCodeRequired(false)
                  setError('')
                }}
              >
                Use another account
              </button>
            )}
            {action === 'accept' && (
              <button
                className="auth-cancel"
                disabled={busy}
                type="button"
                onClick={() => {
                  setInvite(null)
                  setCodeRequired(false)
                  setError('')
                }}
              >
                {session.user ? 'Back to Factory' : 'Back to sign in'}
              </button>
            )}
          </form>
        )}
      </div>
    </main>
  )
}

export function AccountMenu() {
  const { user, logout, local, savePicture, openSecurity } = useAuth()
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<string>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState('')
  const generation = useRef(0)
  const popover = usePopover<HTMLDivElement>()
  if (local) return null
  const initial = (user.name.trim() || user.email).match(/^./u)?.[0].toUpperCase()
  const avatar = (
    <Portrait id={user.id} picture={user.picture}>
      {initial}
    </Portrait>
  )
  function reset() {
    generation.current++
    setDraft(undefined)
    setError('')
    setSaved('')
  }
  async function upload(file: File) {
    const current = generation.current
    setBusy(true)
    setError('')
    setSaved('')
    try {
      if (file.size > 16 * 1024 * 1024) throw Error('Choose an image under 16 MiB.')
      const data = await resizeSquare(file, 'cover')
      if (generation.current === current) setDraft(data)
    } catch (e) {
      if (generation.current === current) setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  async function apply() {
    if (draft === undefined || busy) return
    const current = generation.current
    setBusy(true)
    setError('')
    try {
      await savePicture(draft)
      if (generation.current === current) {
        setSaved(draft ? 'Picture saved' : 'Picture removed')
        setDraft(undefined)
      }
    } catch (e) {
      if (generation.current === current) setError(explain(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        {...popover.triggerProps}
        className="account-toggle"
        aria-label="Account menu"
        title={user.name}
      >
        {avatar}
      </button>
      <Popover
        state={popover}
        className="panel account-menu"
        onToggle={(event) => {
          if (event.newState === 'closed') reset()
        }}
      >
        <div className="account-heading">
          <span className="account-preview" aria-hidden="true">
            {draft === undefined ? (
              avatar
            ) : draft ? (
              <img className="portrait" alt="" src={draft} />
            ) : (
              initial
            )}
          </span>
          <div>
            <strong>{user.name}</strong>
            <small>{user.email}</small>
          </div>
        </div>
        <input
          type="file"
          hidden
          ref={input}
          aria-label="Profile picture file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (file) void upload(file)
          }}
        />
        <button disabled={busy} onClick={() => input.current?.click()}>
          <Camera />
          {user.picture || draft ? 'Change picture' : 'Upload picture'}
        </button>
        {user.picture && draft === undefined && (
          <button
            disabled={busy}
            onClick={() => {
              reset()
              setDraft('')
            }}
          >
            <Trash2 />
            Remove picture
          </button>
        )}
        {error && (
          <small className="profile-error" role="alert">
            {error}
          </small>
        )}
        {saved && <small role="status">{saved}</small>}
        {draft !== undefined && (
          <>
            <small>
              {draft ? 'Visible in all your workspaces.' : 'Use initials in all your workspaces?'}
            </small>
            <div className="profile-save">
              <button className="secondary" disabled={busy} onClick={reset}>
                Cancel
              </button>
              <button className="primary" disabled={busy} onClick={() => void apply()}>
                {busy ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </>
        )}
        <hr />
        <button
          disabled={busy}
          popoverTarget={popover.id}
          popoverTargetAction="hide"
          onClick={openSecurity}
        >
          <ShieldCheck /> Sign-in and security
        </button>
        <button disabled={busy} popoverTarget={popover.id} popoverTargetAction="hide" onClick={logout}>
          <LogOut /> Log out
        </button>
      </Popover>
    </>
  )
}
