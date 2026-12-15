import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Inbox, ShieldCheck } from 'lucide-react'
import { request, type Board } from './api'
import { useAuth, useViewer } from './Auth'
import { Toggle } from './controls'
import { useEditor } from './editor'
import { describe } from './store'

type Roster = {
  members: { id: string; name: string; email: string; role: string }[]
  subscriptions: { board: string; user: string }[]
}
type InboxState = {
  members?: { id: string; name: string }[]
  subscriptions?: string[]
  error?: string
  refresh: () => void
}
export const InboxContext = createContext<InboxState>({ refresh: () => {} })

export function ReviewProvider({ children }: { children: ReactNode }) {
  const { workspace } = useEditor()
  const { local, user } = useAuth()
  const [data, setData] = useState<Pick<InboxState, 'subscriptions' | 'members'>>()
  const [error, setError] = useState<string>()
  const [revision, revise] = useState(0)
  useEffect(() => {
    if (local || !workspace.id) return
    let current = true,
      pending = false
    const controller = new AbortController()
    async function load() {
      if (pending || document.hidden) return
      pending = true
      try {
        const inbox = await request<InboxState>(
          { action: 'channels', workspace: workspace.id },
          AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        )
        if (current) {
          setData({ subscriptions: inbox.subscriptions, members: inbox.members })
          setError(undefined)
        }
      } catch (e) {
        if (current) setError(describe(e))
      } finally {
        pending = false
      }
    }
    void load()
    const timer = setInterval(load, 5000)
    document.addEventListener('visibilitychange', load)
    return () => {
      current = false
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [local, user.id, workspace.id, revision])
  return (
    <InboxContext.Provider value={{ ...data, error, refresh: () => revise((n) => n + 1) }}>
      {children}
    </InboxContext.Provider>
  )
}

export function ChannelReviews({ board }: { board: Board }) {
  const { workspace, change, busy, notify } = useEditor()
  const { user, local } = useAuth()
  const viewer = useViewer(workspace.id)
  const admin = user.owner || user.roles[workspace.id] === 'admin'
  const { subscriptions, refresh, error } = useContext(InboxContext)
  const [roster, setRoster] = useState<Roster>()
  const [problem, setProblem] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [version, update] = useState(0)
  useEffect(() => {
    if (!admin || local) return
    let active = true
    request<Roster>({ action: 'members', workspace: workspace.id })
      .then((r) => {
        if (active) setRoster(r)
      })
      .catch((e) => {
        if (active) setProblem(describe(e))
      })
    return () => {
      active = false
    }
  }, [admin, local, workspace.id, version])
  async function follow(on: boolean, id?: string) {
    setSaving(true)
    setProblem(undefined)
    try {
      await request({
        action: on ? 'subscribe' : 'unsubscribe',
        workspace: workspace.id,
        board: board.id,
        user: id,
      })
      setRoster((r) =>
        r && id
          ? {
              ...r,
              subscriptions: on
                ? [...r.subscriptions, { board: board.id, user: id }]
                : r.subscriptions.filter((s) => s.user !== id || s.board !== board.id),
            }
          : r,
      )
      refresh()
      update((v) => v + 1)
      notify(on ? 'Subscribed to ' + board.name : 'Unsubscribed from ' + board.name)
    } catch (e) {
      setProblem(describe(e))
    } finally {
      setSaving(false)
    }
  }
  const subscribed = subscriptions?.includes(board.id)
  return (
    <>
      <section>
        <h3>
          <ShieldCheck /> Channel review
        </h3>
        {viewer ? (
          <p>
            {board.review
              ? 'New items need approval before processing.'
              : 'New items can be processed immediately.'}
          </p>
        ) : (
          <fieldset disabled={busy} className="review-controls">
            <Toggle
              label="Require approval"
              checked={!!board.review}
              onChange={(on) =>
                void change((_, ws) => {
                  const b = ws.boards.find((b) => b.id === board.id)!
                  if (on) b.review = true
                  else delete b.review
                })
              }
              hint="Hold new arrivals for review before any agent picks them up. Applies across factories. Existing items keep their current status."
            />
          </fieldset>
        )}
      </section>
      {!local && (
        <section>
          <h3>My subscription</h3>
          <p>Include this board in the Subscribed filter on Channels.</p>
          <button
            className={subscribed ? 'secondary' : 'primary'}
            disabled={saving || !subscriptions}
            onClick={() => follow(!subscribed)}
          >
            <Inbox />
            {subscribed ? 'Unsubscribe' : 'Subscribe'}
          </button>
          {(problem || error) && (
            <p role="alert" className="error">
              {problem || error}
            </p>
          )}
        </section>
      )}
      {!local && admin && (
        <section>
          <h3>Team subscriptions</h3>
          <p>
            Subscribe a member to this channel. Viewers can follow along. Editors and admins can review.
          </p>
          <fieldset disabled={saving} className="review-controls">
            {roster?.members
              .filter((m) => m.id !== user.id)
              .map((m) => (
                <Toggle
                  key={m.id}
                  label={m.name}
                  hint={m.email + ' · ' + m.role}
                  checked={roster.subscriptions.some((s) => s.board === board.id && s.user === m.id)}
                  onChange={(on) => void follow(on, m.id)}
                />
              ))}
          </fieldset>
          {roster && roster.members.length <= 1 && <small>Invite teammates in Workspace settings.</small>}
        </section>
      )}
    </>
  )
}
