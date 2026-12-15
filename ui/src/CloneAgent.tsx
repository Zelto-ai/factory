import { Copy } from 'lucide-react'
import type { Agent, Factory, Workspace } from './api'
import { useEditor } from './editor'
import { agentKey, position, uniqueId, type Point } from './graph'
import { readAvatar, saveAvatar } from './avatars'

function cloneAgent(
  workspace: Workspace,
  factory: Factory,
  source: Agent,
  at: Point,
  historicalIds: string[],
) {
  const agents = workspace.factories.flatMap((f) => f.agents)
  const reserved = [
    ...historicalIds,
    ...Object.keys(factory.layout?.agentAvatars ?? {}),
    ...Object.keys(factory.layout?.positions ?? {})
      .filter((key) => key.startsWith('agent:'))
      .map((key) => key.slice(6)),
  ]
  const used = [...agents, ...reserved.map((id) => ({ id }))]
  const id = uniqueId(source.id.slice(0, 37) + '-copy', used, 'copy')
  const names = new Set(agents.map((a) => a.name))
  let name = source.name + ' copy'
  for (let i = 2; names.has(name); i++) name = source.name + ' copy ' + i
  const taken = [...agents.flatMap((a) => a.triggers), ...workspace.boards.flatMap((b) => b.triggers ?? [])]
  const clone = structuredClone(source)
  Object.assign(clone, { id, name, enabled: false, watches: [], outputs: [] })
  for (const t of clone.triggers) {
    t.id = uniqueId(id + '-' + t.kind, taken, t.kind)
    t.enabled = false
    taken.push(t)
  }
  factory.agents.push(clone)
  saveAvatar(factory, id, readAvatar(factory, source.id), { create: true })
  position(factory, agentKey(id), at)
  return clone
}

export function CloneAgent({ agent, disabled }: { agent: Agent; disabled: boolean }) {
  const { change, open, panTo, notify, nextPosition, busy, tasks } = useEditor()
  async function duplicate() {
    const at = nextPosition()
    let id = ''
    const ok = await change((factory, ws) => {
      id = cloneAgent(
        ws,
        factory,
        agent,
        at,
        tasks.map((t) => t.agent),
      ).id
    })
    if (!ok) return
    open({ kind: 'agent', id })
    panTo(agentKey(id))
    notify('Agent cloned without board connections. The agent and its triggers are paused.')
  }
  return (
    <div className="agent-copy-actions">
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => void duplicate()}
        aria-label="Clone agent"
      >
        <Copy />
        <span>
          Clone agent
          <small>
            {disabled
              ? 'Save or reopen this agent before cloning.'
              : 'Starts paused with no boards connected.'}
          </small>
        </span>
      </button>
    </div>
  )
}
