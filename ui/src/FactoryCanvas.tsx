import { useState, useCallback } from 'react'
import { ArrowUp, AtSign } from 'lucide-react'
import { Canvas, type CanvasComment } from './Canvas'
import { Chat } from './Chat'
import { useAuth } from './Auth'
import { useEditor } from './editor'
import './factory-canvas.css'

export function FactoryCanvas({
  inert,
  dirty,
  expand,
}: {
  inert: boolean
  dirty: (changed: boolean) => void
  expand: (id: string) => void
}) {
  const { user } = useAuth()
  const { factory, tool, panel } = useEditor()
  const [comments, attach] = useState<CanvasComment[]>([])
  const [thread, select] = useState<string>()
  const [expanded, show] = useState<boolean>()
  const [unsent, track] = useState(false)
  const report = useCallback(
    (value: boolean) => {
      dirty(value)
      track(value)
    },
    [dirty],
  )
  function ask(pins: CanvasComment[]) {
    attach((old) => [...new Map([...old, ...pins].map((c) => [c.id, c])).values()])
    show(true)
  }
  return (
    <div className="factory-surface" inert={inert}>
      <Canvas inert={inert} onAskAgent={ask} />
      {user.owner && factory.id && (
        <div
          className="canvas-agent"
          hidden={!!panel || !['select', 'pan'].includes(tool)}
          data-expanded={!!expanded}
        >
          {!expanded && (
            <button
              className="ask-factory"
              aria-label="Ask agent to change this factory"
              onClick={() => show(true)}
            >
              <img src="/assets/mark-dark.svg" alt="" />
              <span>
                {unsent
                  ? 'Continue draft…'
                  : thread
                    ? 'Continue with your agent…'
                    : 'Ask your agent to change this factory…'}
              </span>
              <AtSign />
              <ArrowUp />
            </button>
          )}
          {expanded !== undefined && (
            <div className="canvas-conversation" hidden={!expanded}>
              <Chat
                thread={thread}
                selectThread={(id) => {
                  if (!id && unsent && !window.confirm('Discard your unsent message?')) return
                  if (!id) attach([])
                  select(id)
                }}
                openCanvas={() => show(false)}
                canvas={{
                  expanded,
                  comments,
                  clear: (id) => attach((old) => (id ? old.filter((c) => c.id !== id) : [])),
                  minimize: () => show(false),
                  open: () => thread && expand(thread),
                  dirty: report,
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
