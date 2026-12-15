import { useReloadDraft } from './drafts'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Triangle } from 'lucide-react'
import { request } from './api'
import { describe } from './store'
type Report = {
  running?: boolean
  local?: boolean
  scope?: string
  remote?: string
  url?: string
  installed?: boolean
}
const invoke = (data: Record<string, unknown>) =>
  request<Report>({ action: 'board_sync', request: data }, AbortSignal.timeout(150000))
export function BoardInspector() {
  const [installed, install] = useState<boolean>()
  const [report, set] = useState<Report>()
  const [local, mode] = useState(true)
  const [team, scope] = useState('')
  const [name, remote] = useState('General')
  useReloadDraft(['inspector-team'], team, (value) => {
    mode(false)
    scope(value)
  })
  useReloadDraft(
    ['inspector-board'],
    name,
    (value) => {
      mode(false)
      remote(value)
    },
    'General',
  )
  const [busy, start] = useState(false)
  const [error, fail] = useState('')
  async function run(operation: string) {
    start(true)
    fail('')
    try {
      if (operation === 'setup' || operation === 'status') install((await invoke({ operation })).installed)
      set(
        await invoke(
          operation === 'inspector'
            ? local
              ? { operation, local: true }
              : { operation, scope: team.trim(), remote: name.trim() }
            : { operation: operation === 'inspector_stop' ? operation : 'inspector_status' },
        ),
      )
    } catch (e) {
      fail(describe(e))
    } finally {
      start(false)
    }
  }
  useEffect(() => {
    void run('status')
  }, [])
  return (
    <div className="board-inspect">
      <div className="row">
        <Triangle fill="currentColor" />
        <h2>Vercel Board</h2>
      </div>
      <p>
        Open the native inspector to manage your Board inbox, channels, files, tasks, schedules and syncs.
        Factory conversations and assignments stay in this workspace.
      </p>
      {report?.running ? (
        <>
          <h3>{report.local ? 'Local Board' : report.scope + ' / ' + report.remote}</h3>
          {report.url && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(report.url) && (
            <a href={report.url} target="_blank" rel="noreferrer noopener">
              Open inspector <ArrowUpRight />
            </a>
          )}
          <button className="secondary" disabled={busy} onClick={() => run('inspector_stop')}>
            Stop inspector
          </button>
        </>
      ) : installed === false ? (
        <>
          <p>Setup installs the pinned Board SDK on this machine using Node and npm.</p>
          <button className="primary" disabled={busy} onClick={() => run('setup')}>
            Set up Vercel Board
          </button>
        </>
      ) : (
        installed && (
          <>
            <div className="row">
              <button className={local ? 'primary' : 'secondary'} onClick={() => mode(true)}>
                Local Board
              </button>
              <button className={!local ? 'primary' : 'secondary'} onClick={() => mode(false)}>
                Team Board
              </button>
            </div>
            {local ? (
              <p>Your private, offline Board uses separate storage on this machine.</p>
            ) : (
              <>
                <label>
                  Vercel team
                  <input value={team} onChange={(e) => scope(e.target.value)} />
                </label>
                <label>
                  Board name
                  <input value={name} onChange={(e) => remote(e.target.value)} />
                </label>
                <p>
                  Uses your Vercel CLI login. Posts and changes can reach your team and synced services.
                </p>
              </>
            )}
            <button
              className="primary"
              disabled={busy || (!local && (!team.trim() || !name.trim()))}
              onClick={() => run('inspector')}
            >
              Start inspector
            </button>
          </>
        )
      )}
      {busy && <p role="status">Checking Vercel Board…</p>}
      {error && (
        <p role="alert" className="error">
          {error} <button onClick={() => run('status')}>Try again</button>
        </p>
      )}
    </div>
  )
}
