import { FormField } from './FormField'
import { MetricInput } from './MetricInput'
import { useReloadDraft } from './drafts'
import { Artifacts, ReportText, taskArtifacts } from './Artifacts'
import { SendBack } from './SendBack'
import { RunningTask } from './RunningTask'
import { TaskAssignment } from './Channels'
import { useAuth, useViewer } from './Auth'
import { useEffect, useState, useMemo } from 'react'
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Check,
  Search,
  ClipboardList,
  FlaskConical,
  Hash,
  Inbox,
  ListFilter,
  Play,
  Plus,
  RotateCcw,
} from 'lucide-react'
import { displayStatus, statusText, type Decision, type Task } from './api'
import { CopyText, Inspector, Submit } from './controls'
import { SegmentedControl } from './SegmentedControl'
import { useEditor, type ActivityFilter, type Panel } from './editor'
import { TaskStatus } from './TaskStatus'
import { TaskRow } from './TaskRow'
import { EmptyState, InlineNotice } from './Feedback'
import { needsAttention, taskTitle, taskTimestamp as timestamp } from './task-presentation'

export function Queue({ tasks, runs = false }: { tasks: Task[]; runs?: boolean }) {
  const { open, workspace } = useEditor()
  return (
    <div className="queue-list">
      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          view="queue"
          task={task}
          workspace={workspace}
          onOpen={() => open({ kind: 'task', id: task.id })}
          details={
            runs && (
              <small>
                {task.board
                  ? '# ' + (workspace.boards.find((b) => b.id === task.board)?.name || task.board)
                  : 'Direct run'}
                {task.attempt > 0 ? ' · Attempt ' + task.attempt : ''}
              </small>
            )
          }
        />
      ))}
      {!tasks.length && <EmptyState icon={<Inbox />}>No tasks here yet</EmptyState>}
    </div>
  )
}

export function ActivityPage() {
  const { tasks, workspace, activityStatus, openReport, open, panel } = useEditor()
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const names = useMemo(
    () => ({
      boards: new Map(workspace.boards.map((b) => [b.id, b.name])),
      agents: new Map(workspace.factories.flatMap((f) => f.agents.map((a) => [a.id, a.name] as const))),
      factories: new Map(workspace.factories.map((f) => [f.id, f.name])),
    }),
    [workspace],
  )
  const attention = tasks.filter(needsAttention).length
  const filtered = tasks.filter(
    (t) =>
      (!activityStatus ||
        (activityStatus === 'attention'
          ? needsAttention(t)
          : displayStatus(t, workspace) === activityStatus)) &&
      (!term ||
        [
          t.id,
          t.board,
          t.agent,
          t.factory,
          t.input,
          t.output,
          t.error,
          names.boards.get(t.board),
          names.agents.get(t.agent),
          names.factories.get(t.factory),
        ].some((s) => s?.toLowerCase().includes(term))),
  )
  const [limit, setLimit] = useState(100)
  return (
    <section className="workspace-report" aria-label="Activity">
      <div className="report-heading">
        <div>
          <h2>
            <Activity />
            Activity
          </h2>
          <p role="status">
            {tasks.length === 1 ? '1 task' : tasks.length + ' tasks'} ·{' '}
            {attention === 1 ? '1 needs attention' : attention + ' need attention'}
          </p>
        </div>
      </div>
      <div className="activity-filters">
        <label>
          <Search />
          <input
            type="search"
            placeholder="Search task history…"
            aria-label="Find tasks"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setLimit(100)
            }}
          />
        </label>
        <label>
          <ListFilter />
          <select
            aria-label="Filter by status"
            value={activityStatus || ''}
            onChange={(e) => {
              openReport(
                'activity',
                workspace.id,
                (e.target.value || undefined) as ActivityFilter | undefined,
              )
              setLimit(100)
            }}
          >
            <option value="">All tasks</option>
            <option value="attention">Needs attention</option>
            {Object.entries(statusText).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="activity-results">
        <div className="activity-grid activity-labels" aria-hidden="true">
          <span>Task</span>
          <span>Status</span>
          <span>Destination</span>
          <span>Last updated</span>
        </div>
        {filtered.slice(0, limit).map((task) => {
          const agent = names.agents.get(task.agent) || task.agent
          const board = names.boards.get(task.board) || task.board
          const factory = names.factories.get(task.factory) || task.factory
          return (
            <TaskRow
              key={task.id}
              view="activity"
              task={task}
              workspace={workspace}
              selected={panel?.kind === 'task' && panel.id === task.id}
              onOpen={() => open({ kind: 'task', id: task.id })}
              details={
                <span className="activity-destination">
                  <span>{agent || (board && '#' + board) || 'Unassigned'}</span>
                  {agent && (board || factory) && <small>{board ? '#' + board : factory}</small>}
                </span>
              }
            />
          )
        })}
        {!filtered.length && (
          <EmptyState icon={<Inbox />}>
            {!tasks.length ? 'No tasks here yet' : 'No matching tasks'}
            {(term || activityStatus) && (
              <button
                className="link"
                onClick={() => {
                  setQuery('')
                  openReport('activity')
                }}
              >
                Clear filters
              </button>
            )}
          </EmptyState>
        )}
        {filtered.length > limit && (
          <button className="activity-more" onClick={() => setLimit((n) => n + 100)}>
            Show more · {filtered.length - limit} remaining
          </button>
        )}
      </div>
    </section>
  )
}

export function BoardTasks({ board }: { board: string }) {
  const { tasks, open, workspace } = useEditor()
  const viewer = useViewer(workspace.id)
  return (
    <section>
      {!viewer && (
        <button className="primary" onClick={() => open({ kind: 'run', board })}>
          <Plus />
          New task
        </button>
      )}
      <Queue tasks={tasks.filter((t) => t.board === board && !t.acknowledged)} />
    </section>
  )
}

// These workers cannot accept a retry because it keeps the original task's age.
function requiresFreshTask(task: Task) {
  return (
    task.status === 'failed' &&
    !task.acknowledged &&
    (task.error.startsWith('Only new tasks submitted after authorization can run.') ||
      task.error === 'Submit a new task after connecting T3.')
  )
}

export function RunPanel({ panel }: { panel: Extract<Panel, { kind: 'run' }> }) {
  const { workspace, graph, factory, command, busy, paused, open, dirty, tasks, notify } = useEditor()
  const source = panel.source
  const original = source && tasks.find((t) => t.id === source.id)
  const stale = source && (!original || original.version !== source.version || !requiresFreshTask(original))
  const agents = workspace.factories.flatMap((f) => f.agents)
  const suggested =
    factory.agents.flatMap((a) => a.watches)[0] ??
    workspace.boards.find((b) => graph.nodes.has('board:' + b.id))?.id
  const [agent, setAgent] = useState(panel.agent || factory.agents[0]?.id || agents[0]?.id)
  const [board, setBoard] = useState(panel.board || suggested || workspace.boards[0]?.id)
  const [direct, setDirect] = useState(!!panel.agent || !board)
  const [input, setInput] = useState(panel.input ?? '')
  const [preview, setPreview] = useState<string>()
  const worker = agents.find((a) => a.id === agent)
  const watchers = agents.filter((a) => a.watches.includes(board) && a.enabled)
  const target = direct ? worker : workspace.boards.find((b) => b.id === board)
  // A network retry of the same submission must not enqueue two tasks.
  const [recovered, recover] = useState<{ signature: string; key: string }>()
  const signature = JSON.stringify([input, agent, board, direct])
  const key = useMemo(
    () =>
      source
        ? 'fresh-' + source.id + '-' + source.version
        : recovered?.signature === signature
          ? recovered.key
          : crypto.randomUUID(),
    [signature, recovered, source],
  )
  const draftKey = ['task', factory.id, panel.agent, panel.board, source?.id, source?.version]
  useReloadDraft(
    draftKey,
    input === (panel.input ?? '') ? '' : JSON.stringify({ input, agent, board, direct, key }),
    (text) => {
      const saved = JSON.parse(text)
      if (typeof saved.input !== 'string') return
      recover({
        signature: JSON.stringify([saved.input, saved.agent, saved.board, saved.direct]),
        key: saved.key,
      })
      setInput(saved.input)
      setDirect(saved.direct)
      setAgent(saved.agent)
      setBoard(saved.board)
    },
  )

  const edited = input !== (panel.input ?? '')
  useEffect(() => {
    dirty(edited)
    return () => dirty(false)
  }, [dirty, edited])
  async function submit() {
    if (stale || busy || !target || !input.trim() || (direct && !worker?.enabled)) return
    const task = await command<Task>(
      workspace.id,
      direct
        ? { action: 'run', input, agent, key, source }
        : { action: 'enqueue', input, board, key, source },
    )
    if (task) {
      if (source && task.input !== input) {
        notify('A new task already exists for this request. Your edits have not been sent.', true)
        return
      }
      dirty(false)
      open({ kind: 'task', id: task.id })
    }
  }
  async function simulate() {
    const result = await command<{ output: string }>(workspace.id, { action: 'simulate', input, agent })
    if (result) setPreview(result.output)
  }
  return (
    <Inspector
      icon={<Play />}
      title={source ? 'Review new task' : direct ? 'Run agent' : 'New task'}
      onClose={() => open()}
      onBack={source ? () => open({ kind: 'task', id: source.id }) : undefined}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {!source && (
          <SegmentedControl
            className="tabs"
            label="Task destination type"
            selected={direct ? 'agent' : 'board'}
            segments={[
              {
                id: 'board',
                content: (
                  <>
                    <Hash /> Board task
                  </>
                ),
                disabled: !workspace.boards.length,
                select: () => {
                  setDirect(false)
                  setPreview(undefined)
                },
              },
              {
                id: 'agent',
                content: (
                  <>
                    <Play /> Direct run
                  </>
                ),
                disabled: !agents.length,
                select: () => setDirect(true),
              },
            ]}
          />
        )}
        <section>
          {source && (
            <small>
              We copied the original input. Check it before submitting a new task with the current settings.
              Submitting clears the original from Needs attention and keeps it in Activity.
            </small>
          )}
          {stale && (
            <InlineNotice tone="warning" announce="alert">
              The original task changed. Go back and check its status.
            </InlineNotice>
          )}
          {source && !target && <p className="warning">The original destination is no longer available.</p>}
          {direct ? (
            <label>
              Agent
              <select
                disabled={!!source}
                value={agent}
                onChange={(e) => {
                  setAgent(e.target.value)
                  setPreview(undefined)
                }}
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.provider}
                  </option>
                ))}
              </select>
              <small>
                {worker?.enabled ? 'Send the task directly to this agent.' : 'This agent is disabled.'}
              </small>
            </label>
          ) : (
            <label>
              Board
              <select disabled={!!source} value={board} onChange={(e) => setBoard(e.target.value)}>
                {workspace.boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <small>
                {workspace.boards.find((b) => b.id === board)?.review
                  ? 'This channel requires approval before pickup.'
                  : watchers.length === 1
                    ? watchers[0].name + ' will pick up this task.'
                    : watchers.length
                      ? 'One of ' + watchers.length + ' agents will pick up this task.'
                      : 'No enabled agent watches this board. The task will stay queued.'}
              </small>
            </label>
          )}
          <MetricInput
            label="Task"
            autoFocus
            rows={source ? 12 : 6}
            required
            placeholder="What needs to happen?"
            value={input}
            update={(text) => {
              setInput(text)
              setPreview(undefined)
            }}
          />
          {paused && <p className="warning">This workspace is paused. Resume to process tasks.</p>}
          <Submit
            busy={busy}
            disabled={!!stale || !target || !input.trim() || (direct && !worker?.enabled)}
          >
            {source ? 'Submit new task' : direct ? 'Run once' : 'Add task'}
            <ArrowRight />
          </Submit>
          {direct && !source && (
            <>
              <button
                type="button"
                className="secondary"
                disabled={busy || !input.trim() || !target}
                onClick={simulate}
              >
                <FlaskConical />
                Simulate
              </button>
              <small>Render the local template without running a provider or creating tasks.</small>
              {preview !== undefined && (
                <div>
                  <h3>Simulation</h3>
                  <pre>{preview}</pre>
                </div>
              )}
            </>
          )}
        </section>
      </form>
    </Inspector>
  )
}

// Keep editing the revision the reviewer saw. A poll can transition the live
// task through several states before another operator's changes are visible.
function Decision({ current }: { current: Task }) {
  const { user } = useAuth()
  const [editing, setEditing] = useState<Task>()
  const task = editing ?? current
  if (!needsAttention(task) || (!editing && task.assignee && task.assignee !== user.id)) return null
  if (requiresFreshTask(task)) return <FreshTask task={task} />
  return <DecisionForm key={task.version} task={task} current={current} pin={setEditing} />
}

function AcknowledgeFailure({ task }: { task: Task }) {
  const { workspace, command, busy, notify } = useEditor()
  const { user } = useAuth()
  if (task.status !== 'failed' || task.acknowledged || (task.assignee && task.assignee !== user.id))
    return null
  async function acknowledge() {
    const result = await command<Task>(workspace.id, {
      action: 'acknowledge',
      task: task.id,
      version: task.version,
      text: '',
    })
    if (result) notify('Failure acknowledged. You can find it in Activity.')
  }
  return (
    <button
      className="secondary"
      type="button"
      disabled={busy}
      onClick={acknowledge}
      title="Remove from Needs attention and keep in Activity"
    >
      <Check /> Acknowledge
    </button>
  )
}

function FreshTask({ task }: { task: Task }) {
  const { open, workspace, busy } = useEditor()
  const { user } = useAuth()
  if (!user.owner) return <small>Ask the installation owner to submit this input as a new task.</small>
  const name = task.board
    ? workspace.boards.find((b) => b.id === task.board)?.name
    : workspace.factories.flatMap((f) => f.agents).find((a) => a.id === task.agent)?.name
  if (!name)
    return (
      <small>The original destination is unavailable. Copy the input before creating another task.</small>
    )
  return (
    <button
      className="primary"
      disabled={busy}
      onClick={() =>
        open({
          kind: 'run',
          source: { id: task.id, version: task.version },
          input: task.input,
          ...(task.board ? { board: task.board } : { agent: task.agent }),
        })
      }
    >
      <Plus />
      Create new task
    </button>
  )
}

function DecisionForm({ task, current, pin }: { task: Task; current: Task; pin: (task?: Task) => void }) {
  const { workspace, command, busy, dirty, notify } = useEditor()
  const [mode, setMode] = useState<'approve' | 'changes' | 'reject'>('approve')
  const review = task.status === 'review'
  const [output, setOutput] = useState(review ? task.output : '')
  const [feedback, setFeedback] = useState('')
  useReloadDraft(['decision', task.id, task.version], output, setOutput, review ? task.output : '')
  useReloadDraft(
    ['feedback', task.id, task.version],
    feedback ? JSON.stringify({ mode, feedback }) : '',
    (text) => {
      const saved = JSON.parse(text)
      if (saved.mode === 'changes' || saved.mode === 'reject') setMode(saved.mode)
      setFeedback(saved.feedback)
    },
  )

  const edited = output !== (review ? task.output : '') || !!feedback
  useEffect(() => {
    pin(edited ? task : undefined)
    dirty(edited)
    return () => dirty(false)
  }, [dirty, edited, pin, task])
  const stale = current.version !== task.version
  const action: Decision = review ? mode : task.status === 'failed' ? 'retry' : 'answer'
  async function submit() {
    if (stale || busy) return
    const text = mode === 'approve' ? output : feedback
    const result = await command<Task>(workspace.id, { action, task: task.id, text, version: task.version })
    if (result) {
      pin(undefined)
      dirty(false)
      notify(
        {
          approve: 'Approved',
          changes: 'Changes requested',
          answer: 'Answer submitted',
          retry: 'Queued for retry',
          reject: 'Rejected',
        }[action],
      )
    }
  }
  if (stale) {
    const localDraft = review && output === task.output ? '' : output
    return (
      <div className="decision">
        <p role="alert" className="warning">
          This task changed while you were editing. Your edits have not been sent. Copy what you want to
          keep before continuing.
        </p>
        {current.status === 'review' && (
          <div>
            <h3>Latest draft</h3>
            <pre>{current.output}</pre>
          </div>
        )}
        {[
          [review ? 'Unsent draft' : 'Unsent answer', localDraft],
          ['Unsent feedback', feedback],
        ].map(([label, text]) =>
          text ? (
            <div key={label}>
              <div className="row apart">
                <h3>{label}</h3>
                <CopyText value={text} label={'Copy ' + label.toLowerCase()} notify={notify} />
              </div>
              <textarea readOnly aria-label={label} rows={4} value={text} />
            </div>
          ) : null,
        )}
        <button
          type="button"
          className="secondary"
          onClick={() => {
            if (window.confirm('Discard your unsent edits and show the latest task?')) pin(undefined)
          }}
        >
          Discard edits and view latest
        </button>
      </div>
    )
  }
  if (task.status === 'failed')
    return (
      <button className="secondary" disabled={busy} onClick={submit}>
        <RotateCcw /> Retry
      </button>
    )
  return (
    <form
      className="decision"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <FormField label={review ? 'Review draft' : 'Your answer'}>
        {(field) => (
          <textarea
            {...field}
            required={mode === 'approve'}
            rows={6}
            readOnly={mode !== 'approve'}
            value={output}
            onChange={(e) => setOutput(e.target.value)}
          />
        )}
      </FormField>
      {mode === 'approve' ? (
        <>
          <Submit busy={busy} disabled={!output.trim()}>
            <Check />
            {review ? (task.agent ? 'Approve' : 'Approve and release') : 'Submit answer'}
          </Submit>
          {review && (
            <div className="row">
              {task.agent && (
                <button type="button" className="secondary" onClick={() => setMode('changes')}>
                  Request changes
                </button>
              )}
              <button type="button" className="danger subtle" onClick={() => setMode('reject')}>
                Reject
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <FormField
            label={mode === 'changes' ? 'What should change?' : 'Reason for rejection (optional)'}
            help={mode === 'changes' && 'The agent receives your feedback on the original draft.'}
          >
            {(field) => (
              <textarea
                {...field}
                required={mode === 'changes'}
                value={feedback}
                autoFocus
                onChange={(e) => setFeedback(e.target.value)}
              />
            )}
          </FormField>
          <div className="row">
            <Submit busy={busy} disabled={mode === 'changes' && !feedback.trim()}>
              {mode === 'changes' ? 'Send feedback' : 'Confirm rejection'}
            </Submit>
            <button type="button" onClick={() => setMode('approve')}>
              Cancel
            </button>
          </div>
        </>
      )}
    </form>
  )
}

export function TaskPanel({ task }: { task: Task }) {
  const { user } = useAuth()
  const { workspace, tasks, open, switchFactory, paused, factory, channels, report, openReport, notify } =
    useEditor()
  const viewer = useViewer(workspace.id)
  const board = workspace.boards.find((b) => b.id === task.board)
  const sender = workspace.factories.find((f) => f.id === task.factory)
  const worker = sender?.agents.find((a) => a.id === task.agent)
  const source = tasks.find((t) => t.id === task.parent)
  const revisionSource = tasks.find((t) => t.id === task.revision_of)
  const replacement = task.acknowledged && tasks.find((t) => t.replaces === task.id)
  const replaced = task.replaces && tasks.find((t) => t.id === task.replaces)
  const blockedRevision =
    revisionSource &&
    !task.acknowledged &&
    task.status === 'failed' &&
    (requiresFreshTask(task) || task.error.startsWith('Agent permission is missing or stale.'))
  const status = displayStatus(task, workspace)
  const delivered = status === 'delivered'
  const producer = task.status === 'completed' ? task : delivered ? source : undefined
  const children = tasks.filter((t) => t.parent === task.id)
  const approval = task.history.find((e) => e.status === 'queued' && e.text === 'Board review approved')
  const origin = task.history[0]?.text
  const warning = paused
    ? 'Processing is paused.'
    : task.agent
      ? !worker?.enabled
        ? 'The assigned agent is disabled or missing. Restore it to resume this task.'
        : ''
      : !board
        ? 'The destination board is no longer configured.'
        : !workspace.factories.some((f) => f.agents.some((a) => a.enabled && a.watches.includes(board.id)))
          ? 'Saved to this board. The task stays queued until an agent watches it.'
          : ''
  return (
    <Inspector
      title="Task"
      icon={<ClipboardList />}
      onClose={() => open()}
      onBack={!channels && !report && board ? () => open({ kind: 'board', id: board.id }) : undefined}
      actions={<CopyText value={task.id} label="Copy task ID" notify={notify} />}
    >
      <section>
        <div className="row apart">
          <TaskStatus status={status} />
          <time>{timestamp(task.created)}</time>
        </div>
        <div className="task-links">
          {!board && !channels && !report && (
            <button onClick={() => openReport('activity')}>
              <Activity /> Activity
            </button>
          )}
          {board && (
            <button onClick={() => open({ kind: 'board', id: board.id })}>
              <Hash />
              {board.name}
            </button>
          )}
          {worker && sender && (
            <button onClick={() => switchFactory(sender.id, { kind: 'agent', id: worker.id })}>
              {worker.name}
              <ArrowUpRight />
            </button>
          )}
        </div>
        {approval && <small>Channel review approved · {timestamp(approval.at)}</small>}
        {task.status === 'running' && task.snapshot && (
          <RunningTask key={task.id} task={task} agent={task.snapshot} />
        )}
        {!!task.directActivity?.length && (
          <details open={task.status === 'running'}>
            <summary>Agent activity · {task.directActivity.length}</summary>
            {task.directActivity.map((event, i) => (
              <p key={i}>{event}</p>
            ))}
          </details>
        )}
        {origin && /^(Schedule|Webhook|Slack) · /.test(origin) && <small>{origin}</small>}
        {!delivered && task.status === 'queued' && warning && <p className="warning">{warning}</p>}
        {source && (
          <button
            className="link"
            onClick={() => switchFactory(source.factory || task.factory, { kind: 'task', id: source.id })}
          >
            View parent task <ArrowUpRight />
          </button>
        )}
        {task.status === 'answer' && task.snapshot?.instructions && (
          <div>
            <h3>Instructions</h3>
            <pre>{task.snapshot.instructions}</pre>
          </div>
        )}
        <Artifacts items={taskArtifacts(task)} />
        <div>
          <h3>{delivered ? 'Output' : 'Input'}</h3>
          <ReportText text={task.input} items={task.input_artifacts} />
        </div>
        {replacement && (
          <button className="link" onClick={() => open({ kind: 'task', id: replacement.id })}>
            View replacement task <ArrowUpRight />
          </button>
        )}
        {replaced && (
          <button className="link" onClick={() => open({ kind: 'task', id: replaced.id })}>
            View original task <ArrowUpRight />
          </button>
        )}
        {revisionSource && (
          <button
            className="link"
            onClick={() => switchFactory(revisionSource.factory, { kind: 'task', id: revisionSource.id })}
          >
            View original run <ArrowUpRight />
          </button>
        )}
        {task.feedback && (!blockedRevision || viewer || !user.owner) && (
          <div>
            <h3>Requested changes</h3>
            <pre>{task.feedback}</pre>
          </div>
        )}
        {blockedRevision ? (
          <div>
            <h3>Feedback saved</h3>
            <small>
              The previous run didn’t start.{' '}
              {viewer || !user.owner
                ? 'Ask the installation owner to send it again.'
                : 'Send it again with the current agent settings.'}
            </small>
            {!viewer && user.owner && <SendBack key={task.id} run={revisionSource} failed={task} />}
          </div>
        ) : requiresFreshTask(task) ? (
          <div>
            <h3>New task required</h3>
            <small>
              This request arrived before the agent was authorized. Retrying keeps the original submission
              date. You can reuse the input in a new task.
            </small>
          </div>
        ) : (
          task.error && <pre className="error">{task.error}</pre>
        )}
        {task.output && (viewer || task.status !== 'review') && (
          <div>
            <h3>
              {task.status === 'review'
                ? 'Review draft'
                : task.snapshot?.agentRouting
                  ? 'Run summary'
                  : 'Output'}
            </h3>
            <ReportText text={task.output} items={task.artifacts} />
          </div>
        )}
        {task.metric_links && task.status === 'completed' && (
          <div className="run-measurements">
            <h3>Metrics</h3>
            {Object.entries(task.metric_links).map(([id, link]) => {
              const value = task.measurements?.[id]
              return (
                <div key={id} title={link.guidance}>
                  <span>{id}</span>
                  {typeof value === 'number' ? (
                    <strong>
                      {link.operation === 'increment' && value >= 0 ? '+' : ''}
                      {value.toLocaleString(undefined, { maximumSignificantDigits: 15 })}
                    </strong>
                  ) : (
                    <small>Not reported</small>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {!viewer && producer?.status === 'completed' && <SendBack run={producer} />}
        <TaskAssignment task={task} />
        {!viewer && !blockedRevision && <Decision current={task} />}
        {!viewer && <AcknowledgeFailure task={task} />}
        {task.snapshot?.agentRouting && task.status === 'completed' && !task.deliveries?.length && (
          <small>The agent chose not to send any tasks.</small>
        )}
        {children.length > 0 && (
          <div>
            <h3>Handoffs</h3>
            {children.map((t) => {
              const nextFactory = workspace.factories.find((f) => f.id === t.factory)
              const destination = workspace.boards.find((b) => b.id === t.board)
              return (
                <div key={t.id}>
                  <button
                    className="handoff"
                    onClick={() =>
                      switchFactory(nextFactory?.id || task.factory || factory.id, {
                        kind: 'task',
                        id: t.id,
                      })
                    }
                  >
                    <span>
                      {destination?.name || t.board}
                      {task.snapshot?.agentRouting && <small>{taskTitle(t)}</small>}
                      <small>
                        {[nextFactory?.name, statusText[displayStatus(t, workspace)]]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </span>
                    <ArrowRight />
                  </button>
                  {task.snapshot?.agentRouting && <Artifacts items={t.input_artifacts} />}
                </div>
              )
            })}
          </div>
        )}
        {task.snapshot && (
          <details>
            <summary>Agent settings at pickup</summary>
            <pre>{JSON.stringify(task.snapshot, null, 2)}</pre>
          </details>
        )}
        <details className="history" open={task.status === 'running'}>
          <summary>
            History · {task.history.length} {task.history.length === 1 ? 'event' : 'events'}
          </summary>
          {task.history.map((event, i) => (
            <div key={i}>
              <time>
                {timestamp(event.at)} · {event.status}
              </time>
              <pre>{event.text}</pre>
            </div>
          ))}
        </details>
      </section>
    </Inspector>
  )
}
