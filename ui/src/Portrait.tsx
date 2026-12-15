import { useState, type ReactNode } from 'react'

/** Render only same-origin authenticated portraits. Fall back on revoked or stale revisions. */
export function Portrait({
  id,
  picture,
  workspace = '-',
  children,
}: {
  id: string
  picture?: string | null
  workspace?: string
  children: ReactNode
}) {
  const [failed, setFailed] = useState('')
  if (!picture || !/^[a-f0-9]{64}$/.test(picture) || !/^[a-f0-9]{64}$/.test(id)) return children
  const url = '/api/v1/pictures/' + encodeURIComponent(workspace) + '/' + id + '/' + picture
  if (failed === url) return children
  return <img className="portrait" src={url} alt="" onError={() => setFailed(url)} />
}
