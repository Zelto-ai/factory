import { useReloadDraft } from './drafts'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useReactFlow, useViewport } from '@xyflow/react'
import { ArrowUp, Check, Pencil, RotateCcw, Sparkles, Trash2, X } from 'lucide-react'
import { useMentions } from './Mentions'
import { useAuth } from './Auth'
import { useEditor } from './editor'
import { Icon } from './controls'
import { stationName } from './Stations'
import { isCanvasComment, type CanvasComment, type Point } from './graph'
import './canvas-comments.css'

export type CommentFocus = { kind: 'new'; draft: CanvasComment } | { kind: 'list'; id?: string }
type Props = {
  comments: CanvasComment[]
  focus?: CommentFocus
  show: (next?: CommentFocus) => void
  moving: (key: string) => Point | undefined
  viewer: boolean
  onAskAgent?: (comments: CanvasComment[]) => void
}

function locate(c: CanvasComment, moving: Props['moving']) {
  if (!c.target) return { x: c.x, y: c.y }
  const origin = moving(c.target)
  return origin && { x: origin.x + c.x, y: origin.y + c.y }
}

function useTargetName() {
  const { graph } = useEditor()
  return (comment: CanvasComment) => {
    if (!comment.target) return 'Canvas'
    const node = graph.nodes.get(comment.target)
    if (!node) return 'Missing · ' + comment.target
    if (node.type === 'annotation' && node.annotation.type === 'metric') return node.annotation.label
    return node.type === 'annotation'
      ? node.annotation.type === 'pen'
        ? 'Drawing'
        : node.annotation.type === 'image'
          ? 'Image'
          : 'Note'
      : stationName(node)
  }
}

function Initials({ author }: { author: string }) {
  return (
    <span className="comment-face" aria-hidden="true">
      {author
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0])
        .join('')
        .toUpperCase() || '?'}
    </span>
  )
}

function Composer({
  draft,
  at,
  close,
}: {
  draft: CanvasComment
  at?: Point
  close: (saved: boolean) => void
}) {
  const { busy, change, snapshot, factory } = useEditor()
  const name = useTargetName()
  const flow = useReactFlow()
  const [base] = useState(snapshot.config)
  const [text, setText] = useState(draft.text)
  useReloadDraft(['canvas-comment', factory.id, draft.id], text, setText, draft.text)
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const mentions = useMentions(input, text, setText)
  const editing = !!draft.text
  const length = [...text.trim()].length
  const valid = length > 0 && length <= 4000
  const stale = base !== snapshot.config
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.querySelector('textarea')?.focus()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    const el = dialog.current!
    if (!at) {
      el.style.removeProperty('left')
      el.style.removeProperty('top')
      return
    }
    function reposition() {
      const { x, y } = flow.flowToScreenPosition(at!)
      const view = window.visualViewport
      const w = view?.width ?? innerWidth,
        h = view?.height ?? innerHeight
      const left = x + el.offsetWidth + 50 < w ? x + 41 : x - el.offsetWidth - 12
      el.style.left = (view?.offsetLeft || 0) + Math.max(8, Math.min(w - el.offsetWidth - 8, left)) + 'px'
      el.style.top = (view?.offsetTop || 0) + Math.max(8, Math.min(h - el.offsetHeight - 8, y - 40)) + 'px'
    }
    reposition()
    const observer = new ResizeObserver(reposition)
    observer.observe(el)
    window.addEventListener('resize', reposition)
    window.visualViewport?.addEventListener('resize', reposition)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', reposition)
      window.visualViewport?.removeEventListener('resize', reposition)
    }
  }, [at, flow, stale])
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || stale || !valid) return
    const ok = await change((factory) => {
      const layout = (factory.layout ??= {})
      const comments = (layout.comments ??= [])
      if (!Array.isArray(comments)) throw Error('Check the comments in your factory definition.')
      if (editing) {
        const entry = comments.find((c) => isCanvasComment(c) && c.id === draft.id)
        if (!entry) throw Error('This comment has changed. Reopen it to edit.')
        entry.text = text.trim()
      } else comments.push({ ...draft, text: text.trim(), created: Math.floor(Date.now() / 1000) })
    }, base)
    if (ok) close(true)
  }
  return (
    <dialog
      ref={dialog}
      data-anchored={!!at}
      aria-label={editing ? 'Edit comment' : 'Add comment'}
      className="canvas-comment-form panel"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy && !text.trim()) close(false)
      }}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close(false)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (
          !e.shiftKey &&
          !e.nativeEvent.isComposing &&
          e.key === 'Enter' &&
          e.target instanceof HTMLTextAreaElement
        ) {
          e.preventDefault()
          dialog.current?.querySelector('form')?.requestSubmit()
        }
      }}
    >
      <form onSubmit={submit}>
        <div className="pin-entry">
          <Initials author={draft.author} />
          <textarea
            ref={input}
            onKeyDown={mentions.key}
            aria-label="Comment"
            placeholder="Add a comment…"
            rows={1}
            value={text}
            {...mentions.fields}
          />
          <Icon label="Cancel" disabled={busy} onClick={() => close(false)}>
            <X />
          </Icon>
        </div>
        {stale && <p role="alert">The diagram changed. Copy your draft and reopen the comment.</p>}
        {mentions.list}
        <div className="pin-footer">
          {mentions.button}
          <span title={name(draft)}>{name(draft)}</span>
          {length > 3700 && (
            <small className={length > 4000 ? 'error' : ''}>{length.toLocaleString()} / 4,000</small>
          )}
          <button
            type="submit"
            className="pin-send"
            aria-label={editing ? 'Save changes' : 'Post comment'}
            title="Enter to send · Shift+Enter for a new line"
            disabled={busy || !valid || stale}
          >
            <ArrowUp />
          </button>
        </div>
      </form>
    </dialog>
  )
}

function Replies({ comment, viewer }: { comment: CanvasComment; viewer: boolean }) {
  const { user } = useAuth()
  const { change, busy, factory } = useEditor()
  const [text, set] = useState('')
  const [editing, edit] = useState<string>()
  useReloadDraft(['canvas-reply-edit', factory.id, comment.id], editing ?? '', (id) => {
    const reply = comment.replies?.find((r) => r.id === id)
    if (reply && !viewer && !comment.resolved) {
      set(reply.text)
      edit(id)
    }
  })
  const initial = comment.replies?.find((r) => r.id === editing)?.text ?? ''
  useReloadDraft(['canvas-reply', factory.id, comment.id, editing], text, set, initial)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !text.trim() || [...text.trim()].length > 4000) return
    const ok = await change((f) => {
      const root = f.layout?.comments?.find((c) => c?.id === comment.id)
      if (!root || root.resolved) throw Error('Reopen the comment before replying.')
      const replies = (root.replies ??= [])
      if (editing) {
        const r = replies.find((r) => r.id === editing)
        if (!r) throw Error('This reply no longer exists.')
        r.text = text.trim()
      } else
        replies.push({
          id: crypto.randomUUID(),
          text: text.trim(),
          author: [...user.name].slice(0, 128).join(''),
          created: Math.floor(Date.now() / 1000),
        })
    })
    if (ok) {
      set('')
      edit(undefined)
    }
  }
  return (
    <>
      {comment.replies?.map((r) => (
        <div key={r.id} className="comment-reply">
          <div className="row">
            <Initials author={r.author} />
            <strong>{r.author}</strong>
            <small>
              {new Date(r.created * 1000).toLocaleTimeString(undefined, {
                hour: 'numeric',
                minute: '2-digit',
              })}
            </small>
            {!viewer && !comment.resolved && (
              <Icon
                label="Edit reply"
                onClick={() => {
                  set(r.text)
                  edit(r.id)
                }}
              >
                <Pencil />
              </Icon>
            )}
          </div>
          <p>{r.text}</p>
        </div>
      ))}
      {!viewer && !comment.resolved && (
        <form className="pin-entry" onSubmit={submit}>
          <Initials author={user.name} />
          <textarea
            rows={1}
            placeholder="Reply…"
            aria-label="Reply to comment"
            value={text}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (!e.shiftKey && !e.nativeEvent.isComposing && e.key === 'Enter') {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}
          />
          {editing && (
            <Icon
              label="Cancel edit"
              onClick={() => {
                set('')
                edit(undefined)
              }}
            >
              <X />
            </Icon>
          )}
          <button
            className="pin-send"
            aria-label={editing ? 'Save reply' : 'Post reply'}
            disabled={busy || !text.trim() || [...text.trim()].length > 4000}
          >
            <ArrowUp />
          </button>
        </form>
      )}
      {[...text.trim()].length > 4000 && <small role="alert">Keep replies under 4,001 characters.</small>}
    </>
  )
}

function CommentList({
  comments,
  show,
  viewer,
  moving,
  onAskAgent,
  initial,
}: Props & { initial?: string }) {
  const { busy, change, factory } = useEditor()
  const flow = useReactFlow()
  const name = useTargetName()
  const panel = useRef<HTMLElement>(null)
  const [resolved, filter] = useState(false)
  const [selected, select] = useState(initial ? [initial] : [])
  const [editing, edit] = useState<CanvasComment>()
  useReloadDraft(['canvas-edit', factory.id, initial], editing?.id ?? '', (id) => {
    if (!viewer) edit(comments.find((c) => c.id === id && !c.resolved))
  })
  const { x, y, zoom } = useViewport()
  const chosenPin = comments.find((c) => c.id === initial && !c.resolved)
  const anchored = chosenPin && locate(chosenPin, moving)
  useLayoutEffect(() => {
    const el = panel.current
    if (!el || !anchored) {
      el?.removeAttribute('style')
      return
    }
    const parent = el.parentElement!
    function reposition() {
      const px = x + anchored!.x * zoom,
        py = y + anchored!.y * zoom
      const left = px + el!.offsetWidth + 48 < parent.clientWidth ? px + 40 : px - el!.offsetWidth - 12
      el!.style.left = Math.max(8, Math.min(parent.clientWidth - el!.offsetWidth - 8, left)) + 'px'
      el!.style.top = Math.max(8, Math.min(parent.clientHeight - el!.offsetHeight - 8, py - 38)) + 'px'
    }
    reposition()
    const observer = new ResizeObserver(reposition)
    observer.observe(el)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [anchored?.x, anchored?.y, x, y, zoom])
  const rows = comments
    .map((c, i) => ({ c, n: i + 1 }))
    .filter(({ c }) => c.resolved === resolved && (!anchored || c === chosenPin))
  const ids = new Set(selected)
  const chosen = comments.filter((c) => !c.resolved && ids.has(c.id))
  const open = comments.filter((c) => !c.resolved).length
  useLayoutEffect(() => {
    if (initial) panel.current?.querySelector('[data-current=true]')?.scrollIntoView({ block: 'nearest' })
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !editing && !document.querySelector('dialog[open]')) {
        e.preventDefault()
        show()
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [initial, show, editing])
  function reveal(c: CanvasComment) {
    const point = locate(c, moving)
    if (!point || !panel.current) return
    const width = panel.current.offsetWidth
    const canvasWidth = panel.current.parentElement!.clientWidth
    const zoom = Math.max(flow.getZoom(), 0.85)
    const narrow = canvasWidth < width + 180
    if (narrow) show()
    void flow.setCenter(point.x + (narrow ? 0 : width / (2 * zoom)), point.y, { zoom, duration: 180 })
  }
  async function update(c: CanvasComment, remove = false) {
    if (busy || (remove && !window.confirm('Delete this comment?'))) return
    const ok = await change((f) => {
      const source = f.layout?.comments
      const at = source?.findIndex((item) => isCanvasComment(item) && item.id === c.id)
      if (!source || at === undefined || at < 0) throw Error('This comment has changed. Reopen the list.')
      if (remove) source.splice(at, 1)
      else source[at].resolved = !c.resolved
    })
    if (ok) {
      select((old) => old.filter((id) => id !== c.id))
      if (remove && comments.length === 1) show()
      else if (initial) show({ kind: 'list' })
    }
  }
  return (
    <aside
      ref={panel}
      className={'canvas-comment-list panel' + (anchored ? ' floating-thread' : '')}
      aria-label="Diagram comments"
    >
      <div className="row apart">
        {anchored ? (
          <button className="link" onClick={() => show({ kind: 'list' })}>
            All comments
          </button>
        ) : (
          <h2>Comments</h2>
        )}
        <Icon label="Close comments" onClick={() => show()}>
          <X />
        </Icon>
      </div>
      {!anchored && (
        <div className="comment-filters" role="group" aria-label="Comment status">
          <button aria-pressed={!resolved} onClick={() => filter(false)}>
            Open <span>{open}</span>
          </button>
          <button aria-pressed={resolved} onClick={() => filter(true)}>
            Resolved <span>{comments.length - open}</span>
          </button>
        </div>
      )}
      <div className="comment-items">
        {!rows.length && <p>No {resolved ? 'resolved' : 'open'} comments.</p>}
        {rows.map(({ c, n }) => {
          const checked = ids.has(c.id)
          const when = new Date(c.created * 1000)
          return (
            <article key={c.id} data-current={c.id === initial} data-checked={checked}>
              <div className="row">
                {onAskAgent && !resolved && !anchored && (
                  <input
                    type="checkbox"
                    aria-label={'Select comment ' + n}
                    checked={checked}
                    onChange={() =>
                      select((old) => (checked ? old.filter((id) => id !== c.id) : [...old, c.id]))
                    }
                  />
                )}
                <button
                  className="comment-location"
                  title={name(c)}
                  aria-label={'Show comment ' + n + ' on canvas'}
                  disabled={!locate(c, moving)}
                  onClick={() => reveal(c)}
                >
                  <b>{n}</b>
                  <span>{name(c)}</span>
                </button>
                {!viewer && (
                  <>
                    <Icon label="Edit comment" disabled={busy} onClick={() => edit(c)}>
                      <Pencil />
                    </Icon>
                    <Icon
                      label={resolved ? 'Reopen comment' : 'Resolve comment'}
                      disabled={busy}
                      onClick={() => update(c)}
                    >
                      {resolved ? <RotateCcw /> : <Check />}
                    </Icon>
                    <Icon label="Delete comment" disabled={busy} onClick={() => update(c, true)}>
                      <Trash2 />
                    </Icon>
                  </>
                )}
              </div>

              <small>
                <Initials author={c.author} />
                <span>{c.author || 'Anonymous'}</span> ·{' '}
                {when.toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </small>
              <p>{c.text}</p>
              <Replies comment={c} viewer={viewer} />
            </article>
          )
        })}
      </div>
      {onAskAgent && !resolved && !!open && (
        <div className="comment-handoff row apart">
          <span>{chosen.length} selected</span>
          <button
            className="primary"
            disabled={!chosen.length || busy}
            onClick={() => {
              show()
              onAskAgent(chosen)
            }}
          >
            <Sparkles />
            Ask agent
          </button>
        </div>
      )}
      {editing && !viewer && (
        <Composer draft={editing} at={locate(editing, moving)} close={() => edit(undefined)} />
      )}
    </aside>
  )
}

export function CanvasComments(props: Props) {
  const { comments, focus, show, moving, viewer } = props
  const { zoom, x, y } = useViewport()
  const { busy, change, snapshot, factory } = useEditor()
  const flow = useReactFlow()
  // A new pin gets a random ID, so reopen it at its original coordinates.
  useReloadDraft(
    ['canvas-comment-focus', factory.id, viewer],
    focus ? JSON.stringify(focus) : '',
    (raw) => {
      if (viewer) return
      const saved = JSON.parse(raw)
      if (
        saved?.kind === 'new' &&
        isCanvasComment({ ...saved.draft, text: 'Draft' }) &&
        saved.draft?.text === ''
      )
        show(saved)
      else if (saved?.kind === 'list' && (!saved.id || comments.some((c) => c.id === saved.id))) show(saved)
    },
  )
  const [drag, setDrag] = useState<{
    id: string
    start: Point
    delta: Point
    base: typeof snapshot.config
  }>()
  const suppress = useRef(false)
  const draft = focus?.kind === 'new' && !viewer ? focus.draft : undefined
  const active = focus?.kind === 'list' ? focus.id : undefined
  function pin(c: CanvasComment, n: number) {
    const at = locate(c, moving)
    if (!at || c.resolved) return null
    const delta = drag?.id === c.id ? drag.delta : { x: 0, y: 0 }
    return (
      <button
        key={c.id}
        type="button"
        className="canvas-comment-pin"
        title={c.text}
        disabled={c === draft}
        aria-label={'Comment ' + n}
        aria-pressed={c.id === active}
        style={{
          left: x + at.x * zoom + delta.x,
          top: y + at.y * zoom + delta.y,
          touchAction: 'none',
          cursor: viewer ? 'pointer' : 'grab',
        }}
        onPointerDown={(e) => {
          suppress.current = false
          if (viewer || busy || e.button !== 0 || !e.isPrimary) return
          e.currentTarget.setPointerCapture(e.pointerId)
          setDrag({
            id: c.id,
            start: { x: e.clientX, y: e.clientY },
            delta: { x: 0, y: 0 },
            base: snapshot.config,
          })
        }}
        onPointerMove={(e) => {
          if (drag?.id !== c.id || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          const dx = e.clientX - drag.start.x,
            dy = e.clientY - drag.start.y
          if (!suppress.current && Math.hypot(dx, dy) < 5) return
          suppress.current = true
          setDrag({ ...drag, delta: { x: dx, y: dy } })
        }}
        onPointerCancel={() => setDrag(undefined)}
        onPointerUp={(e) => {
          setDrag(undefined)
          if (!suppress.current || !drag || viewer || busy) return
          const surface = e.currentTarget.closest('.canvas')
          const node = document
            .elementsFromPoint(e.clientX, e.clientY)
            .find((el) => el.classList.contains('react-flow__node') && surface?.contains(el))
          const key = node?.getAttribute('data-id') ?? undefined
          const origin = key ? moving(key) : undefined
          const point = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
          void change((f) => {
            const entry = f.layout?.comments?.find((v) => v?.id === c.id)
            if (!entry) throw Error('This comment is no longer available.')
            entry.x = Math.round(point.x - (origin?.x || 0))
            entry.y = Math.round(point.y - (origin?.y || 0))
            if (key && origin) entry.target = key
            else delete entry.target
          }, drag.base)
        }}
        onClick={(e) => {
          if (!suppress.current || !e.detail) show(active === c.id ? undefined : { kind: 'list', id: c.id })
          suppress.current = false
        }}
      >
        <Initials author={c.author} />
      </button>
    )
  }
  return (
    <>
      {comments.map((c, i) => pin(c, i + 1))}
      {draft && pin(draft, comments.length + 1)}
      {draft && <Composer draft={draft} at={locate(draft, moving)} close={() => show()} />}
      {focus?.kind === 'list' && <CommentList key={active} {...props} initial={active} />}
    </>
  )
}
