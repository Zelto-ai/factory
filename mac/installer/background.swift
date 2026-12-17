import AppKit

// The disk image contains both standard and Retina artwork in one TIFF.
let size = NSSize(width: 620, height: 360)
let logo = NSImage(contentsOfFile: "../ui/public/assets/factory-dark.svg")!

func background(scale: Int) -> NSBitmapImageRep {
  let image = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: Int(size.width) * scale, pixelsHigh: Int(size.height) * scale,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  image.size = size
  NSGraphicsContext.saveGraphicsState()
  defer { NSGraphicsContext.restoreGraphicsState() }
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
  NSColor(srgbRed: 0.035, green: 0.105, blue: 0.19, alpha: 1).setFill()
  NSRect(origin: .zero, size: size).fill()
  NSColor(srgbRed: 0.075, green: 0.255, blue: 0.49, alpha: 1).setFill()
  NSRect(x: 0, y: 0, width: size.width, height: 252).fill()
  NSColor.white.withAlphaComponent(0.07).setFill()
  for x in stride(from: 10, to: 620, by: 20) {
    NSRect(x: x, y: 0, width: 1, height: 252).fill()
  }
  for y in stride(from: 8, to: 252, by: 20) {
    NSRect(x: 0, y: y, width: 620, height: 1).fill()
  }
  logo.draw(in: NSRect(x: 236, y: 302, width: 148, height: 37))
  let hint = NSAttributedString(string: "Drag Factory into Applications to install.", attributes: [
    .font: NSFont.systemFont(ofSize: 16, weight: .medium),
    .foregroundColor: NSColor.white,
  ])
  hint.draw(at: NSPoint(x: (size.width - hint.size().width) / 2, y: 273))
  let arrow = NSBezierPath()
  arrow.lineWidth = 4
  arrow.lineCapStyle = .round
  arrow.lineJoinStyle = .round
  arrow.move(to: NSPoint(x: 265, y: 148))
  arrow.line(to: NSPoint(x: 355, y: 148))
  arrow.move(to: NSPoint(x: 341, y: 162))
  arrow.line(to: NSPoint(x: 355, y: 148))
  arrow.line(to: NSPoint(x: 341, y: 134))
  NSColor(srgbRed: 0.54, green: 0.95, blue: 0.80, alpha: 1).setStroke()
  arrow.stroke()
  return image
}

let artwork = NSBitmapImageRep.tiffRepresentationOfImageReps(in: [background(scale: 1), background(scale: 2)])!
try artwork.write(to: URL(fileURLWithPath: "build/installer.tiff"))
