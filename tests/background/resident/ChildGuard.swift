import AppKit

// Only linked into the resident test children. Never query other applications.
// A failure must leave its exact reason even when the "closed" reply is lost.
@MainActor enum ChildGuard {
    private static let parent = getppid()
    private static var number: Int?

    static func install() {
        guard parent > 1 else { stop("parent", "launch") }
        for (event, code) in [(NSApplication.didBecomeActiveNotification, "activation"),
                              (NSWindow.didBecomeKeyNotification, "key"),
                              (NSWindow.didBecomeMainNotification, "main")] {
            NotificationCenter.default.addObserver(forName: event, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { ChildGuard.stop(code, "notification") }
            }
        }
    }

    static func check(_ stage: String) {
        if getppid() != parent { stop("parent", stage) }
        if app.activationPolicy() != .prohibited { stop("policy", stage) }
        if app.isActive { stop("application-active", stage) }
        if NSRunningApplication.current.isActive { stop("running-active", stage) }
        if gardenPanel.isKeyWindow { stop("key", stage) }
        if gardenPanel.isMainWindow { stop("main", stage) }
        if !gardenPanel.ignoresMouseEvents { stop("mouse", stage) }
        if gardenPanel.alphaValue != 0 { stop("alpha", stage) }
        if gardenPanel.title != "Garden" { stop("title", stage) }
        if let id = number, id != gardenPanel.windowNumber { stop("number", stage) }
        if number == nil && gardenPanel.windowNumber > 0 { number = gardenPanel.windowNumber }
    }

    static func stop(_ code: String, _ stage: String) -> Never {
        let item: [String: Any] = ["kind": "stop", "reason": code, "stage": stage, "safe": false]
        var data = try! JSONSerialization.data(withJSONObject: item)
        data.append(10)
        FileHandle.standardOutput.write(data)
        exit(68)
    }
}
