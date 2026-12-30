import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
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
  /** Adds a search field above the options. */
  searchable?: boolean
}

/** Lowercases a field label for use in a sentence, except names such as T3. */
export const inSentence = (label: string) => label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())

// Ignore case, accents and separators, so "clinic software" finds "clinic-software".
const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\p{M}\s._:/-]+/gu, '')
    .toLowerCase()

// Keep focus on the trigger, or on the search field when there is one. The top
// layer lets the same picker work inside a modal dialog and a scrolling inspector
// without portaling outside either one.
export function Select({
  label,
  value,
  options,
  onChange,
  disabled,
  placeholder = 'Choose an option',
  className = '',
  searchable = false,
}: Props) {
  const search = useRef({ text: '', time: 0 })
  const input = useRef<HTMLInputElement>(null)
  const [highlight, setHighlight] = useState<string>()
  const [query, setQuery] = useState('')
  const popover = usePopover<HTMLSpanElement>(() => {
    setHighlight(value)
    setQuery('')
    search.current = { text: '', time: 0 }
  })
  const { id, open, surface: list, dismiss } = popover
  const shown = searchable ? options.filter((option) => fold(option.label).includes(fold(query))) : options
  usePopoverPosition(popover, { minWidth: 180, maxHeight: 300, gap: 5, disabled, items: shown.length })
  const selected = options.find((option) => option.value === value)
  const available = shown.filter((option) => !option.disabled)
  const active = available.find((option) => option.value === highlight) ?? available[0]
  const activeId = active ? id + '-' + options.indexOf(active) : undefined

  useLayoutEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId])
  useLayoutEffect(() => {
    // On touch screens, wait for a tap before opening the keyboard over the options.
    if (open && !matchMedia('(pointer: coarse)').matches) input.current?.focus({ preventScroll: true })
  }, [open])

  function choose(option: SelectOption) {
    if (option.disabled) return
    dismiss()
    if (option.value !== value) onChange(option.value)
  }

  function keys(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return
    const typing = event.target === input.current
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const key = event.key
    const menu = list.current!
    const isOpen = menu.matches(':popover-open')
    if (key === 'Tab') {
      menu.hidePopover()
      return
    }
    if (key === 'Escape' && !isOpen) return
    if (typing && !['Enter', 'Escape', 'ArrowDown', 'ArrowUp'].includes(key)) return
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
    } else if (searchable && key.length === 1 && key !== ' ') {
      setQuery((text) => text + key)
      setHighlight(undefined)
    } else if (key.length === 1 && key !== ' ') {
      const now = performance.now()
      const text = (now - search.current.time < 700 ? search.current.text : '') + key.toLowerCase()
      search.current = { text, time: now }
      const match = available.find((option) => option.label.toLowerCase().startsWith(text))
      if (match) setHighlight(match.value)
    }
  }

  const items = shown.map((option) => (
    <span
      key={option.value}
      id={id + '-' + options.indexOf(option)}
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
  ))

  return (
    <>
      <button
        {...popover.triggerProps}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup={searchable ? 'dialog' : 'listbox'}
        aria-activedescendant={open && !searchable ? activeId : undefined}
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
        role={searchable ? 'dialog' : 'listbox'}
        aria-label={label}
        className={'factory-options' + (searchable ? ' searchable' : '')}
        onMouseDown={(event) => {
          if (event.target !== input.current) event.preventDefault()
        }}
        onClick={(event) => event.preventDefault()}
      >
        {searchable ? (
          <>
            <span className="factory-options-search">
              <Search aria-hidden="true" />
              <input
                ref={input}
                role="combobox"
                aria-label={'Search ' + inSentence(label)}
                aria-expanded={open}
                aria-controls={id + '-list'}
                aria-activedescendant={open ? activeId : undefined}
                autoComplete="off"
                placeholder="Search…"
                value={query}
                onKeyDown={keys}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setHighlight(undefined)
                }}
              />
            </span>
            <span id={id + '-list'} role="listbox" aria-label={label} className="factory-options-list">
              {items}
            </span>
            {!shown.length && (
              <span role="status" className="factory-options-empty">
                No matches
              </span>
            )}
          </>
        ) : (
          items
        )}
      </span>
    </>
  )
}
