import { useRef, useState, type ComponentProps } from 'react'
import { Braces } from 'lucide-react'
import { useEditor } from './editor'
import { useMetrics } from './metrics'
import './metric-input.css'

type Props = Omit<ComponentProps<'textarea'>, 'ref' | 'value' | 'onChange'> & {
  label: string
  value: string
  update: (text: string) => void
}

export function MetricInput({ label, value, update, ...props }: Props) {
  const { workspace } = useEditor()
  const field = useRef<HTMLTextAreaElement>(null)
  const [open, show] = useState(false)
  const { metrics, pending, error } = useMetrics(workspace.id, open)
  function insert(id: string) {
    const el = field.current!
    const token = '{{metrics.' + id + '}}'
    const start = el.selectionStart
    update(value.slice(0, start) + token + value.slice(el.selectionEnd))
    show(false)
    requestAnimationFrame(() => {
      if (field.current !== el) return
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }
  return (
    <div className="metric-input">
      <label>
        {label}
        <textarea {...props} ref={field} value={value} onChange={(e) => update(e.target.value)} />
      </label>
      <button
        className="subtle metric-insert"
        type="button"
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        <Braces size={14} /> Insert metric
      </button>
      {open && (
        <div className="metric-options">
          {error ? (
            <small role="alert">{error}</small>
          ) : pending ? (
            <small>Loading metrics…</small>
          ) : !metrics.length ? (
            <small>Add a metric to the canvas with the M shortcut to use its value here.</small>
          ) : (
            <>
              <small>The agent gets the latest value when it runs.</small>
              {metrics.map((m) => (
                <button type="button" key={m.id} onClick={() => insert(m.id)}>
                  <span>{m.id}</span>
                  <strong>{m.value.toLocaleString(undefined, { maximumSignificantDigits: 15 })}</strong>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}
