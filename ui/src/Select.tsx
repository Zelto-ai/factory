import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { usePopover, usePopoverPosition } from './Popover'
import './select.css'

export type SelectOption = { value: string; label: string; icon?: ReactNode; disabled?: boolean }

type Props = {
  label: string
  value: string
  options: readonly SelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
  className?: string
}

// Keep focus on the trigger. The top layer lets the same picker work inside a
// modal dialog and a scrolling inspector without portaling outside either one.
export function Select({
  label,
  value,
  options,
  onChange,
  disabled,
  placeholder = 'Choose an option',
  className = '',
}: Props) {
  const search = useRef({ text: '', time: 0 })
  const [highlight, setHighlight] = useState<string>()
  const popover = usePopover<HTMLSpanElement>(() => {
    setHighlight(value)
    search.current = { text: '', time: 0 }
  })
  const { id, open, surface: list, dismiss } = popover
  usePopoverPosition(popover, { minWidth: 180, maxHeight: 300, gap: 5, disabled, items: options.length })
  const selected = options.find((option) => option.value === value)
  const available = options.filter((option) => !option.disabled)
  const active = available.find((option) => option.value === highlight) ?? available[0]
  const activeId = active ? id + '-' + options.indexOf(active) : undefined

  useLayoutEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId])

  function choose(option: SelectOption) {
    if (option.disabled) return
    dismiss()
    if (option.value !== value) onChange(option.value)
  }

  function keys(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const key = event.key
    const menu = list.current!
    const isOpen = menu.matches(':popover-open')
    if (key === 'Tab') {
      menu.hidePopover()
      return
    }
    if (key === 'Escape' && !isOpen) return
    if (key.length > 1 && !['Enter', 'Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return
    event.stopPropagation()
    event.preventDefault()
    if (key === 'Escape') return menu.hidePopover()
    if (isOpen && (key === 'Enter' || key === ' ')) {
      if (active) choose(active)
      return
    }
    if (!isOpen) menu.showPopover()
    if (key === 'Home') setHighlight(available[0]?.value)
    else if (key === 'End') setHighlight(available.at(-1)?.value)
    else if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (isOpen && active) {
        const index = available.indexOf(active) + (key === 'ArrowDown' ? 1 : -1)
        setHighlight(available[(index + available.length) % available.length].value)
      }
    } else if (key.length === 1 && key !== ' ') {
      const now = performance.now()
      const text = (now - search.current.time < 700 ? search.current.text : '') + key.toLowerCase()
      search.current = { text, time: now }
      const match = available.find((option) => option.label.toLowerCase().startsWith(text))
      if (match) setHighlight(match.value)
    }
  }

  return (
    <>
      <button
        {...popover.triggerProps}
        type="button"
        role="combobox"
        aria-label={label}
        aria-activedescendant={open ? activeId : undefined}
        disabled={disabled || !options.length}
        className={'factory-select ' + className}
        onKeyDown={keys}
      >
        {selected?.icon}
        <span>{selected?.label ?? placeholder}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      <span
        {...popover.surfaceProps}
        role="listbox"
        aria-label={label}
        className="factory-options"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => event.preventDefault()}
      >
        {options.map((option, index) => (
          <span
            key={option.value}
            id={id + '-' + index}
            role="option"
            aria-selected={option.value === value}
            aria-disabled={option.disabled}
            data-active={active === option}
            onPointerMove={(event) => {
              if (event.pointerType === 'mouse' && !option.disabled) setHighlight(option.value)
            }}
            onClick={() => choose(option)}
          >
            {option.icon}
            <span>{option.label}</span>
            {option.value === value && <Check aria-hidden="true" size={15} />}
          </span>
        ))}
      </span>
    </>
  )
}
