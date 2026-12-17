import type { ReactNode } from 'react'
import { ChevronRight, ClipboardCheck } from 'lucide-react'
import { displayStatus, type Task, type Workspace } from './api'
import { TaskStatus } from './TaskStatus'
import { taskTimestamp, taskTitle } from './task-presentation'

const rowClasses = {
  activity: 'activity-grid',
  queue: '',
  channel: '',
  linked: 'linked-task',
}

function Updated({ at }: { at: number }) {
  return <time dateTime={new Date(at * 1000).toISOString()}>{taskTimestamp(at)}</time>
}

export function TaskRow({
  task,
  workspace,
  view,
  onOpen,
  selected,
  details,
}: {
  task: Task
  workspace: Workspace
  view: keyof typeof rowClasses
  onOpen: () => void
  selected?: boolean
  details?: ReactNode
}) {
  const title = taskTitle(task)
  const status = <TaskStatus status={displayStatus(task, workspace)} />
  return (
    <button
      type="button"
      className={rowClasses[view] || undefined}
      aria-pressed={selected}
      onClick={onOpen}
    >
      {view === 'activity' ? (
        <>
          <span className="activity-title">{title}</span>
          {status}
          {details}
          <Updated at={task.updated} />
          <ChevronRight />
        </>
      ) : view === 'queue' ? (
        <>
          {status}
          <Updated at={task.updated} />
          <span className="task-title">{title}</span>
          {details}
        </>
      ) : view === 'linked' ? (
        <>
          <ClipboardCheck />
          <span className="linked-task-title">{title}</span>
          {status}
        </>
      ) : (
        <>
          {status}
          {title}
        </>
      )}
    </button>
  )
}
