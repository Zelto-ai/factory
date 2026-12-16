import { useId, type ReactNode } from 'react'

type FieldAttributes = {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
}

export function FormField({
  label,
  help,
  error,
  children,
}: {
  label: string
  help?: ReactNode
  error?: string
  children: (attributes: FieldAttributes) => ReactNode
}) {
  const id = useId()
  const helpId = help ? id + '-help' : undefined
  const errorId = error ? id + '-error' : undefined
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        'aria-describedby': [helpId, errorId].filter(Boolean).join(' ') || undefined,
        'aria-invalid': error ? true : undefined,
      })}
      {help && <small id={helpId}>{help}</small>}
      {error && (
        <small id={errorId} className="error" role="alert">
          {error}
        </small>
      )}
    </div>
  )
}
