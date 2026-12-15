import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clapperboard,
  Cpu,
  History,
  LoaderCircle,
  LockKeyhole,
  MessageSquare,
  MessagesSquare,
  Plus,
  Square,
  Trash2,
  Workflow,
  X,
} from 'lucide-react'
import { useAuth } from './Auth'
import { useEditor } from './editor'
import { Icon } from './controls'
import { describe } from './store'
import { chat, type ChatState, type ChatTurn, type ChatProvider } from './chat-api'
import './chat.css'

type Props = {
  thread?: string
  selectThread: (id?: string) => void
  openCanvas: (id?: string) => void
}
type Preference = { provider: string; model: string }
function preference(key: string): Preference | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    if (typeof value?.provider === 'string' && typeof value?.model === 'string') return value
  } catch {
    /* Storage may be unavailable. */
  }
}

function HistoryDialog({
  thread,
  selectThread,
  close,
  protectCurrent,
}: Pick<Props, 'thread' | 'selectThread'> & { close: () => void; protectCurrent: boolean }) {
  const { workspace } = useEditor()
  const ref = useRef<HTMLDialogElement>(null)
  const [threads, setThreads] = useState<ChatState['threads']>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('input')?.focus()
    let active = true
    chat(workspace.id, { operation: 'list' })
      .then((result) => {
        if (active) setThreads(result.threads || [])
      })
      .catch((e) => {
        if (active) setError(describe(e))
      })
    return () => {
      active = false
      dialog.close()
    }
  }, [workspace.id])
  async function remove(id: string) {
    if (!window.confirm('Delete this chat and its messages? Applied changes will stay on the canvas.'))
      return
    setBusy(true)
    setError('')
    try {
      const result = await chat(workspace.id, { operation: 'delete', thread: id })
      setThreads(result.threads || [])
      if (thread === id) {
        close()
        selectThread()
      }
    } catch (e) {
      setError(describe(e))
    } finally {
      setBusy(false)
    }
  }
  const matches = threads?.filter((t) => t.title.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <dialog
      className="chat-history"
      ref={ref}
      aria-label="Chat history"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
      onClick={(e) => {
        if (!busy && e.currentTarget === e.target) close()
      }}
    >
      <div>
        <div className="row apart">
          <h2>Chat history</h2>
          <Icon label="Close history" disabled={busy} onClick={close}>
            <X />
          </Icon>
        </div>
        <p>
          <LockKeyhole size={13} /> Only you can see these chats in {workspace.name}.
        </p>
        <input
          type="search"
          aria-label="Search chats"
          placeholder="Search chats…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        {!error && !threads && <p>Loading chats…</p>}
        {matches?.length === 0 && (
          <p>{threads?.length ? 'No matching chats.' : 'Your first conversation will appear here.'}</p>
        )}
        {matches?.map((t) => (
          <div className="chat-history-entry" key={t.id}>
            <button
              aria-current={thread === t.id}
              disabled={busy}
              onClick={() => {
                close()
                selectThread(t.id)
              }}
            >
              <MessageSquare />
              <span>{t.title}</span>
              <time>
                {new Date(t.updated * 1000).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                })}
              </time>
            </button>
            <Icon
              label={'Delete ' + t.title}
              disabled={busy || (protectCurrent && thread === t.id)}
              title={
                protectCurrent && thread === t.id
                  ? 'Finish the current message before deleting this chat.'
                  : 'Delete chat'
              }
              onClick={() => void remove(t.id)}
            >
              <Trash2 />
            </Icon>
          </div>
        ))}
      </div>
    </dialog>
  )
}

function Turn({
  turn,
  actionable,
  busy,
  apply,
  retry,
  openCanvas,
}: {
  turn: ChatTurn
  actionable: boolean
  busy: boolean
  apply: () => void
  retry: () => void
  openCanvas: Props['openCanvas']
}) {
  const applied = turn.status === 'applied'
  const pending = turn.status === 'pending'
  return (
    <article className="chat-turn">
      <p className="chat-user">{turn.text}</p>
      <div className="chat-reply">
        <div className="chat-speaker">
          <img src="/assets/mark-dark.svg" alt="" />
          Factory{' '}
          <small>
            {turn.provider}
            {turn.model && turn.model !== 'default' ? ' · ' + turn.model : ''}
          </small>
        </div>
        {pending && (
          <p role="status" className="chat-progress">
            <LoaderCircle className="spin" size={15} />
            Working on your request…
          </p>
        )}
        {turn.answer && turn.status !== 'cancelled' && (
          <p className={turn.status === 'failed' ? 'error' : ''}>{turn.answer}</p>
        )}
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
          <div className="chat-review">
            <h3>
              {applied ? (
                <>
                  <Check size={16} />
                  Changes applied
                </>
              ) : (
                'Review changes'
              )}
            </h3>
            {!!turn.changes?.length && (
              <ul>
                {turn.changes.map((change, i) => (
                  <li key={i}>{change}</li>
                ))}
              </ul>
            )}
            {turn.changes.some((c) => c.startsWith('Add mock')) && (
              <p>
                Mock agents render templates. Choose a live provider on the canvas for AI-generated work.
              </p>
            )}
            {turn.details && (
              <details>
                <summary>Review details</summary>
                <pre>{turn.details}</pre>
              </details>
            )}
            {applied ? (
              <button className="secondary" onClick={() => openCanvas(turn.factory)}>
                Open canvas
                <ArrowUpRight />
              </button>
            ) : (
              actionable && (
                <div className="chat-review-actions">
                  <small>Apply this proposal or ask for a revision below.</small>
                  <button className="primary" disabled={busy} onClick={apply}>
                    Apply changes
                  </button>
                </div>
              )
            )}
          </div>
        )}
      </div>
    </article>
  )
}

function OwnerChat({ thread, selectThread, openCanvas, storageKey }: Props & { storageKey: string }) {
  const { workspace, factory, refresh, notify, dirty } = useEditor()
  const [providers, setProviders] = useState<ChatProvider[]>()
  const [providerError, setProviderError] = useState('')
  const [reload, setReload] = useState(0)
  const [choice, choose] = useState(() => preference(storageKey))
  const [history, setHistory] = useState(false)
  const [record, setRecord] = useState<ChatState>()
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const active = record?.thread?.id === thread ? record : undefined
  const turns = active?.turns || []
  const pending = turns.find((t) => t.status === 'pending')
  const proposal = [...turns].reverse().find((t) => t.status === 'proposed')
  const [threadChoice, setThreadChoice] = useState<{ id: string; model: string }>()
  const pinned = turns[0]?.provider
  const provider = pinned
    ? providers?.find((p) => p.id === pinned)
    : providers?.find((p) => p.id === choice?.provider) ||
      providers?.find((p) => p.available && p.id === 'codex') ||
      providers?.find((p) => p.available) ||
      providers?.[0]
  const models = provider?.models?.length ? provider.models : ['default']
  const preferred = pinned
    ? threadChoice?.id === thread
      ? threadChoice?.model
      : turns.at(-1)?.model
    : choice?.provider === provider?.id
      ? choice?.model
      : undefined
  const model = preferred && models.includes(preferred) ? preferred : models[0]
  const loading = Boolean(thread && !active)
  const canSend = Boolean(
    provider?.available && !busy && !loading && !pending && draft.trim() && draft.length <= 8000,
  )

  useEffect(() => {
    dirty(Boolean(draft))
    return () => dirty(false)
  }, [draft, dirty])
  function remember(provider: string, model: string) {
    if (thread) {
      setThreadChoice({ id: thread, model })
      return
    }
    choose({ provider, model })
    try {
      localStorage.setItem(storageKey, JSON.stringify({ provider, model }))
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
          .then((r) => {
            if (live) setProviders(r.providers || [])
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
    setDraft('')
    setHistory(false)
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
              text: draft.trim(),
            })
          : await chat(workspace.id, { operation, thread: thread!, turn: turn!.id })
      if (id !== generation.current) return
      setRecord(next)
      if (operation === 'send') {
        dirty(false)
        setDraft('')
        if (!thread && next.thread) selectThread(next.thread.id)
      }
      if (operation === 'apply') {
        await refresh()
        if (id === generation.current) notify('Changes applied to the canvas')
      }
    } catch (e) {
      if (id === generation.current) setError(describe(e))
    } finally {
      if (id === generation.current) setBusy(false)
    }
  }
  function navigate(id?: string) {
    if (!id && !thread) {
      if (draft.trim() && !window.confirm('Discard your unsent message?')) return
      setDraft('')
      setError('')
      input.current?.focus()
      return
    }
    selectThread(id)
  }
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
    <section className={'chat-workspace' + (!thread ? ' chat-fresh' : '')} aria-label="Factory chat">
      <div className="chat-toolbar">
        <button aria-label="Chat history" disabled={busy} onClick={() => setHistory(true)}>
          <History />
          <span>{active?.thread?.title || 'Chat history'}</span>
          <ChevronDown />
        </button>
        <button className="secondary" disabled={busy} onClick={() => navigate()}>
          <Plus />
          New chat
        </button>
      </div>
      {history && (
        <HistoryDialog
          thread={thread}
          protectCurrent={Boolean(draft || pending || loading)}
          selectThread={navigate}
          close={() => setHistory(false)}
        />
      )}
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
                  setDraft(t.text)
                  input.current?.focus()
                }}
                apply={() => void action('apply', t)}
                openCanvas={openCanvas}
              />
            ))}
          </div>
        </div>
      )}
      <div className="chat-dock chat-width">
        {!thread && (
          <div className="chat-welcome">
            <div className="chat-logo" aria-hidden="true">
              <img src="/assets/mark-dark.svg" alt="" />
            </div>
            <h2>What should we build?</h2>
            <p>Describe a workflow. Review the changes before they reach your canvas.</p>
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
          <textarea
            ref={input}
            aria-label="Message"
            rows={2}
            maxLength={8000}
            value={draft}
            readOnly={busy}
            placeholder={thread ? 'Ask a follow-up…' : 'Describe what you want your factory to do…'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                if (canSend) void action('send')
              }
            }}
          />
          <div className="chat-actions">
            <label className="chat-picker">
              {provider?.id === 'codex' ? <img src="/assets/client-codex.png" alt="" /> : <Cpu size={16} />}
              <span>{provider?.name || (providers || providerError ? 'Provider' : 'Checking…')}</span>
              <ChevronDown size={13} />
              <select
                aria-label="Provider"
                value={provider?.id || ''}
                disabled={!!thread || !providers?.length || busy}
                title={thread ? 'Start a new chat to change providers' : 'Select a provider'}
                onChange={(e) => {
                  const p = providers?.find((p) => p.id === e.target.value)
                  if (p) remember(p.id, p.models[0] || 'default')
                }}
              >
                {providers?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.available ? '' : ' · Unavailable'}
                  </option>
                ))}
              </select>
            </label>
            <label className="chat-picker">
              <span>{model === 'default' ? 'Default model' : model}</span>
              <ChevronDown size={13} />
              <select
                aria-label="Model"
                value={model}
                disabled={!provider?.available || busy}
                onChange={(e) => remember(provider!.id, e.target.value)}
              >
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m === 'default' ? 'Default model' : m}
                  </option>
                ))}
              </select>
            </label>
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
          </div>
        </form>
        {(providerError || (providers && !provider?.available)) && (
          <div className="chat-setup">
            <p>
              {providerError ||
                provider?.detail ||
                'To get started, install Codex CLI and run codex login on the Factory host.'}
            </p>
            <button className="link" onClick={() => setReload((n) => n + 1)}>
              Refresh providers
            </button>
            <button className="link" onClick={() => openCanvas(factory.id)}>
              Open canvas
            </button>
          </div>
        )}
        {!thread && (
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
          {thread
            ? 'Start a new chat to switch providers. Follow-ups include recent messages and workspace context.'
            : 'Your model receives your message and workspace context. History stays on this host.'}
        </p>
      </div>
    </section>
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
