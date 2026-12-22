import AppKit
import QuartzCore
import PresenceCore

private final class Panel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init(size: NSSize, passthrough: Bool) {
        super.init(contentRect: NSRect(origin: .zero, size: size),
                   styleMask: [.borderless, .nonactivatingPanel],
                   backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        ignoresMouseEvents = passthrough
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    }
}

private final class StopButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        let tint = NSColor(srgbRed: 1, green: 0.70, blue: 0.73, alpha: 1)
        let pill = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 15, yRadius: 15)
        tint.withAlphaComponent(isHighlighted ? 0.24 : 0.11).setFill()
        pill.fill()
        tint.withAlphaComponent(0.2).setStroke()
        pill.lineWidth = 0.75
        pill.stroke()
        tint.setFill()
        NSBezierPath(roundedRect: NSRect(x: 13, y: 12, width: 8, height: 8),
                     xRadius: 2, yRadius: 2).fill()
        let text = NSAttributedString(string: title, attributes: [
            .font: NSFont.systemFont(ofSize: 12, weight: .semibold),
            .foregroundColor: tint
        ])
        text.draw(at: NSPoint(x: 28, y: (bounds.height - text.size().height) / 2))
    }
}

@MainActor
final class Capsule: NSObject {
    private let overlay = Panel(size: Layout.size, passthrough: true)
    private let controls = Panel(size: NSSize(width: 68, height: 32), passthrough: false)
    private let label = NSTextField(labelWithString: "")
    private let indicator = Indicator()
    private var onStop: (() -> Void)?
    private(set) var displayedPhase: Phase = .idle
    var isVisible: Bool { overlay.isVisible }

    func configure(onStop: @escaping () -> Void) {
        self.onStop = onStop
        let view = overlay.contentView!
        view.wantsLayer = true
        view.layer?.backgroundColor = NSColor(srgbRed: 0.065, green: 0.074, blue: 0.11, alpha: 0.93).cgColor
        view.layer?.cornerRadius = 28
        view.layer?.borderWidth = 0.75
        view.layer?.borderColor = NSColor.white.withAlphaComponent(0.18).cgColor
        view.layer?.addSublayer(indicator.canvas)
        label.frame = NSRect(x: 62, y: 28, width: 150, height: 18)
        label.textColor = .white
        label.font = .systemFont(ofSize: 13, weight: .semibold)
        view.addSubview(label)
        let privacy = NSTextField(labelWithString: "未录音 · 未读取屏幕")
        privacy.frame = NSRect(x: 62, y: 10, width: 150, height: 16)
        privacy.font = .systemFont(ofSize: 11)
        privacy.textColor = NSColor(white: 0.82, alpha: 1)
        view.addSubview(privacy)
        let button = StopButton(title: "停止", target: self, action: #selector(stopPressed))
        button.frame = controls.contentView!.bounds
        button.isBordered = false
        button.setButtonType(.momentaryChange)
        controls.contentView!.addSubview(button)
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(motionChanged),
            name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
    }

    @objc private func stopPressed() {
        onStop?()
    }

    func position(_ layout: Layout) {
        overlay.setFrameOrigin(layout.overlay)
        controls.setFrameOrigin(layout.controls)
    }

    @objc private func motionChanged() {
        if isVisible { render(displayedPhase, transition: false) }
    }

    func render(_ phase: Phase, transition: Bool = true) {
        displayedPhase = phase
        let title: String
        switch phase {
        case .idle: title = "待机"
        case .listen: title = "监听"
        case .observe: title = "观察"
        case .collaborate: title = "协作"
        }
        label.stringValue = "本地模拟 · \(title)"
        indicator.show(phase, transition: transition,
                       reduced: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }

    func show() {
        render(.idle, transition: false)
        overlay.orderFrontRegardless()
        controls.orderFrontRegardless()
    }

    func hide() {
        controls.orderOut(nil)
        overlay.orderOut(nil)
        indicator.clear()
    }

    func close() {
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        indicator.clear()
        overlay.close()
        controls.close()
    }
}
