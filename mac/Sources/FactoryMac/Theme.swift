import AppKit
import FactoryClient
import SwiftUI

/// The web editor's look, from ui/src/style.css. Change both together.
extension Color {
  init(hex: UInt32, _ opacity: Double = 1) {
    self.init(
      .sRGB, red: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255,
      opacity: opacity)
  }
  static let ink = Color(hex: 0xf5f8ff)
  static let soft = Color(hex: 0xaec4df)
  static let faint = Color(hex: 0x8ea6c5)
  static let edge = Color(hex: 0xc6dfff, 0.145)
  static let raised = Color(hex: 0x172e51)
  static let panel = Color(hex: 0x0e203b)
  static let nav = Color(hex: 0x0c1c35)
  static let rail = Color(hex: 0x08172f)
  static let field = Color(hex: 0x081933)
  static let hover = Color(hex: 0xbddaff, 0.08)
  static let active = Color(hex: 0x214578)
  static let sky = Color(hex: 0xadd5ff)
  static let mint = Color(hex: 0x6ef0c1)
  static let gold = Color(hex: 0xffd378)
  static let alarm = Color(hex: 0xffa89b)
  static let blueprint = Color(hex: 0x144b95)
}

extension Font {
  static func ui(_ size: CGFloat = 13, _ weight: Font.Weight = .regular) -> Font {
    .custom("Inter", fixedSize: size).weight(weight)
  }
  static func code(_ size: CGFloat = 11) -> Font { .custom("IBMPlexMono-Medium", fixedSize: size) }
}

@MainActor enum Assets {
  private static var images: [String: NSImage] = [:]

  static func registerFonts() {
    for url in Bundle.main.urls(forResourcesWithExtension: "woff2", subdirectory: "Fonts") ?? [] {
      CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }
  }
  static func image(_ path: String, template: Bool = false) -> NSImage {
    if let image = images[path] { return image }
    let image = Bundle.main.resourceURL.flatMap { NSImage(contentsOf: $0.appending(path: path)) } ?? NSImage()
    image.isTemplate = template
    images[path] = image
    return image
  }
  static func face(_ avatar: Avatar) -> NSImage {
    let key = avatar.icon + avatar.color
    if let image = images[key] { return image }
    let image = NSImage(data: Data(avatar.svg.utf8)) ?? NSImage()
    images[key] = image
    return image
  }
}

/// A Lucide icon, the set the web editor uses.
struct Icon: View {
  let name: String
  var size: CGFloat = 17
  init(_ name: String, _ size: CGFloat = 17) { self.name = name; self.size = size }
  var body: some View {
    Image(nsImage: Assets.image("Icons/\(name).svg", template: true)).resizable().frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}

struct Face: View {
  let avatar: Avatar
  let size: CGFloat
  var body: some View {
    Image(nsImage: Assets.face(avatar)).resizable().frame(width: size, height: size).accessibilityHidden(true)
  }
}

struct WorkspaceLogo: View {
  let workspace: Workspace
  var size: CGFloat = 24
  private static let marks: [String: (String, UInt32, UInt32)] = [
    "orbit": ("Orbit", 0x183f52, 0x79edd3), "layers": ("Layers", 0x393963, 0xd1c1ff),
    "spark": ("Sparkles", 0x51402f, 0xffda86), "film": ("Film", 0x513354, 0xffb9d7),
    "wave": ("AudioWaveform", 0x153f68, 0x8bdfff),
  ]
  var body: some View {
    ZStack {
      if let (icon, back, front) = Self.marks[workspace.logo] {
        Color(hex: back)
        Icon(icon, size * 0.68).foregroundStyle(Color(hex: front))
      } else if workspace.logo == "gate" {
        Color.active
        Image(nsImage: Assets.image("Images/mark-dark.svg")).resizable().scaledToFit().frame(width: size * 0.68)
      } else if let data = Graph.dataURL(workspace.logo), let image = NSImage(data: data) {
        Color.raised
        Image(nsImage: image).resizable().scaledToFit()
      } else {
        Color(hex: 0x235ca7)
        Text(workspace.name.prefix(1).uppercased()).font(.ui(size * 0.51, .semibold)).foregroundStyle(Color(hex: 0xd9edff))
      }
    }
    .frame(width: size, height: size).clipShape(RoundedRectangle(cornerRadius: size * 0.24))
    .accessibilityHidden(true)
  }
}

// MARK: Controls

struct FactoryButton: ButtonStyle {
  enum Kind { case primary, secondary, plain, danger, link }
  var kind = Kind.plain
  var wide = false
  var height: CGFloat = 34
  func makeBody(configuration: Configuration) -> some View { Surface(style: self, configuration: configuration) }

  private struct Surface: View {
    let style: FactoryButton
    let configuration: Configuration
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false
    var body: some View {
      let on = hovering && enabled
      HStack(spacing: 8) { configuration.label }
        .font(.ui(style.kind == .link ? 12 : 13, style.kind == .primary ? .semibold : .medium)).lineLimit(1)
        .foregroundStyle(front(on))
        .padding(.horizontal, style.kind == .link ? 0 : 13)
        .frame(maxWidth: style.wide ? .infinity : nil, minHeight: style.kind == .link ? 20 : style.height)
        .background(back(on), in: RoundedRectangle(cornerRadius: 8))
        .overlay { if style.kind == .secondary { RoundedRectangle(cornerRadius: 8).stroke(Color(hex: 0xd0e6ff, 0.15)) } }
        .contentShape(Rectangle())
        .opacity(enabled ? configuration.isPressed ? 0.8 : 1 : 0.43)
        .onHover { hovering = $0 }
    }
    private func front(_ on: Bool) -> Color {
      switch style.kind {
      case .primary: Color(hex: 0x0b2549)
      case .secondary: on ? .white : Color(hex: 0xdcefff)
      case .plain: on ? .white : .soft
      case .danger: .alarm
      case .link: on ? .white : .sky
      }
    }
    private func back(_ on: Bool) -> Color {
      switch style.kind {
      case .primary: on ? .white : Color(hex: 0xd9ecff)
      case .secondary: Color(hex: on ? 0x274b77 : 0x1c3960)
      case .plain: on ? .hover : .clear
      case .danger: on ? Color(hex: 0xff8262, 0.07) : .clear
      case .link: .clear
      }
    }
  }
}

extension ButtonStyle where Self == FactoryButton {
  static var primary: FactoryButton { FactoryButton(kind: .primary) }
  static var secondary: FactoryButton { FactoryButton(kind: .secondary) }
  static var quiet: FactoryButton { FactoryButton() }
  static var danger: FactoryButton { FactoryButton(kind: .danger) }
  static var textLink: FactoryButton { FactoryButton(kind: .link) }
}

struct IconButton: View {
  let label: String
  let icon: String
  var size: CGFloat = 17
  let action: () -> Void
  @State private var hovering = false
  var body: some View {
    Button(action: action) {
      Icon(icon, size).foregroundStyle(hovering ? .white : Color.soft).frame(width: size + 13, height: size + 13)
        .background(hovering ? Color.hover : .clear, in: RoundedRectangle(cornerRadius: 8)).contentShape(Rectangle())
    }.buttonStyle(.plain).help(label).accessibilityLabel(label).onHover { hovering = $0 }
  }
}

/// A full-width row with the web's hover and selection fills.
struct RowButton<Content: View>: View {
  var selected = false
  var radius: CGFloat = 8
  var fill = Color.active
  let action: () -> Void
  @ViewBuilder let content: Content
  @State private var hovering = false
  var body: some View {
    Button(action: action) {
      content.frame(maxWidth: .infinity, alignment: .leading)
        .background(selected ? fill : hovering ? .hover : .clear, in: RoundedRectangle(cornerRadius: radius))
        .contentShape(Rectangle())
    }.buttonStyle(.plain).onHover { hovering = $0 }.accessibilityAddTraits(selected ? .isSelected : [])
  }
}

struct FieldBox: ViewModifier {
  var height: CGFloat = 36
  @FocusState private var focused: Bool
  func body(content: Content) -> some View {
    content.textFieldStyle(.plain).font(.ui()).foregroundStyle(Color.ink).focused($focused)
      .padding(.horizontal, 10).padding(.vertical, 8).frame(minHeight: height)
      .background(Color.field, in: RoundedRectangle(cornerRadius: 7))
      .overlay(RoundedRectangle(cornerRadius: 7).stroke(focused ? Color(hex: 0x82b8ff) : Color(hex: 0xa3caff, 0.21)))
  }
}

struct SearchField: View {
  let prompt: String
  @Binding var text: String
  var height: CGFloat = 40
  var body: some View {
    TextField("", text: $text, prompt: Text(prompt).foregroundStyle(Color(hex: 0x8ca4c2)))
      .accessibilityLabel(prompt).padding(.leading, 28).modifier(FieldBox(height: height))
      .overlay(alignment: .leading) { Icon("Search", 16).foregroundStyle(Color.faint).padding(.leading, 12).allowsHitTesting(false) }
  }
}

/// A labelled field, as in the web forms.
struct Labeled<Content: View>: View {
  let title: String
  @ViewBuilder let content: Content
  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      Text(title).font(.ui(13, .semibold))
      content
    }
  }
}

struct SelectMenu<Value: Hashable>: View {
  let label: String
  @Binding var selection: Value
  let options: [(Value, String)]
  var icon: String?
  var width: CGFloat?
  var height: CGFloat = 36
  var body: some View {
    Menu {
      Picker(label, selection: $selection) { ForEach(options, id: \.0) { Text($0.1).tag($0.0) } }
        .pickerStyle(.inline).labelsHidden()
    } label: {
      HStack(spacing: 10) {
        if let icon { Icon(icon, 16).foregroundStyle(Color.faint) }
        Text(options.first { $0.0 == selection }?.1 ?? "Choose").font(.ui()).foregroundStyle(Color.ink).lineLimit(1)
        Spacer(minLength: 4)
        Icon("ChevronDown", 14).foregroundStyle(Color.faint)
      }
      .padding(.horizontal, 12).frame(width: width, height: height)
      .background(Color.field, in: RoundedRectangle(cornerRadius: 7))
      .overlay(RoundedRectangle(cornerRadius: 7).stroke(Color(hex: 0xa3caff, 0.21))).contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityLabel(label)
  }
}

struct Tab: Identifiable { let id: Int; let title, icon: String; var count: Int? }

struct TabBar: View {
  let tabs: [Tab]
  @Binding var selection: Int
  var body: some View {
    HStack(spacing: 18) {
      ForEach(tabs) { tab in
        Button { selection = tab.id } label: {
          HStack(spacing: 7) {
            Icon(tab.icon, 15)
            Text(tab.title).font(.ui(13, .medium))
            if let count = tab.count {
              Text("\(count)").font(.code()).foregroundStyle(Color.sky).padding(.horizontal, 6).padding(.vertical, 2)
                .background(Color.raised, in: RoundedRectangle(cornerRadius: 5))
            }
          }
          .foregroundStyle(selection == tab.id ? Color.ink : .soft).padding(.horizontal, 3).frame(height: 38)
          .overlay(alignment: .bottom) { if selection == tab.id { Color.sky.frame(height: 2) } }
          .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(selection == tab.id ? .isSelected : [])
      }
      Spacer(minLength: 0)
    }.overlay(alignment: .bottom) { Rule() }
  }
}

struct Rule: View { var body: some View { Color.edge.frame(height: 1) } }

extension Status {
  var color: Color {
    switch self {
    case .review, .answer, .queued: .gold
    case .running, .completed, .delivered: .mint
    case .failed, .rejected: .alarm
    case .unknown: Color(hex: 0xb5d7ff)
    }
  }
}

struct StatusLabel: View {
  let status: Status
  var size: CGFloat = 12
  var body: some View {
    HStack(spacing: 6) {
      Circle().fill(status.color).frame(width: 6, height: 6)
      Text(status.label).font(.ui(size, .semibold)).lineLimit(1)
    }.foregroundStyle(status.color)
  }
}

struct Stamp: View {
  let seconds: Double
  var body: some View {
    Text(Date(timeIntervalSince1970: seconds), format: .dateTime.month().day().hour().minute())
      .font(.code()).foregroundStyle(Color.soft).lineLimit(1)
  }
}

/// Read-only text in a field-colored box.
struct Quote: View {
  let title: String
  let text: String
  var tint = Color(hex: 0xdcecff)
  var body: some View {
    if !text.isEmpty {
      VStack(alignment: .leading, spacing: 9) {
        Text(title).font(.ui(13, .semibold))
        ScrollView {
          Text(text).font(.ui(12.5)).lineSpacing(5).foregroundStyle(tint).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading).padding(11)
        }
        .frame(maxHeight: 260).fixedSize(horizontal: false, vertical: true)
        .background(Color.field, in: RoundedRectangle(cornerRadius: 7))
        .overlay(RoundedRectangle(cornerRadius: 7).stroke(Color.edge))
      }
    }
  }
}

struct Empty: View {
  let icon, title: String
  var detail = ""
  var body: some View {
    VStack(spacing: 8) {
      Icon(icon, 26).foregroundStyle(Color.mint)
      Text(title).font(.ui(14, .semibold))
      if !detail.isEmpty { Text(detail).font(.ui()).foregroundStyle(Color.soft).multilineTextAlignment(.center) }
    }.frame(maxWidth: .infinity).padding(36)
  }
}

extension View {
  /// Panel with the web's border and 12 pt corners.
  func card(_ fill: Color = .panel) -> some View {
    background(fill).clipShape(RoundedRectangle(cornerRadius: 12))
      .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.edge))
  }
}

struct PageTitle: View {
  let title, detail: String
  var icon: String?
  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 11) {
        if let icon { Icon(icon, 28).foregroundStyle(Color.sky) }
        Text(title).font(.ui(icon == nil ? 26 : 30, .semibold)).tracking(-1)
      }
      Text(detail).font(.ui()).foregroundStyle(Color.soft)
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}
