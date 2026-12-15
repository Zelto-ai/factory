import AppKit
import SwiftUI

/// Centers the window buttons in the taller Factory header.
struct WindowChrome: NSViewRepresentable {
  static let height: CGFloat = 58
  func makeNSView(context _: Context) -> Probe { Probe() }
  func updateNSView(_: Probe, context _: Context) {}

  final class Probe: NSView {
    private var observers: [NSObjectProtocol] = []
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      observers.forEach(NotificationCenter.default.removeObserver)
      observers = []
      guard let window else { return }
      window.backgroundColor = NSColor(Color.nav)
      let names = [
        NSWindow.didResizeNotification, NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification,
        NSWindow.didExitFullScreenNotification, NSWindow.didUpdateNotification,
      ]
      observers = names.map {
        NotificationCenter.default.addObserver(forName: $0, object: window, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.place() }
        }
      }
      place()
    }
    private func place() {
      guard let window, !window.styleMask.contains(.fullScreen),
        let buttons = [.closeButton, .miniaturizeButton, .zoomButton].map(window.standardWindowButton) as? [NSButton],
        let bar = buttons[0].superview?.superview
      else { return }
      let frame = NSRect(x: 0, y: window.frame.height - WindowChrome.height, width: window.frame.width, height: WindowChrome.height)
      if bar.frame != frame { bar.frame = frame }
      for (i, button) in buttons.enumerated() {
        let origin = NSPoint(x: 18 + CGFloat(i) * 22, y: (WindowChrome.height - button.frame.height) / 2)
        if button.frame.origin != origin { button.setFrameOrigin(origin) }
      }
    }
  }
}

/// Empty header space moves the window, like a title bar.
struct WindowDrag: NSViewRepresentable {
  func makeNSView(context _: Context) -> NSView { Handle() }
  func updateNSView(_: NSView, context _: Context) {}
  private final class Handle: NSView {
    override func mouseDown(with event: NSEvent) {
      if event.clickCount == 2 { window?.performZoom(nil) } else { window?.performDrag(with: event) }
    }
  }
}
