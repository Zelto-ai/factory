import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { ArrowLeft, Check, Copy, LoaderCircle, X } from 'lucide-react'
import { useEditor, type Panel } from './editor'

export function Icon({
  label,
  children,
  className = '',
  ...props
}: { label: string; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-label={label} title={label} className={'icon ' + className} {...props}>
      {children}
    </button>
  )
}
export function Submit({ children, disabled = false }: { children: ReactNode; disabled?: boolean }) {
  const { busy } = useEditor()
  return (
    <button type="submit" className="primary" disabled={disabled || busy}>
      {busy && <LoaderCircle className="spin" />}
      {children}
    </button>
  )
}

export function CopyText({ value, label = 'Copy' }: { value: string; label?: string }) {
  const { notify } = useEditor()
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      notify('Copied to clipboard')
    } catch {
      notify('Could not copy. Select the text and copy it manually.', true)
    }
  }
  return (
    <Icon label={label} onClick={copy}>
      <Copy />
    </Icon>
  )
}

export function Toggle({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  hint?: string
  disabled?: boolean
}) {
  return (
    <label className="toggle">
      <input
        type="checkbox"
        role="switch"
        disabled={disabled}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  )
}

export function Inspector({
  title,
  titleEditor,
  icon,
  back,
  children,
  actions,
}: {
  title: string
  titleEditor?: ReactNode
  icon: ReactNode
  back?: Panel
  children: ReactNode
  actions?: ReactNode
}) {
  const { open } = useEditor()
  const head = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!head.current?.closest('aside')?.contains(document.activeElement))
      head.current?.focus({ preventScroll: true })
  }, [])
  return (
    <aside className="inspector" aria-label={title}>
      <div className="inspector-head">
        {back ? (
          <Icon label="Go back" onClick={() => open(back)}>
            <ArrowLeft />
          </Icon>
        ) : (
          icon
        )}
        <h2 tabIndex={-1} ref={head} aria-label={titleEditor ? title : undefined}>
          {titleEditor ?? title}
        </h2>
        {actions}
        <Icon label="Close panel" onClick={() => open()}>
          <X />
        </Icon>
      </div>
      <div className="panel-body">{children}</div>
    </aside>
  )
}

export function CheckRow({ label, on, action }: { label: string; on: boolean; action: () => void }) {
  return (
    <button type="button" className="check-row" aria-pressed={on} onClick={action}>
      <span className="check-cell">{on && <Check />}</span>
      <span>{label}</span>
    </button>
  )
}
