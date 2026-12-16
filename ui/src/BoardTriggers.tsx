import { useEffect, useState } from 'react'
import type { Board } from './api'
import { Submit } from './controls'
import { useEditor } from './editor'
import { Triggers } from './Triggers'

export function BoardTriggers({ board, initial }: { board: Board; initial: string }) {
  const { snapshot, workspace, save, open, dirty, notify, busy } = useEditor()
  const [base] = useState(snapshot.config)
  const [triggers, setTriggers] = useState(board.triggers ?? [])
  const changed = JSON.stringify(board.triggers ?? []) !== JSON.stringify(triggers)
  const stale = base !== snapshot.config
  useEffect(() => {
    dirty(changed)
    return () => dirty(false)
  }, [changed, dirty])

  async function submit() {
    const config = structuredClone(base)
    const target = config.workspaces
      .find((w) => w.id === workspace.id)
      ?.boards.find((b) => b.id === board.id)
    if (!target) return
    if (triggers.length) target.triggers = triggers
    else delete target.triggers
    if (await save(config, 'edit', base)) {
      dirty(false)
      notify('Saved triggers for ' + board.name)
      open({ kind: 'board', id: board.id })
    }
  }

  return (
    <form
      className="settings-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {stale && (
        <p role="alert" className="error">
          Configuration changed. Reopen this board before saving.
        </p>
      )}
      <Triggers
        owner={{ kind: 'board', id: board.id }}
        triggers={triggers}
        initial={initial}
        setTriggers={setTriggers}
      />
      <footer>
        <span className="meta">{board.id}</span>
        <Submit busy={busy} disabled={stale || !changed}>
          Save triggers
        </Submit>
      </footer>
    </form>
  )
}
