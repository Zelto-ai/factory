import { useRef, useState, type ReactNode } from 'react'
import {
  AtSign,
  Bold,
  Code,
  ImagePlus,
  Italic,
  Link2,
  List,
  Quote,
  SendHorizontal,
  Smile,
  Strikethrough,
  Type,
  X,
  ClipboardCheck,
} from 'lucide-react'
import { useEditor } from './editor'
import { useReloadDraft } from './drafts'
import { useAuth, useViewer } from './Auth'
import { Icon } from './controls'
import { ComposerActions, ComposerInput } from './Composer'
import { importImage } from './image'
import { discuss } from './discussion'
import { describe } from './store'
export const emoji = [
  '👍',
  '❤️',
  '👀',
  '✅',
  '🎉',
  '🙌',
  '🚀',
  '🔥',
  '🙏',
  '😂',
  '💡',
  '💯',
  '🤔',
  '👏',
  '✨',
  '🫡',
]

export function RichText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  const pattern =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_|~~[^~\n]+~~|https?:\/\/[^\s<>]+|@[\w.-]+|^> [^\n]+)/gm
  let at = 0
  for (const m of text.matchAll(pattern)) {
    const i = m.index,
      v = m[0]
    parts.push(text.slice(at, i))
    parts.push(
      v.startsWith('http') ? (
        <a key={i} href={v} target="_blank" rel="noreferrer">
          {v}
        </a>
      ) : v.startsWith('@') ? (
        <mark key={i}>{v}</mark>
      ) : v.startsWith('> ') ? (
        <span key={i} className="msg-quote">
          {v.slice(2)}
        </span>
      ) : v.startsWith('*') ? (
        <b key={i}>{v.replace(/^\*+|\*+$/g, '')}</b>
      ) : v.startsWith('_') ? (
        <i key={i}>{v.slice(1, -1)}</i>
      ) : v.startsWith('~') ? (
        <s key={i}>{v.slice(2, -2)}</s>
      ) : (
        <code key={i}>{v.slice(1, -1)}</code>
      ),
    )
    at = i + v.length
  }
  return (
    <div className="msg-text">
      {parts}
      {text.slice(at)}
    </div>
  )
}
type Draft = { text: string; image?: string; task?: string; key: string }
export type Drafts = Map<string, Draft>
export function MessageComposer({
  board,
  thread,
  done,
  drafts,
  members,
}: {
  board: string
  thread?: number
  done: () => void
  drafts: Drafts
  members: { id: string; name: string }[]
}) {
  const { workspace, tasks, notify } = useEditor()
  const viewer = useViewer(workspace.id)
  const { user } = useAuth()
  const key = JSON.stringify([workspace.id, user.id, board, thread])
  const [draft, setDraft] = useState<Draft>(() => drafts.get(key) || { text: '', key: crypto.randomUUID() })
  const clearDraft = useReloadDraft(
    ['message', board, thread],
    draft.text ? JSON.stringify({ text: draft.text, key: draft.image ? undefined : draft.key }) : '',
    (raw) => {
      if (viewer || drafts.has(key)) return
      const saved = JSON.parse(raw)
      if (typeof saved.text !== 'string') return
      const restored = { text: saved.text, key: saved.key ?? crypto.randomUUID() }
      drafts.set(key, restored)
      setDraft(restored)
    },
  )
  const [busy, pending] = useState(false)
  const [menu, popup] = useState('')
  const [format, show] = useState(!thread)
  const input = useRef<HTMLTextAreaElement>(null),
    file = useRef<HTMLInputElement>(null)
  const name = workspace.boards.find((b) => b.id === board)?.name || board
  const items = tasks.filter((t) => t.board === board)
  if (viewer) return <div className="room-readonly">Read only · You can follow this conversation.</div>
  function update(change: Partial<Draft>) {
    const next = { ...draft, ...change, key: crypto.randomUUID() }
    drafts.set(key, next)
    setDraft(next)
  }
  function insert(left: string, right = '', placeholder = '') {
    const el = input.current!
    const { selectionStart: a, selectionEnd: b } = el
    const str = draft.text.slice(a, b) || placeholder
    update({ text: draft.text.slice(0, a) + left + str + right + draft.text.slice(b) })
    popup('')
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(a + left.length, a + left.length + str.length)
    })
  }
  async function attach(item?: File) {
    if (!item || busy) return
    pending(true)
    try {
      update({ image: (await importImage(item)).src })
    } catch (e) {
      notify(describe(e), true)
    } finally {
      pending(false)
    }
  }
  async function send() {
    if (busy || (!draft.text.trim() && !draft.image)) return
    pending(true)
    try {
      await discuss(workspace.id, { operation: 'post', board, thread, ...draft, text: draft.text.trim() })
      clearDraft()
      drafts.delete(key)
      setDraft({ text: '', key: crypto.randomUUID() })
      popup('')
      done()
      requestAnimationFrame(() => input.current?.focus())
    } catch (e) {
      notify(describe(e), true)
    } finally {
      pending(false)
    }
  }
  const toggle = (m: string) => popup(m === menu ? '' : m)
  const label = thread ? 'Reply in thread' : 'Message #' + name
  return (
    <fieldset
      className="room-compose"
      disabled={busy}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        void attach(e.dataTransfer.files[0])
      }}
    >
      {format && (
        <div className="compose-format">
          <Icon label="Bold" onClick={() => insert('*', '*', 'bold')}>
            <Bold />
          </Icon>
          <Icon label="Italic" onClick={() => insert('_', '_', 'italic')}>
            <Italic />
          </Icon>
          <Icon label="Strikethrough" onClick={() => insert('~~', '~~', 'text')}>
            <Strikethrough />
          </Icon>
          <i />
          <Icon label="Insert link" onClick={() => insert('', '', 'https://')}>
            <Link2 />
          </Icon>
          <Icon label="Bullet list" onClick={() => insert('• ')}>
            <List />
          </Icon>
          <Icon label="Quote" onClick={() => insert('> ')}>
            <Quote />
          </Icon>
          <i />
          <Icon label="Inline code" onClick={() => insert('`', '`', 'code')}>
            <Code />
          </Icon>
        </div>
      )}
      <ComposerInput
        aria-label={label}
        placeholder={label}
        rows={Math.min(6, draft.text.split('\n').length)}
        value={draft.text}
        ref={input}
        onEnter={() => void send()}
        onChange={(e) => update({ text: e.target.value })}
        onPaste={(e) => {
          const f = e.clipboardData.files[0]
          if (f) {
            e.preventDefault()
            void attach(f)
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && menu) {
            e.stopPropagation()
            popup('')
          }
          if ((e.metaKey || e.ctrlKey) && ['b', 'i'].includes(e.key)) {
            e.preventDefault()
            const m = e.key === 'b' ? '*' : '_'
            insert(m, m)
          }
        }}
      />
      {draft.image && (
        <button className="draft-file" onClick={() => update({ image: undefined })}>
          <img src={draft.image} alt="Remove image" />
          <X />
        </button>
      )}
      {draft.task && (
        <button className="draft-file" onClick={() => update({ task: undefined })}>
          <ClipboardCheck />
          {items.find((t) => t.id === draft.task)?.input.slice(0, 50)}
          <X />
        </button>
      )}
      <ComposerActions className="compose-tools" label="Message composer actions">
        <input
          ref={file}
          hidden
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            void attach(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <Icon label="Attach image" onClick={() => file.current?.click()}>
          <ImagePlus />
        </Icon>
        <Icon label="Formatting" aria-pressed={format} onClick={() => show(!format)}>
          <Type />
        </Icon>
        <Icon label="Insert emoji" onClick={() => toggle('emoji')}>
          <Smile />
        </Icon>
        <Icon label="Mention teammate" onClick={() => toggle('member')}>
          <AtSign />
        </Icon>
        <Icon label="Link task" onClick={() => toggle('task')}>
          <ClipboardCheck />
        </Icon>
        <Icon
          className="room-send"
          label={thread ? 'Send reply' : 'Send message'}
          disabled={!draft.text.trim() && !draft.image}
          onClick={send}
        >
          <SendHorizontal />
        </Icon>
      </ComposerActions>
      {menu && (
        <div className={'room-pop ' + menu}>
          {menu === 'emoji' ? (
            emoji.map((e) => (
              <button key={e} onClick={() => insert(e)}>
                {e}
              </button>
            ))
          ) : menu === 'member' ? (
            members.map((m) => (
              <button key={m.id} onClick={() => insert('@' + m.name.replace(/\s+/g, '.') + ' ')}>
                {m.name}
              </button>
            ))
          ) : items.length ? (
            items.map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  update({ task: t.id })
                  popup('')
                }}
              >
                {t.input.slice(0, 80)}
              </button>
            ))
          ) : (
            <small>No tasks in this channel yet.</small>
          )}
        </div>
      )}
    </fieldset>
  )
}
