import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { ArrowLeft, Check, Copy, LoaderCircle, X } from 'lucide-react'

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
export function Submit({
  children,
  disabled = false,
  busy,
}: {
  children: ReactNode
  disabled?: boolean
  busy: boolean
}) {
  return (
    <button type="submit" className="primary" disabled={disabled || busy}>
      {busy && <LoaderCircle className="spin" />}
      {children}
    </button>
  )
}

export function CopyText({
  value,
  label = 'Copy',
  notify,
}: {
  value: string
  label?: string
  notify: (message: string, error?: boolean) => void
}) {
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
  onBack,
  onClose,
  children,
  actions,
}: {
  title: string
  titleEditor?: ReactNode
  icon: ReactNode
  onBack?: () => void
  onClose: () => void
  children: ReactNode
  actions?: ReactNode
}) {
  const head = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!head.current?.closest('aside')?.contains(document.activeElement))
      head.current?.focus({ preventScroll: true })
  }, [])
  return (
    <aside className="inspector" aria-label={title}>
      <div className="inspector-head">
        {onBack ? (
          <Icon label="Go back" onClick={onBack}>
            <ArrowLeft />
          </Icon>
        ) : (
          icon
        )}
        <h2 tabIndex={-1} ref={head} aria-label={titleEditor ? title : undefined}>
          {titleEditor ?? title}
        </h2>
        {actions}
        <Icon label="Close panel" onClick={onClose}>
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
