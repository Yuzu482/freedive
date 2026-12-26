import AppKit

// Launched only with --practice. This process has no model or AX connection.
@MainActor
final class PracticeView: NSView {
    static let writeExample = "勾选 网格 和 标尺"
    static let readExample = "哪些复选框已选中？"
    static let size = NSSize(width: 526, height: 365)
    private let canvas = NSRect(x: 0, y: 0, width: size.width, height: 186)
    private let status = NSTextField(labelWithString: "")
    private var options: [NSButton] = []
    override var isFlipped: Bool { true }

    init(key: String) {
        super.init(frame: NSRect(origin: .zero, size: Self.size))
        appearance = NSAppearance(named: .aqua)
        func text(_ value: String, _ y: CGFloat, _ size: CGFloat, _ color: NSColor, bold: Bool = false) {
            let label = NSTextField(labelWithString: value)
            label.frame = NSRect(x: 20, y: y, width: bounds.width - 40, height: size + 10)
            label.font = .systemFont(ofSize: size, weight: bold ? .semibold : .regular)
            label.textColor = color
            addSubview(label)
        }
        for (i, title) in ["网格", "标尺", "参考线"].enumerated() {
            let box = NSButton(checkboxWithTitle: title, target: self, action: #selector(changed))
            box.frame = NSRect(x: 20 + CGFloat(i) * 85, y: 200, width: 80, height: 26)
            box.font = .systemFont(ofSize: 14, weight: .medium)
            options.append(box)
            addSubview(box)
        }
        status.frame = NSRect(x: 273, y: 205, width: bounds.width - 293, height: 20)
        status.identifier = NSUserInterfaceItemIdentifier("practice-selection")
        status.font = .systemFont(ofSize: 12)
        status.alignment = .right
        status.textColor = .secondaryLabelColor
        addSubview(status)
        changed()
        let keys = key.replacingOccurrences(of: "Control", with: "⌃ Control")
            .replacingOccurrences(of: "Option", with: "⌥ Option")
            .replacingOccurrences(of: "Shift", with: "⇧ Shift")
            .replacingOccurrences(of: "Space", with: "空格")
            .replacingOccurrences(of: "+", with: " + ")
        text("按 \(keys) 唤醒 Freedive", 254, 16, .labelColor, bold: true)
        text("点「填入示例」，提交「\(Self.writeExample)」，再逐项确认。", 284, 13, .labelColor)
        text("也可以切到「只读」，问「\(Self.readExample)」", 305, 13, .labelColor)
        text("提交后会调用真实模型。关闭练习窗口后不保留选项。", 334, 12, .secondaryLabelColor)
    }
    required init?(coder: NSCoder) { nil }
    @objc private func changed() {
        let names = options.filter { $0.state == .on }.map(\.title)
        status.stringValue = names.isEmpty ? "还没有勾选任何选项" : "已选中   " + names.joined(separator: "、")
        setNeedsDisplay(canvas)
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor(srgbRed: 0.981, green: 0.98, blue: 0.965, alpha: 1).setFill()
        bounds.fill()
        NSColor.separatorColor.setFill()
        NSRect(x: 20, y: 239, width: bounds.width - 40, height: 0.5).fill()
        guard canvas.intersects(dirtyRect) else { return }
        NSGraphicsContext.saveGraphicsState()
        canvas.clip()
        drawSeascape()
        drawOverlays()
        NSGraphicsContext.restoreGraphicsState()
    }

    // A small two-dimensional print. Every option changes this picture locally.
    private func drawSeascape() {
        let ink = NSColor(srgbRed: 0.04, green: 0.155, blue: 0.23, alpha: 1)
        let tide = NSColor(srgbRed: 0.09, green: 0.41, blue: 0.53, alpha: 1)
        let haze = NSColor(srgbRed: 0.57, green: 0.81, blue: 0.83, alpha: 1)
        let light = NSColor(srgbRed: 1, green: 0.93, blue: 0.79, alpha: 1)
        let sun = NSColor(srgbRed: 1, green: 0.43, blue: 0.28, alpha: 1)
        NSGradient(starting: haze, ending: light)?.draw(in: NSRect(x: 0, y: 0, width: canvas.width, height: 116), angle: 90)
        sun.setFill()
        NSBezierPath(ovalIn: NSRect(x: 105, y: 41, width: 64, height: 64)).fill()

        func shape(_ points: [(CGFloat, CGFloat)], _ color: NSColor) {
            let path = NSBezierPath()
            for (i, pt) in points.enumerated() {
                let point = NSPoint(x: pt.0, y: pt.1)
                if i == 0 { path.move(to: point) } else { path.line(to: point) }
            }
            path.close()
            color.setFill()
            path.fill()
        }
        shape([(0,64),(36,77),(49,74),(86,90),(105,89),(132,98),(157,94),(198,101),
               (252,90),(286,91),(328,78),(361,83),(411,64),(432,66),(486,44),(526,52),
               (526,132),(0,132)], haze)
        shape([(0,76),(28,83),(58,98),(71,96),(119,111),(253,110),(368,95),(391,87),
               (411,90),(471,68),(496,70),(526,61),(526,126),(0,126)], tide.withAlphaComponent(0.45))
        tide.setFill()
        NSRect(x: 0, y: 109, width: canvas.width, height: 77).fill()
        for i in 0..<14 {
            let dx = CGFloat((i * 17) % 13) - 6
            let r = CGFloat(28 - (i * 7) % 19)
            (i.isMultiple(of: 3) ? sun : light).setFill()
            NSRect(x: 137 + dx - r, y: 110 + CGFloat(i * 3), width: 2 * r, height: 1.6).fill()
        }
        for (x,y) in [(195,57),(210,47),(232,51)] {
            let x = CGFloat(x), y = CGFloat(y)
            shape([(x-8,y-3),(x-2,y-2),(x,y),(x+5,y-4),(x+9,y-4),(x,y+2)], ink)
        }
        // The two flukes share the centre notch of the pixel emblem.
        let tail = NSBezierPath()
        tail.move(to: NSPoint(x: 325, y: 139))
        func curve(_ x: CGFloat, _ y: CGFloat, _ a: CGFloat, _ b: CGFloat, _ c: CGFloat, _ d: CGFloat) {
            tail.curve(to: NSPoint(x: x, y: y), controlPoint1: NSPoint(x: a, y: b), controlPoint2: NSPoint(x: c, y: d))
        }
        curve(304, 88, 340, 110, 326, 96)
        curve(263, 45, 280, 81, 283, 55)
        curve(347, 74, 286, 55, 317, 34)
        curve(442, 29, 370, 28, 402, 48)
        curve(397, 84, 420, 50, 428, 67)
        curve(372, 139, 369, 93, 365, 114)
        tail.close()
        ink.setFill()
        tail.fill()
        shape([(350,83),(379,57),(408,49),(377,65),(358,86),(353,107)], tide)
        shape([(281,54),(309,57),(332,73),(309,62)], tide)
        shape([(0,125),(67,139),(133,153),(205,137),(241,144),(330,123),(362,131),
               (448,113),(526,128),(526,186),(0,186)], haze)
        shape([(0,129),(114,153),(208,141),(252,149),(331,125),(366,134),
               (451,116),(526,132),(526,186),(0,186)], tide)
        shape([(0,139),(73,156),(113,151),(196,167),(248,155),(301,163),(427,134),
               (488,145),(526,136),(526,186),(0,186)], ink)
        for i in 0..<32 {
            let x = CGFloat(13 + (i * 77) % 484)
            let y = CGFloat(144 + (i * 13) % 42)
            let length = CGFloat(8 + (i * 11) % 43)
            shape([(x,y),(x+length,y-3),(x+length*0.6,y)], haze.withAlphaComponent(0.53))
        }
    }

    private func drawOverlays() {
        if options[0].state == .on {
            NSColor.white.withAlphaComponent(0.58).setFill()
            for x in stride(from: 13, to: 526, by: 25) { NSRect(x: x, y: 0, width: 1, height: 186).fill() }
            for y in stride(from: 18, to: 186, by: 25) { NSRect(x: 0, y: y, width: 526, height: 1).fill() }
        }
        if options[2].state == .on {
            NSColor.systemPink.setFill()
            NSRect(x: 347, y: 0, width: 1, height: 186).fill()
            NSRect(x: 0, y: 109, width: 526, height: 1).fill()
        }
        if options[1].state == .on {
            NSColor.white.withAlphaComponent(0.93).setFill()
            NSRect(x: 0, y: 0, width: 526, height: 18).fill()
            NSRect(x: 0, y: 18, width: 13, height: 168).fill()
            for v in stride(from: 0, to: 513, by: 5) {
                let length = v.isMultiple(of: 25) ? 7 : 3
                NSColor.darkGray.setFill()
                NSRect(x: 13 + v, y: 18 - length, width: 1, height: length).fill()
                NSRect(x: 13 - length, y: 18 + v, width: length, height: 1).fill()
                if v.isMultiple(of: 50) && v < 500 {
                    ("\(v)" as NSString).draw(at: NSPoint(x: 15 + v, y: 0), withAttributes: [
                        .font: NSFont.monospacedDigitSystemFont(ofSize: 9, weight: .regular),
                        .foregroundColor: NSColor.darkGray
                    ])
                }
            }
        }
    }
}
