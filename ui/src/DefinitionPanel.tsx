import { useEffect, useState } from 'react'
import { Download, FileJson } from 'lucide-react'
import { request, type Config, type Workspace } from './api'
import { CopyText, Inspector, Submit } from './controls'
import { useEditor } from './editor'
import { describe } from './store'

export function DefinitionPanel() {
  const { workspace, snapshot, save, open, notify, dirty, busy } = useEditor()
  const [base] = useState(snapshot.config)
  const [initial] = useState(() => JSON.stringify(workspace, null, 2))
  const [text, setText] = useState(initial)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const edited = text !== initial
  useEffect(() => {
    dirty(edited)
    return () => dirty(false)
  }, [dirty, edited])

  async function apply(write: boolean) {
    setChecking(true)
    setError('')
    try {
      const replacement: Workspace = JSON.parse(text)
      if (replacement?.id !== workspace.id)
        throw Error('Keep the workspace ID ' + workspace.id + ' when editing.')
      const config: Config = {
        ...base,
        workspaces: base.workspaces.map((w) => (w.id === workspace.id ? replacement : w)),
      }
      if (!write) {
        await request({ action: 'validate', config })
        notify('Workspace definition is valid')
      } else if (await save(config, 'edit', base)) {
        dirty(false)
        open()
        notify('Saved workspace definition')
      }
    } catch (error) {
      setError(describe(error))
    } finally {
      setChecking(false)
    }
  }
  async function downloadSchema() {
    try {
      const schema = await request<unknown>({ action: 'schema' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([JSON.stringify(schema, null, 2)], { type: 'application/json' }),
      )
      link.download = 'factory.schema.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch (error) {
      setError(describe(error))
    }
  }
  return (
    <Inspector
      title="Workspace definition"
      icon={<FileJson />}
      actions={<CopyText label="Copy workspace JSON" value={text} />}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void apply(true)
        }}
      >
        <section>
          <p>
            Edit {workspace.name} as JSON. Saving updates its entry in the local YAML definition. Keep
            secrets out of this file.
          </p>
          <textarea
            className="definition"
            aria-label="Workspace JSON"
            rows={17}
            spellCheck={false}
            wrap="off"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setError('')
            }}
          />
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {snapshot.config !== base && (
            <p role="alert" className="warning">
              Configuration changed. Copy your edits and reopen this panel.
            </p>
          )}
          <div className="row">
            <button
              type="button"
              className="secondary"
              disabled={busy || checking}
              onClick={() => apply(false)}
            >
              Validate
            </button>
            <Submit disabled={snapshot.config !== base || !edited || checking}>Save definition</Submit>
          </div>
          <button type="button" className="link" onClick={downloadSchema}>
            <Download /> Download full configuration schema
          </button>
        </section>
      </form>
    </Inspector>
  )
}
