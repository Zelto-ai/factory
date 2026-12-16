import type { KeyboardEvent, ReactNode } from 'react'

type Segment = {
  id: string
  content: ReactNode
  select: () => void
  disabled?: boolean
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
  )
  const current = buttons.findIndex((button) => button === event.target)
  if (current === -1) return
  event.preventDefault()
  if (event.key === 'Home') buttons[0].focus()
  else if (event.key === 'End') buttons[buttons.length - 1].focus()
  else {
    const offset = event.key === 'ArrowRight' ? 1 : -1
    buttons[(current + offset + buttons.length) % buttons.length].focus()
  }
}

export function SegmentedControl({
  label,
  className,
  selected,
  segments,
}: {
  label: string
  className: string
  selected: string
  segments: Segment[]
}) {
  return (
    <div className={className} role="group" aria-label={label} onKeyDown={moveFocus}>
      {segments.map(({ id, content, select, disabled }) => (
        <button key={id} type="button" aria-pressed={selected === id} disabled={disabled} onClick={select}>
          {content}
        </button>
      ))}
    </div>
  )
}
