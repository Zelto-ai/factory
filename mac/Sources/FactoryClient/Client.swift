import Foundation

public struct FactoryError: LocalizedError, Equatable, Sendable {
  public let status: Int
  public let message: String
  /// The password is right, but the account also needs an authenticator code.
  public var codeRequired = false
  public var errorDescription: String? { message }
  public var isUnauthorized: Bool { status == 401 }
}

private final class RefuseRedirects: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(
    _: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
    newRequest _: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}

/// One server's HTTP API. Every write is sent once, including on timeout.
public actor FactoryClient {
  private let base: URL
  private let host: String?
  private let session: URLSession
  private var token: String?
  private var etag: String?

  /// - Parameter host: The server accepts only its own loopback authority.
  ///   A tunnel on another local port has to name the remote port here.
  public init(base: URL, host: String? = nil, token: String? = nil) {
    self.base = base
    self.host = host
    self.token = token
    let config = URLSessionConfiguration.ephemeral
    // Cookies ignore ports, so two tunnels would share one jar. The session
    // token travels as a bearer token instead.
    config.httpShouldSetCookies = false
    config.httpCookieAcceptPolicy = .never
    config.timeoutIntervalForRequest = 15
    config.waitsForConnectivity = false
    // A system proxy must not see loopback tunnel traffic.
    if base.scheme == "http" { config.connectionProxyDictionary = [:] }
    session = URLSession(configuration: config, delegate: RefuseRedirects(), delegateQueue: nil)
  }

  public func close() { session.invalidateAndCancel() }

  public var sessionToken: String? { token }

  private func send(_ path: String, body: JSON? = nil, ifNoneMatch: String? = nil) async throws
    -> (Data, HTTPURLResponse)
  {
    var request = URLRequest(url: base.appending(path: "api/v1/" + path))
    if let host { request.setValue(host, forHTTPHeaderField: "Host") }
    if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    if let ifNoneMatch { request.setValue(ifNoneMatch, forHTTPHeaderField: "If-None-Match") }
    if let body {
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(body)
    }
    let (data, response) = try await session.data(for: request)
    guard let response = response as? HTTPURLResponse else {
      throw FactoryError(status: 0, message: "The server did not return an HTTP response.")
    }
    guard (200..<300).contains(response.statusCode) || response.statusCode == 304 else {
      throw Self.failure(response.statusCode, data)
    }
    return (data, response)
  }

  static func failure(_ status: Int, _ data: Data) -> FactoryError {
    if let body = try? JSONDecoder().decode(JSON.self, from: data), let message = body["error"]?.string {
      return FactoryError(status: status, message: message, codeRequired: body["code_required"] == .bool(true))
    }
    switch status {
    case 300..<400:
      return FactoryError(status: status, message: "The address redirects somewhere else. Enter the server's own URL.")
    case 403 where data.isEmpty:
      return FactoryError(
        status: status,
        message: "The server refused this address. Check the port, or have the proxy send the server's loopback Host.")
    default: return FactoryError(status: status, message: "Factory returned HTTP \(status).")
    }
  }

  private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
    do { return try JSONDecoder().decode(type, from: data) } catch {
      throw FactoryError(status: 0, message: "This address did not answer like a Factory server.")
    }
  }

  public func currentSession() async throws -> Session {
    try decode(Session.self, try await send("session").0)
  }

  /// Nil when nothing changed since the last snapshot this client returned.
  public func state() async throws -> Snapshot? {
    let (data, response) = try await send("state", ifNoneMatch: etag)
    if response.statusCode == 304 { return nil }
    let snapshot = try decode(Snapshot.self, data)
    etag = response.value(forHTTPHeaderField: "ETag")
    return snapshot
  }

  public enum SignIn: Sendable {
    case login(email: String, password: String, code: String = "")
    case setup(name: String, email: String, password: String)
    case accept(invitation: String, name: String, email: String, password: String, code: String = "")
  }

  public func signIn(_ request: SignIn) async throws -> Session {
    let (data, response) = try await send("session", body: Self.signInBody(request))
    let session = try decode(Session.self, data)
    guard let token = Self.token(fromCookie: response.value(forHTTPHeaderField: "Set-Cookie")) else {
      throw FactoryError(status: 0, message: "The server did not return a session.")
    }
    self.token = token
    etag = nil
    return session
  }

  static func signInBody(_ request: SignIn) -> JSON {
    var fields: [String: JSON]
    let secondFactor: String
    switch request {
    case .login(let email, let password, let code):
      fields = ["action": "login", "email": .string(email), "password": .string(password)]
      secondFactor = code
    case .setup(let name, let email, let password):
      fields = ["action": "setup", "name": .string(name), "email": .string(email), "password": .string(password)]
      secondFactor = ""
    case .accept(let invitation, let name, let email, let password, let code):
      fields = [
        "action": "accept", "token": .string(Self.invitationToken(invitation)), "name": .string(name),
        "email": .string(email), "password": .string(password),
      ]
      secondFactor = code
    }
    // Older servers reject unknown fields. Send a code only when there is one.
    if !secondFactor.isEmpty { fields["code"] = .string(secondFactor) }
    return .object(fields)
  }

  public func signOut() async throws {
    _ = try await send("session", body: ["action": "logout"])
    token = nil
    etag = nil
  }

  @discardableResult
  public func command<T: Decodable & Sendable>(_ body: JSON, as type: T.Type = JSON.self) async throws -> T {
    try decode(type, try await send("command", body: body).0)
  }

  /// Accept the whole link or the bare token.
  static func invitationToken(_ text: String) -> String {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let range = text.range(of: "#invite=") else { return text }
    return String(text[range.upperBound...])
  }

  static func token(fromCookie header: String?) -> String? {
    guard let header, let match = header.firstMatch(of: #/^factory_session_\d+=([a-f0-9]{64})(?:;|$)/#)
    else { return nil }
    return String(match.1)
  }
}
