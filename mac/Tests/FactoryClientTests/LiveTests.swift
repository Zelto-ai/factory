import Foundation
import Testing

@testable import FactoryClient

/// Runs against a real server with mock agents in a disposable project:
/// FACTORY_BIN=/path/to/factory swift test
private let binary = ProcessInfo.processInfo.environment["FACTORY_BIN"]

@Suite(.enabled(if: binary != nil), .serialized) struct LiveTests {
  private func run(_ path: String, _ arguments: [String], in directory: URL) throws {
    let process = Process()
    process.executableURL = URL(filePath: path)
    process.arguments = arguments
    process.currentDirectoryURL = directory
    process.standardOutput = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    try #require(process.terminationStatus == 0)
  }

  private func start(_ path: String, _ arguments: [String], in directory: URL) throws -> Process {
    let process = Process()
    process.executableURL = URL(filePath: path)
    process.arguments = arguments
    process.currentDirectoryURL = directory
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    return process
  }

  private func eventually<T>(_ work: () async throws -> T?) async throws -> T {
    for _ in 0..<100 {
      if let value = try? await work() { return value }
      try await Task.sleep(for: .milliseconds(100))
    }
    return try #require(try await work())
  }

  @Test func reviewThroughAnSSHTunnel() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "factory-mac-" + UUID().uuidString)
    let project = directory.appending(path: "project")
    try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let port = Int.random(in: 20000...39999)
    let sshPort = port + 10000

    try run(binary!, ["init", "--template", "content"], in: project)
    let server = try start(binary!, ["serve", "--port", String(port)], in: project)
    defer { server.terminate() }

    for key in ["host", "user"] {
      try run("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key], in: directory)
    }
    let path = directory.path(percentEncoded: false)
    try FileManager.default.copyItem(
      at: directory.appending(path: "user.pub"), to: directory.appending(path: "authorized"))
    try """
    ListenAddress 127.0.0.1
    Port \(sshPort)
    HostKey \(path)/host
    AuthorizedKeysFile \(path)/authorized
    PidFile none
    UsePAM no
    StrictModes no
    PasswordAuthentication no
    """.write(to: directory.appending(path: "sshd"), atomically: true, encoding: .utf8)
    let daemon = try start("/usr/sbin/sshd", ["-D", "-f", path + "/sshd"], in: directory)
    defer { daemon.terminate() }
    let hostKey = try String(contentsOf: directory.appending(path: "host.pub"), encoding: .utf8)
    try "factory-test \(hostKey)".write(to: directory.appending(path: "known"), atomically: true, encoding: .utf8)
    try """
    Host factory-test
      HostName 127.0.0.1
      HostKeyAlias factory-test
      Port \(sshPort)
      IdentityFile \(path)/user
      IdentitiesOnly yes
      UserKnownHostsFile \(path)/known
    """.write(to: directory.appending(path: "ssh"), atomically: true, encoding: .utf8)

    let tunnel = try await eventually {
      try await Tunnel.open(destination: "factory-test", remotePort: port, extraArguments: ["-F", path + "/ssh"])
    }
    defer { tunnel.stop() }
    #expect(tunnel.localPort != port)
    let base = URL(string: "http://127.0.0.1:\(tunnel.localPort)")!

    // The server refuses the tunnel's own port as an authority.
    let naive = FactoryClient(base: base)
    _ = try await eventually {
      do { _ = try await naive.currentSession(); return false } catch let e as FactoryError { return e.status == 403 ? true : nil }
    }

    let client = FactoryClient(base: base, host: "127.0.0.1:\(port)")
    #expect(try await client.currentSession().initialized == false)
    let session = try await client.signIn(.setup(name: "Owner", email: "owner@example.com", password: "a long test password"))
    let user = try #require(session.user)
    let first = try #require(try await client.state())
    #expect(try await client.state() == nil)
    #expect(user.canOperate(first.config.workspaces[0]))

    // A second client resumes the stored session. A wrong one is refused.
    let token = await client.sessionToken
    #expect(try await FactoryClient(base: base, host: "127.0.0.1:\(port)", token: token).currentSession().user == user)
    await #expect(throws: FactoryError.self) {
      _ = try await FactoryClient(base: base, host: "127.0.0.1:\(port)", token: "wrong").state()
    }

    let submit: JSON = [
      "action": "enqueue", "workspace": "content", "board": "topics", "input": "A short idea", "key": "once",
    ]
    let task = try await client.command(submit, as: WorkTask.self)
    #expect(try await client.command(submit, as: WorkTask.self).id == task.id)

    let review = try await eventually { try await client.state()?.tasks.first { $0.status == .review } }
    #expect(review.awaitsPerson)
    func decide(_ action: String, _ version: Int, text: String? = nil) async throws -> WorkTask {
      var body: [String: JSON] = [
        "action": .string(action), "workspace": "content", "task": .string(review.id), "version": .int(version),
      ]
      body["text"] = text.map(JSON.string)
      return try await client.command(.object(body), as: WorkTask.self)
    }
    let picked = try await decide("pick", review.version)
    #expect(picked.assignee == user.id)
    await #expect(throws: FactoryError.self) { _ = try await decide("approve", review.version, text: "stale") }
    _ = try await decide("approve", picked.version, text: "Edited on a Mac")
    _ = try await eventually {
      try await client.state()?.tasks.first { $0.board == "recording" && $0.status == .review }
    }

    let post: JSON = [
      "action": "discussion", "workspace": "content",
      "request": ["board": "briefs", "operation": "post", "text": "Hello", "key": "hello"],
    ]
    try await client.command(post)
    try await client.command(post)
    let page = try await client.command(
      ["action": "messages", "workspace": "content", "board": "briefs"], as: MessagePage.self)
    #expect(page.messages.filter { $0.text == "Hello" }.count == 1)

    try await client.signOut()
    await #expect(throws: FactoryError.self) { _ = try await client.state() }
    #expect(tunnel.isRunning)
  }

  @Test func sshFailureExplainsItself() async throws {
    await #expect(throws: FactoryError.self) {
      _ = try await Tunnel.open(destination: "factory.invalid", remotePort: 4141, extraArguments: ["-F", "/dev/null"])
    }
  }
}
