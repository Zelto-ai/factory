export const imageBytes = 512 * 1024
export const imageSide = 1600
export type Dimensions = { width: number; height: number }
export type CanvasImage = Dimensions & { type: 'image'; src: string; alt: string }

export function validImage(value: unknown): value is CanvasImage {
  if (!value || typeof value !== 'object') return false
  const { type, src, alt, width, height } = value as CanvasImage
  if (type !== 'image' || typeof alt !== 'string' || typeof src !== 'string') return false
  if (![width, height].every((side) => Number.isInteger(side) && side > 0 && side <= imageSide))
    return false
  // Only allow inline raster data, even for externally authored layouts.
  if (
    src.length > 32 + Math.ceil(imageBytes / 3) * 4 ||
    !/^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/|webp;base64,UklGR)/.test(src)
  )
    return false
  const base64 = src.slice(src.indexOf(',') + 1)
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return (
    base64.length % 4 === 0 &&
    (base64.length / 4) * 3 - padding <= imageBytes &&
    /^[a-zA-Z0-9+/]+=*$/.test(base64) &&
    !base64.endsWith('===')
  )
}

export function fitImage({ width, height }: Dimensions, maxWidth: number, maxHeight: number): Dimensions {
  const scale = Math.min(maxWidth / width, maxHeight / height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  // Browsers without WebP encoding fall back to PNG, preserving transparency.
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (data) => (data ? resolve(data) : reject(Error('Could not compress this image. Try another file.'))),
      'image/webp',
      0.88,
    ),
  )
}

function inline(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('Could not read this image. Try another file.'))
    reader.readAsDataURL(blob)
  })
}

export async function importImage(file: File): Promise<CanvasImage> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const signature = String.fromCharCode(...bytes)
  const valid =
    (file.type === 'image/png' && signature.startsWith('\x89PNG\r\n\x1a\n')) ||
    (file.type === 'image/jpeg' && signature.startsWith('\xff\xd8\xff')) ||
    (file.type === 'image/webp' && signature.startsWith('RIFF') && signature.endsWith('WEBP'))
  if (!valid) throw Error('Choose a local JPG, PNG or WebP image.')
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error('Unable to read that image. Try a smaller JPG, PNG or WebP file.')
  })
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw Error('Image resizing is unavailable in this browser.')
    let side = Math.min(imageSide, Math.max(bitmap.width, bitmap.height))
    for (let attempt = 0; attempt < 6; attempt++) {
      const size = fitImage(bitmap, side, side)
      canvas.width = size.width
      canvas.height = size.height
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, 0, 0, size.width, size.height)
      const data = await encode(canvas)
      if (data.size <= imageBytes) {
        const alt =
          file.name
            .replace(/\.[^.]+$/, '')
            .trim()
            .slice(0, 500) || 'Image'
        return {
          type: 'image',
          src: await inline(data),
          alt,
          ...fitImage(size, Math.min(size.width, 300), 220),
        }
      }
      side = Math.max(1, Math.floor(side * Math.sqrt(imageBytes / data.size) * 0.9))
    }
    throw Error('The image exceeds 512 KiB after compression. Try a smaller file.')
  } finally {
    bitmap.close()
  }
}
