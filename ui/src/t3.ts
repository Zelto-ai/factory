import { request } from './api'
import type { ChatProvider } from './chat-api'

export type T3Connection = {
  id: string
  name: string
  connected: boolean
  url?: string
  pending?: boolean
  error?: string
  environments: T3Status['environments']
}

export type T3Status = {
  connections?: T3Connection[]
  connected: boolean
  url?: string
  authorizationUrl?: string
  pending?: boolean
  error?: string
  environments: {
    id: string
    name: string
    projects: { id: string; name: string; path: string }[]
    providers: {
      id: string
      name: string
      supportedRuntimeModes?: string[]
      models: { id: string; name: string; efforts?: string[]; defaultEffort?: string }[]
    }[]
  }[]
}

/** Alphabetical order for project names, ignoring case and accents. */
export const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

export type T3Target = {
  key: string
  project: string
  environmentId: string
  environment: string
  provider: string
  model: string
}
export function shortT3Model(model?: string) {
  try {
    const ids = JSON.parse(model || '[]')
    if (Array.isArray(ids) && typeof ids[3] === 'string') return ids[3]
  } catch {
    /* Old model label */
  }
  return 'T3 Code'
}

export async function withT3Targets(workspace: string, providers: ChatProvider[]) {
  const t3 = providers.find((p) => p.id === 't3-connect')
  if (!t3?.available) return providers
  const status = await request<T3Status>({ action: 't3', operation: 'status', workspace }).catch(
    () => undefined,
  )
  const targets = new Map<string, T3Target>()
  for (const env of status?.environments ?? []) {
    for (const project of env.projects) {
      for (const provider of env.providers) {
        for (const model of provider.models) {
          targets.set(JSON.stringify([env.id, project.id, provider.id, model.id]), {
            key: JSON.stringify([env.id, project.id]),
            environmentId: env.id,
            environment: env.name,
            project: project.name,
            provider: provider.name,
            model: model.name,
          })
        }
      }
    }
  }
  const models = t3.models.filter((m) => targets.has(m))
  return providers.map((p) =>
    p === t3
      ? {
          ...p,
          models,
          targets,
          available: models.length > 0,
          detail: models.length ? p.detail : 'Refresh T3 Code in workspace settings to load models.',
        }
      : p,
  )
}
