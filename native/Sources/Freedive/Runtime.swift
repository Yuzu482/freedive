import AppKit
import PresenceCore

@MainActor
final class Runtime: NSObject, NSApplicationDelegate {
    private let binding: String
    private let shortcut: Shortcut
    private let capsule: Capsule
    private let stdio: Stdio
    private var session = 0

    init(binding: String, shortcut: Shortcut, capsule: Capsule, stdio: Stdio) {
        self.binding = binding
        self.shortcut = shortcut
        self.capsule = capsule
        self.stdio = stdio
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard shortcut.register(binding, onPress: { [weak self] in self?.toggle() }) else {
            stdio.emit("conflict")
            NSApp.terminate(nil)
            return
        }
        capsule.configure { [weak self] in self?.stop() }
        stdio.start { [weak self] line in self?.receive(line) }
        stdio.emit("ready")
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        if capsule.isVisible, let layout = Layout() { capsule.position(layout) }
    }

    private func toggle() {
        if capsule.isVisible { stop(); return }
        session += 1
        if let layout = Layout() { capsule.position(layout) }
        capsule.show()
        stdio.emit("start \(session)")
    }

    private func stop() {
        guard capsule.isVisible else { return }
        capsule.hide()
        stdio.emit("stop \(session)")
    }

    private func receive(_ line: String) {
        guard capsule.isVisible,
              let next = capsule.displayedPhase.next(for: line, session: session) else { return }
        capsule.render(next)
    }

    func applicationWillTerminate(_ notification: Notification) {
        stdio.close()
        shortcut.unregister()
        capsule.close()
    }
}
