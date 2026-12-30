import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type ToggleEvent,
} from 'react'

export function usePopover<Surface extends HTMLElement>(onBeforeOpen?: () => void) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const surface = useRef<Surface>(null)
  const [open, setOpen] = useState(false)

  function dismiss(restoreFocus = true) {
    surface.current?.hidePopover()
    setOpen(false)
    if (restoreFocus) trigger.current?.focus({ preventScroll: true })
  }
  function dismissOnEscape(event: KeyboardEvent<HTMLElement>) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return false
    event.preventDefault()
    event.stopPropagation()
    dismiss()
    return true
  }

  return {
    id,
    trigger,
    surface,
    open,
    triggerProps: {
      ref: trigger,
      popoverTarget: id,
      'aria-controls': id,
      'aria-expanded': open,
      onKeyDown: dismissOnEscape,
    },
    surfaceProps: {
      id,
      ref: surface,
      popover: 'auto' as const,
      onBeforeToggle(event: ToggleEvent<Surface>) {
        if (event.newState === 'open') onBeforeOpen?.()
      },
      onToggle(event: ToggleEvent<Surface>) {
        setOpen(event.newState === 'open')
      },
    },
    dismiss,
    dismissOnEscape,
  }
}

type PopoverState<Surface extends HTMLElement> = ReturnType<typeof usePopover<Surface>>

export function Popover({
  state,
  onKeyDown,
  onToggle,
  ...props
}: ComponentPropsWithoutRef<'div'> & { state: PopoverState<HTMLDivElement> }) {
  return (
    <div
      {...props}
      {...state.surfaceProps}
      onToggle={(event) => {
        state.surfaceProps.onToggle(event)
        onToggle?.(event)
      }}
      onKeyDown={(event) => {
        if (!state.dismissOnEscape(event)) onKeyDown?.(event)
      }}
    />
  )
}

export function usePopoverPosition<Surface extends HTMLElement>(
  { trigger, surface, open }: PopoverState<Surface>,
  {
    width,
    minWidth = 0,
    maxHeight = Infinity,
    prefersAbove = false,
    gap = 7,
    disabled,
    items,
  }: {
    width?: number
    minWidth?: number
    maxHeight?: number
    prefersAbove?: boolean
    gap?: number
    disabled?: boolean
    items?: number
  },
) {
  const side = useRef<'above' | 'below'>(undefined)
  useLayoutEffect(() => {
    const button = trigger.current
    const menu = surface.current
    if (!open) side.current = undefined
    if (!open || !button || !menu) return
    if (disabled || button.matches(':disabled')) {
      menu.hidePopover()
      return
    }
    const viewport = window.visualViewport
    function position() {
      if (!button || !menu) return
      const rect = button.getBoundingClientRect()
      const left = (viewport?.offsetLeft ?? 0) + 8
      const top = (viewport?.offsetTop ?? 0) + 8
      const right = left + (viewport?.width ?? innerWidth) - 16
      const bottom = top + (viewport?.height ?? innerHeight) - 16
      const above = rect.top - top - gap
      const below = bottom - rect.bottom - gap
      const size = Math.min(right - left, width ?? Math.max(minWidth, rect.width))
      menu.style.width = size + 'px'
      menu.style.left = Math.max(left, Math.min(rect.left, right - size)) + 'px'
      menu.style.maxHeight = Math.max(0, Math.min(maxHeight, bottom - top, Math.max(above, below))) + 'px'
      const height = menu.offsetHeight
      // Stay on the same side while it fits, so filtering a list does not move it across the trigger.
      const fits = side.current && height <= (side.current === 'above' ? above : below)
      const useAbove = fits
        ? side.current === 'above'
        : prefersAbove
          ? height <= above || above >= below
          : height > below && above > below
      side.current = useAbove ? 'above' : 'below'
      const y = useAbove ? rect.top - height - gap : rect.bottom + gap
      menu.style.top = Math.max(top, Math.min(y, bottom - height)) + 'px'
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
    }
  }, [trigger, surface, open, width, minWidth, maxHeight, prefersAbove, gap, disabled, items])
}
