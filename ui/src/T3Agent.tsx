import { useEffect, useState } from 'react'
import { ReasoningEffort } from './ReasoningEffort'
import { Toggle } from './controls'
import { ModePicker } from './PermissionPicker'
import { LockKeyhole, PenLine, ShieldCheck, ShieldOff } from 'lucide-react'
import { request, type Agent, type T3RuntimeMode } from './api'
import { useEditor } from './editor'
import { inSentence, Select } from './Select'
import { byName, type T3Status } from './t3'

export const runtimeModes = {
  'approval-required': {
    label: 'Supervised',
    icon: LockKeyhole,
    description: 'Ask before running commands or changing files.',
  },
  'auto-accept-edits': {
    label: 'Auto-accept edits',
    icon: PenLine,
    description: 'Allow file edits. Ask before other actions.',
  },
  auto: {
    label: 'Auto',
    icon: ShieldCheck,
    description: 'Let supported providers approve routine actions.',
  },
  'full-access': {
    label: 'Full access',
    icon: ShieldOff,
    description: 'Allow commands and file changes without asking.',
  },
} satisfies Record<T3RuntimeMode, { label: string; icon: typeof ShieldOff; description: string }>

type Choice = { id: string; name: string; path?: string }

function ChoiceField({
  label,
  options,
  selected,
  onChange,
  searchable,
}: {
  label: string
  options: Choice[]
  selected?: Choice
  onChange: (id: string) => void
  searchable?: boolean
}) {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const option of options) {
    if (seen.has(option.name)) duplicates.add(option.name)
    seen.add(option.name)
  }
  return (
    <label>
      {label}
      <Select
        label={label}
        searchable={searchable}
        placeholder={'Choose ' + inSentence(label)}
        value={selected?.id ?? ''}
        onChange={onChange}
        options={options.map((option) => ({
          value: option.id,
          label: option.name + (duplicates.has(option.name) ? ' · ' + (option.path || option.id) : ''),
        }))}
      />
      {selected?.path && <small>{selected.path}</small>}
    </label>
  )
}

function modelKey(value: string): string[] {
  try {
    const data = JSON.parse(value)
    if (Array.isArray(data) && data.length === 2 && data.every((id) => typeof id === 'string')) return data
  } catch {
    // Imported definitions can have an older model identifier.
  }
  return []
}

export function useT3Agent(agent: Agent, owner: boolean) {
  const { workspace, openSettings } = useEditor()
  const active = agent.provider === 't3-connect'
  const [status, setStatus] = useState<T3Status>()
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    setStatus(undefined)
    setError('')
    if (!active || !owner) return
    let current = true
    request<T3Status>({
      action: 't3',
      workspace: workspace.id,
      operation: revision && status?.connected ? 'refresh' : 'status',
    })
      .then((data) => {
        if (current) setStatus(data)
      })
      .catch((reason) => {
        if (current) setError(reason.message)
      })
    return () => {
      current = false
    }
  }, [active, owner, workspace.id, revision])
  const environments = status?.connected ? status.environments : []
  const environment = environments.find((e) => e.id === agent.environment)
  const project = environment?.projects.find((p) => p.id === agent.repo)
  const [providerId, modelId] = modelKey(agent.model)
  const provider = environment?.providers.find((p) => p.id === providerId)
  const model = provider?.models.find((m) => m.id === modelId)
  const mode = agent.runtimeMode ?? 'approval-required'
  const supported = provider?.supportedRuntimeModes
  const compatible = !supported?.length || supported.includes(mode)
  const ready =
    !!project &&
    !!model &&
    compatible &&
    (!agent.reasoningEffort || !!model.efforts?.includes(agent.reasoningEffort))
  return {
    active,
    target: { environment, project, provider, model, providerId, modelId },
    ready,
    fields: (update: (patch: Partial<Agent>) => void) => (
      <div className="local-model">
        <strong>T3 Code</strong>
        {!owner ? (
          <small>Only the installation owner can manage this connection.</small>
        ) : (
          <>
            {error ? (
              <p role="alert" className="error">
                {error}
              </p>
            ) : !status ? (
              <small>Checking the workspace connection…</small>
            ) : !environments.length ? (
              <small>
                Connect T3 Code in workspace settings to choose an environment, repository and model.
              </small>
            ) : (
              <>
                <ChoiceField
                  label="Environment"
                  options={environments}
                  selected={environment}
                  onChange={(environment) =>
                    update({
                      environment,
                      runtimeMode: undefined,
                      repo: '',
                      model: '',
                      reasoningEffort: undefined,
                    })
                  }
                />
                <ChoiceField
                  label="Repository"
                  searchable
                  options={[...(environment?.projects ?? [])].sort((a, b) =>
                    byName.compare(a.name, b.name),
                  )}
                  selected={project}
                  onChange={(repo) => update({ repo, runtimeMode: undefined })}
                />
                <ChoiceField
                  label="T3 provider"
                  options={environment?.providers ?? []}
                  selected={provider}
                  onChange={(id) =>
                    update({
                      runtimeMode: undefined,
                      model: JSON.stringify([id, '']),
                      reasoningEffort: undefined,
                    })
                  }
                />
                <ChoiceField
                  label="Model"
                  options={provider?.models ?? []}
                  selected={model}
                  onChange={(id) =>
                    update({ model: JSON.stringify([providerId, id]), reasoningEffort: undefined })
                  }
                />
                <ReasoningEffort model={model} value={agent.reasoningEffort} update={update} />
                <div className="t3-approval">
                  Approval mode
                  <ModePicker<T3RuntimeMode>
                    name="Approval mode"
                    modes={runtimeModes}
                    value={mode}
                    supported={supported}
                    choose={(runtimeMode) =>
                      update({ runtimeMode: runtimeMode === 'approval-required' ? undefined : runtimeMode })
                    }
                  />
                  <small>
                    {compatible
                      ? runtimeModes[mode].description
                      : 'Choose a mode supported by this provider.'}
                  </small>
                </div>
                <Toggle
                  label="Auto-settle T3 threads"
                  hint="Settle successful runs in T3. Threads waiting for you or reporting a failure stay open."
                  checked={agent.autoSettle !== false}
                  onChange={(enabled) => update({ autoSettle: enabled ? undefined : false })}
                />
                {environment && !environment.projects.length && (
                  <small>No repositories are available in this environment.</small>
                )}
                {environment && !environment.providers.length && (
                  <small>No providers are available in this environment.</small>
                )}
                {provider && !provider.models.length && (
                  <small>No models are available from this provider.</small>
                )}
                {((agent.environment && !environment) ||
                  (agent.repo && !project) ||
                  (modelId && !model)) && (
                  <small>A saved choice is unavailable. Choose an available configuration.</small>
                )}
              </>
            )}
            {(error || status) && (
              <button type="button" className="secondary" onClick={() => refresh((r) => r + 1)}>
                Refresh choices
              </button>
            )}
            <button type="button" className="link" onClick={() => openSettings('t3')}>
              T3 connection settings
            </button>
          </>
        )}
      </div>
    ),
  }
}
