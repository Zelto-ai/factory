import { useReloadDraft } from './drafts'
import { useEffect, useState } from 'react'
import { Check, Copy, MailPlus, X } from 'lucide-react'
import { request } from './api'
import { describe } from './store'
import { useAuth } from './Auth'
import { Portrait } from './Portrait'

type Role = 'admin' | 'editor' | 'viewer'
interface Member {
  id: string
  email: string
  name: string
  picture?: string | null
  role: Role | 'owner'
}
interface Roster {
  members: Member[]
  invites: { id: string; email: string; role: Role; expires: number }[]
}
const roles = [
  ['viewer', 'Viewer'],
  ['editor', 'Editor'],
  ['admin', 'Admin'],
] as const
function RoleSelect({
  label,
  role,
  change,
  disabled,
}: {
  label: string
  role: Role
  change: (value: Role) => void
  disabled: boolean
}) {
  return (
    <select
      aria-label={label}
      disabled={disabled}
      value={role}
      onChange={(e) => change(e.target.value as Role)}
    >
      {roles.map(([key, name]) => (
        <option key={key} value={key}>
          {name}
        </option>
      ))}
    </select>
  )
}

export function WorkspaceTeam({ workspace }: { workspace: string }) {
  const { user, local } = useAuth()
  const [roster, setRoster] = useState<Roster>()
  const [email, setEmail] = useState('')
  useReloadDraft(['invite', workspace], email, setEmail)
  const [role, setRole] = useState<Role>('viewer')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [link, setLink] = useState<{ id: string; url: string }>()
  const [copied, setCopied] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (local) return
    const controller = new AbortController()
    request<Roster>(
      { action: 'members', workspace },
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then((data) => {
        if (!controller.signal.aborted) setRoster(data)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(describe(e))
      })
    return () => controller.abort()
  }, [workspace, refresh, local])
  async function perform(run: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await run()
      setRefresh((n) => n + 1)
    } catch (e) {
      setError(describe(e))
    } finally {
      setBusy(false)
    }
  }
  async function invite() {
    const target = email.trim()
    const { token } = await request<{ token: string }>({ action: 'invite', workspace, email: target, role })
    setLink({
      id: target,
      url: location.origin + location.pathname + '#invite=' + encodeURIComponent(token),
    })
    setCopied(false)
    setEmail('')
  }
  if (local)
    return <p>Sign-in is off for this local test. Start Factory with authentication to manage users.</p>
  return (
    <div className="team-editor">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void perform(invite)
        }}
      >
        <label htmlFor="invite-email">Email address</label>
        <div className="invite-line">
          <input
            id="invite-email"
            type="email"
            placeholder="teammate@example.com"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <RoleSelect label="Invitation role" role={role} change={setRole} disabled={busy} />
          <button className="secondary" disabled={busy || !email.trim()}>
            <MailPlus />
            Create link
          </button>
        </div>
        <small>
          {role === 'admin'
            ? 'Admins manage members, settings and workflows.'
            : role === 'editor'
              ? 'Editors can change workflows, run tasks and review work.'
              : 'Viewers can inspect workflows and task history.'}
        </small>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {link && (
        <div className="invite-result">
          <b>Share privately with {link.id}</b>
          <p>This link works once and expires in 48 hours. No email was sent.</p>
          <div className="invite-line">
            <input
              aria-label="Invitation link"
              readOnly
              value={link.url}
              onFocus={(e) => e.target.select()}
            />
            <button
              className="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link.url)
                  setCopied(true)
                } catch {
                  setError('Select the invitation link and copy it manually.')
                }
              }}
            >
              {copied ? <Check /> : <Copy />}
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </div>
      )}
      <div className="team-heading">
        <h3>Members {roster && '· ' + roster.members.length}</h3>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError('')
            setRefresh((n) => n + 1)
          }}
        >
          Refresh
        </button>
      </div>
      {roster?.members.map((m) => (
        <div className="team-row" key={m.id}>
          <span className="member-picture" aria-hidden="true">
            <Portrait id={m.id} workspace={workspace} picture={m.id === user.id ? user.picture : m.picture}>
              {m.name.match(/^./u)?.[0]?.toUpperCase()}
            </Portrait>
          </span>
          <div>
            <b>
              {m.name}
              {m.id === user.id ? ' (you)' : ''}
            </b>
            <small>{m.email}</small>
          </div>
          {m.role === 'owner' || m.id === user.id ? (
            <span className="team-role">{m.role}</span>
          ) : (
            <>
              <RoleSelect
                label={'Role for ' + m.email}
                role={m.role}
                disabled={busy}
                change={(next) =>
                  void perform(() => request({ action: 'set_role', workspace, id: m.id, role: next }))
                }
              />
              <button
                aria-label={'Remove ' + m.email}
                disabled={busy}
                onClick={() => {
                  if (confirm('Remove ' + m.email + ' from this workspace?'))
                    void perform(() => request({ action: 'remove_member', workspace, id: m.id }))
                }}
              >
                <X />
              </button>
            </>
          )}
        </div>
      ))}
      {roster?.invites.map((i) => (
        <div key={i.id} className="team-row">
          <div>
            <b>{i.email}</b>
            <small>
              Pending · {i.role} · expires {new Date(i.expires * 1000).toLocaleDateString()}
            </small>
          </div>
          <button
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await request({ action: 'revoke', workspace, id: i.id })
                setLink(undefined)
              })
            }
          >
            Revoke
          </button>
        </div>
      ))}
    </div>
  )
}
