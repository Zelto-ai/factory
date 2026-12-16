import AppKit
import FactoryClient
import Observation
import UserNotifications

/// IDs repeat across servers and workspaces. Always address work by all three.
struct TaskRef: Hashable { let server: UUID; let workspace, task: String }

struct Scope: Hashable { let server: UUID; let workspace: String }

enum WaitingFilter: String, CaseIterable {
  case available = "Available", mine = "Assigned to me", team = "Team"
  var icon: String { self == .available ? "Inbox" : self == .mine ? "UserRound" : "UsersRound" }
}

enum Page: Hashable {
  case inbox
  case servers
  case server(UUID)
  case activity(Scope)
  case doctor(Scope)
  case tasks(Scope, WaitingFilter)
  case channel(Scope, board: String)
  /// Nil opens the first factory.
  case factory(Scope, factory: String?)

  var scope: Scope? {
    switch self {
    case .inbox, .servers, .server: nil
    case .activity(let s), .doctor(let s), .tasks(let s, _), .channel(let s, _), .factory(let s, _): s
    }
  }
}

enum Detail: Hashable {
  case task(TaskRef)
  case agent(Scope, factory: String, agent: String)
  case thread(Scope, board: String, root: Int)
  case newTask(Scope, board: String?, agent: String?)
}

/// Text for one exact revision. Kept until it is sent or discarded.
struct Draft { let base: WorkTask; var text: String }

struct WaitingItem: Identifiable {
  let server: Server
  let workspace: Workspace
  let task: WorkTask
  var id: TaskRef { TaskRef(server: server.id, workspace: workspace.id, task: task.id) }
  @MainActor var isMine: Bool { task.assignee == server.user?.id }
  @MainActor func matches(_ filter: WaitingFilter) -> Bool {
    switch filter {
    case .available: task.assignee.isEmpty
    case .mine: isMine
    case .team: !task.assignee.isEmpty && !isMine
    }
  }
  @MainActor var isActionable: Bool {
    (task.assignee.isEmpty || isMine) && server.user?.canOperate(workspace) == true
  }
}

@MainActor @Observable
final class Store {
  private(set) var servers: [Server] = []
  var page: Page = .inbox {
    didSet { if let scope = page.scope { lastScope = scope } }
  }
  var detail: Detail?
  var sidebar = true
  private var lastScope: Scope?
  var drafts: [TaskRef: Draft] = [:]
  var problem: String?
  var editingServer: ServerProfile?
  var addingServer = false
  @ObservationIgnored private var seen: [UUID: Set<String>] = [:]

  private static let key = "servers"
  private static let localKey = "localServerID"
  // UserNotifications traps outside an app bundle, as under `swift run`.
  private let notifies = Bundle.main.bundleIdentifier != nil

  init() {
    let defaults = UserDefaults.standard
    if let data = defaults.data(forKey: Self.key),
      let profiles = try? JSONDecoder().decode([ServerProfile].self, from: data)
    { profiles.forEach(attach) }
    // Keep saved remote profiles compatible with the standalone client.
    if let id = defaults.string(forKey: Self.localKey).flatMap(UUID.init(uuidString:)) {
      attach(ServerProfile(id: id, name: "This Mac", endpoint: .builtIn))
      if servers.count == 1 { page = .server(id) }
    } else if servers.isEmpty {
      startLocal()
    }
  }

  func startLocal() {
    if let local = servers.first(where: \.builtIn) { page = .server(local.id); return }
    let profile = ServerProfile(name: "This Mac", endpoint: .builtIn)
    UserDefaults.standard.set(profile.id.uuidString, forKey: Self.localKey)
    attach(profile)
    page = .server(profile.id)
  }

  private func attach(_ profile: ServerProfile) {
    let server = Server(profile)
    server.onChange = { [weak self] in self?.changed($0) }
    servers.append(server)
    server.start()
  }

  private func save() {
    let remote = servers.filter { !$0.builtIn }.map(\.profile)
    UserDefaults.standard.set(try? JSONEncoder().encode(remote), forKey: Self.key)
  }

  func server(_ id: UUID) -> Server? { servers.first { $0.id == id } }

  func put(_ profile: ServerProfile) {
    if let server = server(profile.id) {
      if server.profile.endpoint == profile.endpoint {
        server.rename(profile.name)
        return save()
      }
      // A session belongs to the address that issued it.
      remove(profile.id)
      return put(ServerProfile(name: profile.name, endpoint: profile.endpoint))
    }
    attach(profile)
    save()
    page = .server(profile.id)
    requestNotifications()
  }

  private func requestNotifications() {
    if notifies { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in } }
  }

  func remove(_ id: UUID) {
    guard let index = servers.firstIndex(where: { $0.id == id }) else { return }
    let removed = servers.remove(at: index)
    removed.stop()
    if removed.builtIn { UserDefaults.standard.removeObject(forKey: Self.localKey) }
    Keychain.set(nil, for: id)
    seen[id] = nil
    drafts = drafts.filter { $0.key.server != id }
    page = servers.isEmpty ? .inbox : .servers
    detail = nil
    save()
    badge()
  }

  /// The workspace that Factories, Channels and Activity open.
  var scope: Scope? {
    if let lastScope, workspace(lastScope) != nil { return lastScope }
    return servers.lazy.compactMap { s in s.workspaces.first.map { Scope(server: s.id, workspace: $0.id) } }.first
  }

  func workspace(_ scope: Scope) -> Workspace? {
    server(scope.server)?.workspaces.first { $0.id == scope.workspace }
  }

  /// Keep the section when changing workspace, as the web editor does.
  func open(_ scope: Scope) {
    detail = nil
    page =
      switch page {
      case .activity: .activity(scope)
      case .doctor: .doctor(scope)
      case .tasks(_, let filter): .tasks(scope, filter)
      case .channel: .tasks(scope, .available)
      case .inbox, .servers, .server, .factory: .factory(scope, factory: nil)
      }
  }

  func stopAll() { servers.forEach { $0.stop() } }

  var waiting: [WaitingItem] {
    servers.flatMap { server -> [WaitingItem] in
      let workspaces = Dictionary(server.workspaces.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
      return (server.snapshot?.tasks ?? []).compactMap { task in
        guard task.awaitsPerson, let workspace = workspaces[task.workspace] else { return nil }
        return WaitingItem(server: server, workspace: workspace, task: task)
      }
    }.sorted { $0.task.updated > $1.task.updated }
  }

  func waiting(in scope: Scope?) -> [WaitingItem] {
    guard let scope else { return waiting }
    return waiting.filter { $0.server.id == scope.server && $0.workspace.id == scope.workspace }
  }

  func resolve(_ ref: TaskRef) -> (Server, Workspace, WorkTask)? {
    guard let server = server(ref.server),
      let workspace = server.workspaces.first(where: { $0.id == ref.workspace }),
      let task = server.snapshot?.tasks.first(where: { $0.id == ref.task && $0.workspace == ref.workspace })
    else { return nil }
    return (server, workspace, task)
  }

  private func badge() {
    let count = waiting.filter(\.isActionable).count
    NSApplication.shared.dockTile.badgeLabel = count == 0 ? nil : String(count)
  }

  private func changed(_ server: Server) {
    badge()
    guard server.snapshot != nil else { seen[server.id] = nil; return }
    if server.builtIn, page == .server(server.id), seen[server.id] == nil,
      let workspace = server.workspaces.first
    {
      open(Scope(server: server.id, workspace: workspace.id))
      requestNotifications()
    }
    let items = waiting.filter { $0.server === server && $0.isActionable }
    let ids = Set(items.map { $0.workspace.id + "/" + $0.task.id })
    defer { seen[server.id] = ids }
    // The first snapshot is a backlog, not news.
    guard notifies, let before = seen[server.id] else { return }
    for item in items where !before.contains(item.workspace.id + "/" + item.task.id) {
      let content = UNMutableNotificationContent()
      content.title = item.task.status.label
      content.subtitle = "\(server.profile.name) · \(item.workspace.name)"
      content.body = item.task.title
      UNUserNotificationCenter.current().add(
        UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }
  }

  @discardableResult
  func claim(_ action: String, _ task: WorkTask, on server: Server) async -> WorkTask? {
    await perform(
      server,
      [
        "action": .string(action), "workspace": .string(task.workspace), "task": .string(task.id),
        "version": .int(task.version),
      ])
  }

  /// Run one write and report its failure. Never retries.
  @discardableResult
  func perform(_ server: Server, _ body: JSON) async -> WorkTask? {
    do {
      let task = try await server.command(body, as: WorkTask.self)
      server.refresh()
      return task
    } catch {
      problem = error.localizedDescription
      server.refresh()
      return nil
    }
  }
}
