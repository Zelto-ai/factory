import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAuth } from './Auth'
import { useEditor } from './editor'

// Only checkpoint on document exit. Closing a form or confirming "Discard"
// unmounts it before pagehide, so deliberate navigation cannot revive a draft.
export function usePageDraft(
  scope: unknown[],
  read: () => string,
  restore: (text: string) => void,
  initial = '',
) {
  const key = JSON.stringify(['factory.draft.v1', ...scope])
  const latest = useRef({ read, restore, initial })
  useLayoutEffect(() => {
    latest.current = { read, restore, initial }
  })
  const clear = useCallback(() => {
    try {
      sessionStorage.removeItem(key)
    } catch {
      /* storage disabled */
    }
  }, [key])
  useLayoutEffect(() => {
    try {
      const raw = sessionStorage.getItem(key)
      if (raw) {
        clear()
        const saved = JSON.parse(raw)
        if (
          saved.initial === latest.current.initial &&
          typeof saved.text === 'string' &&
          saved.expires > Date.now()
        )
          latest.current.restore(saved.text)
      }
    } catch {
      /* Unavailable storage or invalid draft must not block editing. */
    }
    function save() {
      const { read, initial } = latest.current
      const text = read()
      if (text === initial) return clear()
      try {
        sessionStorage.setItem(key, JSON.stringify({ initial, text, expires: Date.now() + 86400000 }))
      } catch {
        /* keep the native unsaved changes warning as a fallback */
      }
    }
    window.addEventListener('pagehide', save)
    window.addEventListener('pageshow', clear)
    return () => {
      window.removeEventListener('pagehide', save)
      window.removeEventListener('pageshow', clear)
    }
  }, [key, clear])
  return clear
}

export function useReloadDraft(
  scope: unknown[],
  value: string,
  restore: (text: string) => void,
  initial = '',
) {
  const { user } = useAuth()
  const { workspace } = useEditor()
  return usePageDraft([user.id, workspace.id, ...scope], () => value, restore, initial)
}
