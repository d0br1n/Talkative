// swift-tools-version:6.0
import PackageDescription
let package = Package(
    name: "AppOnLinux",
    dependencies: [.package(path: "../TalkativeCore")],
    targets: [
        .target(name: "Combine"), .target(name: "Security"),
        .target(name: "AVFoundation"), .target(name: "UIKit"),
        .target(name: "LiveKit", dependencies: ["AVFoundation", "Combine"]),
        .target(name: "App", dependencies: ["LiveKit", "Combine", "Security", "AVFoundation", "UIKit", .product(name: "TalkativeCore", package: "TalkativeCore")]),
        .testTarget(name: "AppTests", dependencies: ["App", "LiveKit", "AVFoundation", "UIKit", .product(name: "TalkativeCore", package: "TalkativeCore")]),
    ],
    swiftLanguageModes: [.v5]
)
