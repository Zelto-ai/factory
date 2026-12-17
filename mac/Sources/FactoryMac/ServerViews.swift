import FactoryClient
import SwiftUI

struct ServersView: View {
  @Environment(Store.self) private var store
  @State private var removing: Server?

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 26) {
        HStack {
          PageTitle(title: "Servers", detail: "Run Factory on this Mac or connect to another server.", icon: "Server")
          if !store.servers.contains(where: \.builtIn) {
            Button("Use this Mac") { store.startLocal() }.buttonStyle(.secondary)
          }
          Button { store.addingServer = true } label: { Icon("Plus"); Text("Add server") }.buttonStyle(.primary)
        }
        VStack(spacing: 0) {
          if store.servers.isEmpty { Empty(icon: "Server", title: "No servers yet") }
          ForEach(store.servers) { server in
            if server.id != store.servers.first?.id { Rule() }
            HStack(spacing: 4) {
              RowButton(radius: 0, action: { store.page = .server(server.id) }) {
                HStack(spacing: 14) {
                  Circle().fill(server.lamp).frame(width: 8, height: 8)
                  VStack(alignment: .leading, spacing: 4) {
                    Text(server.profile.name).font(.ui(14, .semibold))
                    Text(server.profile.endpoint.label).font(.code()).foregroundStyle(Color.faint).lineLimit(1)
                  }
                  Spacer()
                  Text(server.phase == .online ? count(server.workspaces.count) : server.summary).foregroundStyle(Color.soft)
                }.padding(.horizontal, 20).frame(minHeight: 70)
              }
              if server.builtIn {
                Button("Show in Finder") { NSWorkspace.shared.open(LocalEngine.project) }.buttonStyle(.quiet)
                if store.servers.count > 1 {
                  Button("Stop") { removing = server }.buttonStyle(.quiet)
                }
                Spacer().frame(width: 14)
              } else {
                IconButton(label: "Edit \(server.profile.name)", icon: "Pencil", size: 16) { store.editingServer = server.profile }
                IconButton(label: "Remove \(server.profile.name)", icon: "Trash2", size: 16) { removing = server }.padding(.trailing, 14)
              }
            }
          }
        }.card()
      }
      .frame(maxWidth: 1000).padding(.horizontal, 46).padding(.vertical, 52).frame(maxWidth: .infinity)
    }
    .background(Color(hex: 0x0b1b34))
    .confirmationDialog(
      removing?.builtIn == true ? "Stop running Factory on this Mac?" : "Remove \(removing?.profile.name ?? "server")?",
      isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      presenting: removing
    ) { server in
      Button(server.builtIn ? "Stop" : "Remove", role: .destructive) { store.remove(server.id) }
    } message: { server in
      Text(server.builtIn
        ? "Your project stays on this Mac. Choose Use this Mac and sign in to resume local agents and schedules."
        : "This Mac forgets the server and its session. The server and its agents keep running.")
    }
  }
  private func count(_ n: Int) -> String { n == 1 ? "1 workspace" : "\(n) workspaces" }
}

struct ServerForm: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  let profile: ServerProfile?
  @State private var name = ""
  @State private var tab = 0
  @State private var destination = ""
  @State private var port = String(Endpoint.defaultPort)
  @State private var url = "http://127.0.0.1:4141"
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text(profile == nil ? "Add server" : "Edit server").font(.ui(20, .semibold)).tracking(-0.4)
      Labeled(title: "Name") { input("Production", $name) }
      TabBar(tabs: [Tab(id: 0, title: "SSH", icon: "Terminal"), Tab(id: 1, title: "URL", icon: "Globe")], selection: $tab)
      if tab == 0 {
        HStack(alignment: .top, spacing: 12) {
          Labeled(title: "Host") { input("me@build-server", $destination) }
          Labeled(title: "Factory port") { input("", $port) }.frame(width: 110)
        }
        hint("Uses your SSH keys and ~/.ssh/config. The server needs no open ports other than SSH.")
      } else {
        Labeled(title: "Address") { input("", $url) }
        hint("For a server on this Mac, or one behind an HTTPS proxy that you trust.")
      }
      if let error { Text(error).foregroundStyle(Color.alarm) }
      HStack {
        Spacer()
        Button("Cancel") { dismiss() }.buttonStyle(.quiet).keyboardShortcut(.cancelAction)
        Button(profile == nil ? "Add server" : "Save", action: save).buttonStyle(.primary).keyboardShortcut(.defaultAction)
      }
    }
    .padding(26).frame(width: 470).background(Color.panel).font(.ui()).foregroundStyle(Color.ink).preferredColorScheme(.dark)
    .onAppear {
      guard let profile else { return }
      name = profile.name
      switch profile.endpoint {
      case .builtIn: return
      case .ssh(let d, let p): (tab, destination, port) = (0, d, String(p))
      case .url(let u): (tab, url) = (1, u)
      }
    }
  }

  private func input(_ prompt: String, _ text: Binding<String>) -> some View {
    TextField("", text: text, prompt: Text(prompt).foregroundStyle(Color(hex: 0x8ca4c2))).modifier(FieldBox())
  }
  private func hint(_ text: String) -> some View {
    Text(text).font(.ui(12)).foregroundStyle(Color.soft).fixedSize(horizontal: false, vertical: true)
  }

  private func save() {
    do {
      let endpoint = try (tab == 0 ? Endpoint.ssh(destination: destination, port: Int(port) ?? 0) : .url(url)).validated()
      let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
      store.put(ServerProfile(id: profile?.id ?? UUID(), name: name.isEmpty ? endpoint.label : name, endpoint: endpoint))
      dismiss()
    } catch { self.error = error.localizedDescription }
  }
}

struct ServerView: View {
  @Environment(Store.self) private var store
  let server: Server

  var body: some View {
    GeometryReader { window in
      ScrollView {
      Group {
        switch server.phase {
        case .connecting:
          box {
            ProgressView()
            Text(server.builtIn ? "Opening your local project…" : "Connecting to \(server.profile.name)…")
              .foregroundStyle(Color.soft)
          }
        case .signedOut(let initialized): SignInForm(server: server, initialized: initialized).id(initialized)
        case .offline(let reason):
          box {
            Icon("TriangleAlert", 28).foregroundStyle(Color.gold)
            Text("Can’t reach \(server.profile.name)").font(.ui(20, .semibold))
            Text(reason).foregroundStyle(Color.soft).textSelection(.enabled).multilineTextAlignment(.center)
            HStack {
              if server.builtIn {
                Button("Show in Finder") { NSWorkspace.shared.open(LocalEngine.project) }.buttonStyle(.secondary)
              } else {
                Button("Edit server") { store.editingServer = server.profile }.buttonStyle(.secondary)
              }
              Button("Try again") { server.retry() }.buttonStyle(.primary)
            }.padding(.top, 8)
          }
        case .online: online
        }
      }.padding(40).frame(maxWidth: .infinity, minHeight: window.size.height)
      }
    }
    .background {
      ZStack { Color.field; Grid32() }
    }
  }

  private func box(@ViewBuilder _ content: () -> some View) -> some View {
    VStack(spacing: 12, content: content).frame(maxWidth: 416).padding(32).card()
  }

  private var online: some View {
    VStack(alignment: .leading, spacing: 18) {
      HStack(spacing: 10) {
        Circle().fill(server.lamp).frame(width: 8, height: 8)
        Text(server.profile.name).font(.ui(22, .semibold)).tracking(-0.5)
      }
      if server.builtIn {
        Text("Your project is saved on this Mac. Keep Factory open to run agents and schedules.").foregroundStyle(Color.soft)
      }
      fact("Address", server.addressLabel)
      fact("Factory version", server.snapshot?.version ?? "Unknown")
      fact("Signed in as", server.user.map { $0.email.isEmpty ? $0.name : "\($0.name) · \($0.email)" } ?? "")
      Rule()
      ForEach(server.workspaces) { workspace in
        RowButton(action: { store.page = .factory(Scope(server: server.id, workspace: workspace.id), factory: nil) }) {
          HStack(spacing: 10) {
            WorkspaceLogo(workspace: workspace)
            Text(workspace.name)
            Spacer()
            Icon("ChevronRight", 15).foregroundStyle(Color.faint)
          }.padding(.horizontal, 8).frame(height: 42)
        }
      }
      if !server.isLocal {
        Button { Task { store.problem = await server.signOut() } } label: { Icon("LogOut", 16); Text("Sign out") }.buttonStyle(.secondary)
      }
    }.padding(30).frame(maxWidth: 480).card()
  }

  private func fact(_ title: String, _ value: String) -> some View {
    HStack(alignment: .top) {
      Text(title).foregroundStyle(Color.soft).frame(width: 120, alignment: .leading)
      Text(value).textSelection(.enabled)
      Spacer()
    }
  }
}

private struct Grid32: View {
  var body: some View {
    Canvas { context, size in
      var path = Path()
      for x in stride(from: 0, through: size.width, by: 32) { path.addRect(CGRect(x: x, y: 0, width: 1, height: size.height)) }
      for y in stride(from: 0, through: size.height, by: 32) { path.addRect(CGRect(x: 0, y: y, width: size.width, height: 1)) }
      context.fill(path, with: .color(Color(hex: 0xd5eaff, 0.04)))
    }
  }
}

private struct SignInForm: View {
  private enum Mode { case login, accept, setup }
  let server: Server
  @State private var mode: Mode
  @State private var name = ""
  @State private var email = ""
  @State private var password = ""
  @State private var invitation = ""
  @State private var error: String?
  @State private var busy = false

  init(server: Server, initialized: Bool) {
    self.server = server
    _mode = State(initialValue: initialized ? .login : .setup)
  }

  private var title: String {
    switch mode {
    case .setup: server.builtIn ? "Welcome to Factory" : "Set up \(server.profile.name)"
    case .accept: "Join \(server.profile.name)"
    case .login: "Sign in to \(server.profile.name)"
    }
  }

  private var instructions: String {
    if mode == .setup {
      return server.builtIn
        ? "Create your local account to open a sample project. Your account and project stay on this Mac."
        : "This server has no accounts yet. You will become its owner."
    }
    return "Each server has its own accounts. The session stays in your keychain. Your password is not saved."
  }

  private var actionLabel: String {
    switch mode {
    case .setup: server.builtIn ? "Create local account" : "Create owner account"
    case .login: "Sign in"
    case .accept: "Join"
    }
  }

  private var canSubmit: Bool {
    !busy && !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !password.isEmpty
      && (mode != .setup || !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      && (mode != .accept || !invitation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 17) {
      Image(nsImage: Assets.image("Images/factory-dark.svg")).resizable().scaledToFit().frame(width: 113).accessibilityLabel("Factory")
      VStack(alignment: .leading, spacing: 7) {
        Text(title).font(.ui(24, .semibold)).tracking(-0.7)
        Text(instructions).foregroundStyle(Color.soft).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
      }.padding(.top, 8)
      if mode == .accept {
        Labeled(title: "Invitation link") {
          TextField("Invitation link", text: $invitation, prompt: Text("Paste your invitation link"))
            .modifier(FieldBox(height: 42))
        }
      }
      if mode != .login {
        Labeled(title: "Name") {
          TextField("Name", text: $name, prompt: Text("Your name"))
            .textContentType(.name).modifier(FieldBox(height: 42))
        }
      }
      Labeled(title: "Email") {
        TextField("Email", text: $email, prompt: Text("you@example.com"))
          .textContentType(.username).modifier(FieldBox(height: 42))
      }
      Labeled(title: "Password") {
        SecureField("Password", text: $password)
          .textContentType(mode == .setup ? .newPassword : .password)
          .onSubmit(submit).modifier(FieldBox(height: 42))
        if mode == .setup {
          Text("Use 12 to 128 characters.").font(.ui(12)).foregroundStyle(Color.soft)
        }
      }
      if let error { Text(error).foregroundStyle(Color.alarm) }
      Button(busy ? "Please wait…" : actionLabel, action: submit)
        .buttonStyle(FactoryButton(kind: .primary, wide: true, height: 42)).disabled(!canSubmit)
      if mode != .setup {
        Button(mode == .login ? "Use an invitation" : "Sign in instead") { mode = mode == .login ? .accept : .login }
          .buttonStyle(.textLink).frame(maxWidth: .infinity)
      }
    }.padding(34).frame(maxWidth: 416).card()
  }

  private func submit() {
    guard canSubmit else { return }
    busy = true
    error = nil
    let request: FactoryClient.SignIn =
      switch mode {
      case .login: .login(email: email, password: password)
      case .accept: .accept(invitation: invitation, name: name, email: email, password: password)
      case .setup: .setup(name: name, email: email, password: password)
      }
    Task {
      do { try await server.signIn(request); password = "" } catch { self.error = error.localizedDescription }
      busy = false
    }
  }
}
