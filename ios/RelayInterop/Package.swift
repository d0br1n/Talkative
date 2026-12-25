// swift-tools-version:6.0
import PackageDescription

// A test for a Mac, apart from the app: LiveKit's iPhone library and the computer's in one room, with the app's own
// files for a relay. `scripts/relay-interop.ts` runs it. Its version of LiveKit must be the one in `ios/project.yml`.
let package = Package(
    name: "RelayInterop",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(path: "../TalkativeCore"),
        .package(url: "https://github.com/livekit/client-sdk-swift", exact: "2.20.0"),
    ],
    targets: [
        .testTarget(
            name: "RelayInteropTests",
            dependencies: [
                .product(name: "TalkativeCore", package: "TalkativeCore"),
                .product(name: "LiveKit", package: "client-sdk-swift"),
            ]
        ),
    ],
    swiftLanguageModes: [.v5]
)
