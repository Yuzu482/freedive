import AppKit

@MainActor
enum DeskStyle {
    static let blue = NSColor(srgbRed: 77/255, green: 107/255, blue: 254/255, alpha: 1)
    static let deep = NSColor(srgbRed: 0.027, green: 0.054, blue: 0.13, alpha: 1)
    static let paper = NSColor(srgbRed: 0.975, green: 0.987, blue: 1, alpha: 1)
    static let mist = NSColor(srgbRed: 0.79, green: 0.84, blue: 0.94, alpha: 1)
    static let ice = NSColor(srgbRed: 0.68, green: 0.85, blue: 1, alpha: 1)
    static let coral = NSColor(srgbRed: 1, green: 0.72, blue: 0.68, alpha: 1)
    private static let azure = NSColor(srgbRed: 0.13, green: 0.49, blue: 1, alpha: 1)

    // Compact 34 × 15 version of the two flukes and arrow in artwork/freedive.txt.
    // The helper also ships on its own, without an artwork bundle.
    private static let spans: [[Range<Int>]] = [
        [0..<2, 32..<34], [1..<9, 25..<33], [2..<13, 21..<32],
        [3..<15, 19..<31], [4..<16, 18..<30], [6..<28], [9..<25],
        [13..<21], [14..<20], [7..<9, 14..<20, 25..<27],
        [8..<26], [10..<24], [12..<22], [14..<20], [16..<18]
    ]

    static func drawShell(in rect: NSRect, solid: Bool) {
        let radius = DeskGlass.radius
        let body = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
        deep.withAlphaComponent(solid ? 1 : 0.51).setFill()
        body.fill()
        NSGraphicsContext.saveGraphicsState()
        body.addClip()
        if !solid {
            // A thin reflected band and two broad pools of edge light. Keep the
            // brightest areas away from the text, even on the 56 pt opening strip.
            NSGradient(colors: [paper.withAlphaComponent(0.23), ice.withAlphaComponent(0.075),
                                ice.withAlphaComponent(0)])?.draw(in: NSRect(x: 0, y: 0, width: rect.width, height: 37), angle: 90)
            NSGradient(colors: [ice.withAlphaComponent(0.055), .clear, blue.withAlphaComponent(0.075)])?
                .draw(in: rect, angle: 12)
            let h = min(56, rect.height * 0.48)
            reflection(center: NSPoint(x: 19, y: -3), width: rect.width * 0.45, height: h, tint: blue, strength: 0.51)
            reflection(center: NSPoint(x: rect.width - 32, y: rect.maxY + 5),
                       width: rect.width * 0.58, height: h, tint: blue, strength: 0.55)
            reflection(center: NSPoint(x: 22, y: rect.maxY), width: rect.width * 0.37, height: h * 0.56,
                       tint: azure, strength: 0.35)
            let glow = NSShadow()
            glow.shadowBlurRadius = 9
            glow.shadowOffset = .zero
            glow.shadowColor = blue
            glow.set()
            blue.withAlphaComponent(0.7).setStroke()
            body.lineWidth = 5
            body.stroke()
        }
        NSGraphicsContext.restoreGraphicsState()

        // Asymmetric glints on the inner edge.
        let rim = NSBezierPath(roundedRect: rect.insetBy(dx: 1, dy: 1), xRadius: radius - 1, yRadius: radius - 1)
        if solid {
            ice.setStroke()
            rim.lineWidth = 2
            rim.stroke()
        } else {
            blue.setStroke()
            rim.lineWidth = 2
            rim.stroke()
            let edge = NSBezierPath(roundedRect: rect.insetBy(dx: 0.9, dy: 0.9), xRadius: radius - 0.9, yRadius: radius - 0.9)
            edge.append(NSBezierPath(roundedRect: rect.insetBy(dx: 2.25, dy: 2.25), xRadius: radius - 2.25, yRadius: radius - 2.25))
            edge.windingRule = .evenOdd
            NSGraphicsContext.saveGraphicsState()
            edge.addClip()
            NSGradient(colors: [azure, paper, ice, blue, azure, ice, blue, paper, azure])?
                .draw(from: NSPoint(x: 0, y: rect.minY), to: NSPoint(x: rect.width, y: rect.height * 0.7), options: [.drawsAfterEndingLocation])
            NSGraphicsContext.restoreGraphicsState()
        }
        let pixels = NSBezierPath()
        for (y, row) in spans.enumerated() {
            for run in row {
                pixels.appendRect(NSRect(x: 18 + run.lowerBound, y: 21 + y, width: run.count, height: 1))
            }
        }
        NSGradient(colors: [NSColor(srgbRed: 0.34, green: 0.56, blue: 1, alpha: 1), ice, .white])?
            .draw(in: pixels, angle: 12)
    }

    private static func reflection(center: NSPoint, width: CGFloat, height: CGFloat, tint: NSColor, strength: CGFloat) {
        guard let cg = NSGraphicsContext.current?.cgContext else { return }
        cg.saveGState()
        cg.translateBy(x: center.x, y: center.y)
        cg.scaleBy(x: width, y: height)
        NSGradient(starting: tint.withAlphaComponent(strength), ending: tint.withAlphaComponent(0))?
            .draw(fromCenter: .zero, radius: 0, toCenter: .zero, radius: 1, options: [])
        cg.restoreGState()
    }
}

// Keep the segmented control's native keyboard, hit testing and accessibility.
final class DeskMode: NSSegmentedControl {
    override func draw(_ dirtyRect: NSRect) {
        let widths = (0..<segmentCount).map { width(forSegment: $0) }
        let w = widths.reduce(0, +)
        var x = (bounds.width - w) / 2
        let track = NSRect(x: x - 2, y: 0.5, width: w + 4, height: bounds.height - 1)
        let bezel = NSBezierPath(roundedRect: track, xRadius: 12, yRadius: 12)
        DeskStyle.ice.withAlphaComponent(0.08).setFill()
        bezel.fill()
        DeskStyle.ice.withAlphaComponent(0.2).setStroke()
        bezel.stroke()
        for (i, width) in widths.enumerated() {
            let selected = selectedSegment == i
            if selected {
                let box = NSRect(x: x, y: 2, width: width, height: bounds.height - 4)
                let pill = NSBezierPath(roundedRect: box, xRadius: 11, yRadius: 11)
                NSGradient(starting: DeskStyle.blue.withAlphaComponent(0.78),
                           ending: DeskStyle.blue.withAlphaComponent(0.39))?.draw(in: pill, angle: 90)
            }
            let text = NSAttributedString(string: label(forSegment: i) ?? "", attributes: [
                .font: NSFont.systemFont(ofSize: 12, weight: selected ? .semibold : .regular),
                .foregroundColor: selected ? DeskStyle.paper : DeskStyle.mist
            ])
            let size = text.size()
            text.draw(at: NSPoint(x: round(x + (width-size.width)/2), y: round((bounds.height-size.height)/2)))
            x += width
        }
    }
}

final class DeskButton: NSButton {
    enum Style { case submit, approve, decline, stop, link, icon(String) }
    private let style: Style
    private var over = false { didSet { needsDisplay = true } }
    private var tracking: NSTrackingArea?

    init(_ title: String, _ style: Style) {
        self.style = style
        super.init(frame: .zero)
        self.title = title
        setAccessibilityLabel(title)
        isBordered = false
        setButtonType(.momentaryChange)
        keyEquivalent = ""
    }
    required init?(coder: NSCoder) { nil }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.inVisibleRect, .activeAlways, .mouseEnteredAndExited],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
        over = false
    }
    override func mouseEntered(with event: NSEvent) { over = true }
    override func mouseExited(with event: NSEvent) { over = false }

    override func draw(_ dirtyRect: NSRect) {
        var foreground = DeskStyle.paper
        var fill = NSColor.clear
        var primary = false
        var symbol: String?
        var title = self.title
        switch style {
        case .submit:
            primary = isEnabled
            symbol = "return"
        case .approve:
            primary = isEnabled
        case .decline: fill = NSColor.white.withAlphaComponent(0.11)
        case .stop: foreground = DeskStyle.coral
        case .link: foreground = DeskStyle.ice
        case .icon(let name):
            symbol = name
            title = ""
            foreground = over ? .white : DeskStyle.mist
        }
        let radius = bounds.height / 2
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.7, dy: 0.7), xRadius: radius, yRadius: radius)
        if primary {
            let dark = NSColor(srgbRed: 0.12, green: 0.26, blue: 0.80, alpha: 1)
            NSGradient(starting: DeskStyle.blue, ending: dark)?.draw(in: path, angle: 90)
        } else {
            (isEnabled ? fill : NSColor.white.withAlphaComponent(0.09)).setFill()
            path.fill()
        }
        if primary || fill != NSColor.clear || !isEnabled {
            DeskStyle.ice.withAlphaComponent(primary ? 0.74 : 0.22).setStroke()
            path.lineWidth = 1
            path.stroke()
        }
        if (over || isHighlighted) && isEnabled {
            NSColor.white.withAlphaComponent(isHighlighted ? 0.18 : 0.075).setFill()
            path.fill()
        }
        if !isEnabled { foreground = DeskStyle.mist.withAlphaComponent(0.72) }
        let text = NSAttributedString(string: title, attributes: [
            .font: NSFont.systemFont(ofSize: 13, weight: .medium), .foregroundColor: foreground
        ])
        let size = text.size()
        let gap: CGFloat = symbol != nil && !title.isEmpty ? 21 : 0
        let x = round((bounds.width - size.width - gap) / 2)
        text.draw(at: NSPoint(x: x, y: round((bounds.height - size.height) / 2)))
        if let symbol, let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 13, weight: .medium))?
            .withSymbolConfiguration(.init(paletteColors: [foreground])) {
            let midX = title.isEmpty ? bounds.midX : x + size.width + 14
            let rect = NSRect(x: round(midX - image.size.width / 2), y: round(bounds.midY - image.size.height / 2),
                              width: image.size.width, height: image.size.height)
            image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
    }
}
