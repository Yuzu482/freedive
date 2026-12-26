import AppKit
import QuartzCore

/// Transparent space around the lens keeps the glow out of the controls' hit areas.
/// Only AppKit composites the window behind us. No capture or pixel buffer is needed.
@MainActor
final class DeskGlass: NSView {
    static let margin: CGFloat = 10
    static let radius: CGFloat = 25
    let card: DeskCard
    private let backdrop = NSVisualEffectView()
    private let lens: NSView
    private let halo = Halo()
    private let streak = CAShapeLayer()
    private var working = false
    private var motion = false
    private var lensRect: NSRect { bounds.insetBy(dx: Self.margin, dy: Self.margin) }
    override var isFlipped: Bool { true }

    init(card: DeskCard) {
        self.card = card
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView(frame: card.bounds)
            glass.style = .clear
            glass.cornerRadius = Self.radius
            glass.tintColor = DeskStyle.blue.withAlphaComponent(0.09)
            glass.contentView = card
            lens = glass
        } else { lens = card }
        #else
        lens = card
        #endif
        let size = card.bounds.insetBy(dx: -Self.margin, dy: -Self.margin).size
        super.init(frame: NSRect(origin: .zero, size: size))
        appearance = card.appearance
        wantsLayer = true
        backdrop.material = .hudWindow
        backdrop.blendingMode = .behindWindow
        backdrop.state = .active
        let r = Self.radius
        let mask = NSImage(size: NSSize(width: 2*r+1, height: 2*r+1), flipped: false) { rect in
            NSColor.white.setFill()
            NSBezierPath(roundedRect: rect, xRadius: r, yRadius: r).fill()
            return true
        }
        mask.capInsets = NSEdgeInsets(top: r, left: r, bottom: r, right: r)
        backdrop.maskImage = mask
        for item in [backdrop, lens] {
            item.frame = lensRect
            item.autoresizingMask = [.width, .height]
            addSubview(item)
        }
        card.autoresizingMask = [.width, .height]
        halo.frame = bounds
        halo.autoresizingMask = [.width, .height]
        addSubview(halo)
        streak.fillColor = nil
        streak.lineWidth = 1.6
        streak.lineCap = .round
        streak.strokeColor = DeskStyle.ice.cgColor
        streak.shadowColor = DeskStyle.blue.cgColor
        streak.shadowRadius = 4
        streak.shadowOpacity = 1
        streak.shadowOffset = .zero
        streak.zPosition = 1
        layer?.addSublayer(streak)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(preferencesChanged(_:)),
            name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        preferencesChanged(nil)
    }
    required init?(coder: NSCoder) { nil }

    @objc private func preferencesChanged(_ notification: Notification?) {
        let settings = NSWorkspace.shared
        adapt(solid: settings.accessibilityDisplayShouldReduceTransparency || settings.accessibilityDisplayShouldIncreaseContrast,
              motion: !settings.accessibilityDisplayShouldReduceMotion)
    }

    func adapt(solid: Bool, motion: Bool) {
        self.motion = motion && !solid
        backdrop.isHidden = solid
        halo.isHidden = solid
        card.solidBackground = solid
        #if compiler(>=6.4)
        if #available(macOS 27.0, *) {
            (lens as? NSGlassEffectView)?.effectIsInteractive = self.motion
        }
        #endif
        updateStreak()
        needsDisplay = true
    }

    // A behind-window material can clear the backing store beneath it. Paint
    // the halo last, and don't intercept dragging, typing or button clicks.
    private final class Halo: NSView {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func draw(_ dirtyRect: NSRect) {
            let rect = bounds.insetBy(dx: DeskGlass.margin, dy: DeskGlass.margin)
            let edge = NSBezierPath(roundedRect: rect, xRadius: DeskGlass.radius, yRadius: DeskGlass.radius)
            let outside = NSBezierPath(rect: bounds)
            outside.append(edge)
            outside.windingRule = .evenOdd
            outside.addClip()
            let shadow = NSShadow()
            shadow.shadowColor = DeskStyle.blue.withAlphaComponent(0.95)
            shadow.shadowOffset = .zero
            shadow.shadowBlurRadius = 7
            shadow.set()
            DeskStyle.blue.setFill()
            edge.fill()
        }
    }

    func setWorking(_ value: Bool) {
        guard working != value else { return }
        working = value
        updateStreak()
    }

    override func layout() {
        super.layout()
        if streak.frame != lensRect { updateStreak() }
    }

    // One compositor animation follows the perimeter at constant speed. No display
    // link or timer runs on the UI thread while waiting for the model.
    private func updateStreak() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        streak.frame = lensRect
        streak.isHidden = !working || !motion
        if streak.isHidden {
            streak.removeAnimation(forKey: "sweep")
            return
        }
        let rect = streak.bounds.insetBy(dx: 1, dy: 1)
        let r = Self.radius - 1
        let length = 2 * (rect.width + rect.height - 4 * r) + 2 * .pi * r
        streak.path = CGPath(roundedRect: rect, cornerWidth: r, cornerHeight: r, transform: nil)
        streak.lineDashPattern = [46, NSNumber(value: Double(length - 46))]
        let sweep = CABasicAnimation(keyPath: "lineDashPhase")
        sweep.fromValue = 0
        sweep.toValue = length
        sweep.duration = 4.8
        sweep.repeatCount = .infinity
        streak.add(sweep, forKey: "sweep")
    }
}
