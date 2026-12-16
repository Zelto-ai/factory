import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type RefObject } from 'react'

type ModalProps = Omit<ComponentPropsWithoutRef<'dialog'>, 'open' | 'onCancel'> & {
  dialogRef?: RefObject<HTMLDialogElement | null>
  onDismiss: () => void
  dismissOnBackdrop?: boolean
}

export function Modal({
  dialogRef,
  onDismiss,
  dismissOnBackdrop = false,
  onClick,
  onKeyDown,
  ...props
}: ModalProps) {
  const localRef = useRef<HTMLDialogElement>(null)
  const ref = dialogRef ?? localRef
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [ref])

  return (
    <dialog
      {...props}
      ref={ref}
      onCancel={(event) => {
        event.preventDefault()
        onDismiss()
      }}
      onClick={(event) => {
        onClick?.(event)
        if (dismissOnBackdrop && !event.defaultPrevented && event.target === event.currentTarget)
          onDismiss()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        onKeyDown?.(event)
      }}
    />
  )
}
