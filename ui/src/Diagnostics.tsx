import { InlineNotice } from './Feedback'
import { useEffect, useState } from 'react'
import { ArrowUpRight, CircleAlert, CircleCheck, RefreshCw, Stethoscope, TriangleAlert } from 'lucide-react'
import { request } from './api'
import { useEditor } from './editor'
import { describe } from './store'

const groups = [
  ['error', 'Errors', CircleAlert],
  ['warning', 'Warnings', TriangleAlert],
  ['ok', 'Passed', CircleCheck],
] as const

const taskFilters = new Map<string, { status: 'review' | 'answer' | 'failed'; label: string }>([
  ['pending_review', { status: 'review', label: 'Review tasks' }],
  ['pending_answer', { status: 'answer', label: 'Unanswered tasks' }],
  ['failed_tasks', { status: 'failed', label: 'Failed tasks' }],
] as const)

type Check = { level: (typeof groups)[number][0]; code: string; target: string; message: string }
type Report = { workspace: string; checks: Check[] }

export function Diagnostics() {
  const { workspace, open, switchFactory, openReport } = useEditor()
  const [checks, setChecks] = useState<Check[]>()
  const [error, setError] = useState('')
  const [scan, setScan] = useState(0)
  const [levelFilter, filter] = useState<Check['level']>()
  const pending = !checks && !error

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    request<Report>({ action: 'doctor', workspace: workspace.id }, signal)
      .then((report) => {
        if (controller.signal.aborted) return
        if (report.workspace !== workspace.id) throw Error('The report belongs to a different workspace.')
        setChecks(report.checks)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(describe(reason))
      })
    return () => controller.abort()
  }, [workspace.id, scan])

  const links = new Map<string, () => void>()
  for (const board of workspace.boards) {
    links.set('board/' + board.id, () => open({ kind: 'board', id: board.id }))
    for (const trigger of board.triggers ?? [])
      links.set('trigger/' + trigger.id, () => open({ kind: 'board', id: board.id, trigger: trigger.id }))
  }
  for (const factory of workspace.factories) {
    for (const agent of factory.agents) {
      const edit = (trigger?: string) => switchFactory(factory.id, { kind: 'agent', id: agent.id, trigger })
      links.set('agent/' + agent.id, () => edit())
      for (const trigger of agent.triggers) links.set('trigger/' + trigger.id, () => edit(trigger.id))
    }
  }
  const passed = checks?.filter((check) => check.level === 'ok').length
  return (
    <section className="workspace-report" aria-label="Doctor">
      <div className="report-heading">
        <div>
          <h2>
            <Stethoscope /> Doctor
          </h2>
          <InlineNotice tone="info" announce="status">
            {pending && 'Checking workspace…'}
            {checks &&
              (checks.length ? passed + ' of ' + checks.length + ' checks passed' : 'No checks available')}
            {error && 'Check failed'}
          </InlineNotice>
        </div>
        <button
          className="secondary"
          disabled={pending}
          onClick={() => {
            setError('')
            setChecks(undefined)
            filter(undefined)
            setScan((n) => n + 1)
          }}
        >
          <RefreshCw className={pending ? 'spin' : ''} /> Rescan
        </button>
      </div>
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
      {!!checks?.length && (
        <div className="doctor-filter" role="group" aria-label="Filter checks">
          <button aria-pressed={!levelFilter} onClick={() => filter(undefined)}>
            All <span>{checks.length}</span>
          </button>
          {groups.map(([level, title, Icon]) => {
            const count = checks.filter((c) => c.level === level).length
            return (
              <button
                key={level}
                aria-pressed={levelFilter === level}
                disabled={!count}
                onClick={() => filter(level)}
              >
                <Icon className={'check-' + level} />
                {title} <span>{count}</span>
              </button>
            )
          })}
        </div>
      )}
      {groups.map(([level, title, Icon]) => {
        const items = checks?.filter((check) => check.level === level)
        if (!items?.length || (levelFilter && level !== levelFilter)) return null
        return (
          <section className="diagnostics" aria-label={title} key={level}>
            <h3 className={'check-' + level}>
              <Icon />
              {title} · {items.length}
            </h3>
            <ul>
              {items.map(({ code, target, message }, i) => {
                const tasks = taskFilters.get(code)
                return (
                  <li key={i}>
                    {links.has(target) ? (
                      <button onClick={links.get(target)}>
                        {target}
                        <ArrowUpRight />
                      </button>
                    ) : tasks ? (
                      <button onClick={() => openReport('activity', workspace.id, tasks.status)}>
                        {tasks.label} <ArrowUpRight />
                      </button>
                    ) : (
                      <span>{target}</span>
                    )}
                    <p>{message}</p>
                    <small>{code}</small>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </section>
  )
}
