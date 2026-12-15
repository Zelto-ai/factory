import { useRef, useState } from 'react'
import { AudioWaveform, Film, Layers, Orbit, Sparkles, Upload } from 'lucide-react'
import type { Workspace } from './api'
import './logo.css'

const marks = {
  gate: <img src="/assets/mark-dark.svg" alt="" />,
  orbit: <Orbit />,
  layers: <Layers />,
  spark: <Sparkles />,
  film: <Film />,
  wave: <AudioWaveform />,
}
const png = 'data:image/png;base64,'
// The backend accepts 96 KiB of decoded PNG bytes, including images imported via the CLI.
const limit = png.length + Math.ceil((96 * 1024) / 3) * 4

export function WorkspaceLogo({ workspace }: { workspace: Pick<Workspace, 'name' | 'logo'> }) {
  const { name, logo = '' } = workspace
  const mark = Object.hasOwn(marks, logo) ? (logo as keyof typeof marks) : undefined
  const image = logo.length <= limit && logo.startsWith(png + 'iVBORw0KGgo')
  const initial = name.trim().match(/^./u)?.[0].toUpperCase() || '?'
  return (
    <span className="workspace-logo" data-mark={mark} aria-hidden="true">
      {mark ? marks[mark] : image ? <img className="custom-logo" src={logo} alt="" /> : initial}
    </span>
  )
}

export async function resizeSquare(file: File, fit: 'contain' | 'cover') {
  // Verify the container before decoding, including when a file has been renamed.
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const signature = String.fromCharCode(...bytes)
  const valid =
    (file.type === 'image/png' && signature.startsWith('\x89PNG\r\n\x1a\n')) ||
    (file.type === 'image/jpeg' && signature.startsWith('\xff\xd8\xff')) ||
    (file.type === 'image/webp' && signature.startsWith('RIFF') && signature.endsWith('WEBP'))
  if (!valid) throw Error('Choose a JPG, PNG or WebP image.')

  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error('Unable to read that image. Try another file.')
  })
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 128
    const context = canvas.getContext('2d')
    if (!context) throw Error('Image resizing is unavailable in this browser.')
    const scale = 128 / (fit === 'cover' ? Math.min : Math.max)(bitmap.width, bitmap.height)
    const width = bitmap.width * scale
    const height = bitmap.height * scale
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, (128 - width) / 2, (128 - height) / 2, width, height)
    const data = canvas.toDataURL('image/png')
    if (!data.startsWith(png) || data.length > limit) throw Error('Try a smaller image.')
    return data
  } finally {
    bitmap.close()
  }
}

type PickerProps = {
  name: string
  value: string
  onChange: (value: string) => void
  onPending: (pending: boolean) => void
}

export function LogoPicker({ name, value, onChange, onPending }: PickerProps) {
  const input = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  function select(next: string) {
    setError('')
    onChange(next)
  }
  async function upload(file: File) {
    setError('')
    setPending(true)
    onPending(true)
    try {
      const data = await resizeSquare(file, 'contain')
      if (input.current) select(data)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load that image.')
    } finally {
      setPending(false)
      onPending(false)
    }
  }
  return (
    <fieldset
      className="logo-picker"
      disabled={pending}
      data-dragging={dragging}
      onDragOver={(event) => {
        event.preventDefault()
        if (!pending && event.dataTransfer.types.includes('Files')) {
          event.dataTransfer.dropEffect = 'copy'
          setDragging(true)
        }
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
          setDragging(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        if (pending) return
        const files = event.dataTransfer.files
        if (files.length !== 1) {
          setError('Drop one JPG, PNG or WebP image.')
          return
        }
        void upload(files[0])
      }}
    >
      <legend>Workspace logo</legend>
      <div className="logo-preview">
        <WorkspaceLogo workspace={{ name, logo: value }} />
        <button className="secondary" type="button" onClick={() => input.current?.click()}>
          <Upload />
          {pending ? 'Resizing…' : dragging ? 'Drop logo here' : 'Upload image'}
        </button>
        <button className="link" type="button" disabled={!value} onClick={() => select('')}>
          Use initials
        </button>
        <input
          hidden
          ref={input}
          type="file"
          aria-label="Workspace logo file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void upload(file)
          }}
        />
      </div>
      <div className="logo-options">
        {Object.keys(marks).map((logo) => {
          const label = logo[0].toUpperCase() + logo.slice(1)
          return (
            <button
              key={logo}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={value === logo}
              onClick={() => select(logo)}
            >
              <WorkspaceLogo workspace={{ name, logo }} />
            </button>
          )
        })}
      </div>
      {error ? (
        <div role="alert" className="error">
          {error}
        </div>
      ) : (
        <small>Drop a JPG, PNG or WebP here · Resized locally to 128 × 128</small>
      )}
    </fieldset>
  )
}
