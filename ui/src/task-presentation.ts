import { displayStatus, type Task, type Workspace } from './api'
import { reportTitle, taskArtifacts } from './Artifacts'

export function taskTitle(task: Task) {
  const title = reportTitle(
    task.input.trim() || task.output.trim() || task.id,
    taskArtifacts(task),
  ).replace(/\s+/g, ' ')
  const prefix = title.match(/^.{120}(?=.)/u)?.[0]
  return prefix ? prefix.trimEnd() + '…' : title
}

export function needsAttention(task: Task) {
  return (
    task.status === 'review' || task.status === 'answer' || (task.status === 'failed' && !task.acknowledged)
  )
}

export function isActiveTask(task: Task, workspace: Workspace) {
  return needsAttention(task) || task.status === 'running' || displayStatus(task, workspace) === 'queued'
}

export function taskTimestamp(unix: number) {
  return new Date(unix * 1000).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
