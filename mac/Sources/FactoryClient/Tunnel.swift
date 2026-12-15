import Foundation

/// An `ssh -L` child process. It uses the person's own SSH configuration, keys
/// and known hosts, and runs no command on the remote machine.
public final class Tunnel: @unchecked Sendable {
  public let localPort: Int
  private let process: Process

  public var isRunning: Bool { process.isRunning }

  private init(process: Process, localPort: Int) {
    self.process = process
    self.localPort = localPort
  }

  public func stop() { if process.isRunning { process.terminate() } }

  static func arguments(destination: String, remotePort: Int, localPort: Int) -> [String] {
    [
      "-N", "-T",
      // No terminal is attached. Fail instead of waiting for a prompt.
      "-o", "BatchMode=yes",
      "-o", "ConnectTimeout=10",
      "-o", "ServerAliveInterval=15",
      "-o", "ServerAliveCountMax=3",
      "-o", "ExitOnForwardFailure=yes",
      // Keep the forward tied to this process, not to a shared master.
      "-o", "ControlMaster=no",
      "-o", "ControlPath=none",
      // Runs locally once forwarding is bound. Probing the port instead could
      // reach another process that took it first, and hand it our token.
      "-o", "PermitLocalCommand=yes",
      "-o", "LocalCommand=echo ready",
      "-L", "127.0.0.1:\(localPort):127.0.0.1:\(remotePort)",
      "--", destination,
    ]
  }

  public static func open(destination: String, remotePort: Int, extraArguments: [String] = []) async throws -> Tunnel {
    let localPort = try freePort()
    let process = Process()
    process.executableURL = URL(filePath: "/usr/bin/ssh")
    process.arguments =
      extraArguments + arguments(destination: destination, remotePort: remotePort, localPort: localPort)
    process.standardInput = FileHandle.nullDevice
    let output = Pipe()
    let errors = Pipe()
    process.standardOutput = output
    process.standardError = errors
    let log = Log()
    errors.fileHandleForReading.readabilityHandler = { handle in
      let data = handle.availableData
      if data.isEmpty { handle.readabilityHandler = nil } else { log.append(data) }
    }
    try process.run()
    let tunnel = Tunnel(process: process, localPort: localPort)
    let ready = await withTaskCancellationHandler {
      await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
        // End of file means ssh exited before it could forward.
        output.fileHandleForReading.readabilityHandler = { handle in
          let data = handle.availableData
          handle.readabilityHandler = nil
          done.resume(returning: !data.isEmpty)
        }
      }
    } onCancel: {
      tunnel.stop()
    }
    guard ready, !Task.isCancelled else {
      tunnel.stop()
      // Let the error pipe drain before reading the reason.
      try? await Task.sleep(for: .milliseconds(100))
      throw FactoryError(status: 0, message: explain(log.text, destination: destination))
    }
    return tunnel
  }

  static func explain(_ log: String, destination: String) -> String {
    if log.contains("Host key verification failed") {
      return "Connect once with “ssh \(destination)” in Terminal to verify the host key, then retry."
    }
    if log.contains("Permission denied") {
      return "SSH refused the sign-in. Add a key for \(destination) to your SSH agent, then retry."
    }
    let line = log.split(separator: "\n").last.map(String.init) ?? ""
    return line.isEmpty ? "The SSH connection to \(destination) closed." : line
  }

  private static func freePort() throws -> Int {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    defer { close(fd) }
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    var size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let ok = withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, size) == 0 && getsockname(fd, $0, &size) == 0
      }
    }
    guard fd >= 0, ok else { throw FactoryError(status: 0, message: "No local port is available.") }
    return Int(UInt16(bigEndian: address.sin_port))
  }
}

private final class Log: @unchecked Sendable {
  private let lock = NSLock()
  private var data = Data()
  func append(_ more: Data) {
    lock.withLock { if data.count < 16_384 { data.append(more) } }
  }
  var text: String { lock.withLock { String(decoding: data, as: UTF8.self) } }
}
