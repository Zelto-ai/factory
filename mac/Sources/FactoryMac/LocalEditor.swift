import AppKit
import WebKit

/// Keep the complete editor in its own window so the native inbox and inspector
/// remain available. Each session has a private, memory-only cookie store.
@MainActor
final class LocalEditor: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  private let address: URL
  private let window: NSWindow
  private let web: WKWebView
  var onClose: () -> Void = {}

  init(address: URL) {
    self.address = address
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    web = WKWebView(frame: .zero, configuration: configuration)
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1200, height: 760),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    super.init()
    window.title = "Factory Editor — This Mac"
    window.isReleasedWhenClosed = false
    window.contentView = web
    window.delegate = self
    window.center()
    web.navigationDelegate = self
    web.uiDelegate = self
  }

  func open(token: String, workspace: String, factory: String?, welcome: Bool) async throws {
    let header = "factory_session_\(address.port!)=\(token); HttpOnly; SameSite=Strict; Path=/api/v1"
    guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: address).first else {
      close()
      throw Server.Unavailable(errorDescription: "Couldn’t open the editor with your session.")
    }
    await web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
    guard web.navigationDelegate != nil else { return }
    // Workspace and factory IDs are restricted to lowercase ASCII, digits, _ and -.
    var parts = URLComponents(url: address, resolvingAgainstBaseURL: false)!
    parts.fragment = "workspace=\(workspace)" + (welcome ? "&page=welcome" : (factory.map { "&factory=\($0)" } ?? ""))
    web.load(URLRequest(url: parts.url!))
    show()
  }

  func show() { window.makeKeyAndOrderFront(nil) }
  func close() { window.close() }
  func windowWillClose(_: Notification) {
    web.stopLoading()
    web.navigationDelegate = nil
    onClose()
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    guard let url = action.request.url else { return .cancel }
    if action.shouldPerformDownload && ["blob", "data"].contains(url.scheme) { return .download }
    if url.scheme == address.scheme && url.host == address.host && url.port == address.port { return .allow }
    if (action.navigationType == .linkActivated || action.targetFrame == nil),
      url.scheme == "https" || (url.scheme == "http" && ["127.0.0.1", "localhost"].contains(url.host))
    { NSWorkspace.shared.open(url) }
    return .cancel
  }

  func webView(_: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame _: WKFrameInfo) async -> Bool {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
  }

  func webView(_: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame _: WKFrameInfo) async -> [URL]? {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
  }

  func webView(_: WKWebView, navigationAction _: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
  }

  func download(_: WKDownload, decideDestinationUsing _: URLResponse, suggestedFilename: String) async -> URL? {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = suggestedFilename
    return await panel.beginSheetModal(for: window) == .OK ? panel.url : nil
  }
}
