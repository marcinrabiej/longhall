// swift-tools-version:5.10
// Longhall.app - the macOS menu bar app (see README.md). Build: scripts/build-app.sh; tests: swift test.
import PackageDescription

let package = Package(
    name: "LonghallMac",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "Longhall", targets: ["Longhall"]),
    ],
    targets: [
        // Everything that can be tested without a window: config, child processes, launchd takeover, state, notifications.
        .target(name: "LonghallCore"),
        // AppKit: status item, menu, panel window (WKWebView), notifications, login item.
        .executableTarget(name: "Longhall", dependencies: ["LonghallCore"]),
        .testTarget(name: "LonghallCoreTests", dependencies: ["LonghallCore"]),
    ],
    swiftLanguageVersions: [.v5]
)
