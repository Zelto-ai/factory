import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { request, type Config, type Workspace } from './api'
import { CopyText, Submit } from './controls'
import { useEditor } from './editor'
import { useViewer } from './Auth'
import { describe } from './store'

export function DefinitionPanel() {
  const [revision, reset] = useState(0)
  return <DefinitionEditor key={revision} reload={() => reset((n) => n + 1)} />
}

function DefinitionEditor({ reload }: { reload: () => void }) {
  const { workspace, snapshot, save, notify, dirty, busy } = useEditor()
  const viewer = useViewer(workspace.id)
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
        reload()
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
    <div className="setup-body settings-definition">
      <h1 tabIndex={-1}>Workspace definition</h1>
      <p>
        {viewer
          ? 'View the current JSON for ' + workspace.name + '.'
          : 'Edit ' +
            workspace.name +
            ' as JSON. Saving updates the local YAML file. Keep secrets out of this file.'}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!viewer && edited && snapshot.config === base && !checking) void apply(true)
        }}
      >
        <div className="definition-bar row">
          <strong>Workspace JSON</strong>
          <span>{edited ? 'Unsaved changes' : viewer ? 'Read only' : ''}</span>
          <CopyText label="Copy workspace JSON" value={text} notify={notify} />
        </div>
        <textarea
          className="definition"
          aria-label="Workspace JSON"
          rows={17}
          readOnly={viewer || checking}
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
            Configuration changed. {edited && 'Copy your edits before reloading.'}
            <button
              type="button"
              className="link"
              disabled={checking}
              onClick={() => {
                if (!edited || window.confirm('Discard your edits and reload the latest definition?'))
                  reload()
              }}
            >
              Reload definition
            </button>
          </p>
        )}
        {!viewer && (
          <div className="row definition-actions">
            <button
              type="button"
              className="secondary"
              disabled={busy || checking}
              onClick={() => apply(false)}
            >
              Validate
            </button>
            <Submit busy={busy} disabled={snapshot.config !== base || !edited || checking}>
              Save definition
            </Submit>
          </div>
        )}
        {!viewer && (
          <button type="button" className="link" onClick={downloadSchema}>
            <Download /> Download full configuration schema
          </button>
        )}
      </form>
    </div>
  )
}
