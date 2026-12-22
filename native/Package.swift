// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "Freedive",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "PresenceCore"),
        .executableTarget(name: "Freedive", dependencies: ["PresenceCore"]),
        .executableTarget(name: "FreediveStream"),
        .executableTarget(name: "FreediveFocus", dependencies: ["PresenceCore"]),
        .testTarget(name: "PresenceCoreTests", dependencies: ["PresenceCore"]),
        .testTarget(name: "PanelTests", dependencies: ["Freedive", "PresenceCore"])
    ]
)
