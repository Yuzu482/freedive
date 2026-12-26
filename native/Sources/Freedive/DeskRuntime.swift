import AppKit
import PresenceCore

final class AssistantPanel: NSPanel {
    private var card: DeskCard? { (contentView as? DeskGlass)?.card }
    func install(_ card: DeskCard) {
        let surface = DeskGlass(card: card)
        setContentSize(surface.bounds.size)
        contentView = surface
    }
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    var dismiss: () -> Void = {}
    override func cancelOperation(_ sender: Any?) { dismiss() }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command else {
            return super.performKeyEquivalent(with: event)
        }
        switch event.charactersIgnoringModifiers {
        case "l":
            guard let card else { return false }
            card.editInstruction()
            return true
        case "v":
            if firstResponder === card { card?.editInstruction() }
            return firstResponder?.tryToPerform(#selector(NSText.paste(_:)), with: nil) == true
        case "c": return firstResponder?.tryToPerform(#selector(NSText.copy(_:)), with: nil) == true
        case "x": return firstResponder?.tryToPerform(#selector(NSText.cut(_:)), with: nil) == true
        case "a": return firstResponder?.tryToPerform(#selector(NSText.selectAll(_:)), with: nil) == true
        case "w": dismiss(); return true
        default: return super.performKeyEquivalent(with: event)
        }
    }
}

@MainActor
final class DeskRuntime: NSObject, NSApplicationDelegate {
    private let shortcut = Shortcut()
    private let binding: String
    private let card = DeskCard(width: 520)
    private let window = AssistantPanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: DeskCard.compactHeight),
                                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    private var reader = DeskReader()
    private var input: DispatchSourceRead?
    private var quitting = false
    init(_ key: String) { binding = key }

    func applicationDidFinishLaunching(_ note: Notification) {
        guard shortcut.register(binding, onPress: { [weak self] in self?.toggle() }) else {
            emit(["op":"conflict"])
            NSApp.terminate(nil)
            return
        }
        window.isReleasedWhenClosed = false
        window.hidesOnDeactivate = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.level = .floating
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .ignoresCycle]
        window.isMovableByWindowBackground = true
        window.isExcludedFromWindowsMenu = true
        window.title = "Freedive"
        window.install(card)
        card.emit = { [weak self] message in self?.emit(message) }
        card.dismiss = { [weak self] in self?.hide() }
        window.dismiss = card.dismiss
        let source = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
        input = source
        source.setEventHandler { [weak self] in self?.readView() }
        source.resume()
        emit(["op":"ready"])
    }
    private func position() {
        let current = window.isVisible ? window.screen : nil
        guard let screen = current ?? NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) })
              ?? NSScreen.main else { return }
        let area = screen.visibleFrame
        let width = max(336, min(520, area.width - 32)) + 2 * DeskGlass.margin
        let height = card.bounds.height + 2 * DeskGlass.margin
        let initial = NSRect(x: round(area.midX - width / 2), y: area.maxY - 12 - height + DeskGlass.margin,
                             width: width, height: height)
        var anchor = window.isVisible ? window.frame : initial
        anchor.size.width = width
        window.setFrame(DeskCard.resized(anchor, height: height, in: area), display: false)
        card.reflow()
    }
    func applicationDidChangeScreenParameters(_ notification: Notification) {
        if window.isVisible { position() }
    }
    private func toggle() {
        if window.isVisible { hide(); return }
        card.opening()
        position()
        window.makeKeyAndOrderFront(nil)
        emit(["op":"wake"])
    }
    private func hide() {
        window.orderOut(nil)
        card.opening()
        emit(["op":"hide"])
    }
    private func emit(_ event: [String: Any]) {
        guard !quitting else { return }
        do {
            var data = try JSONSerialization.data(withJSONObject: event)
            data.append(10)
            try FileHandle.standardOutput.write(contentsOf: data)
            if event["op"] as? String == "quit" {
                quitting = true
                window.orderOut(nil)
            }
        } catch { NSApp.terminate(nil) }
    }
    private func readView() {
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = read(STDIN_FILENO, &bytes, bytes.count)
        if count < 0 && errno == EINTR { return }
        guard count > 0 else { NSApp.terminate(nil); return }
        do {
            for b in bytes.prefix(count) {
                guard let v = try reader.accept(b), v.phase != .hidden, window.isVisible else { continue }
                card.render(v)
            }
        } catch { NSApp.terminate(nil) }
    }
    func applicationWillTerminate(_ notification: Notification) {
        input?.cancel()
        shortcut.unregister()
        window.close()
    }
}
