import FactoryClient
import SwiftUI

struct ChannelView: View {
  let server: Server
  let workspace: Workspace
  let scope: Scope
  let board: Board
  @State private var tab = 0

  var body: some View {
    let tasks = (server.snapshot?.tasks ?? []).filter { $0.workspace == workspace.id && $0.board == board.id }
      .sorted { $0.updated > $1.updated }
    VStack(spacing: 0) {
      HStack(spacing: 9) {
        Icon("Hash", 20)
        Text(board.name).font(.ui(18, .bold)).tracking(-0.3).lineLimit(1)
        Spacer()
        if board.review {
          HStack(spacing: 6) { Icon("ShieldCheck", 15); Text("Review required").font(.ui(12)) }.foregroundStyle(Color.soft)
        }
      }.padding(.horizontal, 22).frame(height: 56)
      TabBar(
        tabs: [
          Tab(id: 0, title: "Messages", icon: "MessageSquare"),
          Tab(id: 1, title: "Tasks", icon: "ClipboardList", count: tasks.count),
        ], selection: $tab
      ).padding(.leading, 20)
      if tab == 0 {
        Conversation(server: server, workspace: workspace, scope: scope, board: board, thread: nil)
      } else {
        ScrollView { TaskTable(rows: tasks, workspace: workspace, scope: scope).padding(22) }
      }
    }.background(Color(hex: 0x0a1930))
  }
}

/// A channel, or one thread when `thread` is set.
struct Conversation: View {
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let scope: Scope
  let board: Board
  let thread: Int?
  @State private var messages: [ChannelMessage] = []
  @State private var root: ChannelMessage?
  @State private var before: Int?
  @State private var loaded = false
  @State private var error: String?
  @State private var text = ""
  @State private var key = UUID().uuidString.lowercased()
  @State private var sending = false
  @State private var read = 0

  var body: some View {
    VStack(spacing: 0) {
      GeometryReader { window in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 20) {
            if let root { row(root); Rule() }
            if before != nil {
              Button("Load earlier messages") { Task { await older() } }.buttonStyle(.textLink)
            } else if loaded, thread == nil { intro }
            ForEach(messages) { row($0) }
          }
          .padding(22)
          // Short conversations sit above the composer, as in the web editor.
          .frame(maxWidth: .infinity, minHeight: window.size.height, alignment: thread == nil ? .bottomLeading : .topLeading)
        }.defaultScrollAnchor(thread == nil ? .bottom : .top)
      }
      if let error { Text(error).foregroundStyle(Color.alarm).padding(8) }
      if server.user?.canDiscuss(workspace.id) == true { composer }
    }
    // The task ends with the view, so hidden channels cost nothing.
    .task {
      while !Task.isCancelled {
        await load()
        try? await Task.sleep(for: .seconds(3))
      }
    }
  }

  private var intro: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("# " + board.name).font(.ui(22, .bold)).tracking(-0.4)
      Text("This is the start of the \(board.name) channel.").font(.ui(14)).foregroundStyle(Color.soft)
    }
  }

  private var composer: some View {
    let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return HStack(alignment: .bottom, spacing: 10) {
      TextField(
        "", text: $text,
        prompt: Text(thread == nil ? "Message #\(board.name)" : "Reply…").foregroundStyle(Color(hex: 0x8ca4c2)), axis: .vertical
      )
      .textFieldStyle(.plain).font(.ui(15)).lineLimit(1...8).onSubmit(post).padding(.vertical, 8)
      .accessibilityLabel(thread == nil ? "Message" : "Reply")
      .onChange(of: text) { key = UUID().uuidString.lowercased() }
      Button(action: post) {
        Icon("Send", 16).foregroundStyle(.white).frame(width: 40, height: 34)
          .background(Color(hex: 0x14795e), in: RoundedRectangle(cornerRadius: 8)).contentShape(Rectangle())
      }.buttonStyle(.plain).disabled(sending || empty).opacity(sending || empty ? 0.5 : 1).accessibilityLabel("Send")
    }
    .padding(.leading, 14).padding([.trailing, .vertical], 9)
    .background(Color(hex: 0x10213d), in: RoundedRectangle(cornerRadius: 11))
    .overlay(RoundedRectangle(cornerRadius: 11).stroke(Color(hex: 0x435779)))
    .padding(.horizontal, thread == nil ? 20 : 14).padding(.bottom, 18).padding(.top, 4)
  }

  private func row(_ message: ChannelMessage) -> some View {
    HStack(alignment: .top, spacing: 11) {
      Text(message.name.prefix(1).uppercased()).font(.ui(15, .semibold)).foregroundStyle(.white).frame(width: 37, height: 37)
        .background(Color(hex: 0x33769a), in: RoundedRectangle(cornerRadius: 8)).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 5) {
        HStack(spacing: 8) {
          Text(message.name).font(.ui(15, .semibold))
          Stamp(seconds: message.created)
          if message.edited != nil { Text("edited").font(.ui(11)).foregroundStyle(Color.faint) }
          if message.pinned { Icon("Pin", 13).foregroundStyle(Color.gold) }
        }
        if message.deleted {
          Text("Message deleted").italic().foregroundStyle(Color.faint)
        } else {
          if !message.text.isEmpty {
            Text(message.text).font(.ui(15)).lineSpacing(4).foregroundStyle(Color(hex: 0xe5edf9)).textSelection(.enabled)
          }
          if let data = Graph.dataURL(message.image), let image = NSImage(data: data) {
            Image(nsImage: image).resizable().scaledToFit().frame(maxWidth: 420, maxHeight: 320, alignment: .leading)
              .clipShape(RoundedRectangle(cornerRadius: 8))
          }
        }
        footer(message)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private func footer(_ message: ChannelMessage) -> some View {
    HStack(spacing: 12) {
      ForEach(message.reactions, id: \.emoji) { reaction in
        Text("\(reaction.emoji) \(reaction.count)").font(.ui(12)).padding(.horizontal, 8).padding(.vertical, 3)
          .background(reaction.mine ? Color.active : .raised, in: Capsule())
      }
      if let task = message.task {
        Button { store.detail = .task(TaskRef(server: scope.server, workspace: scope.workspace, task: task)) } label: {
          Icon("ClipboardList", 14); Text("Open task")
        }.buttonStyle(.textLink)
      }
      if thread == nil, !message.deleted || message.replies > 0 {
        Button {
          store.detail = .thread(scope, board: board.id, root: message.id)
        } label: {
          Icon("MessageSquare", 14)
          Text(message.replies == 0 ? "Reply" : message.replies == 1 ? "1 reply" : "\(message.replies) replies")
        }.buttonStyle(.textLink)
      }
    }
  }

  private func query(before: Int? = nil) -> JSON {
    var body: [String: JSON] = ["action": "messages", "workspace": .string(workspace.id), "board": .string(board.id)]
    if let thread { body["thread"] = .int(thread) }
    if let before { body["before"] = .int(before) }
    return .object(body)
  }

  private func request(_ fields: [String: JSON]) -> JSON {
    var fields = fields
    fields["board"] = .string(board.id)
    return ["action": "discussion", "workspace": .string(workspace.id), "request": .object(fields)]
  }

  private func load() async {
    do {
      let page = try await server.command(query(), as: MessagePage.self)
      guard !Task.isCancelled else { return }
      // Keep older pages the person already opened.
      let first = page.messages.map(\.id).min() ?? .max
      let kept = page.messages.isEmpty ? [] : messages.filter { $0.id < first }
      let next = kept + page.messages.sorted { $0.id < $1.id }
      if next != messages { messages = next }
      if root != page.root { root = page.root }
      if kept.isEmpty { before = page.before }
      loaded = true
      error = nil
      let newest = max(page.messages.map(\.id).max() ?? 0, page.read)
      if thread == nil, newest > max(read, page.read) {
        try await server.command(request(["operation": "read", "through": .int(newest)]))
        read = newest
      }
    } catch is CancellationError {
    } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
  }

  private func older() async {
    guard let cursor = before else { return }
    do {
      let page = try await server.command(query(before: cursor), as: MessagePage.self)
      let known = Set(messages.map(\.id))
      messages = page.messages.filter { !known.contains($0.id) }.sorted { $0.id < $1.id } + messages
      before = page.before
    } catch { self.error = error.localizedDescription }
  }

  private func post() {
    guard !sending, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    var fields: [String: JSON] = ["operation": "post", "text": .string(text), "key": .string(key)]
    if let thread { fields["thread"] = .int(thread) }
    sending = true
    Task {
      do {
        try await server.command(request(fields))
        text = ""
        await load()
      } catch { self.error = error.localizedDescription }
      sending = false
    }
  }
}
