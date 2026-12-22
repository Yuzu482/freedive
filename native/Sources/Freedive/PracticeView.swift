import AppKit

// This ordinary foreground app is launched only by the user with --practice.
// No model, AX, filesystem or input automation is available in this process.
@MainActor
final class PracticeView: NSView {
    static let writeExample = "勾选 网格 和 标尺"
    static let readExample = "哪些复选框已选中？"
    static let size = NSSize(width: 526, height: 365)
    private let status = NSTextField(labelWithString: "")
    private var options: [NSButton] = []
    override var isFlipped: Bool { true }

    init(key: String) {
        super.init(frame: NSRect(origin: .zero, size: Self.size))
        appearance = NSAppearance(named: .darkAqua)
        func text(_ value: String, _ y: CGFloat, _ size: CGFloat, _ color: NSColor, bold: Bool = false) {
            let label = NSTextField(labelWithString: value)
            label.frame = NSRect(x: 26, y: y, width: bounds.width - 52, height: size + 10)
            label.font = .systemFont(ofSize: size, weight: bold ? .semibold : .regular)
            label.textColor = color
            addSubview(label)
        }
        let accent = NSColor(srgbRed: 0.43, green: 0.93, blue: 0.83, alpha: 1)
        let muted = NSColor.white.withAlphaComponent(0.70)
        text("Freedive   /   练习", 20, 13, accent, bold: true)
        text("试试让助手修改显示选项", 48, 21, .white, bold: true)
        let keys = key.replacingOccurrences(of: "Control", with: "⌃ Control")
            .replacingOccurrences(of: "Option", with: "⌥ Option")
            .replacingOccurrences(of: "Space", with: "空格")
            .replacingOccurrences(of: "+", with: " + ")
        text("留在这个窗口，按 \(keys) 唤醒助手。", 88, 14, .white)
        text("点「填入示例」，提交「\(Self.writeExample)」，再逐项确认。", 113, 14, .white)
        for (i, title) in ["网格", "标尺", "参考线"].enumerated() {
            let box = NSButton(checkboxWithTitle: title, target: self, action: #selector(changed))
            box.frame = NSRect(x: 40 + CGFloat(i) * 146, y: 176, width: 134, height: 26)
            box.font = .systemFont(ofSize: 15, weight: .medium)
            options.append(box)
            addSubview(box)
        }
        status.frame = NSRect(x: 41, y: 222, width: bounds.width - 82, height: 20)
        status.identifier = NSUserInterfaceItemIdentifier("practice-selection")
        status.font = .systemFont(ofSize: 13)
        status.textColor = accent
        addSubview(status)
        changed()
        text("也可以切换到「只读」，问「\(Self.readExample)」", 278, 13, muted)
        text("提交后会调用真实模型。关闭练习窗口即可结束，选项不会保存。", 306, 13, muted)
    }
    required init?(coder: NSCoder) { nil }
    @objc private func changed() {
        let names = options.filter { $0.state == .on }.map(\.title)
        status.stringValue = names.isEmpty ? "还没有勾选任何选项" : "已选中   " + names.joined(separator: "、")
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor(srgbRed: 0.066, green: 0.092, blue: 0.118, alpha: 1).setFill()
        bounds.fill()
        NSColor.white.withAlphaComponent(0.07).setFill()
        NSBezierPath(roundedRect: NSRect(x: 23, y: 157, width: bounds.width - 46, height: 102),
                     xRadius: 14, yRadius: 14).fill()
    }
}
