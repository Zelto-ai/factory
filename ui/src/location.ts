import type { Config } from './api'
import type { Selection } from './editor'

// A bare URL can start at the first factory. A bookmarked workspace must never
// silently redirect to another tenant when the backing file changes.
export function selectionFromHash(hash: string, config: Config): Selection {
  if (!hash || hash === '#') {
    const workspace = config.workspaces[0]
    if (!workspace) return { workspace: '' }
    return { workspace: workspace.id, factory: workspace.factories[0]?.id }
  }
  const params = new URLSearchParams(hash.slice(1))
  if (params.getAll('workspace').length !== 1 || params.getAll('factory').length > 1)
    return { workspace: '' }
  const workspace = params.get('workspace')!
  const factory =
    params.get('factory') ?? config.workspaces.find((w) => w.id === workspace)?.factories[0]?.id
  const page = params.get('page')
  if (page === 'new' || page === 'settings' || page === 'team') return { workspace, factory, page }
  return { workspace, factory }
}

export function selectionHash(selection: Selection) {
  const params = new URLSearchParams({ workspace: selection.workspace })
  if (selection.factory !== undefined) params.set('factory', selection.factory)
  if (selection.page) params.set('page', selection.page)
  return '#' + params.toString()
}
