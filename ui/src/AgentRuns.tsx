import { useState } from 'react'
import { CirclePlay } from 'lucide-react'
import type { Agent } from './api'
import { useEditor } from './editor'
import { Queue } from './Tasks'
import { EmptyState } from './Feedback'
import './agent-runs.css'

export function AgentRuns({ agent }: { agent: Agent }) {
  const { tasks, factory } = useEditor()
  const [limit, more] = useState(20)
  const runs = tasks.filter((t) => t.agent === agent.id && t.factory === factory.id)
  return (
    <section className="agent-runs" aria-label="Agent runs">
      {runs.length ? (
        <>
          <div className="row">
            <strong>{runs.length === 1 ? '1 run' : runs.length + ' runs'}</strong>
            <small>Recently updated</small>
          </div>
          <Queue tasks={runs.slice(0, limit)} runs />
          {runs.length > limit && (
            <button type="button" className="secondary" onClick={() => more(limit + 20)}>
              Show more
            </button>
          )}
        </>
      ) : (
        <EmptyState icon={<CirclePlay />}>
          <strong>No runs yet</strong>
          <p>
            {agent.enabled
              ? 'Start a task with Run once or send work to a board this agent watches.'
              : 'Enable this agent in Settings to start its first run.'}
          </p>
        </EmptyState>
      )}
    </section>
  )
}
