import Foundation

public struct Trigger: Decodable, Equatable, Identifiable, Sendable {
  public let id, kind, cron: String
  public let enabled: Bool
  enum CodingKeys: CodingKey { case id, kind, cron, enabled }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    kind = try c.value(.kind, or: "")
    cron = try c.value(.cron, or: "")
    enabled = try c.value(.enabled, or: false)
  }

  /// Same wording as `scheduleLabel` in ui/src/Stations.tsx.
  public var label: String {
    guard kind == "schedule" else { return kind == "slack" ? "Slack" : "Webhook" }
    if let m = cron.wholeMatch(of: #/(\d+) (\d+) \* \* (\*|1-5|[0-6])/#) {
      let days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
      let day = m.3 == "*" ? "Daily" : m.3 == "1-5" ? "Weekdays" : days[Int(m.3) ?? 0]
      func pad(_ s: Substring) -> String { s.count < 2 ? "0" + s : String(s) }
      return "\(day) \(pad(m.2)):\(pad(m.1))"
    }
    if cron == "0 * * * *" { return "Hourly" }
    if cron == "* * * * *" { return "Every minute" }
    if let m = cron.wholeMatch(of: #/\*\/(\d+) \* \* \* \*/#) { return "Every \(m.1) min" }
    return cron
  }
}

public struct Board: Decodable, Equatable, Identifiable, Sendable {
  public let id, name: String
  public let review: Bool
  public let triggers: [Trigger]
  enum CodingKeys: CodingKey { case id, name, review, triggers }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.value(.name, or: id)
    review = try c.value(.review, or: false)
    triggers = try c.value(.triggers, or: [])
  }
}

public struct Agent: Decodable, Equatable, Identifiable, Sendable {
  public let id, name, instructions, provider, model: String
  public let watches, outputs: [String]
  public let enabled: Bool
  public let triggers: [Trigger]
  enum CodingKeys: CodingKey {
    case id, name, instructions, provider, model, watches, outputs, enabled, triggers
  }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.value(.name, or: id)
    instructions = try c.value(.instructions, or: "")
    provider = try c.value(.provider, or: "unconfigured")
    model = try c.value(.model, or: "")
    watches = try c.value(.watches, or: [])
    outputs = try c.value(.outputs, or: [])
    enabled = try c.value(.enabled, or: true)
    triggers = try c.value(.triggers, or: [])
  }
  /// Mirrors `host_command` in src/service/access.rs. The server decides.
  public var runsHostCommand: Bool { !["mock", "unconfigured", "manual"].contains(provider) }
}

public struct FactoryDefinition: Decodable, Equatable, Identifiable, Sendable {
  public let id, name: String
  public let agents: [Agent]
  public let layout: JSON?
  enum CodingKeys: CodingKey { case id, name, agents, layout }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.value(.name, or: id)
    agents = try c.value(.agents, or: [])
    layout = try c.decodeIfPresent(JSON.self, forKey: .layout)
  }
}

public struct Workspace: Decodable, Equatable, Identifiable, Sendable {
  public let id, name, logo: String
  public let boards: [Board]
  public let factories: [FactoryDefinition]
  enum CodingKeys: CodingKey { case id, name, logo, boards, factories }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.value(.name, or: id)
    logo = try c.value(.logo, or: "")
    boards = try c.value(.boards, or: [])
    factories = try c.value(.factories, or: [])
  }
  public var agents: [Agent] { factories.flatMap(\.agents) }
  public func board(_ id: String) -> Board? { boards.first { $0.id == id } }
  public func agent(_ id: String) -> Agent? { agents.first { $0.id == id } }
}

public enum Status: String, CaseIterable, Sendable {
  case queued, running, answer, review, completed, rejected, failed
  /// Display only. The server keeps the task queued on an output channel.
  case delivered
  /// A status introduced by a newer server.
  case unknown

  public var label: String {
    switch self {
    case .answer: "Needs an answer"
    case .review: "Needs review"
    default: rawValue.prefix(1).uppercased() + rawValue.dropFirst()
    }
  }
}

public struct WorkTask: Decodable, Equatable, Identifiable, Sendable {
  public struct Event: Decodable, Equatable, Sendable {
    public let at: Double
    public let status, text: String
  }
  public let id, workspace, board, agent, factory, parent, assignee: String
  public let input, output, feedback, error: String
  public let status: Status
  public let created, updated: Double
  public let attempt, version: Int
  public let history: [Event]
  public let snapshot: Agent?
  enum CodingKeys: CodingKey {
    case id, workspace, board, agent, factory, parent, assignee, input, output, feedback, error
    case status, created, updated, attempt, version, history, snapshot
  }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    workspace = try c.decode(String.self, forKey: .workspace)
    version = try c.decode(Int.self, forKey: .version)
    status = Status(rawValue: try c.decode(String.self, forKey: .status)) ?? .unknown
    board = try c.value(.board, or: "")
    agent = try c.value(.agent, or: "")
    factory = try c.value(.factory, or: "")
    parent = try c.value(.parent, or: "")
    assignee = try c.value(.assignee, or: "")
    input = try c.value(.input, or: "")
    output = try c.value(.output, or: "")
    feedback = try c.value(.feedback, or: "")
    error = try c.value(.error, or: "")
    created = try c.value(.created, or: 0)
    updated = try c.value(.updated, or: 0)
    attempt = try c.value(.attempt, or: 0)
    history = try c.value(.history, or: [])
    snapshot = try c.decodeIfPresent(Agent.self, forKey: .snapshot)
  }

  public var title: String {
    let text = [input, output, id].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .first { !$0.isEmpty } ?? id
    let line = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return line.count > 120 ? line.prefix(120) + "…" : line
  }
  /// Waiting on a person in a channel.
  public var awaitsPerson: Bool { !board.isEmpty && (status == .review || status == .answer) }
  public var needsAttention: Bool { [.review, .answer, .failed].contains(status) }
  /// Retrying keeps the submission date, which these workers refuse.
  public var requiresFreshTask: Bool {
    status == .failed
      && (error.hasPrefix("Only new tasks submitted after authorization can run.")
        || error == "Submit a new task after connecting T3.")
  }
  /// A handoff on a channel without watchers has reached its destination.
  public func displayStatus(in workspace: Workspace) -> Status {
    if status == .queued, !parent.isEmpty, agent.isEmpty, workspace.board(board) != nil,
      !workspace.agents.contains(where: { $0.watches.contains(board) })
    { return .delivered }
    return status
  }
}

public struct Snapshot: Decodable, Equatable, Sendable {
  public struct Config: Decodable, Equatable, Sendable { public let workspaces: [Workspace] }
  public let config: Config
  public let tasks: [WorkTask]
  public let paused: [String]
  public let version: String?
  enum CodingKeys: CodingKey { case config, tasks, paused, version }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    config = try c.decode(Config.self, forKey: .config)
    tasks = try c.value(.tasks, or: [])
    paused = try c.value(.paused, or: [])
    version = try c.decodeIfPresent(String.self, forKey: .version)
  }
}

public struct User: Decodable, Equatable, Sendable {
  public let id, name, email: String
  public let owner: Bool
  public let roles: [String: String]

  /// Hides controls the server would refuse. Never a security boundary.
  public func canOperate(_ workspace: Workspace) -> Bool {
    owner
      || (["editor", "admin"].contains(roles[workspace.id] ?? "")
        && !workspace.agents.contains(where: \.runsHostCommand))
  }
  public func canDiscuss(_ workspace: String) -> Bool { owner || ["editor", "admin"].contains(roles[workspace] ?? "") }
}

public struct Session: Decodable, Equatable, Sendable {
  public let initialized, local: Bool
  public let user: User?
}

public struct ChannelMessage: Decodable, Equatable, Identifiable, Sendable {
  public struct Reaction: Decodable, Equatable, Sendable {
    public let emoji: String
    public let count: Int
    public let mine: Bool
  }
  public let id: Int
  public let author, name, text: String
  public let image, task: String?
  public let created: Double
  public let edited: Double?
  public let deleted, pinned: Bool
  public let replies: Int
  public let reactions: [Reaction]
}

public struct MessagePage: Decodable, Equatable, Sendable {
  public let messages: [ChannelMessage]
  public let root: ChannelMessage?
  public let before: Int?
  public let latest, read: Int
}

public struct DoctorReport: Decodable, Equatable, Sendable {
  public struct Check: Decodable, Equatable, Sendable { public let level, code, target, message: String }
  public let checks: [Check]
}
