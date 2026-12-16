import { useLayoutEffect } from 'react'
import { Popover, usePopover, usePopoverPosition } from './Popover'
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
  const popover = usePopover<HTMLDivElement>()
  const { surface: list, open, dismiss } = popover
  const { icon: Icon, description, label } = modes[value]
  usePopoverPosition(popover, { width: 338, prefersAbove: true, disabled, items: options.length })

  useLayoutEffect(() => {
    if (open && !disabled) list.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus()
  }, [open, disabled, list])

  return (
    <>
      <button
        {...popover.triggerProps}
        type="button"
        aria-label={name}
        aria-description={label + '. ' + description}
        aria-haspopup="listbox"
        className={'chat-mode' + (value.startsWith('auto_') ? ' automatic' : '')}
        title={label + ' · ' + description}
        disabled={disabled}
        onKeyDown={(event) => {
          if (popover.dismissOnEscape(event)) return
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
      <Popover
        state={popover}
        className="chat-permissions"
        role="listbox"
        aria-label={name}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Tab') {
            dismiss()
            return
          }
          event.preventDefault()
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
      </Popover>
    </>
  )
}
