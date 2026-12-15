import Foundation

/// Read-only placement of one factory. Follows ui/src/graph.ts so that both
/// clients show the same picture. Foreign layout entries are ignored.
/// Positions name the center of a station, except for drawings.
public struct Graph: Sendable {
  public struct Point: Equatable, Sendable {
    public let x, y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
    init?(_ json: JSON?) {
      guard let x = json?["x"]?.number, let y = json?["y"]?.number, x.isFinite, y.isFinite else { return nil }
      self.init(x: x, y: y)
    }
  }
  public enum Node: Sendable {
    case board(Board), agent(Agent), text(String, note: Bool), pen([Point]), image(Data, width: Double, height: Double)
  }
  public struct Station: Identifiable, Sendable {
    public let id: String
    public let node: Node
    public let at: Point
  }
  public struct Wire: Equatable, Sendable { public let from, to: String }

  public let stations: [Station]
  public let wires: [Wire]

  public init(workspace: Workspace, factory: FactoryDefinition) {
    let positions = (factory.layout?["positions"]?.object ?? [:]).compactMapValues { Point($0) }
    let used = Set(factory.agents.flatMap { $0.watches + $0.outputs })
    var nodes: [(String, Node)] = []
    for board in workspace.boards where used.contains(board.id) || positions["board:" + board.id] != nil {
      nodes.append(("board:" + board.id, .board(board)))
    }
    var wires: [Wire] = []
    for agent in factory.agents {
      let key = "agent:" + agent.id
      nodes.append((key, .agent(agent)))
      wires += agent.watches.map { Wire(from: "board:" + $0, to: key) }
      wires += agent.outputs.map { Wire(from: key, to: "board:" + $0) }
    }
    let auto = Self.arrange(nodes.map(\.0), wires)
    var stations = nodes.map { key, node in
      Station(id: key, node: node, at: positions[key] ?? auto[key] ?? Point(x: 0, y: 0))
    }
    for item in factory.layout?["annotations"]?.array ?? [] {
      guard let at = Point(item), let id = item["id"]?.string, let node = Self.annotation(item) else { continue }
      stations.append(Station(id: "annotation:" + id, node: node, at: at))
    }
    self.stations = stations
    let known = Set(stations.map(\.id))
    self.wires = wires.filter { known.contains($0.from) && known.contains($0.to) }
  }

  private static func annotation(_ item: JSON) -> Node? {
    switch item["type"]?.string {
    case "note": item["text"]?.string.map { .text($0, note: true) }
    case "text": item["text"]?.string.map { .text($0, note: false) }
    case "pen":
      item["points"]?.array.map { points in
        .pen(
          points.compactMap { p in
            guard let p = p.array, p.count == 2, let x = p[0].number, let y = p[1].number else { return nil }
            return Point(x: x, y: y)
          })
      }
    case "image":
      if let data = dataURL(item["src"]?.string), let w = item["width"]?.number, let h = item["height"]?.number,
        w > 0, h > 0
      { .image(data, width: w, height: h) } else { nil }
    default: nil
    }
  }

  /// Never fetches a remote address named by a definition or a message.
  public static func dataURL(_ text: String?) -> Data? {
    guard let text, text.hasPrefix("data:image/"), let comma = text.range(of: ";base64,") else { return nil }
    return Data(base64Encoded: String(text[comma.upperBound...]))
  }

  /// Assign columns in topological order, breaking cycles only for placement.
  static func arrange(_ ids: [String], _ wires: [Wire]) -> [String: Point] {
    var pending = ids
    var columns: [String: Int] = [:]
    var layers: [Int: [String]] = [:]
    let inbound = Dictionary(grouping: wires, by: \.to).mapValues { $0.map(\.from) }
    while !pending.isEmpty {
      let waiting = Set(pending)
      var ready = pending.filter { !(inbound[$0] ?? []).contains(where: waiting.contains) }
      if ready.isEmpty { ready = [pending[0]] }
      for id in ready {
        let column = (inbound[id] ?? []).map { (columns[$0] ?? -1) + 1 }.max() ?? 0
        columns[id] = column
        layers[column, default: []].append(id)
      }
      pending.removeAll(where: ready.contains)
    }
    var result: [String: Point] = [:]
    for (column, layer) in layers {
      for (row, id) in layer.enumerated() {
        result[id] = Point(x: Double(column) * 330, y: (Double(row) - Double(layer.count - 1) / 2) * 250)
      }
    }
    return result
  }
}

/// An agent's face, read from editor-owned layout. Follows ui/src/avatars.ts.
public struct Avatar: Hashable, Sendable {
  public static let faces = [
    "gable": "M2 12Q2 8 5 6.5L10 3.5Q12 2.3 12 5V7L19 3Q22 1.5 22 5V14Q22 21 15 21H9Q2 21 2 14Z",
    "shift":
      "M3 11H21V14Q21 21.5 12 21.5T3 14Z M2 9.5Q.5 9.5 1.5 8L3 7Q4 2 11 2H13Q20 2 21 7L22.5 8Q23.5 9.5 22 9.5Z",
    "ridge": "M2 12Q2 9 4 7L10 2.5Q12 1 14 2.5L20 7Q22 9 22 12V16Q22 21 17 21H7Q2 21 2 16Z",
    "pip": "M1.5 13C1.5 7 5 3 12 3s10.5 4 10.5 10c0 6-4.5 8-10.5 8S1.5 19 1.5 13Z",
    "forge": "M2 10Q2 6 6 6H15V2H20V7Q22 8 22 11V17Q22 21 18 21H6Q2 21 2 17Z",
    "bud": "M2 14Q2 6.5 12 6.5T22 14Q22 22 12 22T2 14Z M11 5C11 2 14 0 18 1Q17 5 11 5Z",
    "scout": "M2 5Q2 2 5 4L9 7H15L19 4Q22 2 22 5V14Q22 21 12 21T2 14Z",
    "tuck": "M2 12C2 6 6 2.5 12 2.5S22 6 22 12V20Q22 22 20 21L16.5 19.6Q14 21 11 21Q2 21 2 12Z",
  ]
  public let icon, color: String

  public init(factory: FactoryDefinition, agent: String) {
    let entry = factory.layout?["agentAvatars"]?[agent]
    let icon = entry?["icon"]?.string ?? ""
    let color = entry?["color"]?.string ?? ""
    self.icon = Self.faces[icon] == nil ? "gable" : icon
    // Goes into generated SVG, so accept nothing but a color.
    self.color = color.wholeMatch(of: #/#[0-9a-fA-F]{6}/#) == nil ? "#86f8cf" : color.lowercased()
  }

  public var svg: String {
    let (x, y, gap, height) =
      switch icon {
      case "shift": (7.5, 14.0, 6.0, 2.0)
      case "pip": (8.3, 10.0, 6.5, 3.0)
      case "tuck": (6.0, 9.5, 6.5, 3.0)
      default: (7.3, 12.0, 6.5, 3.0)
      }
    let eyes = [x, x + gap].map { "M\($0) \(y)a1.5 1.5 0 0 1 3 0v\(height)a1.5 1.5 0 0 1 -3 0Z" }.joined()
    let angle = icon == "pip" ? -11 : icon == "tuck" ? 8 : 0
    let rgb = Int(color.dropFirst(), radix: 16) ?? 0
    let light = 0.2126 * Double(rgb >> 16) + 0.7152 * Double(rgb >> 8 & 255) + 0.0722 * Double(rgb & 255)
    let outline = light < 125 ? "#f5f8ff" : "none"
    return "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>"
      + "<path fill='\(color)' stroke='\(outline)' stroke-width='.85' fill-rule='evenodd'"
      + " transform='rotate(\(angle) 12 12)' d='\(Self.faces[icon]!)\(eyes)'/></svg>"
  }
}
