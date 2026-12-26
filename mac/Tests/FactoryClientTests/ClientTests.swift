import Foundation
import Testing

@testable import FactoryClient

@Suite struct EndpointTests {
  @Test func remotePlainHTTPIsRefused() throws {
    #expect(throws: Endpoint.Invalid.self) { try Endpoint.url("http://factory.example.com:4141").validated() }
    #expect(throws: Endpoint.Invalid.self) { try Endpoint.url("http://127.0.0.1.example.com").validated() }
    #expect(throws: Endpoint.Invalid.self) { try Endpoint.url("https://me:secret@example.com").validated() }
    #expect(throws: Endpoint.Invalid.self) { try Endpoint.url("https://example.com/#invite=abc").validated() }
    #expect(try Endpoint.url(" http://LOCALHOST:4141/ ").validated() == .url("http://localhost:4141"))
    #expect(try Endpoint.url("https://factory.example.com").validated() == .url("https://factory.example.com"))
  }

  @Test func sshDestinationCannotBecomeAnOption() throws {
    for bad in ["", "-oProxyCommand=touch /tmp/x", "host name", "host\nother"] {
      #expect(throws: Endpoint.Invalid.self) { try Endpoint.ssh(destination: bad, port: 4141).validated() }
    }
    #expect(throws: Endpoint.Invalid.self) { try Endpoint.ssh(destination: "host", port: 0).validated() }
    #expect(Tunnel.arguments(destination: "host", remotePort: 1, localPort: 2).suffix(2) == ["--", "host"])
  }
}

@Suite struct WireTests {
  @Test func sessionCookieAndInvitation() {
    let token = String(repeating: "a1", count: 32)
    #expect(FactoryClient.token(fromCookie: "factory_session_4141=\(token); HttpOnly") == token)
    #expect(FactoryClient.token(fromCookie: "other=\(token)") == nil)
    #expect(FactoryClient.token(fromCookie: "factory_session_4141=; Max-Age=0") == nil)
    #expect(FactoryClient.invitationToken(" http://127.0.0.1:4141/#invite=abc \n") == "abc")
    #expect(FactoryClient.invitationToken("abc") == "abc")
  }

  @Test func authenticatorCodesAreSentOnlyWhenAsked() {
    let refusal = FactoryClient.failure(400, Data(#"{"error":"Enter the code.","code_required":true}"#.utf8))
    #expect(refusal.codeRequired && refusal.message == "Enter the code.")
    #expect(!FactoryClient.failure(400, Data(#"{"error":"Invalid email or password."}"#.utf8)).codeRequired)
    let plain = FactoryClient.signInBody(.login(email: "a@example.org", password: "secret"))
    #expect(plain["code"] == nil)
    let coded = FactoryClient.signInBody(.login(email: "a@example.org", password: "secret", code: "123456"))
    #expect(coded["code"]?.string == "123456")
  }

  @Test func integersStayIntegers() throws {
    #expect(String(decoding: try JSONEncoder().encode(["version": JSON.int(3)]), as: UTF8.self) == #"{"version":3}"#)
  }

  @Test func snapshotsFromOtherVersionsDecode() throws {
    let text = """
      {"future":1,"config":{"version":1,"workspaces":[{"id":"w","name":"W"}]},
       "tasks":[{"id":"t","workspace":"w","version":2,"status":"paused-by-moon"}]}
      """
    let snapshot = try JSONDecoder().decode(Snapshot.self, from: Data(text.utf8))
    #expect(snapshot.tasks[0].status == .unknown)
    #expect(snapshot.config.workspaces[0].boards.isEmpty)
  }
}

@Suite struct GraphTests {
  private func workspace(_ layout: String) throws -> Workspace {
    try JSONDecoder().decode(
      Workspace.self,
      from: Data(
        """
        {"id":"w","boards":[{"id":"a"},{"id":"b"},{"id":"unused"}],"factories":[{"id":"f","layout":\(layout),
        "agents":[{"id":"x","watches":["a"],"outputs":["b"]},{"id":"y","watches":["b"],"outputs":["a"]}]}]}
        """.utf8))
  }

  @Test func cyclesArePlacedOnceAndUnusedBoardsStayOut() throws {
    let w = try workspace("null")
    let graph = Graph(workspace: w, factory: w.factories[0])
    #expect(graph.stations.map(\.id).sorted() == ["agent:x", "agent:y", "board:a", "board:b"])
    #expect(graph.wires.count == 4)
  }

  @Test func foreignLayoutIsIgnored() throws {
    let w = try workspace(
      #"{"positions":{"board:a":{"x":5,"y":6},"board:unused":{"x":"no"}},"annotations":[7,{"id":"r","type":"image","x":0,"y":0,"width":1,"height":1,"src":"https://example.com/x.png"}]}"#
    )
    let graph = Graph(workspace: w, factory: w.factories[0])
    #expect(graph.stations.first { $0.id == "board:a" }?.at == Graph.Point(x: 5, y: 6))
    #expect(graph.stations.count == 4)
  }

  @Test func avatarsAcceptOnlyKnownFacesAndColors() throws {
    let w = try workspace(
      ##"{"agentAvatars":{"x":{"icon":"pip","color":"#FFA6D8"},"y":{"icon":"../x","color":"red'/><script>"}}}"##)
    let x = Avatar(factory: w.factories[0], agent: "x")
    let y = Avatar(factory: w.factories[0], agent: "y")
    #expect((x.icon, x.color) == ("pip", "#ffa6d8"))
    #expect((y.icon, y.color) == ("gable", "#86f8cf"))
  }

  @Test func schedulesReadLikeTheEditor() throws {
    func label(_ cron: String) throws -> String {
      try JSONDecoder().decode(Trigger.self, from: Data(#"{"id":"t","kind":"schedule","cron":"\#(cron)"}"#.utf8)).label
    }
    #expect(try label("0 9 * * 1-5") == "Weekdays 09:00")
    #expect(try label("5 14 * * 2") == "Tue 14:05")
    #expect(try label("*/15 * * * *") == "Every 15 min")
    #expect(try label("1 2 3 4 *") == "1 2 3 4 *")
  }
}
