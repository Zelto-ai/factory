// swift-tools-version:5.10
import PackageDescription

// Builds with the Command Line Tools alone. No Xcode project is needed.
let package = Package(
  name: "FactoryMac",
  platforms: [.macOS(.v14)],
  products: [.executable(name: "FactoryMac", targets: ["FactoryMac"])],
  targets: [
    .target(name: "FactoryClient"),
    .executableTarget(name: "FactoryMac", dependencies: ["FactoryClient"]),
    .testTarget(name: "FactoryClientTests", dependencies: ["FactoryClient"]),
  ]
)
