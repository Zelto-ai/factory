import { useEffect, useRef, useState, type DragEvent, type PointerEvent } from 'react'
import { useReactFlow } from '@xyflow/react'
import { Image, MoveDiagonal2, Trash2 } from 'lucide-react'
import { useViewer } from './Auth'
import { Inspector, Submit } from './controls'
import { useEditor } from './editor'
import { annotationKey, removeStation, type Annotation, type Point } from './graph'
import { fitImage, imageSide, importImage, type Dimensions } from './image'
import { describe } from './store'
import './images.css'

type ImageItem = Extract<Annotation, { type: 'image' }>

export function useImageImport(enabled: boolean) {
  const { busy, change, nextPosition, notify, setTool } = useEditor()
  const flow = useReactFlow()
  const file = useRef<HTMLInputElement>(null)
  const [processing, setProcessing] = useState(false)
  const [dropping, setDropping] = useState(false)

  async function insert(files: FileList, at?: Point) {
    if (!enabled || !files.length) return
    if (processing || busy) return notify('Wait for the current action to finish.', true)
    if (files.length !== 1) return notify('Add one image at a time.', true)
    const { x, y } = at ?? nextPosition()
    setProcessing(true)
    try {
      const image = await importImage(files[0])
      // The file input unmounts on navigation or loss of editor access.
      if (!file.current) return
      const id = crypto.randomUUID()
      const saved = await change((factory) => {
        const layout = (factory.layout ??= {})
        ;(layout.annotations ??= []).push({ ...image, id, x: Math.round(x), y: Math.round(y) })
      })
      if (saved && file.current) {
        setTool('select')
        if (!at)
          requestAnimationFrame(() => void flow.fitView({ maxZoom: 1.2, padding: 0.18, duration: 200 }))
        notify('Image added. Select it to edit the alt text or size.')
      }
    } catch (error) {
      if (file.current) notify(describe(error), true)
    } finally {
      setProcessing(false)
    }
  }

  useEffect(() => {
    if (!enabled) return
    function paste(event: ClipboardEvent) {
      if (!event.clipboardData?.files.length || event.defaultPrevented) return
      if (
        event.target instanceof Element &&
        event.target.closest('input,textarea,select,dialog,[contenteditable]')
      )
        return
      event.preventDefault()
      void insert(event.clipboardData.files)
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  })

  function over(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
    setDropping(enabled)
  }
  function drop(event: DragEvent) {
    event.preventDefault()
    setDropping(false)
    if (!enabled) return
    if (!event.dataTransfer.files.length) return notify('Drop a local JPG, PNG or WebP file.', true)
    void insert(event.dataTransfer.files, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
  }
  return {
    file,
    processing,
    dropping,
    events: {
      onDragOver: over,
      onDragLeave: (event: DragEvent) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
          setDropping(false)
      },
      onDrop: drop,
    },
    input: enabled && (
      <input
        type="file"
        ref={file}
        hidden
        aria-label="Canvas image file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(event) => {
          if (event.target.files) void insert(event.target.files)
          event.target.value = ''
        }}
      />
    ),
  }
}

export function ImageNode({ item }: { item: ImageItem }) {
  const { change, workspace, panel, open, busy, tool } = useEditor()
  const viewer = useViewer(workspace.id)
  const flow = useReactFlow()
  const start = useRef<Point | null>(null)
  const [preview, setPreview] = useState<Dimensions>()
  const selected = panel?.kind === 'annotation' && panel.id === item.id

  function size(event: PointerEvent) {
    const dx = (event.clientX - start.current!.x) / flow.getZoom()
    const dy = (event.clientY - start.current!.y) / flow.getZoom()
    // Project the drag onto the diagonal, preserving the original aspect ratio.
    const scale = 1 + (dx * item.width + dy * item.height) / (item.width ** 2 + item.height ** 2)
    const side = Math.min(imageSide, Math.max(48, Math.max(item.width, item.height) * scale))
    return fitImage(item, side, side)
  }

  async function finish(event: PointerEvent) {
    if (!start.current) return
    const resized = size(event)
    const moved = Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 3
    start.current = null
    if (moved) {
      await change((factory) => {
        const image = factory.layout?.annotations?.find((a) => a?.id === item.id)
        if (image?.type !== 'image') throw Error('Image no longer available.')
        image.x += Math.round((resized.width - image.width) / 2)
        image.y += Math.round((resized.height - image.height) / 2)
        Object.assign(image, resized)
      })
    }
    setPreview(undefined)
  }

  return (
    <div
      className={'canvas-image' + (selected ? ' selected' : '')}
      style={{ width: item.width, height: item.height }}
    >
      <img
        alt={item.alt}
        draggable={false}
        src={item.src}
        width={preview?.width ?? item.width}
        height={preview?.height ?? item.height}
      />
      {!viewer && tool === 'select' && (
        <button
          type="button"
          className="image-handle nodrag nopan"
          aria-label="Resize image"
          title="Drag to resize"
          style={preview && { left: preview.width, top: preview.height }}
          onPointerDown={(event) => {
            if (busy || !event.isPrimary || event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            start.current = { x: event.clientX, y: event.clientY }
          }}
          onPointerMove={(event) => {
            if (start.current) setPreview(size(event))
          }}
          onPointerUp={finish}
          onPointerCancel={() => {
            setPreview(undefined)
            start.current = null
          }}
          onClick={(event) => {
            if (!event.detail) open({ kind: 'annotation', id: item.id })
          }}
        >
          <MoveDiagonal2 />
        </button>
      )}
    </div>
  )
}

export function ImagePanel({ item }: { item: ImageItem }) {
  const { change, snapshot, open, dirty, workspace, busy } = useEditor()
  const viewer = useViewer(workspace.id)
  const [base] = useState(snapshot.config)
  const [alt, setAlt] = useState(item.alt)
  const [width, setWidth] = useState(String(item.width))
  const max = fitImage(item, imageSide, imageSide).width
  const dimensions = fitImage(item, Number(width), imageSide)
  const edited = alt !== item.alt || Number(width) !== item.width
  useEffect(() => {
    dirty(edited)
    return () => dirty(false)
  }, [edited, dirty])

  async function save(remove = false) {
    const ok = await change((factory) => {
      if (remove) return removeStation(factory, annotationKey(item.id))
      const image = factory.layout?.annotations?.find((a) => a?.id === item.id)
      if (image?.type !== 'image') throw Error('Image no longer available.')
      Object.assign(image, dimensions, { alt: alt.trim() })
    }, base)
    if (ok) {
      dirty(false)
      open()
    }
  }

  return (
    <Inspector title="Image" icon={<Image />} onClose={() => open()}>
      <section>
        <img className="image-preview" src={item.src} alt={item.alt} />
        {viewer ? (
          <p>{item.alt}</p>
        ) : (
          <form
            className="image-fields"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <label>
              Alt text
              <input
                value={alt}
                maxLength={500}
                onChange={(e) => setAlt(e.target.value)}
                placeholder="Describe the image"
              />
            </label>
            <label>
              Width
              <input
                type="number"
                min={1}
                max={max}
                required
                value={width}
                onChange={(e) => setWidth(e.target.value)}
              />
            </label>
            <small>
              {dimensions.width} × {dimensions.height} · Aspect ratio locked
            </small>
            <Submit busy={busy} disabled={!edited}>
              Save image
            </Submit>
            <button type="button" className="danger subtle" onClick={() => save(true)}>
              <Trash2 />
              Delete image
            </button>
          </form>
        )}
      </section>
    </Inspector>
  )
}
