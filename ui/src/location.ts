import { connectionIds, isConnection } from './providers'
import { statusText, type Config } from './api'
import type { ActivityFilter, Selection } from './editor'

// Only a bare URL chooses a workspace. A stale link must not silently open
// another workspace or carry a private thread into a different account.
export function selectionFromHash(hash: string, config: Config, owner = false): Selection {
  if (!hash || hash === '#') {
    const workspace = config.workspaces[0]
    if (!workspace) return { workspace: '' }
    return owner
      ? { workspace: workspace.id, page: 'chat' }
      : { workspace: workspace.id, factory: workspace.factories[0]?.id }
  }
  const params = new URLSearchParams(hash.slice(1))
  if (
    params.getAll('workspace').length !== 1 ||
    ['factory', 'page', 'thread', 'channel', 'status'].some((key) => params.getAll(key).length > 1)
  )
    return { workspace: '' }
  const workspace = params.get('workspace')!
  const page = params.get('page')
  if (
    page === 'doctor' ||
    page === 'members' ||
    page === 'definition' ||
    isConnection(page) ||
    page === 't3' ||
    page === 'updates' ||
    page === 'settings'
  )
    return { workspace, page }
  if (page === 'activity') {
    const status = params.get('status')
    if (status && (status === 'attention' || Object.hasOwn(statusText, status)))
      return { workspace, page, status: status as ActivityFilter }
    return { workspace, page }
  }
  if (page === 'channels')
    return {
      workspace,
      page,
      channel: params.get('channel') || undefined,
      thread: params.get('thread') || undefined,
    }
  if (owner && (page === 'welcome' || page === 'agents-setup' || page === 'bring-work'))
    return { workspace, page }
  if (page === 'chat' && owner) return { workspace, page, thread: params.get('thread') || undefined }
  const factory =
    params.get('factory') ?? config.workspaces.find((w) => w.id === workspace)?.factories[0]?.id
  if (page === 'new' || page === 'team') return { workspace, factory, page }
  return { workspace, factory }
}

export function selectionHash(selection: Selection) {
  const params = new URLSearchParams({ workspace: selection.workspace })
  if (
    ![
      'chat',
      'channels',
      'activity',
      'doctor',
      'settings',
      'members',
      'definition',
      't3',
      'updates',
      ...connectionIds,
    ].includes(selection.page ?? '') &&
    selection.factory !== undefined
  )
    params.set('factory', selection.factory)
  if (selection.page) params.set('page', selection.page)
  if (selection.page === 'activity' && selection.status) params.set('status', selection.status)
  if (selection.page === 'channels' && selection.channel) params.set('channel', selection.channel)
  if ((selection.page === 'chat' || selection.page === 'channels') && selection.thread)
    params.set('thread', selection.thread)
  return '#' + params.toString()
}
