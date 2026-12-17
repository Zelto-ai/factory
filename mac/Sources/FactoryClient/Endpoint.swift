import Foundation

/// How to reach one Factory server. Holds no secrets and is safe to store.
public enum Endpoint: Codable, Equatable, Sendable {
  /// The bundled engine. Its address is private to each launch.
  case builtIn
  /// Forward a free local port to the server's loopback port over SSH.
  case ssh(destination: String, port: Int)
  /// Loopback HTTP, or HTTPS through a trusted proxy.
  case url(String)

  public static let defaultPort = 4141

  public struct Invalid: LocalizedError, Equatable {
    public let errorDescription: String?
    init(_ message: String) { errorDescription = message }
  }

  public func validated() throws -> Endpoint {
    switch self {
    case .builtIn: return self
    case .ssh(let raw, let port):
      let destination = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !destination.isEmpty, !destination.hasPrefix("-"),
        !destination.contains(where: { $0.isWhitespace || $0.isNewline })
      else { throw Invalid("Enter an SSH host such as build-mac or me@example.com.") }
      guard (1...65535).contains(port) else { throw Invalid("Use a port from 1 to 65535.") }
      return .ssh(destination: destination, port: port)
    case .url(let raw):
      let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(),
        let host = parts.host?.lowercased(), !host.isEmpty
      else { throw Invalid("Enter a URL such as http://127.0.0.1:4141.") }
      guard parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
        ["", "/"].contains(parts.path)
      else { throw Invalid("Use only the server address, without a path or credentials.") }
      // A session token must never cross a network in clear text.
      guard scheme == "https" || (scheme == "http" && ["127.0.0.1", "localhost"].contains(host))
      else { throw Invalid("Plain HTTP works only for this Mac. Use SSH or HTTPS for a remote server.") }
      var clean = URLComponents()
      clean.scheme = scheme
      clean.host = host
      clean.port = parts.port
      return .url(clean.string!)
    }
  }

  public var label: String {
    switch self {
    case .builtIn: "Local project"
    case .ssh(let destination, let port):
      port == Self.defaultPort ? destination : "\(destination) · \(port)"
    case .url(let url): url.components(separatedBy: "://").last ?? url
    }
  }
}

public struct ServerProfile: Codable, Equatable, Identifiable, Sendable {
  public var id: UUID
  public var name: String
  public var endpoint: Endpoint
  public init(id: UUID = UUID(), name: String, endpoint: Endpoint) {
    self.id = id
    self.name = name
    self.endpoint = endpoint
  }
}
