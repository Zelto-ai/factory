import { useRef, useState } from 'react'
import { ArrowRight, Files, FolderOpen } from 'lucide-react'
import { maxSelected, migrationDraft, scanWork } from './bringWorkScan'
import { useReloadDraft } from './drafts'
import './bring-work.css'

export function BringWork({ onDraft, onSkip }: { onDraft: (text: string) => void; onSkip: () => void }) {
  const filePicker = useRef<HTMLInputElement>(null)
  const folderPicker = useRef<HTMLInputElement>(null)
  const [notes, setNotes] = useState('')
  useReloadDraft(['bring-work-description'], notes, setNotes)
  const [scanning, setScanning] = useState(false)
  const [result, setResult] = useState<Awaited<ReturnType<typeof scanWork>>>()
  const [picked, setPicked] = useState<number[]>([])
  const choices = result?.candidates ?? []
  const draft = migrationDraft(
    choices.filter((_, i) => picked.includes(i)),
    notes,
  )

  async function inspect(input: HTMLInputElement) {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (!files.length) return
    setScanning(true)
    setPicked([])
    setResult(undefined)
    try {
      setResult(await scanWork(files))
    } finally {
      setScanning(false)
    }
  }

  return (
    <div className="bring-work">
      <p>Describe a routine or choose an automation. Review the draft in Chat before sending it.</p>
      <div className="bring-picker">
        <input
          hidden
          ref={filePicker}
          type="file"
          multiple
          accept=".yaml,.yml,.json,.sh,.bash,.zsh,.py,.js,.mjs,.cjs,.ts,.mts,.cts"
          onChange={(e) => void inspect(e.currentTarget)}
        />
        <input
          hidden
          ref={folderPicker}
          type="file"
          multiple
          {...{ webkitdirectory: '' }}
          onChange={(e) => void inspect(e.currentTarget)}
        />
        <button
          type="button"
          className="secondary"
          disabled={scanning}
          onClick={() => filePicker.current?.click()}
        >
          <Files />
          Choose files
        </button>
        <button
          type="button"
          className="secondary"
          disabled={scanning}
          onClick={() => folderPicker.current?.click()}
        >
          <FolderOpen />
          Choose folder
        </button>
      </div>
      <small>
        GitHub Actions, n8n, or scripts. Files stay on this device. Only selected labels, workflow details
        and your description go into the draft.
      </small>
      <div role="status">
        {scanning
          ? 'Checking files…'
          : result &&
            (choices.length
              ? picked.length + ' of ' + choices.length + ' selected'
              : 'No automations found. Try individual files or describe the routine below.')}
        {result?.truncated && ' Checked the first 100 candidate files. Try a smaller folder.'}
        {!!result?.skipped && ' Some files were unreadable or larger than 512 KB.'}
        {picked.length === maxSelected && ' Selection limit reached.'}
      </div>
      {!!choices.length && (
        <div className="bring-list" role="group" aria-label="Discovered automations">
          {choices.map(({ label, kind }, i) => (
            <label key={i}>
              <input
                type="checkbox"
                checked={picked.includes(i)}
                disabled={!picked.includes(i) && picked.length >= maxSelected}
                onChange={() =>
                  setPicked((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]))
                }
              />
              <span>
                {label}
                <small>{kind}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      <label>
        What does the workflow do?
        <textarea
          rows={3}
          maxLength={4000}
          placeholder="Every Monday, check Search Console and send page suggestions for review."
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        <small>Leave out passwords, API keys and customer data.</small>
      </label>
      <div className="bring-actions">
        <button type="button" onClick={onSkip}>
          Skip
        </button>
        <button
          type="button"
          className="primary"
          disabled={!draft || scanning}
          onClick={() => onDraft(draft)}
        >
          Continue in Chat
          <ArrowRight />
        </button>
      </div>
    </div>
  )
}
