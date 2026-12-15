import { useReactFlow } from '@xyflow/react'
import { useEffect, useState, type DragEvent } from 'react'
import type { Factory } from './api'
import { useEditor } from './editor'
import { placeStation, unplaceBoard, type Point } from './graph'

type Kind = 'agent' | 'board'
type Item = { kind: Kind; id?: string; label: string }
type Gesture = Item & { token: string; move: boolean }
const mime = 'application/x-factory-canvas-item'

// Keep the source on this page. External content cannot supply station IDs,
// and changing workspace, factory or saved definition invalidates the gesture.
const gestures = new WeakMap<Factory, Gesture>()

export function usePlacement() {
  const { workspace, factory, graph, notify, change, nextPosition, setTool, open } = useEditor()
  const flow = useReactFlow()

  function focus(key: string, point: Point) {
    if (matchMedia('(max-width: 880px)').matches) open()
    requestAnimationFrame(() => {
      if (!flow.getNode(key)) return
      void flow.setCenter(point.x, point.y, { zoom: Math.max(1, flow.getZoom()), duration: 220 })
    })
  }

  async function place(item: Item, at?: Point) {
    if (!factory.id) return
    const { kind, id, label } = item
    if (!id) return open({ kind: 'create', item: kind, at })
    const key = kind + ':' + id
    const current = graph.locations[key]
    if (!at && current) return focus(key, current)
    const point = at ?? nextPosition()
    if (current && current.x === Math.round(point.x) && current.y === Math.round(point.y)) return
    const ok = await change((f, ws) => placeStation(ws, f, key, point, graph))
    if (!ok) return
    setTool('select')
    if (!at) focus(key, point)
    if (!current) notify(label + ' added to ' + factory.name)
  }

  function source(item: Item, enabled: boolean) {
    if (!enabled || !factory.id || !workspace.id) return {}
    return {
      draggable: true,
      onDragStart(event: DragEvent) {
        if (matchMedia('(max-width: 880px)').matches) return event.preventDefault()
        const move = !!item.id && graph.nodes.has(item.kind + ':' + item.id)
        const token = crypto.randomUUID()
        event.dataTransfer.setData(mime, token)
        event.dataTransfer.effectAllowed = move ? 'move' : 'copy'
        gestures.set(factory, { ...item, token, move })
      },
      onDragEnd() {
        gestures.delete(factory)
      },
    }
  }
  async function remove(id: string, name: string) {
    if (!factory.id) return
    const ok = await change((f) => unplaceBoard(f, id, graph))
    if (!ok) return
    open()
    notify(name + ' removed from ' + factory.name + '. The workspace board is unchanged.')
  }

  return { source, place, remove }
}

export function useCanvasDrop(enabled: boolean) {
  const { factory, busy } = useEditor()
  const { place } = usePlacement()
  const flow = useReactFlow()
  const [hint, show] = useState('')
  useEffect(() => {
    const clear = () => show('')
    document.addEventListener('dragend', clear)
    return () => document.removeEventListener('dragend', clear)
  }, [])
  function accept(event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    return enabled && !busy ? gestures.get(factory) : undefined
  }
  const events = {
    onDragOverCapture(event: DragEvent) {
      if (!event.dataTransfer.types.includes(mime)) return
      const item = accept(event)
      event.dataTransfer.dropEffect = !item ? 'none' : item.move ? 'move' : 'copy'
      if (item) show((item.move ? 'Move ' : item.id ? 'Add ' : 'Create ') + item.label + ' here')
    },
    onDragLeaveCapture(event: DragEvent) {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
        show('')
    },
    onDropCapture(event: DragEvent) {
      if (!event.dataTransfer.types.includes(mime)) return
      show('')
      const item = accept(event)
      if (!item || event.dataTransfer.getData(mime) !== item.token) return
      gestures.delete(factory)
      void place(item, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
    },
  }
  return { hint, events }
}
