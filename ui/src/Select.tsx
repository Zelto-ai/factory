import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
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
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLSpanElement>(null)
  const search = useRef({ text: '', time: 0 })
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState<string>()
  const selected = options.find((option) => option.value === value)
  const available = options.filter((option) => !option.disabled)
  const active = available.find((option) => option.value === highlight) ?? available[0]
  const activeId = active ? id + '-' + options.indexOf(active) : undefined

  useLayoutEffect(() => {
    if (!open) return
    const menu = list.current!
    if (trigger.current!.matches(':disabled')) {
      menu.hidePopover()
      return
    }
    function position() {
      const rect = trigger.current!.getBoundingClientRect()
      const view = window.visualViewport
      const left = (view?.offsetLeft ?? 0) + 8
      const top = (view?.offsetTop ?? 0) + 8
      const width = (view?.width ?? innerWidth) - 16
      const bottom = top + (view?.height ?? innerHeight) - 16
      const above = rect.top - top - 5
      const below = bottom - rect.bottom - 5
      const size = Math.min(width, Math.max(rect.width, 180))
      menu.style.width = size + 'px'
      menu.style.left = Math.max(left, Math.min(rect.left, left + width - size)) + 'px'
      menu.style.maxHeight = Math.min(300, Math.max(above, below)) + 'px'
      const y =
        menu.offsetHeight <= below || below >= above ? rect.bottom + 5 : rect.top - menu.offsetHeight - 5
      menu.style.top = Math.max(top, Math.min(y, bottom - menu.offsetHeight)) + 'px'
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    window.visualViewport?.addEventListener('resize', position)
    window.visualViewport?.addEventListener('scroll', position)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      window.visualViewport?.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('scroll', position)
    }
  }, [open, disabled, options.length])

  useLayoutEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId])

  function choose(option: SelectOption) {
    if (option.disabled) return
    list.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
    if (option.value !== value) onChange(option.value)
  }

  function keys(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const key = event.key
    if (key === 'Tab') {
      list.current?.hidePopover()
      return
    }
    if (key === 'Escape' && !open) return
    if (key.length > 1 && !['Enter', 'Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return
    event.stopPropagation()
    event.preventDefault()
    const menu = list.current!
    if (key === 'Escape') return menu.hidePopover()
    if (open && (key === 'Enter' || key === ' ')) {
      if (active) choose(active)
      return
    }
    if (!open) menu.showPopover()
    if (key === 'Home') setHighlight(available[0]?.value)
    else if (key === 'End') setHighlight(available.at(-1)?.value)
    else if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (open && active) {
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
        ref={trigger}
        type="button"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        aria-activedescendant={open ? activeId : undefined}
        disabled={disabled || !options.length}
        className={'factory-select ' + className}
        popoverTarget={id}
        onKeyDown={keys}
      >
        {selected?.icon}
        <span>{selected?.label ?? placeholder}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      <span
        ref={list}
        id={id}
        role="listbox"
        aria-label={label}
        popover="auto"
        className="factory-options"
        onBeforeToggle={(event) => {
          if (event.newState === 'open') {
            setHighlight(value)
            search.current = { text: '', time: 0 }
          }
          setOpen(event.newState === 'open')
        }}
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
