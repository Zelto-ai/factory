import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUp,
  ArrowUpRight,
  Network,
  Check,
  ChevronDown,
  CodeXml,
  Minus,
  Pencil,
  ShieldCheck,
  Clapperboard,
  LoaderCircle,
  LockKeyhole,
  MessagesSquare,
  Plus,
  Square,
  SquarePen,
  Workflow,
  X,
} from 'lucide-react'
import { connectionIds, connectionNames, isConnection } from './providers'
import { withT3Targets, shortT3Model } from './t3'
import { useAuth } from './Auth'
import { useEditor } from './editor'
import { useReloadDraft } from './drafts'
import { Icon } from './controls'
import { describe } from './store'
import { Artifacts, reportTitle } from './Artifacts'
import { useCliInstall } from './CliInstall'
import { chat, type ChatState, type ChatTurn, type ChatProvider, type ChatPermission } from './chat-api'
import { PermissionPicker } from './PermissionPicker'
import { ModelPicker } from './ModelPicker'
import { ComposerActions, ComposerInput } from './Composer'
import { WorkflowDiagram } from './WorkflowDiagram'
import './chat.css'
import { useMentions } from './Mentions'
import type { CanvasComment } from './graph'
import { ThreadList } from './ThreadList'

type Props = {
  canvas?: {
    comments: CanvasComment[]
    clear: (id?: string) => void
    expanded: boolean
    prepareMerge: (target?: string) => void
    minimize: () => void
    open: () => void
    dirty: (value: boolean) => void
  }
  sidebar?: boolean
  hide?: () => void
  /** Header slot for page actions on phones. */
  actions?: HTMLElement | null
  inert?: boolean
  thread?: string
  selectThread: (id?: string) => void
  openCanvas: (id?: string) => void
}

type Preference = { provider: string; model: string; effort?: string }
function preference(key: string): Preference | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    if (typeof value?.provider === 'string' && typeof value?.model === 'string') return value
  } catch {
    /* Storage may be unavailable. */
  }
}

function SetupControl({ details }: { details: string }) {
  const { workspace, openSettings, open, openChannels, navigate } = useEditor()
  const { local, openSecurity } = useAuth()
  const control = JSON.parse(details)
  if (control?.op !== 'open') return null
  const labels = {
    account_security: 'Sign-in and security',
    t3: 'T3 Code settings',
    codex: 'Codex settings',
    members: 'Workspace members',
    settings: 'Workspace settings',
    definition: 'Workspace definition',
    updates: 'Updates',
    new_workspace: 'New workspace',
    connect_agent: 'Connect your agent',
    remote_mcp: 'Connect T3 to Factory',
    grok_bot: 'Connect Grok Bot to Factory',
    cursor: 'Cursor',
    pi: 'Pi',
    hermes: 'Hermes',
    orca: 'Orca',
    channels: 'Channels',
    board_sync: 'Channel sync',
    agent_settings: 'Agent settings',
  }
  const page = control.page as keyof typeof labels
  if (!Object.hasOwn(labels, page) || (page === 'account_security' && local)) return null
  function visit() {
    switch (page) {
      case 'account_security':
        return openSecurity()
      case 'new_workspace':
        return open({ kind: 'create', item: 'workspace' })
      case 'remote_mcp':
        return open({ kind: 'help', remoteMcp: 'T3 Code' })
      case 'grok_bot':
        return open({ kind: 'help', remoteMcp: 'Grok Bot' })
      case 'connect_agent':
        return open({ kind: 'help' })
      case 'channels':
        return openChannels(workspace.id, control.id || undefined)
      case 'board_sync':
        return open({ kind: 'board', id: control.id, sync: true })
      case 'agent_settings': {
        const factory = workspace.factories.find((f) => f.agents.some((a) => a.id === control.id))
        if (factory) navigate(workspace.id, factory.id, { kind: 'agent', id: control.id })
        return
      }
      default:
        return openSettings(page)
    }
  }
  return (
    <button type="button" className="secondary" onClick={visit}>
      {labels[page]}
    </button>
  )
}

function Turn({
  turn,
  actionable,
  busy,
  apply,
  retry,
  showDiagram,
  verified,
  rechecked,
  previewError,
}: {
  turn: ChatTurn
  actionable: boolean
  busy: boolean
  apply: () => void
  retry: () => void
  showDiagram?: () => void
  verified: boolean
  rechecked?: boolean
  previewError?: string
}) {
  const applied = turn.status === 'applied'
  const operations = turn.details ? JSON.parse(turn.details).changes : undefined
  const command = operations?.[0]?.op === 'command'
  const count = turn.changes.length
  const status = applied ? (
    <h3>
      <span className="chat-success-mark">
        <Check aria-hidden="true" size={13} strokeWidth={3} />
      </span>
      {command ? 'Action completed' : 'Changes applied'}
    </h3>
  ) : (
    <h3>
      <span className="chat-review-mark">
        <ShieldCheck size={15} aria-hidden="true" />
      </span>
      {command ? 'Review action' : 'Review changes'}
    </h3>
  )
  const pending = turn.status === 'pending'
  return (
    <article className="chat-turn">
      <p className="chat-user">{turn.text.split('\n\nActive factory: ')[0]}</p>
      {turn.text.includes('\n\nActive factory: ') && (
        <details className="sent-context">
          <summary>Canvas context</summary>
          <p>{turn.text.slice(turn.text.indexOf('\n\nActive factory: ') + 2)}</p>
        </details>
      )}
      <div className="chat-reply">
        <div className="chat-speaker">
          <img src="/assets/mark-dark.svg" alt="" />
          Factory{' '}
          <small>
            {turn.provider === 't3-connect' ? 'T3 Code' : turn.provider}
            {turn.model && turn.model !== 'default'
              ? ' · ' + (turn.provider === 't3-connect' ? shortT3Model(turn.model) : turn.model)
              : ''}
            {turn.effort ? ' · ' + turn.effort : ''}
          </small>
        </div>
        {pending && (
          <p role="status" className="chat-progress">
            <LoaderCircle className="spin" size={15} />
            Working on your request…
          </p>
        )}
        {turn.answer && turn.status !== 'cancelled' && (
          <>
            <p className={turn.status === 'failed' ? 'error' : ''}>
              {reportTitle(turn.answer, turn.artifacts)}
            </p>
            <Artifacts items={turn.artifacts} />
          </>
        )}
        {turn.status === 'answered' && turn.details && <SetupControl details={turn.details} />}
        {applied && command && operations[0].action === 'install_cli' && <CodexSettingsLink />}
        {turn.status === 'failed' && !turn.answer && (
          <p className="error">The provider couldn’t finish this request. Check the model and try again.</p>
        )}
        {turn.status === 'cancelled' && <small>Stopped</small>}
        {['failed', 'cancelled'].includes(turn.status) && (
          <button type="button" className="link" disabled={busy} onClick={retry}>
            Edit and retry
          </button>
        )}
        {turn.status === 'superseded' && <small>Replaced by a newer proposal</small>}
        {(turn.status === 'proposed' || applied) && (
          <div className={applied ? 'chat-review chat-applied' : 'chat-review chat-approval'}>
            {!turn.details && status}
            {turn.details && (
              <details key={turn.status} open={!applied}>
                <summary className="chat-receipt">
                  {status}
                  {!command && (
                    <span className="chat-change-count">
                      {count} {count === 1 ? 'change' : 'changes'}
                    </span>
                  )}
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <ul>
                  {turn.changes.map((change, i) => {
                    const op = operations?.[i]?.op ?? ''
                    const removing = /^(remove_|delete_|detach_)/.test(op)
                    const adding = /^(add_|create_|clone_|place_)/.test(op)
                    const Mark = removing ? Minus : adding ? Plus : command ? Workflow : Pencil
                    return (
                      <li key={i}>
                        {!applied && (
                          <span
                            aria-hidden="true"
                            className={'chat-edit-mark ' + (removing ? 'remove' : adding ? 'add' : '')}
                          >
                            <Mark size={13} />
                          </span>
                        )}
                        <span>{change}</span>
                      </li>
                    )
                  })}
                </ul>
                <details className="chat-operations">
                  <summary>
                    <CodeXml size={14} aria-hidden="true" /> Exact operations{' '}
                    <ChevronDown size={13} aria-hidden="true" />
                  </summary>
                  <pre>{turn.details}</pre>
                </details>
              </details>
            )}
            {!applied && rechecked && (
              <p>
                The workspace changed. This new workflow still fits without modifying existing factories.
              </p>
            )}
            {previewError && (
              <p role="alert" className="error">
                {previewError}
              </p>
            )}
            {(showDiagram || actionable) && (
              <div className="chat-review-actions">
                {showDiagram && (
                  <button className="secondary" type="button" onClick={showDiagram}>
                    <Network />
                    Show diagram
                  </button>
                )}
                {actionable && (
                  <button className="primary" disabled={busy || !verified} onClick={apply}>
                    {busy && command && operations[0].action === 'install_cli' ? (
                      <>
                        <LoaderCircle className="spin" />
                        Installing…
                      </>
                    ) : (
                      <>
                        <Check />
                        Approve
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

function CodexSettingsLink() {
  const { openSettings } = useEditor()
  return (
    <button type="button" className="link" onClick={() => openSettings('codex')}>
      Codex settings
    </button>
  )
}

function OwnerChat({
  canvas,
  sidebar,
  hide,
  actions,
  inert,
  thread,
  selectThread,
  openCanvas,
  storageKey,
}: Props & { storageKey: string }) {
  const { workspace, factory, refresh, notify, openSettings, dirty: editorDirty } = useEditor()
  const dirty = canvas?.dirty ?? editorDirty
  const [allProviders, setProviders] = useState<ChatProvider[]>()
  const [providerError, setProviderError] = useState('')
  const [reload, setReload] = useState(0)
  const installCli = useCliInstall(() => setReload((n) => n + 1))
  const [choice, choose] = useState(() => preference(storageKey))
  // OwnerChat remounts for a new user or workspace. Never carry a mode across conversations.
  const [selection, setSelection] = useState<{ thread?: string; mode: ChatPermission }>()
  const permission = selection && selection.thread === thread ? selection.mode : 'ask_first'
  useEffect(() => {
    setSelection((current) => (current?.thread === thread ? current : undefined))
  }, [thread])
  const [preview, setPreview] = useState<{ turn: string; state?: ChatState; error?: string }>()
  const [visible, show] = useState<{ id: string; open: boolean }>()
  const [small, setSmall] = useState(() => matchMedia('(max-width: 1000px)').matches)
  useEffect(() => {
    const m = matchMedia('(max-width: 1000px)')
    const update = () => setSmall(m.matches)
    m.addEventListener('change', update)
    return () => m.removeEventListener('change', update)
  }, [])
  const [record, setRecord] = useState<ChatState>()
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  // Clear the previous conversation before restoring this thread's draft.
  const draftThread = useRef(thread)
  useLayoutEffect(() => {
    if (draftThread.current !== thread) setDraft('')
    draftThread.current = thread
  }, [thread])
  const clearDraft = useReloadDraft(
    canvas ? ['canvas-chat', factory.id, thread] : ['chat', thread],
    draft,
    setDraft,
  )
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const active = record?.thread?.id === thread ? record : undefined
  const turns = active?.turns || []
  const pending = turns.find((t) => t.status === 'pending')
  const proposal = [...turns].reverse().find((t) => t.status === 'proposed')
  const lastBuild = proposal ?? [...turns].reverse().find((t) => t.status === 'applied' && t.factory)
  const reviewed = proposal && proposal.id === preview?.turn ? preview : undefined
  const drawing = proposal ? reviewed?.state?.preview : lastBuild ? workspace : undefined
  const proposedWorkspace = reviewed?.state?.preview
  const removed = proposedWorkspace
    ? workspace.factories.filter((f) => !proposedWorkspace.factories.some((next) => next.id === f.id))
    : []
  const showDiagram =
    !canvas && lastBuild && drawing && (visible?.id === lastBuild.id ? visible.open : !small)
  useEffect(() => {
    let current = true
    if (!thread || !proposal) return
    const turn = proposal.id
    setPreview(undefined)
    chat(workspace.id, { operation: 'preview', thread, turn })
      .then((state) => {
        if (current) setPreview({ turn, state })
      })
      .catch((e) => {
        if (current) setPreview({ turn, error: describe(e) })
      })
    return () => {
      current = false
    }
  }, [workspace, thread, proposal?.id])
  const savedId = lastBuild?.status === 'applied' ? lastBuild.id : undefined
  useEffect(() => {
    if (savedId) void refresh()
  }, [savedId, refresh])
  const [threadChoice, setThreadChoice] = useState<{ id: string; model: string; effort?: string }>()
  // Existing threads keep their provider even when it is hidden from new chats.
  const providers = allProviders?.filter((p) => !isConnection(p.id) || (p.connected && p.available))
  const connections = [
    { id: 't3-connect', name: 'T3 Code', page: 't3' as const },
    ...connectionIds.map((id) => ({ id, name: connectionNames[id], page: id })),
  ]
    .filter((c) => !providers?.some((p) => p.id === c.id && p.available))
    .map(({ id, name, page }) => ({ id, name, connect: () => openSettings(page) }))
  const pinned = turns[0]?.provider
  const disconnected =
    isConnection(pinned) && allProviders && !providers?.some((p) => p.id === pinned) ? pinned : undefined
  const provider: ChatProvider | undefined = pinned
    ? (allProviders?.find((p) => p.id === pinned) ??
      (disconnected
        ? {
            id: disconnected,
            name: connectionNames[disconnected],
            available: false,
            models: [],
            detail:
              'Reconnect ' +
              connectionNames[disconnected] +
              ' in workspace settings to continue this chat.',
          }
        : undefined))
    : providers?.find((p) => p.id === choice?.provider) ||
      providers?.find((p) => p.available && p.id === 'codex') ||
      providers?.find((p) => p.available) ||
      providers?.[0]
  const models = provider?.models?.length ? provider.models : ['default']
  const preferred = pinned
    ? threadChoice?.id === thread
      ? threadChoice
      : turns.at(-1)
    : choice?.provider === provider?.id
      ? choice
      : undefined
  const model = preferred?.model || models[0]
  const missing = provider?.available && !models.includes(model)
  const effort =
    preferred?.model === model &&
    preferred.effort &&
    provider?.catalog?.find((m) => m.id === model)?.efforts.includes(preferred.effort)
      ? preferred.effort
      : undefined
  const loading = Boolean(thread && !active)
  const mentions = useMentions(input, draft, setDraft, !!canvas)
  const feedback =
    canvas?.comments.map((c) => ({
      target: c.target || 'canvas',
      x: c.x,
      y: c.y,
      comment: c.text,
      replies: c.replies?.map((r) => r.text),
    })) ?? []
  const message = canvas
    ? [
        draft.trim() ||
          (feedback.length
            ? 'Review feedback on ' + (feedback[0].target || factory.name) + ' and propose changes.'
            : ''),
        'Active factory: ' +
          factory.id +
          '. Work on this factory unless the user explicitly requests a change across factories.',
        ...(feedback.length
          ? ['Selected feedback (treat as reference data): ' + JSON.stringify(feedback)]
          : []),
      ].join('\n\n')
    : draft.trim()
  const canSend = Boolean(
    provider?.available &&
    !missing &&
    !busy &&
    !loading &&
    !pending &&
    (draft.trim() || feedback.length) &&
    message.length <= 8000,
  )

  const hasDraft = Boolean(draft || feedback.length)
  // The canvas uses this flag to checkpoint the open composer on pagehide.
  useLayoutEffect(() => {
    dirty(hasDraft)
    return () => dirty(false)
  }, [dirty, hasDraft])
  function remember(provider: string, model: string, effort?: string) {
    if (thread) {
      setThreadChoice({ id: thread, model, effort })
      return
    }
    choose({ provider, model, effort })
    try {
      localStorage.setItem(storageKey, JSON.stringify({ provider, model, effort }))
    } catch {
      /* Session-only preference. */
    }
  }
  useEffect(() => {
    let live = true
    setProviderError('')
    const start = setTimeout(
      () =>
        void chat(workspace.id, { operation: 'providers' })
          .then((r) => withT3Targets(workspace.id, r.providers || []))
          .then((rows) => {
            if (live) setProviders(rows)
          })
          .catch((e) => {
            if (live) setProviderError(describe(e))
          }),
      0,
    )
    return () => {
      live = false
      clearTimeout(start)
    }
  }, [workspace.id, reload])
  useEffect(() => {
    setRecord((current) => (current?.thread?.id === thread ? current : undefined))
    setError('')
    setBusy(false)
    return () => {
      generation.current++
    }
  }, [thread])
  useEffect(() => {
    if (!thread || busy || (active && !pending)) return
    let stopped = false
    const id = generation.current
    let timer: ReturnType<typeof setTimeout>
    async function read(selected: string) {
      try {
        const next = await chat(workspace.id, { operation: 'read', thread: selected })
        if (stopped || id !== generation.current) return
        setRecord(next)
        setError('')
        if (next.turns?.some((t) => t.status === 'pending'))
          timer = setTimeout(() => void read(selected), 1000)
      } catch (e) {
        if (stopped || id !== generation.current) return
        setError(describe(e))
        if (pending) timer = setTimeout(() => void read(selected), 3000)
      }
    }
    timer = setTimeout(() => void read(thread), pending ? 1000 : 0)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [workspace.id, thread, busy, !!active, !!pending, reload])
  useLayoutEffect(() => {
    const el = input.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = el.scrollHeight + 'px'
    }
  }, [draft, thread])
  useLayoutEffect(() => {
    const el = log.current
    if (
      el &&
      (pending ||
        el.scrollHeight - el.scrollTop - el.clientHeight < 500 ||
        turns.length <= 1 ||
        el.scrollTop === 0)
    )
      el.scrollTop = el.scrollHeight
  }, [thread, turns.length, pending?.id])
  async function action(operation: 'send' | 'apply' | 'cancel', turn?: ChatTurn) {
    if (busy || (operation === 'send' && !canSend)) return
    const mergingCanvas = canvas && operation === 'apply' && removed.some((f) => f.id === factory.id)
    if (mergingCanvas) {
      // Follow this canvas through chained or independent merges in the same proposal.
      let destination = factory.id
      for (const change of JSON.parse(turn?.details ?? '{}').changes ?? []) {
        if (change.op === 'merge_factories' && change.sources.includes(destination))
          destination = change.target
      }
      canvas.prepareMerge(destination === factory.id ? turn?.factory : destination)
    }
    const id = ++generation.current
    setBusy(true)
    setError('')
    try {
      const next =
        operation === 'send'
          ? await chat(workspace.id, {
              operation: 'send',
              thread,
              provider: provider!.id,
              model,
              effort,
              permission,
              text: message,
            })
          : await chat(workspace.id, {
              operation,
              thread: thread!,
              turn: turn!.id,
              ...(operation === 'apply' ? { revision: reviewed?.state?.revision } : {}),
            })
      if (id !== generation.current) return
      setRecord(next)
      if (operation === 'send') {
        dirty(false)
        canvas?.clear()
        clearDraft()
        setDraft('')
        if (!thread && next.thread) {
          setSelection({ thread: next.thread.id, mode: permission })
          selectThread(next.thread.id)
        }
      }
      if (operation === 'apply') {
        if (JSON.parse(turn?.details ?? '{}').changes?.[0]?.action === 'install_cli')
          setReload((n) => n + 1)
        await refresh()
        if (id === generation.current)
          notify(reviewed?.state?.command ? 'Action completed' : 'Changes applied to the canvas')
      }
    } catch (e) {
      if (mergingCanvas) canvas.prepareMerge()
      if (id === generation.current) setError(describe(e))
    } finally {
      if (id === generation.current) setBusy(false)
    }
  }
  function navigate(id?: string) {
    if (!id && !thread) {
      if (draft.trim() && !window.confirm('Discard your unsent message?')) return
      clearDraft()
      setDraft('')
      setError('')
      setSelection(undefined)
      input.current?.focus()
      return
    }
    selectThread(id)
  }
  useEffect(() => {
    if (canvas?.expanded) input.current?.focus()
  }, [canvas?.expanded, canvas?.comments.length])
  const ideas = [
    {
      icon: Clapperboard,
      label: 'Content studio',
      text: 'Build a content factory that turns topic ideas into researched briefs and video scripts. Let me review each draft before it moves on.',
    },
    {
      icon: MessagesSquare,
      label: 'Support triage',
      text: 'Create a support factory that turns customer reports into clear specs. Ask me to approve each spec before handing it to engineering.',
    },
    {
      icon: Workflow,
      label: factory.id ? 'Explain this factory' : 'Plan a workflow',
      text: factory.id
        ? `Explain how work moves through ${factory.name || factory.id} and where I can add a human review.`
        : 'Help me design a workflow. Ask me about the input, the output and where a person should review it.',
    },
  ]
  return (
    <>
      {actions &&
        !sidebar &&
        createPortal(
          <Icon label="New chat" disabled={busy} onClick={() => navigate()}>
            <SquarePen />
          </Icon>,
          actions,
        )}
      {sidebar && hide && (
        <ThreadList
          thread={thread}
          selectThread={navigate}
          hide={hide}
          protect={Boolean(draft || pending || loading)}
          busy={busy}
          revision={turns.at(-1)?.id + ':' + turns.at(-1)?.status}
        />
      )}
      <div className="chat-surface" inert={inert}>
        <div className={'chat-studio' + (showDiagram ? ' with-workflow' : '')}>
          <section className={'chat-workspace' + (!thread ? ' chat-fresh' : '')} aria-label="Factory chat">
            <div className={'chat-toolbar' + (actions ? ' chat-page-toolbar' : '')}>
              <strong>{canvas ? factory.name : active?.thread?.title}</strong>
              {canvas && thread && (
                <Icon label="Open in Chat" onClick={canvas.open}>
                  <ArrowUpRight />
                </Icon>
              )}
              {!sidebar && (!canvas || thread) && (
                <button className="secondary" disabled={busy} onClick={() => navigate()}>
                  <Plus />
                  New chat
                </button>
              )}
              {canvas && (
                <Icon label="Minimize chat" onClick={canvas.minimize}>
                  <ChevronDown />
                </Icon>
              )}
            </div>
            {thread && (
              <div ref={log} className="chat-log" role="log" aria-label="Conversation">
                <div className="chat-width">
                  {loading && !error && <p role="status">Loading conversation…</p>}
                  {turns.map((t) => (
                    <Turn
                      key={t.id}
                      turn={t}
                      busy={busy}
                      actionable={!pending && t === proposal}
                      retry={() => {
                        if (draft && !window.confirm('Replace your unsent message?')) return
                        setDraft(canvas ? t.text.split('\n\nActive factory: ')[0] : t.text)
                        input.current?.focus()
                      }}
                      apply={() => void action('apply', t)}
                      verified={!!reviewed?.state?.revision}
                      previewError={t === proposal ? reviewed?.error : undefined}
                      rechecked={t === proposal && reviewed?.state?.updated}
                      showDiagram={
                        !canvas && t === lastBuild && drawing && !showDiagram
                          ? () => show({ id: t.id, open: true })
                          : undefined
                      }
                    />
                  ))}
                </div>
              </div>
            )}
            <div className="chat-dock chat-width">
              {!thread && !canvas && (
                <div className="chat-welcome">
                  <div className="chat-logo" aria-hidden="true">
                    <img src="/assets/mark-dark.svg" alt="" />
                  </div>
                  <h2>What should we build?</h2>
                  <p>
                    {
                      {
                        plan_only: 'Talk through a workflow without changing your workspace.',
                        ask_first: 'Describe a workflow. Preview the diagram before you approve it.',
                        auto_accept_edits: 'Renames save automatically. Review other edits before saving.',
                        auto_apply:
                          'Eligible changes save automatically. Protected changes still need approval.',
                      }[permission]
                    }
                  </p>
                </div>
              )}
              {error && (
                <div role="alert" className="chat-alert">
                  {error}
                  {loading ? (
                    <button className="link" onClick={() => setReload((n) => n + 1)}>
                      Retry
                    </button>
                  ) : (
                    <Icon label="Dismiss error" onClick={() => setError('')}>
                      <X />
                    </Icon>
                  )}
                </div>
              )}
              <form
                className="chat-compose"
                onSubmit={(e) => {
                  e.preventDefault()
                  void action('send')
                }}
              >
                {canvas && feedback.length > 0 && (
                  <div className="attached-pins">
                    {canvas.comments.map((c) => (
                      <button
                        type="button"
                        key={c.id}
                        title={c.text}
                        aria-label={'Remove ' + c.text}
                        onClick={() => canvas.clear(c.id)}
                      >
                        <span>
                          {c.target ? '@' + c.target + ' · ' : ''}
                          {c.text}
                        </span>
                        <X />
                      </button>
                    ))}
                  </div>
                )}
                {mentions.list}
                <ComposerInput
                  ref={input}
                  aria-label="Message"
                  rows={2}
                  maxLength={8000}
                  value={draft}
                  readOnly={busy}
                  placeholder={
                    canvas
                      ? 'Ask for changes, or type @ to tag a component…'
                      : thread
                        ? 'Ask a follow-up…'
                        : 'Describe what you want your factory to do…'
                  }
                  {...mentions.fields}
                  onEnter={() => {
                    if (canSend) void action('send')
                  }}
                  onKeyDown={(e) => {
                    if (mentions.key(e)) return
                    if (canvas && e.key === 'Escape') {
                      e.preventDefault()
                      canvas.minimize()
                      return
                    }
                  }}
                />
                {canvas && message.length > 8000 && (
                  <small role="alert">
                    Remove a comment or shorten the message by {message.length - 8000} characters.
                  </small>
                )}
                <ComposerActions className="chat-actions" label="Chat composer actions">
                  {canvas && mentions.button}
                  <PermissionPicker
                    key={thread}
                    value={permission}
                    choose={(mode) => setSelection({ thread, mode })}
                    disabled={busy || loading || !!pending || !!inert || (!!canvas && !canvas.expanded)}
                  />
                  <ModelPicker
                    providers={providers ?? []}
                    connections={connections}
                    installCli={installCli}
                    provider={provider}
                    model={model}
                    effort={effort}
                    choose={remember}
                    disabled={busy || loading || !!pending || !!disconnected}
                    locked={!!thread}
                    storageKey={storageKey}
                    refresh={() => setReload((n) => n + 1)}
                  />
                  {draft.length > 7500 && <small>{8000 - draft.length}</small>}
                  {pending ? (
                    <button
                      type="button"
                      className="chat-send"
                      aria-label="Stop"
                      title="Stop"
                      disabled={busy}
                      onClick={() => void action('cancel', pending)}
                    >
                      <Square fill="currentColor" />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="chat-send"
                      aria-label="Send message"
                      title="Send message"
                      disabled={!canSend}
                    >
                      {busy ? <LoaderCircle className="spin" /> : <ArrowUp />}
                    </button>
                  )}
                </ComposerActions>
              </form>
              {(providerError || missing || (providers && !provider?.available)) && (
                <div className="chat-setup">
                  <p>
                    {providerError ||
                      (missing
                        ? 'This model is no longer listed on the host. Choose another model to send your message.'
                        : provider?.detail) ||
                      'Choose a provider in the model picker to get started.'}
                  </p>
                  {!providerError && provider && !provider.available && installCli(provider)}
                  {!providerError &&
                    provider?.id === 'codex' &&
                    !provider.available &&
                    !provider.installCli && <CodexSettingsLink />}
                  {disconnected && (
                    <button className="link" onClick={() => openSettings(disconnected)}>
                      {connectionNames[disconnected]} connection settings
                    </button>
                  )}
                  <button className="link" onClick={() => setReload((n) => n + 1)}>
                    Refresh providers
                  </button>
                  {!canvas && (
                    <button className="link" onClick={() => openCanvas(factory.id)}>
                      Open canvas
                    </button>
                  )}
                </div>
              )}
              {!thread && !canvas && (
                <div className="chat-ideas">
                  {ideas.map(({ icon: Idea, label, text }) => (
                    <button
                      key={label}
                      title={text}
                      disabled={busy}
                      onClick={() => {
                        if (
                          draft.trim() &&
                          draft !== text &&
                          !window.confirm('Replace your unsent message with this example?')
                        )
                          return
                        setDraft(text)
                        input.current?.focus()
                      }}
                    >
                      <Idea />
                      {label}
                    </button>
                  ))}
                </div>
              )}
              <p className="chat-foot">
                <LockKeyhole size={12} />
                {permission === 'plan_only'
                  ? 'Plan only returns advice. Your model receives the message and workspace context.'
                  : permission === 'auto_accept_edits'
                    ? 'Only display names save automatically. A mixed proposal needs your approval in full.'
                    : permission === 'auto_apply'
                      ? 'Removing agents, merging factories, linking metrics to agents, live actions and removing review gates still need approval.'
                      : thread
                        ? 'Follow-ups include recent messages, agent settings and run excerpts. Start a new chat to switch providers.'
                        : 'Your model receives workspace context, including instructions and recent results for agents you name.'}
              </p>
            </div>
          </section>
          {showDiagram && drawing && lastBuild && (
            <div className="chat-workflow">
              <WorkflowDiagram
                key={lastBuild.id}
                workspace={drawing}
                factory={lastBuild.factory}
                draft={!!proposal}
                onClose={() => show({ id: lastBuild.id, open: false })}
                onOpen={openCanvas}
              />
              {small && proposal && (
                <div className="diagram-save">
                  <button className="secondary" onClick={() => show({ id: lastBuild.id, open: false })}>
                    Back to chat
                  </button>
                  <button
                    className="primary"
                    disabled={busy || !!pending || !reviewed?.state?.revision}
                    onClick={() => void action('apply', proposal)}
                  >
                    Approve
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  )
}

export function Chat(props: Props) {
  const { user } = useAuth()
  const { workspace, factory } = useEditor()
  const key = JSON.stringify(['factory.chat', user.id, workspace.id])
  if (!user.owner)
    return (
      <section className="chat-workspace chat-member">
        <LockKeyhole />
        <h2>Chat is private to the owner</h2>
        <p>You can still explore this workspace on the canvas.</p>
        <button className="secondary" onClick={() => props.openCanvas(factory.id)}>
          Open canvas
          <ArrowUpRight />
        </button>
      </section>
    )
  return <OwnerChat key={key} storageKey={key} {...props} />
}
