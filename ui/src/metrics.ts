import { useEffect, useRef, useState } from 'react'
import { request } from './api'
import { describe } from './store'

export type Metric = {
  id: string
  value: number
  previous?: number
  updated: number
  history: { value: number; at: number }[]
}
type Catalog = { metrics: Metric[] }
type Update = {
  operation: 'record' | 'increment'
  id: string
  value: number
  key: string
  createOnly?: boolean
}

// One poll per visible canvas, regardless of how many widgets it contains.
// Keep values across transient failures, but never across workspaces.
export function useMetrics(workspace: string, enabled = true) {
  const [data, setData] = useState<Catalog & { workspace: string; error: string }>()
  const sequence = useRef(0)
  const [revision, bump] = useState(0)
  const current = data?.workspace === workspace ? data : undefined
  useEffect(() => {
    if (!enabled || !workspace) return
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      const id = ++sequence.current
      try {
        const result = await request<Catalog>({
          action: 'metrics',
          workspace,
          request: { operation: 'list' },
        })
        if (id === sequence.current) setData({ workspace, metrics: result.metrics, error: '' })
      } catch (error) {
        if (id === sequence.current)
          setData((old) => ({
            workspace,
            metrics: old?.workspace === workspace ? old.metrics : [],
            error: describe(error),
          }))
      } finally {
        if (id === sequence.current && !document.hidden) timer = setTimeout(load, 5000)
      }
    }
    function check() {
      clearTimeout(timer)
      if (!document.hidden) void load()
    }
    check()
    document.addEventListener('visibilitychange', check)
    window.addEventListener('factory:metrics', check)
    return () => {
      sequence.current++
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('factory:metrics', check)
    }
  }, [workspace, enabled, revision])
  async function write(update: Update) {
    await request({ action: 'metrics', workspace, request: update })
    window.dispatchEvent(new Event('factory:metrics'))
  }
  return {
    metrics: current?.metrics ?? [],
    pending: !current && enabled,
    error: current?.error ?? '',
    refresh: () => bump((r) => r + 1),
    write,
  }
}
