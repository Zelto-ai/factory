import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ClipboardList, LockKeyhole, PenLine, ShieldCheck } from 'lucide-react'
import type { ChatPermission } from './chat-api'

const modes = {
  plan_only: {
    label: 'Plan only',
    icon: ClipboardList,
    description: 'Get advice without making changes.',
  },
  ask_first: {
    label: 'Ask first',
    icon: LockKeyhole,
    description: 'Review every change before saving.',
  },
  auto_accept_edits: {
    label: 'Auto-accept edits',
    icon: PenLine,
    description: 'Save renames. Review everything else.',
  },
  auto_apply: {
    label: 'Auto-apply',
    icon: ShieldCheck,
    description: 'Save eligible changes automatically. Protected changes still need approval.',
  },
} satisfies Record<ChatPermission, { label: string; icon: typeof Check; description: string }>

export function PermissionPicker({
  value,
  choose,
  disabled,
}: {
  value: ChatPermission
  choose: (mode: ChatPermission) => void
  disabled: boolean
}) {
  return (
    <ModePicker modes={modes} value={value} choose={choose} disabled={disabled} name="Edit permissions" />
  )
}

export function ModePicker<T extends string>({
  modes,
  value,
  choose,
  name,
  disabled = false,
  supported,
}: {
  modes: Record<T, { label: string; icon: typeof Check; description: string }>
  value: T
  choose: (value: T) => void
  name: string
  disabled?: boolean
  supported?: string[]
}) {
  const options = (Object.keys(modes) as T[]).filter((key) => !supported?.length || supported.includes(key))
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const { icon: Icon, description, label } = modes[value]

  // Measure after the native popover enters the top layer. Before toggle its height is zero.
  useLayoutEffect(() => {
    if (!open) return
    const menu = list.current!
    if (disabled) {
      menu.hidePopover()
      return
    }
    function position() {
      const rect = trigger.current!.getBoundingClientRect()
      const view = window.visualViewport
      const left = (view?.offsetLeft ?? 0) + 8
      const top = (view?.offsetTop ?? 0) + 8
      const width = (view?.width ?? innerWidth) - 16
      const height = (view?.height ?? innerHeight) - 16
      const size = Math.min(338, width)
      menu.style.width = size + 'px'
      menu.style.left = Math.max(left, Math.min(rect.left, left + width - size)) + 'px'
      const above = rect.top - top - 7
      const below = top + height - rect.bottom - 7
      // A phone keyboard or the canvas tray can leave less than a full menu on both sides.
      menu.style.maxHeight = Math.min(height, Math.max(above, below)) + 'px'
      const y =
        menu.offsetHeight <= above || above >= below ? rect.top - menu.offsetHeight - 7 : rect.bottom + 7
      menu.style.top = Math.max(top, Math.min(y, top + height - menu.offsetHeight)) + 'px'
    }
    position()
    menu.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus()
    window.addEventListener('resize', position)
    window.visualViewport?.addEventListener('resize', position)
    window.visualViewport?.addEventListener('scroll', position)
    return () => {
      window.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('scroll', position)
    }
  }, [open, disabled])

  function dismiss() {
    setOpen(false)
    list.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={name}
        aria-description={label + '. ' + description}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={id}
        popoverTarget={id}
        className={'chat-mode' + (value.startsWith('auto_') ? ' automatic' : '')}
        title={label + ' · ' + description}
        disabled={disabled}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            list.current?.showPopover()
          }
        }}
      >
        <Icon />
        <span>{label}</span>
        <ChevronDown />
      </button>
      <div
        id={id}
        ref={list}
        className="chat-permissions"
        popover="auto"
        role="listbox"
        aria-label={name}
        onToggle={(event) => setOpen(event.newState === 'open')}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Tab') {
            dismiss()
            return
          }
          event.preventDefault()
          if (event.key === 'Escape') return dismiss()
          const rows = Array.from(event.currentTarget.querySelectorAll('button'))
          const current = rows.indexOf(document.activeElement as HTMLButtonElement)
          if (event.key === 'Enter' || event.key === ' ') return rows[current]?.click()
          const next = {
            ArrowDown: (current + 1) % rows.length,
            ArrowUp: (current + rows.length - 1) % rows.length,
            Home: 0,
            End: rows.length - 1,
          }[event.key]
          if (next !== undefined) rows[next].focus()
        }}
      >
        {options.map((mode) => {
          const { icon: OptionIcon, label, description } = modes[mode]
          return (
            <button
              key={mode}
              role="option"
              type="button"
              tabIndex={-1}
              aria-selected={value === mode}
              aria-label={label}
              aria-description={description}
              onClick={() => {
                choose(mode)
                dismiss()
              }}
            >
              <OptionIcon />
              <span>
                <strong>{label}</strong>
                <small>{description}</small>
              </span>
              {value === mode && <Check />}
            </button>
          )
        })}
      </div>
    </>
  )
}
