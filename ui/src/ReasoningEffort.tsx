import { Select } from './Select'
import { effortNames } from './ModelPicker'
import type { Agent } from './api'

export function ReasoningEffort({
  model,
  value,
  update,
}: {
  model?: { efforts?: string[]; defaultEffort?: string }
  value?: string
  update: (patch: Partial<Agent>) => void
}) {
  const efforts = model?.efforts ?? []
  if (!efforts.length && !value) return null
  const label = (id: string) => effortNames[id] || id
  return (
    <label>
      Reasoning effort
      <Select
        label="Reasoning effort"
        value={value ?? ''}
        placeholder={value && label(value) + ' (unavailable)'}
        options={[
          {
            value: '',
            label: model?.defaultEffort ? 'Default (' + label(model.defaultEffort) + ')' : 'Default',
          },
          ...efforts.map((level) => ({ value: level, label: label(level) })),
        ]}
        onChange={(level) => update({ reasoningEffort: level || undefined })}
      />
    </label>
  )
}
