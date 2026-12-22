import AppKit
import PresenceCore

private let mint = NSColor(srgbRed: 0.43, green: 0.93, blue: 0.83, alpha: 1)
private let ink = NSColor(srgbRed: 0.066, green: 0.092, blue: 0.118, alpha: 1)
private let dim = NSColor(srgbRed: 0.68, green: 0.74, blue: 0.79, alpha: 1)
private let rose = NSColor(srgbRed: 1, green: 0.68, blue: 0.64, alpha: 1)

private final class DeskButton: NSButton {
    enum Style { case normal, positive, destructive, subtle }
    var style: Style = .normal
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        let color = style == .positive ? mint : style == .destructive ? rose : NSColor.white
        let fill: CGFloat = style == .positive ? 1 : style == .subtle ? 0 : 0.09
        color.withAlphaComponent(isHighlighted ? 0.5 : isEnabled ? fill : 0.055).setFill()
        NSBezierPath(roundedRect: bounds, xRadius: 9, yRadius: 9).fill()
        let text = NSAttributedString(string: title, attributes: [
            .font: NSFont.systemFont(ofSize: 13, weight: .medium),
            .foregroundColor: !isEnabled ? dim.withAlphaComponent(0.48) :
                style == .positive ? ink : style == .subtle ? dim : color
        ])
        let size = text.size()
        text.draw(at: NSPoint(x: (bounds.width-size.width)/2, y: (bounds.height-size.height)/2))
    }
}

@MainActor
final class DeskCard: NSView, NSTextFieldDelegate {
    static let height: CGFloat = 364
    private let brand = NSTextField(labelWithString: "Freedive")
    private let state = NSTextField(labelWithString: "")
    private let target = NSTextField(labelWithString: "")
    private let prompt = NSTextField()
    private let mode = NSSegmentedControl(labels: ["逐步确认", "只读"], trackingMode: .selectOne, target: nil, action: nil)
    private let output = NSTextView()
    private let scroll = NSScrollView()
    private let caption = NSTextField(labelWithString: "")
    private let hint = NSTextField(labelWithString: "")
    private let send = DeskButton(), stop = DeskButton(), yes = DeskButton(), no = DeskButton()
    private let hide = DeskButton(), quit = DeskButton(), example = DeskButton()
    private var view: DeskView?
    private var waiting = false
    private var lastGoal = ""
    var emit: ([String: Any]) -> Void = { _ in }
    var dismiss: () -> Void = {}
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }

    init(width: CGFloat) {
        super.init(frame: NSRect(x: 0, y: 0, width: width, height: Self.height))
        appearance = NSAppearance(named: .darkAqua)
        func label(_ text: NSTextField, _ size: CGFloat, _ color: NSColor, _ weight: NSFont.Weight = .regular) {
            text.textColor = color
            text.font = .systemFont(ofSize: size, weight: weight)
            text.lineBreakMode = .byTruncatingTail
            text.maximumNumberOfLines = 1
            addSubview(text)
        }
        func button(_ b: DeskButton, _ title: String, _ style: DeskButton.Style, _ action: Selector) {
            b.title = title
            b.setAccessibilityLabel(title)
            b.style = style
            b.target = self
            b.action = action
            b.isBordered = false
            b.setButtonType(.momentaryChange)
            b.keyEquivalent = ""
            addSubview(b)
        }
        label(brand, 17, .white, .semibold)
        label(state, 12, mint, .medium)
        label(target, 13, .white, .medium)
        label(caption, 12, dim)
        label(hint, 11, dim)
        button(send, "开始", .positive, #selector(submit))
        button(example, "填入示例", .normal, #selector(fillExample))
        example.toolTip = "仅填写空白指令框。请核对后再点开始。"
        button(yes, "允许这一次", .positive, #selector(approve))
        button(no, "拒绝", .normal, #selector(reject))
        button(stop, "停止", .destructive, #selector(cancelTask))
        button(quit, "退出", .subtle, #selector(terminate))
        button(hide, "收起", .subtle, #selector(conceal))
        hide.toolTip = "停止当前任务并收起（Esc）"
        quit.toolTip = "退出 Freedive 并释放快捷键"
        mode.selectedSegment = 0
        mode.segmentStyle = .rounded
        mode.controlSize = .regular
        mode.target = self
        mode.action = #selector(selectTaskMode)
        addSubview(mode)
        prompt.font = .systemFont(ofSize: 15)
        prompt.textColor = .white
        prompt.isBordered = false
        prompt.drawsBackground = false
        prompt.focusRingType = .none
        prompt.lineBreakMode = .byClipping
        prompt.cell?.isScrollable = true
        prompt.cell?.sendsActionOnEndEditing = false
        mode.toolTip = "选择下一条指令的权限。运行中的任务不会随选项变化。"
        prompt.usesSingleLineMode = true
        prompt.target = self
        prompt.delegate = self
        prompt.action = #selector(submit)
        prompt.setAccessibilityLabel("桌面指令")
        addSubview(prompt)
        output.drawsBackground = false
        output.textContainerInset = NSSize(width: 0, height: 0)
        output.textContainer?.lineFragmentPadding = 0
        output.textContainer?.lineBreakMode = .byCharWrapping
        output.isVerticallyResizable = true
        output.isHorizontallyResizable = false
        output.isEditable = false
        output.isSelectable = true
        output.font = .systemFont(ofSize: 14)
        output.textColor = .white
        output.isRichText = false
        output.textContainer?.widthTracksTextView = true
        output.autoresizingMask = [.width]
        scroll.documentView = output
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.scrollerStyle = .overlay
        addSubview(scroll)
        opening()
    }
    required init?(coder: NSCoder) { nil }

    override func draw(_ dirtyRect: NSRect) {
        let shell = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.6, dy: 0.6), xRadius: 22, yRadius: 22)
        NSGradient(starting: NSColor(srgbRed: 0.10, green: 0.145, blue: 0.17, alpha: 1),
                   ending: ink)?.draw(in: shell, angle: 68)
        NSColor.white.withAlphaComponent(0.16).setStroke()
        shell.stroke()
        for i in 0..<3 {
            let wave = NSBezierPath()
            wave.lineWidth = 2.4
            wave.lineCapStyle = .round
            let y = CGFloat(21 + i * 6)
            wave.move(to: NSPoint(x: 22, y: y))
            wave.curve(to: NSPoint(x: 43, y: y-2),
                       controlPoint1: NSPoint(x: 30, y: y+7), controlPoint2: NSPoint(x: 34, y: y-7))
            mint.withAlphaComponent(1-CGFloat(i)*0.22).setStroke()
            wave.stroke()
        }
        NSColor.white.withAlphaComponent(0.085).setFill()
        NSRect(x: 20, y: 51, width: bounds.width-40, height: 1).fill()
        let field = NSBezierPath(roundedRect: NSRect(x: 18, y: 93, width: bounds.width-36, height: 50), xRadius: 12, yRadius: 12)
        NSColor.black.withAlphaComponent(0.2).setFill()
        field.fill()
        (prompt.isEnabled ? mint.withAlphaComponent(0.45) : NSColor.white.withAlphaComponent(0.1)).setStroke()
        field.stroke()
    }
    override func layout() {
        super.layout()
        let w = bounds.width
        func place(_ v: NSView, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) {
            v.frame = NSRect(x: x, y: y, width: width, height: height)
        }
        place(brand, 51, 15, 86, 24)
        place(state, 142, 19, w-256, 18)
        place(quit, w-109, 11, 45, 31)
        place(hide, w-62, 11, 46, 31)
        place(target, 20, 64, w-40, 19)
        place(prompt, 31, 108, w-137, 23)
        place(send, w-96, 101, 70, 34)
        place(mode, 17, 152, 156, 28)
        place(hint, 182, 157, w-199, 18)
        place(caption, 20, 196, w-40, 18)
        place(scroll, 22, 220, w-44, (stop.isHidden && yes.isHidden && example.isHidden) ? 121 : 78)
        place(example, w-118, 310, 100, 36)
        output.frame.size.width = scroll.contentSize.width
        place(stop, 18, 310, 68, 36)
        place(no, w-216, 310, 74, 36)
        place(yes, w-132, 310, 114, 36)
    }
    private func body(_ value: String) {
        output.string = value
        output.scrollToBeginningOfDocument(nil)
        output.setAccessibilityLabel(value)
        needsLayout = true
        needsDisplay = true
    }
    func opening() {
        view = nil
        waiting = true
        lastGoal = ""
        prompt.stringValue = ""
        state.stringValue = "连接中"
        state.textColor = mint
        target.stringValue = "正在核对当前窗口…"
        target.toolTip = nil
        caption.toolTip = nil
        caption.textColor = dim
        hint.stringValue = ""
        caption.stringValue = "当前窗口"
        stop.isHidden = true
        yes.isHidden = true
        no.isHidden = true
        updateInput()
        body("未提交任务前不会读取控件。")
    }
    func focus() {
        if prompt.isEnabled { window?.makeFirstResponder(prompt) }
    }
    func render(_ next: DeskView) {
        let first = view?.scope == nil && next.scope != nil
        view = next
        waiting = false
        state.stringValue = [.ready: "已就绪", .opening: "连接中", .working: "执行中", .approval: "待确认",
                             .result: "本轮结束", .error: "请核对", .stopping: "停止中"][next.phase] ?? ""
        state.textColor = next.phase == .error ? rose : mint
        let label = [next.app, next.title].compactMap { $0 }.joined(separator: "   /   ")
        target.stringValue = label.isEmpty ? "未绑定窗口" : label
        target.toolTip = label
        stop.isHidden = !next.canReplace
        yes.isHidden = !next.canAnswer
        no.isHidden = !next.canAnswer
        if next.canAnswer {
            caption.stringValue = next.message + "   ·   60 秒内有效"
            caption.toolTip = nil
            caption.textColor = mint
            body((next.detail ?? "")+"\n当前窗口  "+label+(lastGoal.isEmpty ? "" : "\n原指令  "+lastGoal))
        } else {
            caption.textColor = dim
            caption.stringValue = lastGoal.isEmpty ? "使用提示" : "本轮指令   "+lastGoal
            caption.toolTip = lastGoal
            if next.phase == .ready && next.practice == true {
                showExampleHint()
            } else {
                body(next.phase == .ready
                     ? "指令和授权窗口的控件摘要会发给 DeepSeek。请避开敏感窗口。未经确认切换窗口会停止任务。\n\n" + next.message
                     : next.message)
            }
        }
        updateInput()
        if first { focus() }
    }
    private var sample: String? {
        guard let view, view.practice == true, view.canRun else { return nil }
        if mode.selectedSegment == 1 { return PracticeView.readExample }
        return view.phase == .ready ? PracticeView.writeExample : nil
    }
    private func showExampleHint() {
        guard let sample else { return }
        let action = mode.selectedSegment == 1 ? "只读不会更改选项。" : "每步都要单独确认。"
        body("点「开始」后，指令和控件摘要会发给 DeepSeek。\n试试「\(sample)」\n\(action)")
    }
    @objc private func fillExample() {
        guard !waiting, prompt.stringValue.isEmpty, let sample else { return }
        prompt.stringValue = sample
        updateInput()
        focus()
    }
    private func updateInput() {
        example.isHidden = sample == nil
        example.isEnabled = !waiting && prompt.stringValue.isEmpty && !example.isHidden
        needsLayout = true
        let busy = view?.canReplace == true
        let enabled = view?.canRun == true || busy
        prompt.isEnabled = enabled
        mode.isEnabled = enabled
        let invalid = enabled && !prompt.stringValue.isEmpty &&
            view?.submission(prompt.stringValue, readOnly: mode.selectedSegment == 1) == nil
        hint.textColor = invalid ? rose : dim
        hint.stringValue = invalid ? "请用一行短句，限 800 字" :
            bounds.width < 430 ? "Esc 停止并收起" : "回车提交   ·   Esc 停止并收起"
        hint.alignment = .right
        prompt.placeholderString = busy ? "可输入新任务，替换本轮指令" :
            mode.selectedSegment == 1 ? "询问当前窗口的控件状态" : "想在这个窗口做什么？"
        send.title = busy ? "替换" : "开始"
        send.setAccessibilityLabel(send.title)
        send.isEnabled = !waiting && view?.submission(prompt.stringValue, readOnly: mode.selectedSegment == 1) != nil
        yes.isEnabled = !waiting
        no.isEnabled = !waiting
        stop.isEnabled = !waiting
        needsDisplay = true
    }
    func controlTextDidChange(_ obj: Notification) { updateInput() }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if selector == #selector(NSResponder.cancelOperation(_:)) { dismiss(); return true }
        if selector == #selector(NSResponder.insertNewline(_:)) { submit(); return true }
        return false
    }
    @objc private func selectTaskMode() {
        if view?.phase == .ready && view?.practice == true { showExampleHint() }
        updateInput()
    }
    @objc private func submit() {
        guard !waiting, let command = view?.submission(prompt.stringValue, readOnly: mode.selectedSegment == 1) else { return }
        lastGoal = (mode.selectedSegment == 1 ? "只读 · " : "") + prompt.stringValue
        prompt.stringValue = ""
        waiting = true
        updateInput()
        emit(command)
    }
    @objc private func approve() { answer(true) }
    @objc private func reject() { answer(false) }
    private func answer(_ allow: Bool) {
        guard !waiting, let command = view?.decision(allow) else { return }
        waiting = true
        updateInput()
        emit(command)
    }
    @objc private func cancelTask() {
        guard !waiting, let view, view.canReplace else { return }
        waiting = true
        updateInput()
        emit(view.command("stop"))
    }
    @objc private func terminate() { emit(["op":"quit"]) }
    @objc private func conceal() { dismiss() }
}
