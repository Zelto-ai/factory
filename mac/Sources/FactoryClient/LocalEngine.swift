import Foundation

/// A private child of the Mac app. Never search PATH for an engine or connect
/// to a port until this child has bound it and acquired the project lock.
@MainActor
public final class LocalEngine {
  private let process = Process()
  private let lifetime = Pipe()
  public private(set) var address: URL?
  public var isRunning: Bool { process.isRunning }
  public var onExit: () -> Void = {}

  public static var project: URL {
    URL.applicationSupportDirectory.appending(path: "Factory/Local", directoryHint: .isDirectory)
  }

  public init() {}

  public func start() async throws -> URL {
    let binary = Bundle.main.bundleURL.appending(path: "Contents/Helpers/factory")
    return try await start(binary: binary, project: Self.project)
  }

  func start(binary: URL, project: URL, environment: [String: String]? = nil) async throws -> URL {
    let files = FileManager.default
    guard files.isExecutableFile(atPath: binary.path) else {
      throw FactoryError(status: 0, message: "The local engine is missing. Reinstall Factory to repair it.")
    }
    try files.createDirectory(at: project, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let output = Pipe()
    process.executableURL = binary
    if let environment { process.environment = environment }
    process.currentDirectoryURL = project
    process.arguments = ["--config", project.appending(path: "factory.yaml").path, "desktop"]
    process.standardInput = lifetime
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    try process.run()

    let timeout = Task {
      try await Task.sleep(for: .seconds(30))
      if process.isRunning { process.terminate() }
    }
    defer { timeout.cancel() }
    do {
      let response = try await withTaskCancellationHandler {
        try await Task.detached { try Self.readStartup(output.fileHandleForReading) }.value
      } onCancel: { [process] in
        if process.isRunning { process.terminate() }
      }
      try Task.checkCancellation()
      guard let port = response.port, port > 0, process.isRunning else {
        throw FactoryError(status: 0, message: response.error ?? "The local engine stopped during startup. Try again.")
      }
      let url = URL(string: "http://127.0.0.1:\(port)")!
      address = url
      process.terminationHandler = { [weak self] _ in
        Task { @MainActor in self?.onExit() }
      }
      return url
    } catch {
      stop()
      throw error
    }
  }

  private struct Startup: Decodable { let port: UInt16?; let error: String? }

  private nonisolated static func readStartup(_ handle: FileHandle) throws -> Startup {
    var data = Data()
    while data.count < 16384, let byte = try handle.read(upToCount: 1)?.first {
      if byte == 10, let response = try? JSONDecoder().decode(Startup.self, from: data) { return response }
      data.append(byte)
    }
    throw FactoryError(status: 0, message: "Factory couldn’t open your local project. Try again or reinstall the app.")
  }

  public func stop() {
    onExit = {}
    try? lifetime.fileHandleForWriting.close()
  }
}
