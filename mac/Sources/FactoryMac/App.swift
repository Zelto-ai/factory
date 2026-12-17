import FactoryClient
import SwiftUI
#if canImport(Sparkle)
import Sparkle
#endif

final class AppDelegate: NSObject, NSApplicationDelegate {
  @MainActor var store: Store?
  func applicationDidFinishLaunching(_: Notification) {
    NSApp.setActivationPolicy(.regular)
    NSApp.activate()
  }
  func applicationWillTerminate(_: Notification) { MainActor.assumeIsolated { store?.stopAll() } }
}

@main
struct FactoryApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @State private var store: Store
  #if canImport(Sparkle)
  private let updates: SPUStandardUpdaterController?
  #endif

  init() {
    #if canImport(Sparkle)
    // A development build must never poll the production release feed.
    updates = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") == nil ? nil :
      SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
    #endif
    Assets.registerFonts()
    _store = State(initialValue: Store())
  }

  var body: some Scene {
    Window("Factory", id: "main") {
      RootView().environment(store).onAppear { delegate.store = store }
    }
    .windowStyle(.hiddenTitleBar)
    .defaultSize(width: 1240, height: 780)
    .commands {
      #if canImport(Sparkle)
      CommandGroup(after: .appInfo) {
        if let updates {
          Button("Check for Updates…") { updates.checkForUpdates(nil) }
        }
      }
      #endif
      CommandGroup(replacing: .newItem) {
        Button("New Task") { if let scope = store.scope { store.detail = .newTask(scope, board: nil, agent: nil) } }
          .keyboardShortcut("n").disabled(store.scope == nil)
        Button("Add Server…") { store.addingServer = true }.keyboardShortcut("n", modifiers: [.command, .shift])
      }
      CommandGroup(after: .sidebar) {
        Button(store.sidebar ? "Hide Sidebar" : "Show Sidebar") { store.sidebar.toggle() }
          .keyboardShortcut("s", modifiers: [.command, .control])
        Divider()
        Button("Inbox") { store.page = .inbox }.keyboardShortcut("1")
        Group {
          Button("Factories") { store.scope.map { store.page = .factory($0, factory: nil) } }.keyboardShortcut("2")
          Button("Channels") { store.scope.map { store.page = .tasks($0, .available) } }.keyboardShortcut("3")
          Button("Activity") { store.scope.map { store.page = .activity($0) } }.keyboardShortcut("4")
        }.disabled(store.scope == nil)
        Divider()
        Button("Refresh") { store.servers.forEach { $0.refresh() } }.keyboardShortcut("r")
      }
    }
  }
}

struct RootView: View {
  @Environment(Store.self) private var store

  var body: some View {
    @Bindable var store = store
    VStack(spacing: 0) {
      // Keep the first local account screen independent of workspace navigation.
      // A saved remote profile always keeps its usual server switcher.
      if let local = store.servers.first, local.builtIn, store.servers.count == 1,
        store.page == .server(local.id), local.snapshot == nil
      {
        HStack {
          Spacer()
          Button("Connect to another server") { store.addingServer = true }.buttonStyle(.textLink)
        }
        .padding(.trailing, 24).frame(height: WindowChrome.height)
        .background(WindowDrag()).background(Color.field)
        ServerView(server: local)
      } else {
        Header()
        HStack(spacing: 0) {
          Rail()
          if store.sidebar { sidebar }
          page.frame(maxWidth: .infinity, maxHeight: .infinity)
          if store.detail != nil { DetailPanel() }
        }
      }
    }
    .ignoresSafeArea()
    .frame(minWidth: 980, minHeight: 560)
    .background(Color.nav).background(WindowChrome())
    .font(.ui()).foregroundStyle(Color.ink).tint(Color(hex: 0x3882e8))
    .preferredColorScheme(.dark)
    .sheet(isPresented: $store.addingServer) { ServerForm(profile: nil) }
    .sheet(item: $store.editingServer) { ServerForm(profile: $0) }
    .alert("That didn’t work", isPresented: Binding(get: { store.problem != nil }, set: { if !$0 { store.problem = nil } })) {
      Button("OK") {}
    } message: { Text(store.problem ?? "") }
  }

  @ViewBuilder private var sidebar: some View {
    switch store.page {
    case .factory(let scope, let id):
      if let server = store.server(scope.server), let workspace = store.workspace(scope) {
        FactorySidebar(server: server, workspace: workspace, scope: scope, selected: id ?? workspace.factories.first?.id)
      }
    case .channel(let scope, _), .tasks(let scope, _):
      if let server = store.server(scope.server), let workspace = store.workspace(scope) {
        ChannelSidebar(server: server, workspace: workspace, scope: scope)
      }
    default: EmptyView()
    }
  }

  @ViewBuilder private var page: some View {
    switch store.page {
    case .inbox: WaitingView(scope: nil)
    case .servers: ServersView()
    case .server(let id): if let server = store.server(id) { ServerView(server: server).id(id) }
    case .activity(let scope): scoped(scope) { ActivityView(server: $0, workspace: $1, scope: scope) }.id(scope)
    case .doctor(let scope): scoped(scope) { server, _ in DoctorView(server: server, scope: scope) }.id(scope)
    case .tasks(let scope, _): scoped(scope) { _, _ in WaitingView(scope: scope) }.id(scope)
    case .channel(let scope, let board):
      scoped(scope) { server, workspace in
        if let board = workspace.board(board) {
          ChannelView(server: server, workspace: workspace, scope: scope, board: board)
        } else { Gone("Channel") }
      }.id(store.page)
    case .factory(let scope, let id):
      scoped(scope) { server, workspace in
        if let factory = id == nil ? workspace.factories.first : workspace.factories.first(where: { $0.id == id }) {
          CanvasView(server: server, workspace: workspace, scope: scope, factory: factory).id(factory.id)
        } else if id == nil {
          Empty(icon: "Factory", title: "No factories yet", detail: "Create one in the server’s web editor.")
        } else { Gone("Factory") }
      }
    }
  }

  @ViewBuilder private func scoped(_ scope: Scope, @ViewBuilder _ content: (Server, Workspace) -> some View) -> some View {
    if let server = store.server(scope.server) {
      if let workspace = store.workspace(scope) {
        VStack(spacing: 0) {
          if case .offline(let reason) = server.phase {
            HStack(spacing: 8) {
              Icon("TriangleAlert", 15)
              Text("Showing the last update. \(reason)").lineLimit(2)
              Spacer()
              if server.builtIn { Button("Try again") { server.retry() }.buttonStyle(.secondary) }
            }.font(.ui(12)).foregroundStyle(Color.gold).padding(10).background(Color.gold.opacity(0.1))
          }
          content(server, workspace).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      } else { ServerView(server: server) }
    } else { Gone("Server") }
  }
}

struct Gone: View {
  let kind: String
  init(_ kind: String) { self.kind = kind }
  var body: some View { Empty(icon: "Search", title: "\(kind) no longer available") }
}

private struct Header: View {
  @Environment(Store.self) private var store

  private var caption: String {
    switch store.page {
    case .inbox: return "Inbox"
    case .servers: return "Servers"
    case .server(let id): return store.server(id)?.profile.name ?? "Server"
    case .activity: return "Activity"
    case .doctor: return "Doctor"
    case .channel, .tasks: return "Channels"
    case .factory(let scope, let id):
      let factories = store.workspace(scope)?.factories ?? []
      return (id == nil ? factories.first : factories.first { $0.id == id })?.name ?? "Factories"
    }
  }
  private var hasSidebar: Bool {
    switch store.page {
    case .factory, .channel, .tasks: true
    default: false
    }
  }

  var body: some View {
    HStack(spacing: 10) {
      Image(nsImage: Assets.image("Images/factory-dark.svg")).resizable().scaledToFit().frame(width: 105)
        .accessibilityLabel("Factory").allowsHitTesting(false)
      Text("beta").font(.ui(11)).offset(y: 4).padding(.leading, -4).allowsHitTesting(false)
      Color.edge.frame(width: 1, height: 28).padding(.horizontal, 8)
      if hasSidebar { IconButton(label: "Toggle sidebar", icon: "PanelLeft") { store.sidebar.toggle() } }
      if let scope = store.page.scope, let server = store.server(scope.server), let workspace = store.workspace(scope) {
        WorkspaceMenu { 
          WorkspaceLogo(workspace: workspace)
          VStack(alignment: .leading, spacing: 0) {
            Text(workspace.name).font(.ui(13, .medium)).lineLimit(1)
            if store.servers.count > 1 { Text(server.profile.name).font(.ui(10.5)).foregroundStyle(Color.faint).lineLimit(1) }
          }
        }
        Text("/").font(.ui(17)).foregroundStyle(Color(hex: 0x6181a8))
        Text(caption).font(.ui(13, .medium)).lineLimit(1).allowsHitTesting(false)
        Spacer(minLength: 12)
        HeaderActions(server: server, workspace: workspace, scope: scope)
      } else {
        if store.scope != nil {
          WorkspaceMenu {
            Icon("Globe").foregroundStyle(Color.sky)
            Text("All servers").font(.ui(13, .medium))
          }
          Text("/").font(.ui(17)).foregroundStyle(Color(hex: 0x6181a8))
        }
        Text(caption).font(.ui(13, .medium)).allowsHitTesting(false)
        Spacer()
      }
    }
    .padding(.leading, 94).padding(.trailing, 18).frame(height: WindowChrome.height)
    .background(WindowDrag()).background(Color.nav)
    .overlay(alignment: .bottom) { Rule() }
  }
}

private struct HeaderActions: View {
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let scope: Scope

  var body: some View {
    let paused = server.snapshot?.paused.contains(workspace.id) == true
    let online = server.phase == .online
    let operates = server.user?.canOperate(workspace) == true
    let pauses = server.user?.owner == true || (server.user?.roles[workspace.id] == "admin" && operates)
    HStack(spacing: 8) {
      Circle().fill(!online ? Color.alarm : paused ? .gold : .mint).frame(width: 7, height: 7)
      Text(!online ? "Offline" : paused ? "Paused" : "Live").foregroundStyle(Color.soft)
      if pauses {
        IconButton(label: paused ? "Resume workspace" : "Pause workspace", icon: paused ? "Play" : "Pause", size: 13) {
          Task {
            let body: JSON = ["action": paused ? "resume" : "pause", "workspace": .string(workspace.id)]
            do { try await server.command(body) } catch { store.problem = error.localizedDescription }
            server.refresh()
          }
        }.disabled(!online)
      }
    }
    if server.builtIn {
      Button {
        let factory: String? = if case .factory(_, let id) = store.page { id } else { nil }
        Task {
          do { try await server.openEditor(workspace: workspace.id, factory: factory) }
          catch { store.problem = error.localizedDescription }
        }
      } label: { Icon("Pencil", 15); Text("Open editor") }
        .buttonStyle(.secondary).disabled(!online).help("Edit factories, use Chat and manage settings")
    }
    if operates {
      Button {
        var board: String?
        if case .channel(_, let id) = store.page { board = id }
        store.detail = .newTask(scope, board: board, agent: nil)
      } label: { Icon("Plus"); Text("New task") }
        .buttonStyle(.primary).disabled(!online || (workspace.boards.isEmpty && workspace.agents.isEmpty))
    } else {
      Text("Read only").font(.ui(12)).foregroundStyle(Color.sky).padding(.horizontal, 7).padding(.vertical, 3)
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.edge))
    }
  }
}

/// Every workspace on every server.
private struct WorkspaceMenu<Title: View>: View {
  @Environment(Store.self) private var store
  @ViewBuilder let title: Title
  @State private var open = false

  var body: some View {
    Button { open.toggle() } label: {
      title
      Icon("ChevronDown", 14).foregroundStyle(Color.faint)
    }
    .buttonStyle(FactoryButton(height: 40)).accessibilityLabel("Choose a workspace")
    .popover(isPresented: $open, arrowEdge: .bottom) {
      ScrollView {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(store.servers) { server in
            HStack(spacing: 7) {
              Circle().fill(server.lamp).frame(width: 7, height: 7)
              Text(server.profile.name).font(.ui(11, .semibold)).foregroundStyle(Color.faint)
            }.padding(.horizontal, 10).padding(.top, 10).padding(.bottom, 4)
            ForEach(server.workspaces) { workspace in
              let scope = Scope(server: server.id, workspace: workspace.id)
              RowButton(action: { open = false; store.open(scope) }) {
                HStack(spacing: 9) {
                  WorkspaceLogo(workspace: workspace, size: 21)
                  Text(workspace.name)
                  Spacer()
                  if store.page.scope == scope { Icon("Check", 15) }
                }.padding(.horizontal, 10).frame(height: 34)
              }
            }
            if server.workspaces.isEmpty {
              RowButton(action: { open = false; store.page = .server(server.id) }) {
                Text(server.summary).foregroundStyle(Color.soft).padding(.horizontal, 10).frame(height: 34)
              }
            }
          }
          Rule().padding(.vertical, 6)
          RowButton(action: { open = false; store.addingServer = true }) {
            HStack(spacing: 9) { Icon("Plus"); Text("Add server") }.padding(.horizontal, 10).frame(height: 34)
          }
        }.padding(6)
      }
      .frame(width: 264).frame(maxHeight: 480).font(.ui()).foregroundStyle(Color.ink).background(Color.panel)
    }
  }
}

extension Server {
  var lamp: Color {
    switch phase {
    case .online: .mint
    case .connecting: .faint
    case .signedOut: .gold
    case .offline: .alarm
    }
  }
  var summary: String {
    switch phase {
    case .online: "Connected"
    case .connecting: "Connecting…"
    case .signedOut: "Sign in"
    case .offline: "Can’t connect"
    }
  }
}

private struct Rail: View {
  @Environment(Store.self) private var store

  var body: some View {
    let scope = store.scope
    let count = store.waiting.filter(\.isActionable).count
    VStack(spacing: 6) {
      item("Inbox", "Inbox", on: store.page == .inbox, count: count) { store.page = .inbox }
      if let scope {
        item("Factories", "Workflow", on: section == 1) { store.page = .factory(scope, factory: nil) }
        item("Channels", "Hash", on: section == 2) { store.page = .tasks(scope, .available) }
        item("Activity", "Activity", on: section == 3) { store.page = .activity(scope) }
      }
      Spacer()
      if let scope { item("Doctor", "Stethoscope", on: section == 4) { store.page = .doctor(scope) } }
      item("Servers", "Server", on: section == 5) { store.page = .servers }
    }
    .padding(.vertical, 12).frame(width: 72).background(Color.rail)
    .overlay(alignment: .trailing) { Color.edge.frame(width: 1) }
  }

  private var section: Int {
    switch store.page {
    case .inbox: 0
    case .factory: 1
    case .channel, .tasks: 2
    case .activity: 3
    case .doctor: 4
    case .servers, .server: 5
    }
  }

  private func item(_ title: String, _ icon: String, on: Bool, count: Int = 0, _ action: @escaping () -> Void) -> some View {
    RailButton(title: title, icon: icon, on: on, count: count) { store.detail = nil; action() }
  }
}

private struct RailButton: View {
  let title, icon: String
  let on: Bool
  let count: Int
  let action: () -> Void
  @State private var hovering = false
  var body: some View {
    Button(action: action) {
      VStack(spacing: 4) {
        Icon(icon, 22).frame(width: 36, height: 36)
          .background(on ? Color(hex: 0x316bd2) : hovering ? Color(hex: 0x21395a) : .clear, in: RoundedRectangle(cornerRadius: 11))
          .overlay(alignment: .topTrailing) {
            if count > 0 {
              Text("\(count)").font(.ui(10.5, .bold)).foregroundStyle(Color.rail).padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18)
                .background(Color(hex: 0xffcb67), in: Capsule()).overlay(Capsule().stroke(Color.rail, lineWidth: 2)).offset(x: 9, y: -5)
            }
          }
        Text(title).font(.ui(11, .medium))
      }
      .foregroundStyle(on || hovering ? .white : Color(hex: 0xb4c9e6)).frame(width: 72, height: 64).contentShape(Rectangle())
    }.buttonStyle(.plain).onHover { hovering = $0 }
    .accessibilityLabel(count > 0 ? "\(title), \(count) waiting" : title).accessibilityAddTraits(on ? .isSelected : [])
  }
}

// MARK: Inspector

private struct DetailPanel: View {
  @Environment(Store.self) private var store
  @AppStorage("inspectorWidth") private var width = 366.0
  @State private var start: Double?

  var body: some View {
    content
      .frame(width: width).frame(maxHeight: .infinity).background(Color.nav)
      .overlay(alignment: .leading) {
        Color.edge.frame(width: 1).overlay {
          Color.clear.frame(width: 9).contentShape(Rectangle())
            .onHover { $0 ? NSCursor.resizeLeftRight.push() : NSCursor.pop() }
            .gesture(
              DragGesture(coordinateSpace: .global).onChanged {
                let from = start ?? width
                start = from
                width = min(720, max(320, from - $0.translation.width))
              }.onEnded { _ in start = nil })
        }
      }
  }

  @ViewBuilder private var content: some View {
    switch store.detail {
    case .task(let ref):
      if let (server, workspace, task) = store.resolve(ref) {
        TaskView(server: server, workspace: workspace, task: task, ref: ref).id(ref)
      } else { missing("Task") }
    case .agent(let scope, let factoryID, let agentID):
      if let server = store.server(scope.server), let workspace = store.workspace(scope),
        let factory = workspace.factories.first(where: { $0.id == factoryID }),
        let agent = factory.agents.first(where: { $0.id == agentID })
      {
        AgentView(server: server, workspace: workspace, scope: scope, factory: factory, agent: agent).id(store.detail)
      } else { missing("Agent") }
    case .thread(let scope, let boardID, let root):
      if let server = store.server(scope.server), let workspace = store.workspace(scope), let board = workspace.board(boardID) {
        VStack(spacing: 0) {
          PanelHead(icon: "MessageSquare", title: "Thread") { Text("# " + board.name).foregroundStyle(Color.soft) }
          Conversation(server: server, workspace: workspace, scope: scope, board: board, thread: root)
        }.id(store.detail)
      } else { missing("Channel") }
    case .newTask(let scope, let board, let agent):
      if let server = store.server(scope.server), let workspace = store.workspace(scope) {
        NewTaskForm(server: server, workspace: workspace, scope: scope, board: board, agent: agent).id(store.detail)
      } else { missing("Workspace") }
    case nil: EmptyView()
    }
  }
  private func missing(_ kind: String) -> some View {
    VStack { PanelHead(icon: "Search", title: kind) { EmptyView() }; Gone(kind); Spacer() }
  }
}

struct PanelHead<Extra: View>: View {
  @Environment(Store.self) private var store
  let icon, title: String
  @ViewBuilder let extra: Extra
  var body: some View {
    HStack(spacing: 9) {
      Icon(icon).foregroundStyle(Color.sky)
      Text(title).font(.ui(15, .semibold)).tracking(-0.3).lineLimit(1)
      Spacer(minLength: 4)
      extra
      Button { store.detail = nil } label: { Icon("X") }.buttonStyle(FactoryButton()).keyboardShortcut(.cancelAction)
        .help("Close").accessibilityLabel("Close")
    }
    .padding(.leading, 15).padding(.trailing, 6).frame(height: 56).overlay(alignment: .bottom) { Rule() }
  }
}
