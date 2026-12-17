import { readAvatar } from './avatars'
import { AgentIcon } from './AgentIcon'
import { useViewer } from './Auth'
import { useState } from 'react'
import { ChevronDown, ChevronRight, ChevronUp, Hash, Plus } from 'lucide-react'
import { useEditor } from './editor'
import { Icon } from './controls'
import { needsAttention } from './task-presentation'

// At phone widths, a fitted graph can be smaller than comfortable tap targets.
// This companion list follows the graph order without changing saved positions.
export function MobileOverview({ inert }: { inert: boolean }) {
  const { factory, graph, open, tasks, workspace } = useEditor()
  const viewer = useViewer(workspace.id)
  const [expanded, setExpanded] = useState(true)
  const entries = [...graph.nodes]
    .filter(([, s]) => s.type !== 'annotation')
    .sort(([a], [b]) => graph.auto[a].x - graph.auto[b].x || graph.auto[a].y - graph.auto[b].y)
  if (!entries.length) return null
  return (
    <div className="overview" inert={inert}>
      <button className="overview-head" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        Factory contents {expanded ? <ChevronDown /> : <ChevronUp />}
      </button>
      {expanded && (
        <div className="overview-list">
          {entries.map(([id, s]) => {
            if (s.type === 'annotation') return null
            const item = s.type === 'agent' ? s.agent : s.board
            const queue = tasks.filter((t) => (s.type === 'agent' ? t.agent : t.board) === item.id)
            const attention = queue.filter(needsAttention).length
            const subtitle =
              s.type === 'agent'
                ? s.agent.enabled
                  ? s.agent.provider
                  : 'Paused'
                : s.board.review
                  ? 'Channel review'
                  : workspace.factories
                      .flatMap((f) => f.agents)
                      .filter((a) => a.enabled && a.watches.includes(item.id))
                      .map((a) => a.name)
                      .join(', ') || 'No active agent'
            return (
              <div key={id} className="overview-item">
                <button onClick={() => open({ kind: s.type, id: item.id })}>
                  {s.type === 'agent' ? <AgentIcon {...readAvatar(factory, item.id)} /> : <Hash />}
                  <span>
                    {item.name}
                    <small>
                      {attention
                        ? attention === 1
                          ? 'Needs attention'
                          : attention + ' need attention'
                        : subtitle}
                    </small>
                  </span>
                  <ChevronRight />
                </button>
                {!viewer && s.type === 'board' && (
                  <Icon
                    label={'Add task to ' + item.name}
                    onClick={() => open({ kind: 'run', board: item.id })}
                  >
                    <Plus />
                  </Icon>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
