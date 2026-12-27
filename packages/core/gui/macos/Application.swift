import AppKit

// Keep the original assistant's panel behavior. Asking for a decision should
// not bring the selected target or the entire host process to the foreground.
final class AssistantPanel: NSPanel {
    private let card: DeskCard
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    init(_ card: DeskCard) {
        self.card = card
        let glass = DeskGlass(card: card)
        super.init(contentRect: glass.bounds, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        isReleasedWhenClosed = false
        isRestorable = false
        hidesOnDeactivate = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        level = .floating
        collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .ignoresCycle]
        isMovableByWindowBackground = true
        isExcludedFromWindowsMenu = true
        title = "Freedive"
        contentView = glass
        card.resize = { [weak self] height in self?.resize(to: height) }
    }
    private func resize(to height: CGFloat) {
        let size = height + 2 * DeskGlass.margin
        guard frame.height != size else { return }
        var box = NSRect(x: frame.minX, y: frame.maxY - size, width: frame.width, height: size)
        if isVisible, let area = screen?.visibleFrame {
            box.origin.y = max(area.minY, min(box.minY, area.maxY - size))
            box.origin.x = max(area.minX, min(box.minX, area.maxX - box.width))
        }
        setFrame(box, display: false)
        invalidateShadow()
    }
    func open() {
        if let area = (NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main)?.visibleFrame {
            setFrameTopLeftPoint(NSPoint(x: round(area.midX - frame.width / 2), y: area.maxY - 4))
        }
        makeKeyAndOrderFront(nil)
        card.opened()
    }
    override func cancelOperation(_ sender: Any?) { card.dismiss() }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command else {
            return super.performKeyEquivalent(with: event)
        }
        switch event.charactersIgnoringModifiers {
        case "v": return firstResponder?.tryToPerform(#selector(NSText.paste(_:)), with: nil) == true
        case "c": return firstResponder?.tryToPerform(#selector(NSText.copy(_:)), with: nil) == true
        case "x": return firstResponder?.tryToPerform(#selector(NSText.cut(_:)), with: nil) == true
        case "a": return firstResponder?.tryToPerform(#selector(NSText.selectAll(_:)), with: nil) == true
        case "l": card.focus(); return true
        case "w": card.dismiss(); return true
        case "q": NSApp.terminate(nil); return true
        default: return super.performKeyEquivalent(with: event)
        }
    }
}

@MainActor
final class DesktopApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let card = DeskCard()
    private lazy var panel = AssistantPanel(card)
    private let shortcut = Shortcut()
    private let host = HostPipe()
    private let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private var quitting = false
    private var disconnected = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        var label = "菜单栏唤起"
        for (name, keys) in [("Option+Space", "⌥ 空格"), ("Control+Option+Space", "⌃⌥ 空格"),
                             ("Option+Shift+Space", "⌥⇧ 空格")] {
            if shortcut.register(name, onPress: { [weak self] in self?.toggle() }) {
                label = keys
                break
            }
        }
        status.button?.image = NSImage(systemSymbolName: "water.waves", accessibilityDescription: "Freedive")
        status.button?.toolTip = "Freedive · " + label
        status.button?.target = self
        status.button?.action = #selector(toggle)
        card.setShortcut(label)
        card.dismiss = { [weak self] in self?.hide() }
        card.emit = { [weak self] command in
            if command["type"] as? String == "quit" { NSApp.terminate(nil) }
            else { self?.host.send(command) }
        }
        host.receive = { [weak self] in try self?.card.receive($0) }
        host.disconnected = { [weak self] in
            guard let self else { return }
            disconnected = true
            if quitting { NSApp.reply(toApplicationShouldTerminate: true) }
            else { card.failed() }
        }
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(self, selector: #selector(checkTarget(_:)),
            name: NSWorkspace.didTerminateApplicationNotification, object: nil)
        for name in [NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.willSleepNotification] {
            center.addObserver(self, selector: #selector(suspend(_:)), name: name, object: nil)
        }
        panel.delegate = self
        panel.open()
        do { try host.launch() }
        catch { host.close() }
    }
    @objc private func checkTarget(_ note: Notification) {
        if !quitting { card.checkTarget(exited: note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication) }
    }
    @objc private func suspend(_ note: Notification) {
        if !quitting && panel.isVisible { hide() }
    }
    func windowWillClose(_ notification: Notification) {
        if !quitting { card.releaseTarget() }
    }
    @objc private func toggle() {
        if quitting { return }
        if panel.isVisible { hide() }
        else { panel.open() }
    }
    private func hide() {
        card.releaseTarget()
        panel.orderOut(nil)
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag && !quitting { panel.open() }
        return true
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if disconnected { return .terminateNow }
        if !quitting {
            quitting = true
            panel.orderOut(nil)
            host.quit()
        }
        return .terminateLater
    }
    func applicationWillTerminate(_ notification: Notification) {
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        shortcut.unregister()
        NSStatusBar.system.removeStatusItem(status)
        panel.close()
    }
}
