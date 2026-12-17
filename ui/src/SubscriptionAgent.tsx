import type { Agent, T3RuntimeMode } from './api'
import type { ChatProvider } from './chat-api'
import { Toggle } from './controls'
import { FormField } from './FormField'
import { effortNames, modelName } from './ModelPicker'
import { ModePicker } from './PermissionPicker'
import { Select } from './Select'
import { runtimeModes } from './T3Agent'

const directModes = {
  ...runtimeModes,
  'approval-required': {
    ...runtimeModes['approval-required'],
    label: 'Read only',
    description:
      'Inspect the project without editing files. Requests that need approval cannot proceed unattended.',
  },
  'auto-accept-edits': {
    ...runtimeModes['auto-accept-edits'],
    description: 'Allow project edits within the CLI’s limits. Other actions may be blocked.',
  },
}
export function directMode(agent: Agent) {
  return agent.repo ? directModes[agent.runtimeMode ?? 'approval-required'].label : 'Text only'
}

export type SubscriptionFields = Pick<
  Agent,
  'repo' | 'environment' | 'model' | 'effort' | 'persistentSession' | 'useMcp' | 'runtimeMode'
>
export function changeFolder(repo: string) {
  return { repo, runtimeMode: undefined, useMcp: undefined, persistentSession: undefined }
}
export function profileProvider(host: ChatProvider, name: string) {
  if (!name) return host
  const row = host.profileCatalogs?.[name]
  return row && host.profiles?.includes(name) ? { ...row, id: host.id, name: host.name } : undefined
}
export function profileReady(host: ChatProvider, agent: SubscriptionFields) {
  const profile = profileProvider(host, agent.environment)
  return (
    !!profile?.available &&
    profile.models.includes(agent.model) &&
    (!agent.effort || !!profile.catalog?.find((m) => m.id === agent.model)?.efforts.includes(agent.effort))
  )
}

export function SubscriptionAgent({
  agent,
  host,
  update,
}: {
  agent: SubscriptionFields
  host?: ChatProvider | null
  update: (patch: Partial<SubscriptionFields>) => void
}) {
  const mode = agent.runtimeMode ?? 'approval-required'
  const profiles = host?.profiles ?? []
  const profile = host && profileProvider(host, agent.environment)
  const models = profile?.models ?? []
  const efforts = profile?.catalog?.find((m) => m.id === agent.model)?.efforts ?? []
  return (
    <>
      {(!!profiles.length || !!agent.environment) && (
        <label>
          Host profile
          <Select
            label="Host profile"
            value={agent.environment}
            placeholder={agent.environment}
            options={[
              { value: '', label: 'Current account' },
              ...profiles.map((value) => ({ value, label: value })),
            ]}
            onChange={(environment) => update({ environment, model: 'default', effort: undefined })}
          />
          {host && !agent.environment && !host.available && (
            <small>Choose a signed-in profile or sign in on this host.</small>
          )}
          {host && !!agent.environment && (
            <small>{profile?.detail ?? 'This profile is unavailable. Choose another account.'}</small>
          )}
        </label>
      )}
      <label>
        Model
        <Select
          label="Model"
          value={agent.model}
          placeholder={agent.model || 'Select a model'}
          options={models.map((value) => ({ value, label: profile ? modelName(profile, value) : value }))}
          onChange={(model) => update({ model, effort: undefined })}
        />
      </label>
      {!!profile?.available && !models.includes(agent.model) && <small>Choose an available model.</small>}
      {(!!efforts.length || !!agent.effort) && (
        <label>
          Reasoning effort
          <Select
            label="Reasoning effort"
            value={agent.effort || ''}
            placeholder={agent.effort}
            options={[
              { value: '', label: 'Default' },
              ...efforts.map((value) => ({ value, label: effortNames[value] || value })),
            ]}
            onChange={(effort) => update({ effort: effort || undefined })}
          />
        </label>
      )}
      {agent.effort && profile && !efforts.includes(agent.effort) && (
        <small>Choose an available reasoning effort.</small>
      )}
      <FormField
        label="Working folder"
        help={
          agent.repo
            ? 'Use an absolute path on the Factory host. Tasks run in this folder.'
            : 'Optional. Leave blank for text-only tasks without project tools. All output channels must require review.'
        }
      >
        {(field) => (
          <input
            {...field}
            spellCheck={false}
            autoComplete="off"
            placeholder="/Users/me/projects/website"
            value={agent.repo}
            onChange={(e) => update(changeFolder(e.target.value))}
          />
        )}
      </FormField>
      {agent.repo && (
        <>
          <div className="t3-agent-mode">
            Approval mode
            <ModePicker<T3RuntimeMode>
              name="Approval mode"
              modes={directModes}
              value={mode}
              choose={(runtimeMode) =>
                update({
                  runtimeMode: runtimeMode === 'approval-required' ? undefined : runtimeMode,
                  useMcp: undefined,
                })
              }
            />
            <small>{directModes[mode].description}</small>
          </div>
          <Toggle
            label="Persistent session"
            checked={!!agent.persistentSession}
            hint="Reuse this agent’s session across tasks. Earlier inputs may influence later work."
            onChange={(enabled) => update({ persistentSession: enabled || undefined })}
          />
          {mode === 'full-access' && (
            <Toggle
              label="Use MCP tools"
              checked={!!agent.useMcp}
              hint="Allow the CLI to use its configured MCP servers, including tools that may change external data."
              onChange={(enabled) => update({ useMcp: enabled || undefined })}
            />
          )}
        </>
      )}
    </>
  )
}
