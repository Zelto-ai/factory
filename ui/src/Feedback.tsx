import type { ReactNode } from 'react'

export function EmptyState({
  icon,
  className = 'empty-list',
  children,
}: {
  icon?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <div className={className}>
      {icon}
      {children}
    </div>
  )
}

export function InlineNotice({
  tone,
  children,
  announce = tone === 'error' ? 'alert' : undefined,
}: {
  tone: 'error' | 'warning' | 'info'
  children: ReactNode
  announce?: 'alert' | 'status'
}) {
  return (
    <p className={tone === 'info' ? undefined : tone} role={announce}>
      {children}
    </p>
  )
}
