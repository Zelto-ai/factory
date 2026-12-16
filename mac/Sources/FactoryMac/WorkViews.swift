import FactoryClient
import SwiftUI

/// Work waiting for a person. One workspace, or every server when `scope` is nil.
struct WaitingView: View {
  @Environment(Store.self) private var store
  let scope: Scope?
  @State private var inboxFilter = WaitingFilter.available
  @State private var board = ""
  @State private var query = ""

  private var filter: Binding<Int> {
    let all = WaitingFilter.allCases
    return Binding(
      get: {
        if case .tasks(_, let filter) = store.page { return all.firstIndex(of: filter)! }
        return all.firstIndex(of: inboxFilter)!
      },
      set: { if let scope { store.page = .tasks(scope, all[$0]) } else { inboxFilter = all[$0] } })
  }

  var body: some View {
    if scope == nil, store.servers.isEmpty { welcome } else { page }
  }

  private var welcome: some View {
    VStack(spacing: 12) {
      Image(nsImage: Assets.image("Images/mark-dark.svg")).resizable().scaledToFit().frame(width: 54)
      Text("Connect your first server").font(.ui(24, .semibold)).tracking(-0.6)
      Text("Work that needs you, from every Factory server, appears here.\nAgents keep running on their servers.")
        .foregroundStyle(Color.soft).multilineTextAlignment(.center).lineSpacing(4)
      Button { store.addingServer = true } label: { Icon("Plus"); Text("Add server") }.buttonStyle(.primary).padding(.top, 8)
    }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(hex: 0x081830))
  }

  private var page: some View {
    let filters = WaitingFilter.allCases
    let term = query.trimmingCharacters(in: .whitespaces).lowercased()
    let found = store.waiting(in: scope).filter { item in
      (board.isEmpty || item.task.board == board)
        && (term.isEmpty
          || [item.task.input, item.task.output, item.task.id, item.workspace.name, item.server.profile.name]
            .contains { $0.lowercased().contains(term) })
    }
    let rows = found.filter { $0.matches(filters[filter.wrappedValue]) }
    let workspace = scope.flatMap(store.workspace)
    return ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        PageTitle(
          title: scope == nil ? "Inbox" : "Tasks",
          detail: workspace.map { "Pick up a review from any factory in \($0.name)." } ?? "Reviews and questions from all your servers.")
        HStack {
          if let workspace {
            SelectMenu(
              label: "Channel", selection: $board, options: [("", "All channels")] + workspace.boards.map { ($0.id, $0.name) },
              icon: "Hash", width: 185, height: 38)
          }
          Spacer()
          SearchField(prompt: "Search tasks…", text: $query, height: 38).frame(width: 215)
        }.padding(.top, 22).padding(.bottom, 14)
        TabBar(
          tabs: filters.enumerated().map { i, f in
            Tab(id: i, title: f.rawValue, icon: f.icon, count: found.filter { $0.matches(f) }.count)
          }, selection: filter)
        VStack(spacing: 0) {
          if rows.isEmpty {
            Empty(
              icon: "CircleCheck", title: term.isEmpty ? "Nothing here" : "No matching work",
              detail: "Reviews and questions appear when work needs a person.")
          }
          ForEach(rows) { item in
            if item.id != rows.first?.id { Rule() }
            WaitingRow(item: item, showsServer: scope == nil)
          }
        }.card(.nav).padding(.top, 16)
        if let workspace, let scope, !workspace.boards.isEmpty {
          Text("Workspace channels").font(.ui(13, .semibold)).padding(.top, 36).padding(.bottom, 18)
          LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 10)], spacing: 10) {
            ForEach(workspace.boards) { board in
              RowButton(radius: 12, action: { store.page = .channel(scope, board: board.id) }) {
                HStack(spacing: 12) {
                  Icon("Hash").foregroundStyle(Color.sky)
                  VStack(alignment: .leading, spacing: 4) {
                    Text(board.name).lineLimit(1)
                    Text(board.review ? "Review required" : "Automatic pickup").font(.ui(12)).foregroundStyle(Color.soft)
                  }
                }.padding(.horizontal, 16).frame(height: 70)
              }.card(.nav)
            }
          }
        }
      }
      .frame(maxWidth: 1000).padding(.horizontal, 46).padding(.vertical, 44).frame(maxWidth: .infinity)
    }.background(Color(hex: 0x081830))
  }
}

private struct WaitingRow: View {
  @Environment(Store.self) private var store
  let item: WaitingItem
  let showsServer: Bool
  @State private var busy = false

  var body: some View {
    let operates = item.server.user?.canOperate(item.workspace) == true
    HStack(spacing: 10) {
      RowButton(selected: store.detail == .task(item.id), radius: 0, action: { store.detail = .task(item.id) }) {
        VStack(alignment: .leading, spacing: 7) {
          HStack(spacing: 10) {
            HStack(spacing: 5) {
              Circle().frame(width: 6, height: 6)
              Icon(item.task.status == .review ? "ShieldCheck" : "MessageSquare", 14)
              Text(item.task.status == .review ? "Review" : "Answer").font(.ui(11, .semibold))
            }.foregroundStyle(Color.gold)
            HStack(spacing: 4) {
              Icon("Hash", 14)
              Text(item.workspace.board(item.task.board)?.name ?? item.task.board).font(.ui(12))
            }.foregroundStyle(Color.soft)
            if showsServer {
              Text("\(item.server.profile.name) / \(item.workspace.name)").font(.ui(12)).foregroundStyle(Color.faint).lineLimit(1)
            }
          }
          Text(item.task.title).font(.ui(15, .medium)).lineSpacing(3).lineLimit(2).multilineTextAlignment(.leading)
          Text(Date(timeIntervalSince1970: item.task.updated), format: .dateTime.month().day().hour().minute())
            .font(.ui(12)).foregroundStyle(Color.faint)
        }.padding(18)
      }
      if operates, item.task.assignee.isEmpty {
        Button {
          busy = true
          Task {
            if await store.claim("pick", item.task, on: item.server) != nil { store.detail = .task(item.id) }
            busy = false
          }
        } label: { Icon("Hand", 16); Text("Pick up") }
          .buttonStyle(.secondary).disabled(busy || store.drafts[item.id] != nil).padding(.trailing, 18)
      }
    }
  }
}

struct ActivityView: View {
  private enum Filter: Hashable { case all, attention, status(Status) }
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let scope: Scope
  @State private var filter = Filter.all
  @State private var query = ""
  @State private var limit = 100

  private func matches(_ task: WorkTask, _ term: String) -> Bool {
    switch filter {
    case .all: break
    case .attention: guard task.needsAttention else { return false }
    case .status(let wanted): guard task.displayStatus(in: workspace) == wanted else { return false }
    }
    return term.isEmpty
      || [
        task.id, task.input, task.output, task.error, workspace.agent(task.agent)?.name ?? task.agent,
        "#" + (workspace.board(task.board)?.name ?? task.board),
      ].contains { $0.lowercased().contains(term) }
  }

  var body: some View {
    let all = (server.snapshot?.tasks ?? []).filter { $0.workspace == workspace.id }
    let term = query.trimmingCharacters(in: .whitespaces).lowercased()
    let rows = all.filter { matches($0, term) }.sorted { $0.updated > $1.updated }
    let attention = all.filter(\.needsAttention).count
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        PageTitle(
          title: "Activity",
          detail: "\(all.count) \(all.count == 1 ? "task" : "tasks") · \(attention) \(attention == 1 ? "needs" : "need") attention",
          icon: "Activity")
        HStack(spacing: 10) {
          SearchField(prompt: "Search task history…", text: $query)
          SelectMenu(
            label: "Status", selection: $filter,
            options: [(.all, "All tasks"), (.attention, "Needs attention")]
              + Status.allCases.filter { $0 != .unknown }.map { (.status($0), $0.label) },
            icon: "ListFilter", width: 190, height: 40)
        }.padding(.top, 26).padding(.bottom, 22)
        TaskTable(rows: Array(rows.prefix(limit)), workspace: workspace, scope: scope)
        if rows.count > limit {
          Button("Show more") { limit += 100 }.buttonStyle(.secondary).frame(maxWidth: .infinity).padding(.top, 18)
        }
      }
      .frame(maxWidth: 1100).padding(.horizontal, 46).padding(.vertical, 52).frame(maxWidth: .infinity)
    }.background(Color(hex: 0x0b1b34))
  }
}

struct TaskTable: View {
  @Environment(Store.self) private var store
  let rows: [WorkTask]
  let workspace: Workspace
  let scope: Scope
  @State private var width = 1000.0

  var body: some View {
    // Columns would squeeze out the title beside an open inspector.
    let compact = width < 640
    LazyVStack(spacing: 0) {
      if !compact {
        columns {
          Text("Task")
        } status: { Text("Status") } destination: { Text("Destination") } updated: { Text("Last updated") } end: { Color.clear }
          .font(.ui(12, .medium)).foregroundStyle(Color(hex: 0xbdd1ea)).frame(height: 40).background(Color(hex: 0x152b4b))
      }
      if rows.isEmpty { Empty(icon: "Inbox", title: "No tasks") }
      ForEach(rows) { task in
        let ref = TaskRef(server: scope.server, workspace: scope.workspace, task: task.id)
        if !compact || task.id != rows.first?.id { Rule() }
        RowButton(selected: store.detail == .task(ref), radius: 0, action: { store.detail = .task(ref) }) {
          if compact { stacked(task) } else { row(task) }
        }
      }
    }
    .card()
    .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
  }

  private func title(_ task: WorkTask) -> some View {
    Text(task.title).font(.ui(13, .medium)).lineSpacing(3).lineLimit(2).multilineTextAlignment(.leading)
  }
  private func board(_ task: WorkTask) -> String {
    task.board.isEmpty ? "" : "#" + (workspace.board(task.board)?.name ?? task.board)
  }

  private func stacked(_ task: WorkTask) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      title(task)
      HStack(spacing: 12) {
        StatusLabel(status: task.displayStatus(in: workspace))
        Text(board(task)).font(.ui(12)).foregroundStyle(Color.faint).lineLimit(1)
        Spacer(minLength: 0)
        Stamp(seconds: task.updated)
      }
    }.padding(16)
  }

  private func row(_ task: WorkTask) -> some View {
    columns {
      title(task)
    } status: {
      StatusLabel(status: task.displayStatus(in: workspace))
    } destination: {
      VStack(alignment: .leading, spacing: 3) {
        if !task.agent.isEmpty { Text(workspace.agent(task.agent)?.name ?? task.agent) }
        if !task.board.isEmpty { Text(board(task)).foregroundStyle(Color.faint) }
      }.font(.ui(12)).foregroundStyle(Color.soft).lineLimit(1)
    } updated: { Stamp(seconds: task.updated) } end: { Icon("ChevronRight", 15) }
      .frame(minHeight: 66)
  }

  private func columns(
    @ViewBuilder _ title: () -> some View, @ViewBuilder status: () -> some View,
    @ViewBuilder destination: () -> some View, @ViewBuilder updated: () -> some View,
    @ViewBuilder end: () -> some View
  ) -> some View {
    HStack(spacing: 14) {
      title().frame(maxWidth: .infinity, alignment: .leading)
      status().frame(width: 122, alignment: .leading)
      destination().frame(width: 130, alignment: .leading)
      updated().frame(width: 132, alignment: .leading)
      end().foregroundStyle(Color.soft).frame(width: 15, height: 15)
    }.padding(.horizontal, 20)
  }
}

struct DoctorView: View {
  @Environment(Store.self) private var store
  let server: Server
  let scope: Scope
  @State private var checks: [DoctorReport.Check]?
  @State private var error: String?
  @State private var scan = 0
  @State private var level = ""

  private static let groups = [
    ("error", "Errors", "CircleX", Color.alarm), ("warning", "Warnings", "TriangleAlert", Color.gold),
    ("ok", "Passed", "CircleCheck", Color.mint),
  ]

  var body: some View {
    let checks = checks ?? []
    let detail =
      error != nil ? "Check failed"
      : self.checks == nil ? "Checking workspace…"
      : checks.isEmpty ? "No checks available" : "\(checks.filter { $0.level == "ok" }.count) of \(checks.count) checks passed"
    ScrollView {
      VStack(alignment: .leading, spacing: 22) {
        HStack {
          PageTitle(title: "Doctor", detail: detail, icon: "Stethoscope")
          Button { scan += 1 } label: { Icon("RotateCcw", 16); Text("Rescan") }.buttonStyle(.secondary)
            .disabled(self.checks == nil && error == nil)
        }
        if let error { Text(error).foregroundStyle(Color.alarm) }
        if !checks.isEmpty {
          HStack(spacing: 6) {
            chip("", "All", checks.count)
            ForEach(Self.groups, id: \.0) { key, title, _, _ in chip(key, title, checks.filter { $0.level == key }.count) }
          }
        }
        ForEach(Self.groups, id: \.0) { key, title, icon, color in
          let items = checks.filter { $0.level == key }
          if !items.isEmpty, level.isEmpty || level == key {
            VStack(alignment: .leading, spacing: 10) {
              HStack(spacing: 8) { Icon(icon, 16); Text("\(title) · \(items.count)").font(.ui(13, .semibold)) }.foregroundStyle(color)
              VStack(spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.offset) { i, check in
                  if i > 0 { Rule() }
                  VStack(alignment: .leading, spacing: 5) {
                    Text(check.target).font(.ui(13, .medium))
                    Text(check.message).foregroundStyle(Color.soft).fixedSize(horizontal: false, vertical: true)
                    Text(check.code).font(.code(10.5)).foregroundStyle(Color.faint)
                  }.textSelection(.enabled).padding(16).frame(maxWidth: .infinity, alignment: .leading)
                }
              }.card()
            }
          }
        }
      }
      .frame(maxWidth: 1100).padding(.horizontal, 46).padding(.vertical, 52).frame(maxWidth: .infinity)
    }
    .background(Color(hex: 0x0b1b34))
    .task(id: scan) {
      self.checks = nil
      error = nil
      level = ""
      do {
        self.checks = try await server.command(
          ["action": "doctor", "workspace": .string(scope.workspace)], as: DoctorReport.self
        ).checks
      } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
  }

  private func chip(_ key: String, _ title: String, _ count: Int) -> some View {
    Button { level = key } label: {
      Text(title)
      Text("\(count)").font(.code()).foregroundStyle(Color.sky)
    }.buttonStyle(FactoryButton(kind: level == key ? .secondary : .plain)).disabled(count == 0)
      .accessibilityAddTraits(level == key ? .isSelected : [])
  }
}

// MARK: Inspector

struct NewTaskForm: View {
  private enum Target: Hashable { case board(String), agent(String) }
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let scope: Scope
  @State private var target: Target?
  @State private var input = ""
  // Sending the same text again after a timeout must not queue it twice.
  @State private var key = UUID().uuidString.lowercased()
  @State private var busy = false
  @State private var error: String?

  init(server: Server, workspace: Workspace, scope: Scope, board: String?, agent: String?) {
    self.server = server
    self.workspace = workspace
    self.scope = scope
    let first = board ?? workspace.agents.first?.watches.first ?? workspace.boards.first?.id
    _target = State(
      initialValue: agent.map(Target.agent) ?? first.map(Target.board) ?? workspace.agents.first.map { .agent($0.id) })
  }

  var body: some View {
    VStack(spacing: 0) {
      PanelHead(icon: "Plus", title: "New task") { EmptyView() }
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          Labeled(title: "Send to") {
            SelectMenu(
              label: "Send to", selection: $target,
              options: workspace.boards.map { (Target?.some(.board($0.id)), "# " + $0.name) }
                + workspace.agents.filter(\.enabled).map { (Target?.some(.agent($0.id)), $0.name + " (direct run)") })
          }
          Labeled(title: "Task") {
            TextField("", text: $input, prompt: Text("What needs to happen?").foregroundStyle(Color(hex: 0x8ca4c2)), axis: .vertical)
              .lineLimit(8...18).modifier(FieldBox()).accessibilityLabel("Task")
          }
          Text("Runs on \(server.profile.name).").font(.ui(12)).foregroundStyle(Color.faint)
          if let error { Text(error).foregroundStyle(Color.alarm) }
          Button { submit() } label: { Icon("Plus", 16); Text("Add task") }
            .buttonStyle(FactoryButton(kind: .primary, wide: true)).keyboardShortcut(.return, modifiers: .command)
            .disabled(busy || target == nil || input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }.padding(20)
      }
    }
    .onChange(of: input) { key = UUID().uuidString.lowercased() }
    .onChange(of: target) { key = UUID().uuidString.lowercased() }
  }

  private func submit() {
    guard let target else { return }
    var body: [String: JSON] = ["workspace": .string(workspace.id), "input": .string(input), "key": .string(key)]
    switch target {
    case .board(let id): body["action"] = "enqueue"; body["board"] = .string(id)
    case .agent(let id): body["action"] = "run"; body["agent"] = .string(id)
    }
    let opened = store.detail
    busy = true
    Task {
      do {
        let task = try await server.command(.object(body), as: WorkTask.self)
        server.refresh()
        if store.detail == opened {
          store.detail = .task(TaskRef(server: scope.server, workspace: scope.workspace, task: task.id))
        }
      } catch { self.error = error.localizedDescription }
      busy = false
    }
  }
}

struct AgentView: View {
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let scope: Scope
  let factory: FactoryDefinition
  let agent: Agent

  var body: some View {
    let runs = (server.snapshot?.tasks ?? []).filter { $0.workspace == workspace.id && $0.agent == agent.id }
      .sorted { $0.updated > $1.updated }
    VStack(spacing: 0) {
      PanelHead(icon: "Workflow", title: agent.name) { EmptyView() }
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          HStack(spacing: 12) {
            Face(avatar: Avatar(factory: factory, agent: agent.id), size: 42)
            VStack(alignment: .leading, spacing: 4) {
              Text(Provider.name(agent.provider)).font(.ui(13, .medium))
              Text([agent.model, agent.enabled ? "" : "Paused"].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.ui(12)).foregroundStyle(Color.soft)
            }
            Spacer()
            if agent.enabled, server.user?.canOperate(workspace) == true {
              Button { store.detail = .newTask(scope, board: nil, agent: agent.id) } label: { Icon("Play", 14); Text("Run") }
                .buttonStyle(.secondary)
            }
          }
          chips("Watches", agent.watches)
          chips("Sends to", agent.outputs)
          if !agent.triggers.isEmpty {
            section("Triggers") { Flow { ForEach(agent.triggers) { TriggerBadge(trigger: $0) } } }
          }
          Quote(title: "Instructions", text: agent.instructions)
          if !runs.isEmpty {
            section("Runs") {
              VStack(spacing: 2) {
                ForEach(runs.prefix(20)) { task in
                  RowButton(action: { store.detail = .task(TaskRef(server: scope.server, workspace: scope.workspace, task: task.id)) }) {
                    VStack(alignment: .leading, spacing: 5) {
                      Text(task.title).lineLimit(1)
                      HStack { StatusLabel(status: task.displayStatus(in: workspace), size: 11); Spacer(); Stamp(seconds: task.updated) }
                    }.padding(9)
                  }
                }
              }
            }
          }
          Text(server.builtIn ? "Choose Open editor to edit agents." : "Edit agents in the server’s web editor.").font(.ui(12)).foregroundStyle(Color.faint)
        }.padding(20)
      }
    }
  }

  private func section(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 9) { Text(title).font(.ui(13, .semibold)); content() }
  }
  @ViewBuilder private func chips(_ title: String, _ boards: [String]) -> some View {
    if !boards.isEmpty {
      section(title) { Flow { ForEach(boards, id: \.self) { BoardChip(workspace: workspace, scope: scope, board: $0) } } }
    }
  }
}

struct BoardChip: View {
  @Environment(Store.self) private var store
  let workspace: Workspace
  let scope: Scope
  let board: String
  var body: some View {
    let found = workspace.board(board)
    Button { store.page = .channel(scope, board: board) } label: {
      HStack(spacing: 4) { Icon("Hash", 13); Text(found?.name ?? board).font(.ui(12, .medium)) }
        .foregroundStyle(Color(hex: 0xcfe4ff)).padding(.horizontal, 8).frame(height: 26)
        .background(Color.raised, in: RoundedRectangle(cornerRadius: 7)).contentShape(Rectangle())
    }.buttonStyle(.plain).disabled(found == nil)
  }
}

/// Lays chips out in lines.
struct Flow: Layout {
  var spacing: CGFloat = 6
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
    place(subviews, proposal.width ?? .infinity).size
  }
  func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
    for (view, at) in zip(subviews, place(subviews, bounds.width).points) {
      view.place(at: CGPoint(x: bounds.minX + at.x, y: bounds.minY + at.y), proposal: .unspecified)
    }
  }
  private func place(_ views: Subviews, _ width: CGFloat) -> (points: [CGPoint], size: CGSize) {
    var points: [CGPoint] = []
    var at = CGPoint.zero
    var line: CGFloat = 0
    var widest: CGFloat = 0
    for size in views.map({ $0.sizeThatFits(.unspecified) }) {
      if at.x > 0, at.x + size.width > width { at = CGPoint(x: 0, y: at.y + line + spacing); line = 0 }
      points.append(at)
      at.x += size.width + spacing
      line = max(line, size.height)
      widest = max(widest, at.x - spacing)
    }
    return (points, CGSize(width: widest, height: at.y + line))
  }
}

struct TaskView: View {
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let task: WorkTask
  let ref: TaskRef

  private var canOperate: Bool { server.user?.canOperate(workspace) == true }
  private var isMine: Bool { task.assignee == server.user?.id }
  private var scope: Scope { Scope(server: ref.server, workspace: ref.workspace) }

  var body: some View {
    VStack(spacing: 0) {
      PanelHead(icon: "ClipboardList", title: "Task") {
        IconButton(label: "Copy task ID", icon: "Copy", size: 16) {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(task.id, forType: .string)
        }
      }
      ScrollView { content.padding(20) }
    }
  }

  private var content: some View {
    let status = task.displayStatus(in: workspace)
    return VStack(alignment: .leading, spacing: 18) {
      HStack { StatusLabel(status: status); Spacer(); Stamp(seconds: task.updated) }
      Flow {
        if !task.board.isEmpty { BoardChip(workspace: workspace, scope: scope, board: task.board) }
        if let agent = workspace.agent(task.agent) {
          HStack(spacing: 5) { Icon("Workflow", 13); Text(agent.name).font(.ui(12, .medium)) }
            .foregroundStyle(Color(hex: 0xcfe4ff)).padding(.horizontal, 8).frame(height: 26)
            .background(Color.raised, in: RoundedRectangle(cornerRadius: 7))
        }
        if store.servers.count > 1 || store.page.scope != scope {
          Text("\(server.profile.name) / \(workspace.name)").font(.ui(12)).foregroundStyle(Color.faint).frame(height: 26)
        }
      }
      if !task.parent.isEmpty {
        Button { store.detail = .task(TaskRef(server: ref.server, workspace: ref.workspace, task: task.parent)) } label: {
          Text("View parent task"); Icon("ArrowUpRight", 15)
        }.buttonStyle(.textLink)
      }
      Quote(title: status == .delivered ? "Output" : "Input", text: task.input)
      if task.awaitsPerson { assignment }
      Quote(title: "Requested changes", text: task.feedback)
      Quote(title: "Error", text: task.error, tint: .alarm)
      if canOperate, task.needsAttention || store.drafts[ref] != nil {
        if task.assignee.isEmpty || isMine || store.drafts[ref] != nil {
          DecisionView(server: server, current: task, ref: ref).id(store.drafts[ref]?.base.version ?? task.version)
        }
      } else { Quote(title: task.status == .review ? "Review draft" : "Output", text: task.output) }
      if !canOperate, task.needsAttention {
        Text("Your role can read this task but not decide it.").foregroundStyle(Color.soft)
      }
      handoffs
      DisclosureGroup {
        VStack(alignment: .leading, spacing: 12) {
          ForEach(Array(task.history.enumerated()), id: \.offset) { _, event in
            VStack(alignment: .leading, spacing: 4) {
              HStack { Text(event.status).font(.ui(12, .semibold)); Spacer(); Stamp(seconds: event.at) }
              if !event.text.isEmpty { Text(event.text).font(.ui(12)).foregroundStyle(Color.soft).textSelection(.enabled) }
            }.frame(maxWidth: .infinity, alignment: .leading)
          }
        }.padding(.top, 10)
      } label: { Text("History · \(task.history.count)").font(.ui(13, .semibold)) }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private var assignment: some View {
    HStack {
      Text(task.assignee.isEmpty ? "Available" : isMine ? "Assigned to you" : "Assigned to a teammate").font(.ui(13, .semibold))
      Spacer()
      if canOperate, task.assignee.isEmpty {
        Button { claim("pick") } label: { Icon("Hand", 16); Text("Pick up") }.buttonStyle(.secondary)
      }
      if canOperate, isMine { Button("Release") { claim("release") }.buttonStyle(.secondary) }
    }
    .padding(12).frame(minHeight: 48).background(Color.raised, in: RoundedRectangle(cornerRadius: 9))
    // A claim changes the version and would strand an unsent edit.
    .disabled(store.drafts[ref] != nil)
  }

  private func claim(_ action: String) { Task { await store.claim(action, task, on: server) } }

  @ViewBuilder private var handoffs: some View {
    let next = (server.snapshot?.tasks ?? []).filter { $0.workspace == workspace.id && $0.parent == task.id }
    if !next.isEmpty {
      VStack(alignment: .leading, spacing: 9) {
        Text("Handoffs").font(.ui(13, .semibold))
        ForEach(next) { child in
          RowButton(action: { store.detail = .task(TaskRef(server: ref.server, workspace: ref.workspace, task: child.id)) }) {
            HStack(spacing: 6) {
              Icon("Hash", 14).foregroundStyle(Color.sky)
              Text(workspace.board(child.board)?.name ?? child.board).lineLimit(1)
              Spacer()
              StatusLabel(status: child.displayStatus(in: workspace))
            }.padding(.horizontal, 10).frame(height: 36)
          }.background(Color.raised, in: RoundedRectangle(cornerRadius: 8))
        }
      }
    }
  }
}

/// Decides the exact revision the person read. A newer one never receives an
/// edit that was written against an older one.
private struct DecisionView: View {
  private enum Mode { case approve, changes, reject }
  @Environment(Store.self) private var store
  let server: Server
  let current: WorkTask
  let ref: TaskRef
  @State private var mode = Mode.approve
  @State private var feedback = ""
  @State private var busy = false
  @State private var discarding = false

  private var task: WorkTask { store.drafts[ref]?.base ?? current }
  private var initial: String { task.status == .review ? task.output : "" }
  private var text: Binding<String> {
    Binding(
      get: { store.drafts[ref]?.text ?? initial },
      set: { store.drafts[ref] = $0 == initial ? nil : Draft(base: task, text: $0) })
  }

  var body: some View {
    if task.version != current.version {
      stale
    } else if task.requiresFreshTask {
      Text("Retrying keeps the original date, which this agent refuses. Submit the input again as a new task.")
        .foregroundStyle(Color.gold)
    } else if task.status == .failed {
      Button { send("retry", "") } label: { Icon("RotateCcw", 16); Text("Retry") }
        .buttonStyle(FactoryButton(kind: .primary, wide: true)).disabled(busy)
    } else {
      VStack(alignment: .leading, spacing: 10) {
        Text(task.status == .review ? "Review draft" : "Your answer").font(.ui(13, .semibold))
        editor(text).disabled(mode != .approve)
        if mode == .approve { approval } else { explanation }
      }.disabled(busy)
    }
  }

  private func editor(_ text: Binding<String>) -> some View {
    TextEditor(text: text).font(.ui()).lineSpacing(4).foregroundStyle(Color.ink)
      .scrollContentBackground(.hidden).padding(6).frame(minHeight: 140, maxHeight: 420)
      .background(Color.field, in: RoundedRectangle(cornerRadius: 7))
      .overlay(RoundedRectangle(cornerRadius: 7).stroke(Color(hex: 0xa3caff, 0.21)))
      .accessibilityLabel(task.status == .review ? "Review draft" : "Your answer")
  }

  private var approval: some View {
    VStack(spacing: 8) {
      Button {
        send(task.status == .answer ? "answer" : "approve", text.wrappedValue)
      } label: {
        Icon("Check", 16)
        Text(task.status == .answer ? "Submit answer" : task.agent.isEmpty ? "Approve and release" : "Approve")
      }
      .buttonStyle(FactoryButton(kind: .primary, wide: true)).keyboardShortcut(.return, modifiers: .command)
      .disabled(text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      if task.status == .review {
        HStack(spacing: 8) {
          if !task.agent.isEmpty {
            Button("Request changes") { mode = .changes }.buttonStyle(FactoryButton(kind: .secondary, wide: true))
          }
          Button("Reject") { mode = .reject }.buttonStyle(FactoryButton(kind: .danger, wide: true))
        }
      }
    }
  }

  @ViewBuilder private var explanation: some View {
    Labeled(title: mode == .changes ? "What should change?" : "Reason for rejection (optional)") {
      TextField("", text: $feedback, axis: .vertical).lineLimit(3...8).modifier(FieldBox())
        .accessibilityLabel(mode == .changes ? "What should change?" : "Reason for rejection")
    }
    HStack(spacing: 8) {
      Button(mode == .changes ? "Send feedback" : "Confirm rejection") {
        send(mode == .changes ? "changes" : "reject", feedback)
      }
      .buttonStyle(FactoryButton(kind: mode == .changes ? .primary : .danger, wide: true))
      .disabled(mode == .changes && feedback.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      Button("Cancel") { mode = .approve }.buttonStyle(.quiet)
    }
  }

  private var stale: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(alignment: .top, spacing: 9) {
        Icon("TriangleAlert", 16)
        Text("This task changed while you were editing. Nothing was sent. Copy what you want to keep.")
      }
      .foregroundStyle(Color.gold).padding(11).frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.gold.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
      Quote(title: "Your unsent text", text: store.drafts[ref]?.text ?? "")
      if current.status == .review { Quote(title: "Latest draft", text: current.output) }
      Button("Discard edits and view latest") { discarding = true }
        .buttonStyle(FactoryButton(kind: .secondary, wide: true))
        .confirmationDialog("Discard your unsent edits?", isPresented: $discarding) {
          Button("Discard", role: .destructive) { store.drafts[ref] = nil }
        }
    }
  }

  private func send(_ action: String, _ text: String) {
    let task = task
    busy = true
    Task {
      let done = await store.perform(
        server,
        [
          "action": .string(action), "workspace": .string(task.workspace), "task": .string(task.id),
          "version": .int(task.version), "text": .string(text),
        ])
      if done != nil { store.drafts[ref] = nil }
      busy = false
    }
  }
}
