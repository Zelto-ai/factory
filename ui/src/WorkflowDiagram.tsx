import { CanvasMetrics } from './CanvasMetrics'
import { useMemo, useState } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import { ArrowUpRight, Network, X, Maximize, Minimize } from 'lucide-react'
import { ReadOnlyPreview } from './Auth'
import { Canvas } from './Canvas'
import { Panels } from './Panels'
import { EditorContext, useEditor, type Panel } from './editor'
import type { Factory, Workspace } from './api'
import { stations } from './graph'
import './workflow-diagram.css'

type Props = {
  workspace: Workspace
  factory?: string
  onOpen: (id: string) => void
  onClose: () => void
  draft: boolean
}

function Diagram({
  workspace,
  factory,
  choose,
}: {
  workspace: Workspace
  factory: Factory
  choose: (id: string) => void
}) {
  const parent = useEditor()
  const [panel, open] = useState<Panel>()
  const graph = useMemo(() => stations(workspace, factory), [workspace, factory])
  return (
    <ReadOnlyPreview>
      <ReactFlowProvider>
        <EditorContext.Provider
          value={{
            ...parent,
            workspace,
            factory,
            graph,
            panel,
            open,
            tool: 'select',
            chatting: false,
            change: async () => false,
            dirty: () => {},
            setTool: () => {},
            panTo: () => {},
            navigate: (_, id) => {
              if (id) choose(id)
            },
            switchFactory: choose,
          }}
        >
          <CanvasMetrics>
            <Canvas inert={false} preview />
            {panel && <Panels key={JSON.stringify(panel)} panel={panel} />}
          </CanvasMetrics>
        </EditorContext.Provider>
      </ReactFlowProvider>
    </ReadOnlyPreview>
  )
}

export function WorkflowDiagram({ workspace, factory, onOpen, onClose, draft }: Props) {
  const [expanded, expand] = useState(false)
  const [choice, choose] = useState<{ source?: string; workspace: string; id: string }>()
  const selected = choice?.workspace === workspace.id && choice.source === factory ? choice.id : factory
  const current = workspace.factories.find((f) => f.id === selected) ?? workspace.factories[0]
  const content = (
    <section
      className={'workflow-diagram' + (expanded ? ' is-expanded' : '')}
      onKeyDown={(e) => {
        if (expanded && e.key === 'Escape') {
          e.preventDefault()
          expand(false)
        }
      }}
      aria-label="Workflow diagram"
    >
      <div className="wd-heading">
        <Network aria-hidden="true" />
        {workspace.factories.length > 1 ? (
          <select
            aria-label="Preview factory"
            value={current.id}
            onChange={(e) => choose({ source: factory, workspace: workspace.id, id: e.target.value })}
          >
            {workspace.factories.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        ) : (
          <h2>{current?.name ?? workspace.name}</h2>
        )}
        <span className={draft ? 'wd-draft' : ''}>{draft ? 'Proposed' : 'Saved'}</span>
        <button
          type="button"
          className="icon wd-expand"
          title={expanded ? 'Restore split view' : 'Expand diagram'}
          aria-label={expanded ? 'Restore split view' : 'Expand diagram'}
          onClick={() => expand(!expanded)}
        >
          {expanded ? <Minimize /> : <Maximize />}
        </button>
        <button
          className="icon"
          type="button"
          aria-label="Close diagram"
          title="Close diagram"
          onClick={onClose}
        >
          <X />
        </button>
      </div>
      <div className="wd-stage">
        {current ? (
          <Diagram
            key={workspace.id + ':' + current.id + ':' + expanded}
            workspace={workspace}
            factory={current}
            choose={(id) => choose({ source: factory, workspace: workspace.id, id })}
          />
        ) : (
          <p className="wd-empty">Your first factory will appear here.</p>
        )}
        {!draft && current && (
          <button type="button" className="primary wd-open" onClick={() => onOpen(current.id)}>
            Open canvas <ArrowUpRight />
          </button>
        )}
      </div>
    </section>
  )
  return expanded ? (
    <dialog
      className="workflow-fullscreen"
      ref={(el) => {
        if (el && !el.open) el.showModal()
      }}
      onCancel={() => expand(false)}
      aria-label="Expanded factory"
    >
      {content}
    </dialog>
  ) : (
    content
  )
}
