import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Icon } from './controls'

export function Snippet({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), 2500)
    return () => clearTimeout(timer)
  }, [status])
  return (
    <div className="agent-snippet">
      <pre>{value}</pre>
      <Icon
        label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            setStatus('Copied')
          } catch {
            setStatus('Select and copy manually')
          }
        }}
      >
        {status === 'Copied' ? <Check /> : <Copy />}
      </Icon>
      {status && <span role="status">{status}</span>}
    </div>
  )
}
