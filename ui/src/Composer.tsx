import type { ComponentPropsWithRef, KeyboardEvent, ReactNode } from 'react'

export function ComposerInput({
  onEnter,
  onKeyDown,
  ...props
}: ComponentPropsWithRef<'textarea'> & { onEnter: (event: KeyboardEvent<HTMLTextAreaElement>) => void }) {
  return (
    <textarea
      {...props}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (
          event.defaultPrevented ||
          event.key !== 'Enter' ||
          event.shiftKey ||
          event.nativeEvent.isComposing
        )
          return
        event.preventDefault()
        onEnter(event)
      }}
    />
  )
}

export function ComposerActions({
  className,
  label,
  children,
}: {
  className: string
  label: string
  children: ReactNode
}) {
  return (
    <div className={className} role="group" aria-label={label}>
      {children}
    </div>
  )
}
