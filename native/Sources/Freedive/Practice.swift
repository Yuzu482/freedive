import AppKit

@MainActor
final class PracticeApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let binding: String
    private var window: NSWindow?
    init(_ key: String) { binding = key }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let board = PracticeView(key: binding)
        let scene = NSWindow(contentRect: board.bounds, styleMask: [.titled, .closable],
                             backing: .buffered, defer: false)
        scene.isReleasedWhenClosed = false
        scene.title = "显示选项"
        scene.contentView = board
        scene.delegate = self
        scene.appearance = board.appearance
        window = scene
        scene.center()
        if let area = scene.screen?.visibleFrame {
            // Leave room for the assistant and its approval row above the canvas.
            let inset = min(304, max(0, area.height - scene.frame.height - 16))
            scene.setFrameTopLeftPoint(NSPoint(x: round(area.midX - scene.frame.width / 2),
                                               y: round(area.maxY - inset)))
        }
        scene.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.global(qos: .utility).async {
            _ = readLine()
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
    func windowWillClose(_ notification: Notification) { NSApp.terminate(nil) }
}
