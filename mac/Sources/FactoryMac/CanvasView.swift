import FactoryClient
import SwiftUI

/// Names and bundled marks, from ui/src/providers.ts.
enum Provider {
  private static let names = [
    "t3-connect": "T3 Code", "factory-codex": "Codex · ChatGPT", "factory-claude": "Claude Code", "factory-ollama": "Ollama · Local", "factory-orca": "Orca",
    "factory-antigravity": "Antigravity", "factory-cursor": "Cursor", "factory-hermes": "Hermes", "factory-grok": "Grok",
    "factory-openrouter": "OpenRouter", "factory-pi": "Pi",
  ]
  static func name(_ id: String) -> String { names[id] ?? id }
  @MainActor static func icon(_ id: String) -> NSImage? {
    guard names[id] != nil else { return nil }
    return Assets.image("Images/client-\(id == "t3-connect" ? "t3" : String(id.dropFirst(8))).png")
  }
}

struct TriggerBadge: View {
  let trigger: Trigger
  var body: some View {
    HStack(spacing: 5) {
      Icon(trigger.kind == "schedule" ? "Clock3" : trigger.kind == "slack" ? "Hash" : "Webhook", 11)
      Text(trigger.label).font(.ui(10, .medium)).lineLimit(1)
      if !trigger.enabled { Icon("PauseFill", 9).accessibilityLabel("Paused") }
    }
    .foregroundStyle(Color(hex: 0xcfe4ff)).padding(.horizontal, 8).frame(height: 21)
    .background(Color(hex: 0x12376c), in: Capsule()).overlay(Capsule().strokeBorder(Color(hex: 0xaad2ff, 0.4)))
    .opacity(trigger.enabled ? 1 : 0.85)
  }
}

/// Read-only. Editing a definition stays in the server's own editor.
struct CanvasView: View {
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let scope: Scope
  let factory: FactoryDefinition
  /// Nil follows the window until the person zooms or pans.
  @State private var camera: Camera?
  @State private var start: Camera?

  struct Camera: Equatable {
    var zoom: Double
    /// Where the origin of the drawing falls in the window.
    var x, y: Double
    func zoomed(_ factor: Double, around p: CGPoint) -> Camera {
      let next = min(2.75, max(0.15, zoom * factor))
      let k = next / zoom
      return Camera(zoom: next, x: p.x - (p.x - x) * k, y: p.y - (p.y - y) * k)
    }
  }

  static let card = CGSize(width: 224, height: 124)
  static let disc = 110.0

  var body: some View {
    let graph = Graph(workspace: workspace, factory: factory)
    GeometryReader { window in
      let camera = camera ?? Self.fit(graph, window.size)
      let middle = CGPoint(x: window.size.width / 2, y: window.size.height / 2)
      ZStack(alignment: .topLeading) {
        Canvas { context, size in
          grid(camera, size, in: context)
        }
        .contentShape(Rectangle())
        .gesture(
          DragGesture().onChanged {
            let from = start ?? camera
            start = from
            self.camera = Camera(zoom: from.zoom, x: from.x + $0.translation.width, y: from.y + $0.translation.height)
          }.onEnded { _ in start = nil })
        drawing(graph).scaleEffect(camera.zoom, anchor: .topLeading).offset(x: camera.x, y: camera.y)
      }
      .frame(width: window.size.width, height: window.size.height, alignment: .topLeading).clipped()
      .background(ScrollPan { dx, dy, command, at in
        self.camera =
          command
          ? camera.zoomed(exp(dy * 0.01), around: at) : Camera(zoom: camera.zoom, x: camera.x + dx, y: camera.y + dy)
      })
      .simultaneousGesture(
        MagnifyGesture().onChanged {
          let from = start ?? camera
          start = from
          self.camera = from.zoomed($0.magnification, around: $0.startLocation)
        }.onEnded { _ in start = nil })
      .overlay(alignment: .bottomTrailing) {
        HStack(spacing: 4) {
          IconButton(label: "Zoom out", icon: "Minus", size: 15) { self.camera = camera.zoomed(0.8, around: middle) }
            .keyboardShortcut("-")
          Text("\(Int((camera.zoom * 100).rounded()))%").font(.code(12)).frame(width: 46)
          IconButton(label: "Zoom in", icon: "Plus", size: 15) { self.camera = camera.zoomed(1.25, around: middle) }
            .keyboardShortcut("=")
          Color.edge.frame(width: 1, height: 20).padding(.horizontal, 4)
          IconButton(label: "Fit factory", icon: "Maximize", size: 15) { self.camera = nil }.keyboardShortcut("0")
        }
        .padding(5).background(Color.nav, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.edge)).padding(20)
      }
    }
    .background(Color.blueprint)
  }

  // MARK: Geometry

  private static func fit(_ graph: Graph, _ window: CGSize) -> Camera {
    let frames = graph.stations.map(frame)
    let all = frames.dropFirst().reduce(frames.first ?? CGRect(x: -112, y: -62, width: 224, height: 124)) { $0.union($1) }
    let free = CGRect(x: window.width * 0.07, y: window.height * 0.14, width: window.width * 0.86, height: window.height * 0.62)
    let zoom = min(1.2, max(0.15, min(free.width / max(all.width, 1), free.height / max(all.height, 1))))
    return Camera(zoom: zoom, x: free.midX - all.midX * zoom, y: free.midY - all.midY * zoom)
  }

  private static func frame(_ station: Graph.Station) -> CGRect {
    let size: CGSize
    switch station.node {
    case .board: size = card
    case .agent: size = CGSize(width: disc, height: disc)
    case .text(_, let note): size = CGSize(width: note ? 210 : 260, height: note ? 120 : 40)
    case .image(_, let w, let h): size = CGSize(width: w, height: h)
    case .pen(let points):
      let xs = points.map(\.x), ys = points.map(\.y)
      let (l, t) = (xs.min() ?? 0, ys.min() ?? 0)
      return CGRect(x: station.at.x + l, y: station.at.y + t, width: (xs.max() ?? 0) - l, height: (ys.max() ?? 0) - t)
    }
    return CGRect(x: station.at.x - size.width / 2, y: station.at.y - size.height / 2, width: size.width, height: size.height)
  }

  private func grid(_ camera: Camera, _ size: CGSize, in context: GraphicsContext) {
    for (gap, opacity) in [(20.0, 0.043), (100.0, 0.078)] {
      let step = gap * camera.zoom
      guard step >= 4 else { continue }
      var path = Path()
      for x in stride(from: camera.x.truncatingRemainder(dividingBy: step), through: size.width, by: step) {
        path.move(to: CGPoint(x: x, y: 0))
        path.addLine(to: CGPoint(x: x, y: size.height))
      }
      for y in stride(from: camera.y.truncatingRemainder(dividingBy: step), through: size.height, by: step) {
        path.move(to: CGPoint(x: 0, y: y))
        path.addLine(to: CGPoint(x: size.width, y: y))
      }
      context.stroke(path, with: .color(Color(hex: 0xd5eaff, opacity)), lineWidth: 1)
    }
  }

  // MARK: Drawing

  private func drawing(_ graph: Graph) -> some View {
    let stations = Dictionary(graph.stations.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    return ZStack(alignment: .topLeading) {
      ForEach(graph.wires, id: \.key) { wire in
        if let a = stations[wire.from], let b = stations[wire.to] { WireView(from: a, to: b, moving: moves(a)) }
      }
      ForEach(graph.stations) { station in
        let frame = Self.frame(station)
        node(station).frame(width: frame.width, height: frame.height).offset(x: frame.minX, y: frame.minY)
      }
      ForEach(graph.wires, id: \.key) { wire in
        if let a = stations[wire.from], let b = stations[wire.to] {
          let ends = WireView.ends(a, b)
          port(ends.p)
          port(ends.q)
        }
      }
    }.frame(width: 0, height: 0, alignment: .topLeading)
  }

  private func port(_ at: CGPoint) -> some View {
    Circle().fill(Color(hex: 0x0e3470)).overlay(Circle().strokeBorder(Color(hex: 0xd5eaff), lineWidth: 1.5))
      .frame(width: 10, height: 10).offset(x: at.x - 5, y: at.y - 5).allowsHitTesting(false)
  }

  private func moves(_ station: Graph.Station) -> Bool {
    switch station.node {
    case .board(let board): tasks.contains { $0.board == board.id && [.queued, .running].contains($0.status) }
    case .agent(let agent): tasks.contains { $0.agent == agent.id && $0.status == .running }
    default: false
    }
  }

  private var tasks: [WorkTask] { (server.snapshot?.tasks ?? []).filter { $0.workspace == workspace.id } }

  @ViewBuilder private func node(_ station: Graph.Station) -> some View {
    switch station.node {
    case .board(let board):
      BoardCard(workspace: workspace, scope: scope, factory: factory, board: board, tasks: tasks.filter { $0.board == board.id }, operates: operates)
    case .agent(let agent):
      AgentDisc(
        scope: scope, factory: factory, agent: agent, tasks: tasks.filter { $0.agent == agent.id },
        paused: server.snapshot?.paused.contains(workspace.id) == true, operates: operates)
    case .text(let text, let note):
      if note {
        Text(text).font(.ui(14)).lineSpacing(4).foregroundStyle(Color(hex: 0x443314)).padding(18)
          .frame(width: 210, alignment: .leading).frame(minHeight: 110, alignment: .topLeading)
          .background(
            Color(hex: 0xffe79f),
            in: UnevenRoundedRectangle(topLeadingRadius: 3, bottomLeadingRadius: 3, bottomTrailingRadius: 14, topTrailingRadius: 3)
          )
          .overlay(alignment: .top) { Color(hex: 0xdfe6dc, 0.55).frame(width: 62, height: 16).offset(y: -8) }
          .shadow(color: .black.opacity(0.22), radius: 6, y: 4).rotationEffect(.degrees(-3)).fixedSize()
      } else {
        Text(text).font(.ui(20, .semibold)).multilineTextAlignment(.center).fixedSize()
      }
    case .image(let data, _, _):
      if let image = NSImage(data: data) { Image(nsImage: image).resizable().clipShape(RoundedRectangle(cornerRadius: 8)) }
    case .pen(let points):
      let (l, t) = (points.map(\.x).min() ?? 0, points.map(\.y).min() ?? 0)
      Path { $0.addLines(points.map { CGPoint(x: $0.x - l, y: $0.y - t) }) }
        .stroke(Color(hex: 0xfff7de), style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round)).allowsHitTesting(false)
    }
  }
  private var operates: Bool { server.user?.canOperate(workspace) == true }
}

extension Graph.Wire { fileprivate var key: String { from + " " + to } }

private struct WireView: View {
  let from, to: Graph.Station
  let moving: Bool
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var phase = 0.0

  private static func half(_ station: Graph.Station) -> CGSize {
    if case .board = station.node { return CGSize(width: CanvasView.card.width / 2, height: CanvasView.card.height / 2) }
    return CGSize(width: CanvasView.disc / 2, height: CanvasView.disc / 2)
  }

  /// Where the wire leaves and enters, and its direction.
  static func ends(_ from: Graph.Station, _ to: Graph.Station) -> (p: CGPoint, q: CGPoint, unit: CGPoint) {
    let dx = to.at.x - from.at.x, dy = to.at.y - from.at.y
    let across = abs(dx) > abs(dy)
    let sign = (across ? dx : dy) < 0 ? -1.0 : 1.0
    let (a, b) = (half(from), half(to))
    let unit = across ? CGPoint(x: sign, y: 0) : CGPoint(x: 0, y: sign)
    return (
      CGPoint(x: from.at.x + unit.x * a.width, y: from.at.y + unit.y * a.height),
      CGPoint(x: to.at.x - unit.x * b.width, y: to.at.y - unit.y * b.height), unit
    )
  }

  var body: some View {
    let dx = to.at.x - from.at.x
    let (p, q, unit) = Self.ends(from, to)
    let tip = CGPoint(x: q.x - unit.x * 5, y: q.y - unit.y * 5)
    let bend = max(20, abs(unit.x != 0 ? q.x - p.x : q.y - p.y) / 2)
    let color = Color(hex: moving ? 0x7cf4ca : 0xa7cdff)
    ZStack(alignment: .topLeading) {
      Path { path in
        path.move(to: p)
        path.addCurve(
          to: tip, control1: CGPoint(x: p.x + unit.x * bend, y: p.y + unit.y * bend),
          control2: CGPoint(x: tip.x - unit.x * bend, y: tip.y - unit.y * bend))
      }.stroke(color, style: StrokeStyle(lineWidth: 2, dash: moving ? [5, 5] : [], dashPhase: phase))
      Path { path in
        path.move(to: tip)
        path.addLine(to: CGPoint(x: tip.x - unit.x * 8 - unit.y * 5, y: tip.y - unit.y * 8 - unit.x * 5))
        path.addLine(to: CGPoint(x: tip.x - unit.x * 8 + unit.y * 5, y: tip.y - unit.y * 8 + unit.x * 5))
        path.closeSubpath()
      }.fill(color)
      if abs(dx) > 330, case .board(let board) = from.node, board.review {
        Text("On approval").font(.ui(11, .medium)).foregroundStyle(Color(hex: 0xd8e9ff)).padding(.horizontal, 7).padding(.vertical, 3)
          .background(Color(hex: 0x12376c), in: RoundedRectangle(cornerRadius: 5))
          .overlay(RoundedRectangle(cornerRadius: 5).stroke(Color(hex: 0x4c78ad))).fixedSize()
          .frame(width: 0, height: 0).offset(x: (p.x + q.x) / 2, y: (p.y + q.y) / 2)
      }
    }
    .allowsHitTesting(false)
    .onChange(of: moving && !still, initial: true) { _, animate in
      phase = 0
      if animate { withAnimation(.linear(duration: 0.5).repeatForever(autoreverses: false)) { phase = -10 } }
    }
  }
}

private struct BoardCard: View {
  @Environment(Store.self) private var store
  let workspace: Workspace
  let scope: Scope
  let factory: FactoryDefinition
  let board: Board
  let tasks: [WorkTask]
  let operates: Bool

  var body: some View {
    let active = tasks.filter { ![.completed, .rejected, .delivered].contains($0.displayStatus(in: workspace)) }
    let newest = { (list: [WorkTask]) in list.max { $0.updated < $1.updated } }
    let preview = newest(active.filter(\.needsAttention)) ?? newest(active) ?? newest(tasks)
    let shared = workspace.factories.filter { f in
      f.id != factory.id && f.agents.contains { ($0.watches + $0.outputs).contains(board.id) }
    }
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 7) {
        Button { store.page = .channel(scope, board: board.id) } label: {
          HStack(spacing: 7) {
            Icon(board.review ? "ShieldCheck" : "Hash", 15).foregroundStyle(Color(hex: 0xb9d8ff))
            Text(board.name).font(.ui(13, .semibold)).lineLimit(1)
            Spacer(minLength: 0)
          }.frame(maxHeight: .infinity).contentShape(Rectangle())
        }.buttonStyle(.plain).help("Open #\(board.name)")
        if operates {
          Button { store.detail = .newTask(scope, board: board.id, agent: nil) } label: {
            Icon("Plus", 14).frame(width: 24, height: 24).background(Color(hex: 0xc6dfff, 0.1), in: RoundedRectangle(cornerRadius: 6))
              .contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityLabel("New task in \(board.name)")
        }
      }.frame(height: 46)
      Color(hex: 0xb4d6ff, 0.25).frame(height: 1)
      if let preview {
        let status = preview.displayStatus(in: workspace)
        HStack(spacing: 6) {
          Circle().fill(status.color).frame(width: 6, height: 6)
          Text(status.label).foregroundStyle(status.color)
          Spacer()
          if status != .delivered { Text("\(active.count) active").foregroundStyle(Color(hex: 0xc3dbf8)) }
        }.font(.code(10)).padding(.top, 13)
        Button {
          store.detail = .task(TaskRef(server: scope.server, workspace: scope.workspace, task: preview.id))
        } label: {
          HStack { Text(preview.title).font(.ui(11.5)).lineLimit(1); Spacer(minLength: 4); Icon("ArrowUpRight", 12) }
            .frame(height: 26).contentShape(Rectangle())
        }.buttonStyle(.plain)
      } else {
        HStack(spacing: 7) { Icon("Inbox", 14); Text("No tasks yet").font(.ui(12)) }.foregroundStyle(Color(hex: 0xb4d0f0)).padding(.top, 20)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 14).frame(width: CanvasView.card.width, height: CanvasView.card.height)
    .background(Color(hex: 0x103b76), in: RoundedRectangle(cornerRadius: 12))
    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color(hex: 0xb4d6ff, 0.67), lineWidth: 1.5))
    .background(RoundedRectangle(cornerRadius: 12).fill(Color(hex: 0x092e63)).offset(y: 4))
    .overlay(alignment: .top) {
      HStack(spacing: 6) {
        ForEach(shared.prefix(2)) { other in
          Button { store.page = .factory(scope, factory: other.id) } label: {
            HStack(spacing: 5) { Icon("ArrowUpRight", 11); Text(other.name).font(.ui(11, .medium)) }
              .foregroundStyle(Color(hex: 0xffe5a4)).padding(.horizontal, 10).frame(height: 25)
              .background(Color(hex: 0x0e3470), in: Capsule()).overlay(Capsule().strokeBorder(Color(hex: 0xffe5a4, 0.4)))
              .contentShape(Rectangle())
          }.buttonStyle(.plain).help("Open \(other.name)")
        }
      }.fixedSize().offset(y: CanvasView.card.height + 16)
    }
  }
}

private struct AgentDisc: View {
  @Environment(Store.self) private var store
  let scope: Scope
  let factory: FactoryDefinition
  let agent: Agent
  let tasks: [WorkTask]
  let paused, operates: Bool

  var body: some View {
    let newest = tasks.max { $0.updated < $1.updated }
    let attention = tasks.first { $0.status == .answer || $0.status == .review } ?? (newest?.status == .failed ? newest : nil)
    let status = !agent.enabled || paused ? "Paused" : tasks.contains { $0.status == .running } ? "Running" : ""
    Button { store.detail = .agent(scope, factory: factory.id, agent: agent.id) } label: {
      ZStack {
        Circle().fill(Color(hex: 0x092e63)).offset(y: 4)
        Circle().fill(Color(hex: 0x0e3262)).overlay(Circle().stroke(Color(hex: 0xa6ebed), lineWidth: 1.5))
        Circle().fill(Color(hex: 0x103963)).overlay(Circle().stroke(Color(hex: 0x85dac9, 0.5))).frame(width: 96, height: 96)
        Face(avatar: Avatar(factory: factory, agent: agent.id), size: 56)
      }.contentShape(Circle())
    }
    .buttonStyle(.plain).accessibilityLabel("Agent \(agent.name)")
    .frame(width: CanvasView.disc, height: CanvasView.disc)
    .overlay(alignment: .topTrailing) {
      if agent.enabled, operates {
        Button { store.detail = .newTask(scope, board: nil, agent: agent.id) } label: {
          Icon("PlayFill", 13).foregroundStyle(Color(hex: 0x0b3a34)).frame(width: 31, height: 31)
            .background(Color(hex: 0x9cf3d3), in: Circle()).overlay(Circle().stroke(Color(hex: 0x0e3262), lineWidth: 2)).contentShape(Circle())
        }.buttonStyle(.plain).accessibilityLabel("Run \(agent.name)").offset(x: 2, y: -2)
      }
    }
    .overlay(alignment: .bottomTrailing) {
      Group {
        if let icon = Provider.icon(agent.provider) {
          Image(nsImage: icon).resizable().frame(width: 28, height: 28).clipShape(RoundedRectangle(cornerRadius: 8))
        } else {
          Text(Provider.name(agent.provider)).font(.code(10)).padding(.horizontal, 9).frame(height: 23)
            .background(Color.nav, in: Capsule()).overlay(Capsule().strokeBorder(Color(hex: 0xa6ebed, 0.6)))
        }
      }.fixedSize().offset(x: 2, y: -2).allowsHitTesting(false)
    }
    .overlay(alignment: .bottom) {
      HStack(spacing: 5) {
        ForEach(agent.triggers.prefix(3)) { TriggerBadge(trigger: $0) }
        if agent.triggers.count > 3 { Text("+\(agent.triggers.count - 3)").font(.ui(10, .medium)) }
      }.fixedSize().offset(y: -CanvasView.disc - 14)
    }
    .overlay(alignment: .top) {
      VStack(spacing: 6) {
        Text(agent.name).font(.ui(14, .semibold))
        if !status.isEmpty { Text(status).font(.code(10)).foregroundStyle(status == "Running" ? Color.mint : Color(hex: 0xc3dbf8)) }
        if let attention {
          Button {
            store.detail = .task(TaskRef(server: scope.server, workspace: scope.workspace, task: attention.id))
          } label: {
            Text(attention.status.label).font(.ui(11, .semibold)).foregroundStyle(Color(hex: 0x443314)).padding(.horizontal, 10).frame(height: 24)
              .background(Color(hex: 0xffdc92), in: Capsule())
          }.buttonStyle(.plain)
        }
      }.fixedSize().offset(y: CanvasView.disc + 16)
    }
  }
}

/// Two-finger scrolling pans and ⌘-scroll zooms, as in the web editor.
private struct ScrollPan: NSViewRepresentable {
  let action: (_ dx: Double, _ dy: Double, _ command: Bool, _ at: CGPoint) -> Void
  func makeNSView(context _: Context) -> Catcher { Catcher() }
  func updateNSView(_ view: Catcher, context _: Context) { view.action = action }
  static func dismantleNSView(_ view: Catcher, coordinator _: ()) { view.stop() }

  final class Catcher: NSView {
    var action: ((Double, Double, Bool, CGPoint) -> Void)?
    private var monitor: Any?
    override var isFlipped: Bool { true }
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      stop()
      guard window != nil else { return }
      monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
        guard let self, event.window === self.window else { return event }
        let at = self.convert(event.locationInWindow, from: nil)
        guard self.bounds.contains(at) else { return event }
        let unit = event.hasPreciseScrollingDeltas ? 1.0 : 12.0
        self.action?(event.scrollingDeltaX * unit, event.scrollingDeltaY * unit, event.modifierFlags.contains(.command), at)
        return nil
      }
    }
    func stop() {
      monitor.map(NSEvent.removeMonitor)
      monitor = nil
    }
  }
}
