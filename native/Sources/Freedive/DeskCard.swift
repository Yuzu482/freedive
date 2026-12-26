import AppKit
import PresenceCore

@MainActor
final class DeskCard: NSView, NSTextFieldDelegate {
    static let compactHeight: CGFloat = 56
    private let target = NSTextField(labelWithString: "")
    private let prompt = NSTextField()
    private let mode = DeskMode(labels: ["逐步确认", "只读"], trackingMode: .selectOne, target: nil, action: nil)
    private let output = NSTextView()
    private let scroll = NSScrollView()
    private let caption = NSTextField(labelWithString: "")
    private let hint = NSTextField(labelWithString: "")
    private let send = DeskButton("开始", .submit)
    private let stop = DeskButton("停止", .stop)
    private let yes = DeskButton("允许这一次", .approve)
    private let no = DeskButton("拒绝", .decline)
    private let hide = DeskButton("收起", .icon("chevron.up"))
    private let quit = DeskButton("退出", .icon("power"))
    private let info = DeskButton("帮助", .icon("info.circle"))
    private let example = DeskButton("填入示例", .link)
    private let edit = DeskButton("改指令", .link)
    private var view: DeskView?
    private var waiting = false
    private var lastGoal = ""
    private var expanded = false
    private var replacing = false
    var solidBackground = false { didSet { needsDisplay = true } }
    var emit: ([String: Any]) -> Void = { _ in }
    var dismiss: () -> Void = {}
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }

    init(width: CGFloat) {
        super.init(frame: NSRect(x: 0, y: 0, width: width, height: Self.compactHeight))
        appearance = NSAppearance(named: .darkAqua)
        setAccessibilityLabel("Freedive")
        for label in [target, caption, hint] {
            label.font = .systemFont(ofSize: 13, weight: .medium)
            label.textColor = DeskStyle.mist
            label.lineBreakMode = .byTruncatingTail
            label.maximumNumberOfLines = 1
            addSubview(label)
        }
        target.lineBreakMode = .byTruncatingMiddle
        hint.textColor = DeskStyle.coral
        hint.font = .systemFont(ofSize: 12)
        hint.stringValue = "请用一行短句，限 800 字，不能以命令开头。"
        func button(_ b: DeskButton, _ action: Selector, _ help: String) {
            b.toolTip = help
            b.target = self
            b.action = action
            addSubview(b)
        }
        button(send, #selector(submit), "回车提交")
        button(example, #selector(fillExample), "只填入空白指令框，不会自动提交")
        button(yes, #selector(approve), "只允许上面这次操作")
        button(no, #selector(reject), "拒绝这次操作")
        button(stop, #selector(cancelTask), "停止后续操作")
        button(quit, #selector(terminate), "退出 Freedive 并释放快捷键")
        button(hide, #selector(conceal), "停止当前任务并收起（Esc）")
        button(info, #selector(toggleHelp), "指令帮助和流程窗口标记")
        button(edit, #selector(editInstruction), "输入新指令，提交后替换当前任务（⌘L）")
        mode.selectedSegment = 0
        mode.segmentStyle = .rounded
        mode.controlSize = .small
        mode.font = .systemFont(ofSize: 12, weight: .medium)
        mode.setWidth(66, forSegment: 0)
        mode.setWidth(46, forSegment: 1)
        mode.setAccessibilityLabel("下一条指令的权限")
        mode.target = self
        mode.action = #selector(selectTaskMode)
        addSubview(mode)
        prompt.font = .systemFont(ofSize: 18)
        prompt.textColor = DeskStyle.paper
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
        output.textContainer?.lineBreakMode = .byWordWrapping
        output.isVerticallyResizable = true
        output.isHorizontallyResizable = false
        output.isEditable = false
        output.isSelectable = true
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
        DeskStyle.drawShell(in: bounds, solid: solidBackground)
    }

    // Measure the formatted text at the real width. Only the reading area
    // scrolls. The editor and the per-action consent controls stay reachable.
    func reflow() {
        let w = bounds.width
        let narrow = w < 425
        func place(_ v: NSView, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) {
            v.frame = NSRect(x: x, y: y, width: width, height: height)
        }
        let editing = !prompt.isHidden
        if let view, view.canAnswer {
            target.stringValue = narrow && !editing ? "待确认 · 60 秒" : view.message + "  ·  60 秒内有效"
        }
        let row: CGFloat = editing ? 54 : 12
        place(prompt, 63, 15, w - 163, 27)
        place(send, w - 87, 11, 74, 34)
        place(hide, w - 44, row, 31, 30)
        place(quit, w - 76, row, 31, 30)
        place(info, w - 108, row, 31, 30)
        place(edit, w - 144, row, 63, 30)
        let end = !edit.isHidden ? w - 148 : info.isHidden ? w - 83 : w - 114
        let wrap = narrow && editing
        place(mode, wrap ? 17 : end - 124, row + 2, 124, 26)
        let start: CGFloat = editing ? 18 : 62
        let right = wrap ? w - 18 : editing ? end - 135 : end
        place(target, start, wrap ? row + 34 : row + 6, right - start, 20)
        var y = row + (wrap ? 61 : 37)
        if !hint.isHidden {
            place(hint, 18, y, w - 36, 19)
            y += 22
        }
        if !caption.isHidden {
            place(caption, 18, y, w - 36, 20)
            y += 25
        }
        if !scroll.isHidden {
            let inline = !example.isHidden && !narrow && view?.phase == .ready
            let running = !stop.isHidden && yes.isHidden
            let indent: CGFloat = running && !editing && !narrow ? 64 : 20
            let width = w - indent - 20 - (inline ? 91 : running ? 65 : 0)
            output.frame.size.width = width
            var measured: CGFloat = 20
            if let manager = output.layoutManager, let box = output.textContainer {
                manager.ensureLayout(for: box)
                measured = max(measured, ceil(manager.usedRect(for: box).height) + 3)
            }
            let height = min(measured, 176)
            place(scroll, indent, y, width, height)
            output.frame.size = NSSize(width: width, height: max(height, measured))
            if inline { place(example, w - 100, y + floor((height - 30) / 2), 86, 30) }
            if running { place(stop, w - 73, y - 4, 60, 32) }
            y += running ? max(26, height) : height
            if !example.isHidden && !inline {
                place(example, w - 100, y + 4, 86, 30)
                y += 34
            }
            if !yes.isHidden {
                y += 12
                place(stop, 11, y, 60, 34)
                place(no, w - 207, y, 68, 34)
                place(yes, w - 130, y, 114, 34)
                y += 34
            }
            y += 14
        }
        let height = max(Self.compactHeight, y)
        if bounds.height != height {
            if let window {
                let padding = window.contentView is DeskGlass ? DeskGlass.margin * 2 : 0
                let frame = Self.resized(window.frame, height: height + padding, in: window.screen?.visibleFrame)
                window.setFrame(frame, display: false)
                window.invalidateShadow()
            } else {
                setFrameSize(NSSize(width: w, height: height))
            }
        }
        needsDisplay = true
    }

    // Expanding after a drag keeps the editor under the same screen point.
    static func resized(_ frame: NSRect, height: CGFloat, in area: NSRect?) -> NSRect {
        var result = NSRect(x: frame.minX, y: frame.maxY - height, width: frame.width, height: height)
        if let area {
            result.origin.x = max(area.minX, min(result.minX, area.maxX - result.width))
            result.origin.y = max(area.minY, min(result.minY, area.maxY - result.height))
        }
        return result
    }

    func opening() {
        view = nil
        waiting = true
        lastGoal = ""
        expanded = false
        replacing = false
        prompt.stringValue = ""
        refresh()
    }
    private func focus() {
        if prompt.isEnabled { window?.makeFirstResponder(prompt.isHidden ? self : prompt) }
    }
    @objc func editInstruction() {
        guard !waiting else { return }
        if !edit.isHidden {
            replacing = true
            refresh()
        }
        focus()
    }
    override func keyDown(with event: NSEvent) {
        // A printable keystroke opens the editor. Return, Esc, and shortcuts
        // stay with AppKit and can never select the affirmative action.
        if !edit.isHidden, event.modifierFlags.intersection([.command, .control, .function]).isEmpty,
           let value = event.charactersIgnoringModifiers, !value.isEmpty,
           value.rangeOfCharacter(from: .controlCharacters) == nil {
            editInstruction()
            if let editor = prompt.currentEditor() { editor.keyDown(with: event); return }
        }
        super.keyDown(with: event)
    }
    func render(_ next: DeskView) {
        let promptWasHidden = prompt.isHidden
        let editWasHidden = edit.isHidden
        if view?.task != next.task { replacing = false }
        if next.scope != view?.scope || next.phase != .ready { expanded = false }
        view = next
        waiting = false
        refresh()
        if promptWasHidden != prompt.isHidden || editWasHidden != edit.isHidden { focus() }
    }

    private func refresh() {
        let text = NSMutableAttributedString()
        func line(_ string: String, _ size: CGFloat, _ color: NSColor, _ weight: NSFont.Weight = .regular) {
            guard !string.isEmpty else { return }
            let style = NSMutableParagraphStyle()
            style.lineBreakMode = .byWordWrapping
            style.lineSpacing = 2
            style.paragraphSpacing = 4
            text.append(NSAttributedString(string: (text.length > 0 ? "\n" : "") + string, attributes: [
                .font: NSFont.systemFont(ofSize: size, weight: weight),
                .foregroundColor: color, .paragraphStyle: style
            ]))
        }
        let active = view?.canRun == true || view?.canReplace == true
        let consent = view?.canAnswer == true
        let phase = view?.phase
        let label = [view?.app, view?.title].compactMap { $0 }.joined(separator: "  ›  ")
        let opening = view == nil || phase == .opening
        let ready = phase == .ready
        let compact = view?.canReplace == true && !replacing && prompt.stringValue.isEmpty
        let running = compact && phase == .working
        if opening {
            target.stringValue = view?.message ?? "正在确认前台窗口…"
        } else {
            target.stringValue = (running ? "执行中   ·   " : "") + (label.isEmpty ? "未绑定窗口" : label)
        }
        target.toolTip = label.isEmpty ? nil : label
        target.textColor = consent ? DeskStyle.ice : running ? DeskStyle.mist : DeskStyle.paper
        edit.isHidden = !compact
        prompt.isHidden = !active || compact
        send.isHidden = prompt.isHidden
        mode.isHidden = prompt.isHidden
        scroll.isHidden = opening
        stop.isHidden = view?.canReplace != true
        yes.isHidden = !consent
        no.isHidden = !consent
        info.isHidden = !ready || view?.practice == true
        info.setAccessibilityLabel(expanded ? "收起指令帮助" : "展开指令帮助")
        caption.isHidden = ready || opening || consent || running
        caption.textColor = phase == .error ? DeskStyle.coral : DeskStyle.ice
        let state = [DeskView.Phase.working: "执行中", .stopping: "停止中", .result: "本轮结束",
                     .error: "请核对", .approval: "等待确认"][phase ?? .opening] ?? ""
        caption.stringValue = state + (lastGoal.isEmpty ? "" : "   ·   " + lastGoal)
        caption.toolTip = lastGoal
        if let view, consent, let detail = view.detail {
            let parts = detail.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
            line(String(parts[0]), 17, DeskStyle.paper, .medium)
            if parts.count > 1 { line(String(parts[1]), 14, DeskStyle.paper) }
            line("当前窗口  " + label, 13, DeskStyle.mist)
            if !lastGoal.isEmpty { line("原指令  " + lastGoal, 13, DeskStyle.mist) }
        } else if ready {
            if let sample { line(sample, 14, DeskStyle.paper, .medium) }
            line("指令和控件摘要会发给 DeepSeek，请避开敏感窗口。", 12, DeskStyle.mist)
            if expanded, let view {
                line(view.message, 13, DeskStyle.paper)
                line("未经确认切换窗口会停止任务。按 Esc 停止并收起。", 12, DeskStyle.mist)
            }
        } else if let view, !opening {
            line(view.message, running ? 15 : 14, DeskStyle.paper)
        }
        output.textStorage?.setAttributedString(text)
        output.setAccessibilityLabel(text.string)
        updateInput(resizing: false)
        reflow()
        (window?.contentView as? DeskGlass)?.setWorking(phase == .working)
        output.scrollToBeginningOfDocument(nil)
    }
    private var sample: String? {
        guard let view, view.practice == true, view.canRun, prompt.stringValue.isEmpty else { return nil }
        if mode.selectedSegment == 1 { return PracticeView.readExample }
        return view.phase == .ready ? PracticeView.writeExample : nil
    }
    @objc private func toggleHelp() {
        guard !info.isHidden else { return }
        expanded.toggle()
        refresh()
    }
    @objc private func fillExample() {
        guard !waiting, let sample else { return }
        prompt.stringValue = sample
        refresh()
        focus()
    }
    private func updateInput(resizing: Bool = true) {
        example.isHidden = sample == nil
        example.isEnabled = !waiting && !example.isHidden
        let busy = view?.canReplace == true
        let enabled = view?.canRun == true || busy
        prompt.isEnabled = enabled
        mode.isEnabled = enabled
        let readOnly = mode.selectedSegment == 1
        let command = view?.submission(prompt.stringValue, readOnly: readOnly)
        let invalid = enabled && !prompt.stringValue.isEmpty && command == nil
        let hintChanged = hint.isHidden == invalid
        hint.isHidden = !invalid
        let placeholder = busy ? "输入新指令以替换" : readOnly ? "询问窗口内容" : "在这个窗口做什么？"
        prompt.placeholderAttributedString = NSAttributedString(string: placeholder, attributes: [
            .foregroundColor: DeskStyle.mist, .font: NSFont.systemFont(ofSize: 18)
        ])
        send.title = busy ? "替换" : "开始"
        send.setAccessibilityLabel(send.title)
        send.isEnabled = !waiting && command != nil
        edit.isEnabled = !waiting
        yes.isEnabled = !waiting
        no.isEnabled = !waiting
        stop.isEnabled = !waiting
        if resizing && hintChanged { reflow() }
        needsDisplay = true
    }
    func controlTextDidChange(_ obj: Notification) {
        if example.isHidden != (sample == nil) { refresh() }
        else { updateInput() }
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if selector == #selector(NSResponder.cancelOperation(_:)) { dismiss(); return true }
        if selector == #selector(NSResponder.insertNewline(_:)) { submit(); return true }
        return false
    }
    @objc private func selectTaskMode() {
        if view?.phase == .ready || view?.practice == true { refresh() }
        else { updateInput() }
    }
    @objc private func submit() {
        guard !waiting, !prompt.isHidden,
              let command = view?.submission(prompt.stringValue, readOnly: mode.selectedSegment == 1) else { return }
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
