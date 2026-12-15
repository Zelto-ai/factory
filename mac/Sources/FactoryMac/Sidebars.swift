import FactoryClient
import SwiftUI

private struct SideRow<Leading: View>: View {
  let title: String
  var selected = false
  var count = 0
  var tall = false
  let action: () -> Void
  @ViewBuilder let leading: Leading
  var body: some View {
    RowButton(selected: selected, radius: tall ? 6 : 8, fill: tall ? Color(hex: 0x2861a2) : .active, action: action) {
      HStack(spacing: 10) {
        leading.foregroundStyle(selected ? Color.sky : .faint)
        Text(title).font(.ui(tall ? 14 : 12.5, count > 0 && tall ? .semibold : .medium)).lineLimit(1)
          .foregroundStyle(selected ? .white : Color(hex: 0xd0dff3))
        Spacer(minLength: 0)
        if count > 0 {
          if tall {
            Text("\(count)").font(.ui(11, .bold)).foregroundStyle(Color(hex: 0x092347)).padding(.horizontal, 6).frame(minWidth: 21, minHeight: 18)
              .background(Color(hex: 0xd6e8ff), in: Capsule())
          } else { Text("\(count)").font(.code()).foregroundStyle(Color(hex: 0xafc8e4)) }
        }
      }.padding(.horizontal, 10).frame(height: 35)
    }
  }
}

struct FactorySidebar: View {
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let scope: Scope
  let selected: String?

  var body: some View {
    let tasks = (server.snapshot?.tasks ?? []).filter { $0.workspace == workspace.id }
    let attention = tasks.filter(\.needsAttention).sorted { $0.updated > $1.updated }
    ScrollView {
      VStack(alignment: .leading, spacing: 2) {
        heading("Factories")
        ForEach(workspace.factories) { factory in
          SideRow(title: factory.name, selected: factory.id == selected) {
            store.page = .factory(scope, factory: factory.id)
          } leading: { Icon("Factory") }
        }
        heading("Workspace boards")
        ForEach(workspace.boards) { board in
          SideRow(
            title: board.name,
            count: tasks.filter { $0.board == board.id && ![.completed, .rejected].contains($0.status) }.count
          ) { store.page = .channel(scope, board: board.id) } leading: { Icon("Hash") }
        }
        if let factory = workspace.factories.first(where: { $0.id == selected }), !factory.agents.isEmpty {
          heading("Agents")
          ForEach(factory.agents) { agent in
            SideRow(title: agent.name) {
              store.detail = .agent(scope, factory: factory.id, agent: agent.id)
            } leading: { Face(avatar: Avatar(factory: factory, agent: agent.id), size: 19) }
          }
        }
        if !attention.isEmpty {
          heading("Needs attention")
          ForEach(attention.prefix(4)) { task in
            SideRow(title: task.title) {
              store.detail = .task(TaskRef(server: scope.server, workspace: scope.workspace, task: task.id))
            } leading: { Circle().fill(task.status.color).frame(width: 6, height: 6) }
          }
        }
      }.padding(.horizontal, 12).padding(.bottom, 16)
    }
    .frame(width: 224).background(Color.nav).overlay(alignment: .trailing) { Color.edge.frame(width: 1) }
  }

  private func heading(_ text: String) -> some View {
    Text(text.uppercased()).font(.code(10.5)).tracking(0.9).foregroundStyle(Color(hex: 0x8eabcc))
      .padding(.leading, 10).padding(.top, 21).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
  }
}

struct ChannelSidebar: View {
  @Environment(Store.self) private var store
  let server: Server
  let workspace: Workspace
  let scope: Scope
  @State private var query = ""

  var body: some View {
    let waiting = store.waiting(in: scope)
    VStack(alignment: .leading, spacing: 1) {
      Text(workspace.name).font(.ui(17, .bold)).tracking(-0.3).foregroundStyle(.white).lineLimit(1)
        .padding(.leading, 10).frame(height: 55)
      Rule().padding(.bottom, 10)
      ForEach(WaitingFilter.allCases, id: \.self) { filter in
        SideRow(
          title: filter.rawValue, selected: store.page == .tasks(scope, filter),
          count: filter == .team ? 0 : waiting.filter { $0.matches(filter) }.count, tall: true
        ) { store.page = .tasks(scope, filter) } leading: { Icon(filter.icon) }
      }
      Rule().padding(.top, 14).padding(.bottom, 10)
      Text("Channels").foregroundStyle(Color.soft).padding(.leading, 10).padding(.bottom, 5)
      SearchField(prompt: "Find a channel", text: $query, height: 34).padding(.horizontal, 4).padding(.bottom, 7)
      ScrollView {
        VStack(spacing: 1) {
          let term = query.trimmingCharacters(in: CharacterSet(charactersIn: " #")).lowercased()
          ForEach(workspace.boards.filter { term.isEmpty || ($0.name + " " + $0.id).lowercased().contains(term) }) { board in
            SideRow(title: board.name, selected: store.page == .channel(scope, board: board.id), tall: true) {
              store.page = .channel(scope, board: board.id)
            } leading: { Icon("Hash") }
          }
        }
      }
    }
    .padding(.horizontal, 10).frame(width: 236).background(Color(hex: 0x102443))
    .overlay(alignment: .trailing) { Color.edge.frame(width: 1) }
  }
}
