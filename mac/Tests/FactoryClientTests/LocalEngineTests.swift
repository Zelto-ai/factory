import Foundation
import Testing

@testable import FactoryClient

private let bundle = ProcessInfo.processInfo.environment["FACTORY_APP"]

@Suite(.enabled(if: bundle != nil), .timeLimit(.minutes(1)))
@MainActor
struct LocalEngineTests {
  private var binary: URL { URL(filePath: bundle!).appending(path: "Contents/Helpers/factory") }
  private var directory: URL {
    FileManager.default.temporaryDirectory.appending(path: "Factory test \(UUID())")
  }

  private func stop(_ engine: LocalEngine) async throws {
    engine.stop()
    for _ in 0..<100 where engine.isRunning { try await Task.sleep(for: .milliseconds(50)) }
    try #require(!engine.isRunning)
  }

  @Test func localAccountRequiresExplicitSetupAndSurvivesSignOut() async throws {
    let project = directory
    defer { try? FileManager.default.removeItem(at: project) }
    let environment = ["HOME": project.path, "PATH": "/usr/bin:/bin"]
    let first = LocalEngine()
    let base = try await first.start(binary: binary, project: project, environment: environment)
    defer { first.stop() }
    let client = FactoryClient(base: base)
    let email = "owner@example.com"
    let password = UUID().uuidString
    let initial = try await client.currentSession()
    #expect(!initial.initialized && initial.user == nil && !initial.local)
    await #expect(throws: FactoryError.self) {
      _ = try await client.signIn(.setup(name: "Owner", email: email, password: String(password.prefix(6))))
    }
    #expect(try await !client.currentSession().initialized)
    let owner = try await client.signIn(.setup(name: "Owner", email: email, password: password))
    #expect(owner.user?.owner == true)
    try await client.signOut()
    try await stop(first)

    let next = LocalEngine()
    let restarted = try await next.start(binary: binary, project: project, environment: environment)
    defer { next.stop() }
    let returning = FactoryClient(base: restarted)
    let session = try await returning.currentSession()
    #expect(session.initialized && session.user == nil)
    await #expect(throws: FactoryError.self) {
      _ = try await returning.signIn(.setup(name: "Another owner", email: "other@example.com", password: password))
    }
    let signedIn = try await returning.signIn(.login(email: email, password: password))
    #expect(signedIn.user == owner.user)
    #expect(try await returning.state()?.config.workspaces.first?.id == "studio")
    try await stop(next)
  }

  @Test func standaloneProjectSurvivesRestart() async throws {
    let project = directory
    defer { try? FileManager.default.removeItem(at: project) }
    let environment = ["HOME": project.path, "PATH": "/usr/bin:/bin"]
    let first = LocalEngine()
    let base = try await first.start(binary: binary, project: project, environment: environment)
    defer { first.stop() }
    #expect(base.host == "127.0.0.1")
    let (html, _) = try await URLSession.shared.data(from: base)
    #expect(String(decoding: html, as: UTF8.self).contains("/assets/"))
    let client = FactoryClient(base: base)
    #expect(try await !client.currentSession().initialized)
    await #expect(throws: FactoryError.self) { _ = try await client.state() }
    let session = try await client.signIn(.setup(name: "Owner", email: "test@example.com", password: "local test password"))
    #expect(session.user?.owner == true && !session.local)
    let board = try await client.command(["action": "board_sync", "request": ["operation": "status"]])
    #expect(board["installed"] == .bool(true))
    #expect(board["node"] == .bool(true))
    let inspector = try await client.command([
      "action": "board_sync", "request": ["operation": "inspector", "local": true],
    ])
    #expect(inspector["running"] == .bool(true))
    try await client.command(["action": "board_sync", "request": ["operation": "inspector_stop"]])
    let token = await client.sessionToken
    let submit: JSON = [
      "action": "enqueue", "workspace": "studio", "board": "inbox", "input": "Missing row", "key": "once",
    ]
    let task = try await client.command(submit, as: WorkTask.self)
    #expect(try await client.command(submit, as: WorkTask.self).id == task.id)
    var review: WorkTask?
    for _ in 0..<100 {
      review = try await client.state()?.tasks.first { $0.board == "specs" && $0.status == .review }
      if review != nil { break }
      try await Task.sleep(for: .milliseconds(100))
    }
    let draft = try #require(review)
    let config = project.appending(path: "factory.yaml")
    let original = try Data(contentsOf: config)
    let other = LocalEngine()
    await #expect(throws: FactoryError.self) { _ = try await other.start(binary: binary, project: project) }
    #expect(first.isRunning)
    try await stop(first)

    let next = LocalEngine()
    let restarted = try await next.start(binary: binary, project: project, environment: environment)
    defer { next.stop() }
    let resumed = FactoryClient(base: restarted, token: token)
    #expect(try await resumed.currentSession().user == session.user)
    #expect(try await resumed.state()?.tasks.contains(draft) == true)
    #expect(try Data(contentsOf: config) == original)
    let pick: JSON = [
      "action": "pick", "workspace": "studio", "task": .string(draft.id), "version": .int(draft.version),
    ]
    let picked = try await resumed.command(pick, as: WorkTask.self)
    await #expect(throws: FactoryError.self) { try await resumed.command(pick) }
    try await resumed.command([
      "action": "approve", "workspace": "studio", "task": .string(draft.id),
      "version": .int(picked.version), "text": "Approved on this Mac",
    ])
    for _ in 0..<100 {
      if let result = try await resumed.state()?.tasks.first(where: { $0.board == "resolved" }) {
        #expect(result.input.contains("Approved on this Mac"))
        try await stop(next)
        return
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    Issue.record("Engineering never received the approved draft")
  }

  @Test func damagedProjectIsNeverReplaced() async throws {
    let project = directory
    defer { try? FileManager.default.removeItem(at: project) }
    try FileManager.default.createDirectory(at: project.appending(path: ".factory"), withIntermediateDirectories: true)
    let config = project.appending(path: "factory.yaml")
    await #expect(throws: FactoryError.self) { _ = try await LocalEngine().start(binary: binary, project: project) }
    #expect(!FileManager.default.fileExists(atPath: config.path))
    let broken = Data("not a definition".utf8)
    try broken.write(to: config)
    await #expect(throws: FactoryError.self) { _ = try await LocalEngine().start(binary: binary, project: project) }
    #expect(try Data(contentsOf: config) == broken)
  }
}
