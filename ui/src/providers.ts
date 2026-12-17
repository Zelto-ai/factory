import piIcon from './pi.svg'

export const subscriptionNames = { codex: 'Codex', claude: 'Claude Code' } as const
export type SubscriptionId = keyof typeof subscriptionNames
export function isSubscription(id?: string | null): id is SubscriptionId {
  return !!id && Object.hasOwn(subscriptionNames, id)
}
export function isDirect(provider: string) {
  return provider === 'factory-codex' || provider === 'factory-claude'
}

export const connectionNames = {
  ...subscriptionNames,
  pi: 'Pi',
  cursor: 'Cursor',
  orca: 'Orca',
  hermes: 'Hermes',
} as const
export type ConnectionId = keyof typeof connectionNames
export const connectionIds = Object.keys(connectionNames) as ConnectionId[]
export function isConnection(id?: string | null): id is ConnectionId {
  return !!id && Object.hasOwn(connectionNames, id)
}

export const localProviders: Record<string, string> = {
  'factory-pi': connectionNames.pi,
  'factory-claude': subscriptionNames.claude,
  'factory-codex': 'Codex · ChatGPT',
  'factory-ollama': 'Ollama · Local',
  'factory-orca': connectionNames.orca,
  'factory-antigravity': 'Antigravity',
  'factory-cursor': connectionNames.cursor,
  'factory-hermes': connectionNames.hermes,
  'factory-grok': 'Grok',
  'factory-openrouter': 'OpenRouter',
}
export const isLocal = (provider: string) => Object.hasOwn(localProviders, provider)

// Only bundled assets can appear here. Session names can come from a project.
const icons = new Map([
  ['pi', piIcon],
  ['codex', '/assets/client-codex.png'],
  ['claude', '/assets/client-claude.png'],
  ['t3-connect', '/assets/client-t3.png'],
  ['ollama', '/assets/client-ollama.png'],
  ['orca', '/assets/client-orca.png'],
  ['antigravity', '/assets/client-antigravity.png'],
  ['cursor', '/assets/client-cursor.png'],
  ['hermes', '/assets/client-hermes.png'],
  ['grok', '/assets/client-grok.png'],
  ['openrouter', '/assets/client-openrouter.png'],
])

export function chatProviderIcon(id: string) {
  return icons.get(id)
}

export function agentProviderIcon(provider: string) {
  if (provider === 't3-connect') return icons.get(provider)
  return isLocal(provider) ? icons.get(provider.slice('factory-'.length)) : undefined
}
