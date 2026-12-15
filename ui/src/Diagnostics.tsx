import { useEffect, useState } from 'react'
import { ArrowUpRight, CircleAlert, CircleCheck, RefreshCw, Stethoscope, TriangleAlert } from 'lucide-react'
import { request } from './api'
import { Inspector } from './controls'
import { useEditor } from './editor'
import { describe } from './store'

const groups = [
  ['error', 'Errors', CircleAlert],
  ['warning', 'Warnings', TriangleAlert],
  ['ok', 'Passed', CircleCheck],
] as const

type Check = { level: (typeof groups)[number][0]; code: string; target: string; message: string }
type Report = { workspace: string; checks: Check[] }

export function Diagnostics() {
  const { workspace, open, switchFactory } = useEditor()
  const [checks, setChecks] = useState<Check[]>()
  const [error, setError] = useState('')
  const [scan, setScan] = useState(0)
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
    <Inspector
      title="Check workspace"
      icon={<Stethoscope />}
      actions={
        <button
          className="secondary"
          disabled={pending}
          onClick={() => {
            setError('')
            setChecks(undefined)
            setScan((n) => n + 1)
          }}
        >
          <RefreshCw className={pending ? 'spin' : ''} /> Rescan
        </button>
      }
    >
      <section className="diagnostics">
        <h3>{workspace.name}</h3>
        <p role="status">
          {pending && 'Checking workspace…'}
          {checks &&
            (checks.length ? passed + ' of ' + checks.length + ' checks passed' : 'No checks available')}
        </p>
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
      </section>
      {groups.map(([level, title, Icon]) => {
        const items = checks?.filter((check) => check.level === level)
        if (!items?.length) return null
        return (
          <section className="diagnostics" aria-label={title} key={level}>
            <h3 className={level}>
              <Icon />
              {title} · {items.length}
            </h3>
            <ul>
              {items.map(({ code, target, message }, i) => (
                <li key={i}>
                  {links.has(target) ? (
                    <button onClick={links.get(target)}>
                      {target}
                      <ArrowUpRight />
                    </button>
                  ) : (
                    <span>{target}</span>
                  )}
                  <p>{message}</p>
                  <small>{code}</small>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </Inspector>
  )
}
