import FactoryClient
import Foundation
import Observation

/// One server's live connection. Servers fail and recover independently.
@MainActor @Observable
final class Server: Identifiable {
  enum Phase: Equatable {
    case connecting, signedOut(initialized: Bool), online, offline(String)
  }

  private(set) var profile: ServerProfile
  private(set) var phase = Phase.connecting
  private(set) var snapshot: Snapshot?
  private(set) var user: User?
  private(set) var isLocal = false
  @ObservationIgnored var onChange: (Server) -> Void = { _ in }

  @ObservationIgnored private var client: FactoryClient?
  var builtIn: Bool { profile.endpoint == .builtIn }
  @ObservationIgnored private var engine: LocalEngine?
  var addressLabel: String { engine?.address?.absoluteString ?? profile.endpoint.label }
  @ObservationIgnored private var editor: LocalEditor?
  @ObservationIgnored private var tunnel: Tunnel?
  @ObservationIgnored private var loop: Task<Void, Never>?
  @ObservationIgnored private var nap: Task<Void, Never>?

  nonisolated let id: UUID
  var workspaces: [Workspace] { snapshot?.config.workspaces ?? [] }

  init(_ profile: ServerProfile) {
    id = profile.id
    self.profile = profile
  }

  @ObservationIgnored private var welcomePending = false

  func openEditor(workspace: String, factory: String?, welcome: Bool = false) async throws {
    guard let engine, let address = engine.address, let token = await client?.sessionToken,
      engine.isRunning, phase == .online
    else { throw Unavailable(errorDescription: "Sign in to this Mac to open the editor.") }
    if let editor { editor.show(); return }
    let editor = LocalEditor(address: address)
    self.editor = editor
    editor.onClose = { [weak self] in self?.editor = nil; self?.refresh() }
    try await editor.open(token: token, workspace: workspace, factory: factory, welcome: welcome)
  }

  func start() {
    loop?.cancel()
    loop = Task { [weak self] in
      var failures = 0
      while !Task.isCancelled {
        guard let self else { return }
        do {
          try await self.poll()
          failures = 0
        } catch let error as FactoryError where error.isUnauthorized {
          self.expire()
        } catch {
          if Task.isCancelled { return }
          failures += 1
          self.fail(error)
          if self.builtIn && self.engine?.isRunning != true { return }
        }
        // Accounts without conditional reads get the whole history each time.
        let steady = self.user?.owner == true ? 2.0 : 5.0
        await self.rest(failures == 0 ? steady : min(60, pow(2, Double(failures))))
      }
    }
  }

  private func rest(_ seconds: Double) async {
    let nap = Task<Void, Never> { try? await Task.sleep(for: .seconds(seconds)) }
    self.nap = nap
    await withTaskCancellationHandler { await nap.value } onCancel: { nap.cancel() }
  }

  /// Wake the poll loop now, for example after a write.
  func refresh() { nap?.cancel() }

  func retry() {
    if builtIn && engine?.isRunning != true {
      stop()
      set(.connecting)
      start()
    } else { refresh() }
  }

  func stop() {
    engine?.stop()
    engine = nil
    loop?.cancel()
    loop = nil
    disconnect()
  }

  private func disconnect() {
    editor?.close()
    editor = nil
    tunnel?.stop()
    tunnel = nil
    if let client { Task { await client.close() } }
    client = nil
  }

  func rename(_ name: String) { profile.name = name }

  private func connect() async throws -> FactoryClient {
    if let client, tunnel?.isRunning != false, engine?.isRunning != false { return client }
    disconnect()
    let token = Keychain.token(id)
    let client: FactoryClient
    switch try profile.endpoint.validated() {
    case .builtIn:
      if let engine, let address = engine.address, engine.isRunning {
        client = FactoryClient(base: address, token: token)
      } else {
        let local = LocalEngine()
        engine = local
        let address = try await local.start()
        try Task.checkCancellation()
        local.onExit = { [weak self, weak local] in
          guard let self, self.engine === local else { return }
          self.stop()
          self.set(.offline("The local engine stopped. Restart it to continue."))
        }
        client = FactoryClient(base: address, token: token)
      }
    case .ssh(let destination, let port):
      let tunnel = try await Tunnel.open(destination: destination, remotePort: port)
      // Removed while ssh was connecting.
      if Task.isCancelled { tunnel.stop(); throw CancellationError() }
      self.tunnel = tunnel
      client = FactoryClient(
        base: URL(string: "http://127.0.0.1:\(tunnel.localPort)")!, host: "127.0.0.1:\(port)", token: token)
    case .url(let url):
      client = FactoryClient(base: URL(string: url)!, token: token)
    }
    self.client = client
    return client
  }

  private func poll() async throws {
    let client = try await connect()
    if phase != .online || user == nil {
      let session = try await client.currentSession()
      guard let user = session.user else {
        if snapshot != nil { snapshot = nil; onChange(self) }
        self.user = nil
        set(.signedOut(initialized: session.initialized))
        return
      }
      if self.user != user { self.user = user }
      isLocal = session.local
    }
    if let next = try await client.state(), next != snapshot {
      try Task.checkCancellation()
      snapshot = next
      onChange(self)
    }
    set(.online)
    if welcomePending, let workspace = workspaces.first {
      welcomePending = false
      // A closed editor must never prevent the native inbox going online.
      try? await openEditor(workspace: workspace.id, factory: nil, welcome: true)
    }
  }

  // Observation notifies even when the value is the same.
  private func set(_ next: Phase) { if phase != next { phase = next } }

  /// Keep the last snapshot on screen while the server is unreachable.
  private func fail(_ error: Error) {
    if tunnel?.isRunning == false { disconnect() }
    set(.offline(error.localizedDescription))
  }

  private func expire() {
    welcomePending = false
    Keychain.set(nil, for: id)
    disconnect()
    snapshot = nil
    user = nil
    onChange(self)
    set(.signedOut(initialized: true))
  }

  func signIn(_ request: FactoryClient.SignIn) async throws {
    let client = try await connect()
    _ = try await client.signIn(request)
    if case .setup = request, builtIn { welcomePending = true }
    Keychain.set(await client.sessionToken, for: id)
    phase = .connecting
    refresh()
  }

  /// Returns the reason if the server could not revoke the session. The local
  /// copy is gone either way.
  func signOut() async -> String? {
    var problem: String?
    do { try await client?.signOut() } catch { problem = error.localizedDescription }
    expire()
    refresh()
    return problem
  }

  @discardableResult
  func command<T: Decodable & Sendable>(_ body: JSON, as type: T.Type = JSON.self) async throws -> T {
    guard let client, phase == .online, engine?.isRunning != false else {
      throw Unavailable(errorDescription: "\(profile.name) is not connected. Nothing was sent.")
    }
    return try await client.command(body, as: type)
  }

  struct Unavailable: LocalizedError { let errorDescription: String? }
}
