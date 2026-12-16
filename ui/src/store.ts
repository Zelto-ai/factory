import { useCallback, useEffect, useRef, useState } from 'react'
import { defaultAvatar, saveAvatar } from './avatars'
import { request, requestState, type Config, type Snapshot, type Work } from './api'

export function fingerprint(config: unknown) {
  // Serde may reorder metadata. Ignore object key order for undo snapshots.
  return JSON.stringify(config, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    )
  })
}

export const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function useFactory() {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [offline, setOffline] = useState('')
  const [notice, setNotice] = useState<{ message: string; error: boolean }>()
  const [busy, setBusy] = useState(false)
  const inflight = useRef(false)
  const serial = useRef(0)
  const etag = useRef<string | null>(null)
  const past = useRef<Config[]>([])
  const future = useRef<Config[]>([])
  const expected = useRef<string | undefined>(undefined)

  const notify = useCallback((message: string, error = false) => setNotice({ message, error }), [])
  useEffect(() => {
    if (!notice || notice.error) return
    const id = setTimeout(() => setNotice(undefined), 3400)
    return () => clearTimeout(id)
  }, [notice])

  const refresh = useCallback(async () => {
    const id = ++serial.current
    try {
      const response = await requestState(etag.current)
      if (id !== serial.current) return
      if (!response) {
        setOffline('')
        return
      }
      const next = response.snapshot
      const revision = fingerprint(next.config)
      // Associate validators only with accepted responses. A late pre-edit
      // poll must never cause a newer post-edit snapshot to be skipped.
      etag.current = response.etag
      // Undo must never overwrite edits from the CLI or another browser.
      if (expected.current !== revision) {
        past.current = []
        future.current = []
        expected.current = revision
      }
      setSnapshot((old) => {
        if (!old || fingerprint(old.config) !== revision) return next
        if (!response.etag && JSON.stringify(old) === JSON.stringify(next)) return old
        return { ...next, config: old.config }
      })
      setOffline('')
    } catch (error) {
      if (id === serial.current) setOffline(describe(error))
    }
  }, [])

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    // WebKit can open the editor before the new window becomes visible.
    // Always fetch its first snapshot, then pause polling while hidden.
    const poll = async (initial = false) => {
      if (!inflight.current && (initial || !document.hidden)) await refresh()
      if (!stopped) timer = setTimeout(poll, 2000)
    }
    const focus = () => {
      if (!inflight.current && !document.hidden) void refresh()
    }
    void poll(true)
    document.addEventListener('visibilitychange', focus)
    return () => {
      stopped = true
      serial.current++
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', focus)
    }
  }, [refresh])

  async function execute<T>(effect: () => Promise<T>): Promise<T | undefined> {
    if (inflight.current) {
      notify('Wait for the current action to finish.', true)
      return
    }
    inflight.current = true
    serial.current++
    setBusy(true)
    setNotice(undefined)
    try {
      return await effect()
    } catch (error) {
      notify(describe(error), true)
    } finally {
      await refresh()
      inflight.current = false
      setBusy(false)
    }
  }

  async function save(
    config: Config,
    operation: 'edit' | 'undo' | 'redo' = 'edit',
    base = snapshot?.config,
  ) {
    if (!base) return
    return execute(async () => {
      const saved = await request<{ config: Config }>({ action: 'save', base, config })
      if (operation === 'undo') {
        future.current.push(base)
        past.current.pop()
      } else {
        past.current = [...past.current.slice(-29), base]
        if (operation === 'redo') future.current.pop()
        else future.current = []
      }
      expected.current = fingerprint(saved.config)
      return true
    })
  }

  function clearHistory() {
    past.current = []
    future.current = []
  }

  function history(direction: 'undo' | 'redo') {
    const config = (direction === 'undo' ? past : future).current.at(-1)
    if (!config || !snapshot) return
    // Restoring an agent with no explicit avatar looks like creation to the server.
    // Keep its original fallback instead of assigning a new random appearance.
    const restored = structuredClone(config)
    for (const ws of restored.workspaces) {
      const current = snapshot.config.workspaces.find((w) => w.id === ws.id)
      const existing = new Set(current?.factories.flatMap((f) => f.agents.map((a) => a.id)))
      for (const factory of ws.factories) {
        for (const { id } of factory.agents) {
          if (!existing.has(id) && !factory.layout?.agentAvatars?.[id])
            saveAvatar(factory, id, defaultAvatar, { create: true })
        }
      }
    }
    return save(restored, direction)
  }

  return {
    snapshot,
    offline,
    refresh,
    busy,
    notice,
    notify,
    dismiss: () => setNotice(undefined),
    save,
    history,
    clearHistory,
    canUndo: !!past.current.length,
    canRedo: !!future.current.length,
    command: <T>(workspace: string, command: Work | { action: 'pause' | 'resume' }) =>
      execute(() => request<T>({ workspace, ...command })),
  }
}
