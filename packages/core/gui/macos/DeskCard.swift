import AppKit

@MainActor
final class DeskCard: NSView, NSTextFieldDelegate {
    static let width: CGFloat = 550
    private let title = NSTextField(labelWithString: "Freedive")
    private let shortcut = NSTextField(labelWithString: "")
    private let scope = NSTextField(labelWithString: "")
    private let settings = ModelPanel()
    private let prompt = NSTextField()
    private let apps = NSPopUpButton()
    private let windows = NSPopUpButton()
    private let output = NSTextView()
    private let scroll = NSScrollView()
    private let send = DeskButton("开始", .submit)
    private let authorize = DeskButton("授权读取", .approve)
    private let select = DeskButton("切换应用", .link)
    private let models = DeskButton("模型", .link)
    private let refresh = DeskButton("刷新应用", .icon("arrow.clockwise"))
    private let fill = DeskButton("填入示例", .link)
    private let stop = DeskButton("停止", .stop)
    private let hide = DeskButton("收起", .icon("chevron.up"))
    private let quit = DeskButton("退出", .icon("power"))
    private var yes: DeskButton?
    private var no: DeskButton?
    private var correct: DeskButton?
    private struct Application {
        let name: String
        let pid: Int
        let live: NSRunningApplication?
        var instance: String? {
            guard let seconds = live?.launchDate?.timeIntervalSince1970, seconds.isFinite, seconds > 0 else { return nil }
            return String(seconds.bitPattern)
        }
        var description: String { "\(plain(name)) · PID \(pid)" }
    }
    private var applications = [Application]()
    private var target: Application?
    private var session = Session()
    private var editing = false
    private var example: String? { session.binding?.example }
    private var hasStarted = false
    private let preview: Bool
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    var emit: (Command) -> Void = { _ in }
    var dismiss: () -> Void = {}
    var resize: (CGFloat) -> Void = { _ in }
    var solidBackground = false { didSet { needsDisplay = true } }

    init(preview: Bool = false) {
        self.preview = preview
        super.init(frame: NSRect(x: 0, y: 0, width: Self.width, height: 180))
        appearance = NSAppearance(named: .darkAqua)
        setAccessibilityLabel("Freedive")
        for item in [title, shortcut, scope] {
            item.font = .systemFont(ofSize: 12, weight: .medium)
            item.textColor = DeskStyle.mist
            item.lineBreakMode = .byTruncatingMiddle
            item.maximumNumberOfLines = 1
            addSubview(item)
        }
        title.font = .systemFont(ofSize: 16, weight: .semibold)
        title.textColor = DeskStyle.paper
        scope.textColor = DeskStyle.ice
        button(send, #selector(submit), "回车提交指令")
        button(authorize, #selector(connect), "仅允许读取所选范围")
        button(select, #selector(changeTarget), "撤销当前授权并选择其他应用")
        button(models, #selector(configure), "配置执行和复核模型")
        button(refresh, #selector(loadApps), "刷新应用名称列表")
        button(fill, #selector(fillExample), "只填入练习指令")
        button(stop, #selector(cancel), "停止当前任务")
        button(hide, #selector(conceal), "停止、撤销授权并收起（Esc）")
        button(quit, #selector(terminate), "退出 Freedive 并释放快捷键（⌘Q）")
        for picker in [apps, windows] {
            picker.target = self
            picker.action = #selector(picked)
            picker.setAccessibilityLabel(picker === apps ? "目标应用" : "授权窗口")
            picker.lineBreakMode = .byTruncatingMiddle
            addSubview(picker)
        }
        prompt.font = .systemFont(ofSize: 18)
        prompt.textColor = DeskStyle.paper
        prompt.isBordered = false
        prompt.drawsBackground = false
        prompt.focusRingType = .none
        prompt.cell?.isScrollable = true
        prompt.cell?.sendsActionOnEndEditing = false
        prompt.usesSingleLineMode = true
        prompt.delegate = self
        prompt.target = self
        prompt.action = #selector(submit)
        prompt.setAccessibilityLabel("桌面指令")
        prompt.placeholderAttributedString = NSAttributedString(string: "想在这个窗口做什么？",
            attributes: [.foregroundColor: DeskStyle.mist, .font: NSFont.systemFont(ofSize: 18)])
        addSubview(prompt)
        output.drawsBackground = false
        output.isEditable = false
        output.isSelectable = true
        output.isRichText = false
        output.isVerticallyResizable = true
        output.isHorizontallyResizable = false
        output.textContainerInset = .zero
        output.textContainer?.lineFragmentPadding = 0
        output.textContainer?.widthTracksTextView = true
        output.autoresizingMask = [.width]
        scroll.documentView = output
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.scrollerStyle = .overlay
        addSubview(scroll)
        settings.onDone = { [weak self] in
            self?.editing = false
            self?.render()
        }
        addSubview(settings)
        render()
    }
    required init?(coder: NSCoder) { nil }
    override func draw(_ dirtyRect: NSRect) { DeskStyle.drawShell(in: bounds, solid: solidBackground) }

    private func button(_ control: DeskButton, _ action: Selector, _ help: String) {
        control.toolTip = help
        control.target = self
        control.action = action
        addSubview(control)
    }

    func setShortcut(_ value: String) {
        shortcut.stringValue = value
        shortcut.toolTip = value
    }
    func receive(_ line: Data) throws {
        let before = session.phase
        try session.receive(line)
        if session.phase == .select && before != .select {
            target = nil
            prompt.stringValue = ""
            windows.removeAllItems()
            if !hasStarted {
                hasStarted = true
                if preview || window?.isVisible == true {
                    if let command = session.list(nil) { emit(command) }
                }
            }
            if session.phase == .select && (preview || window?.isVisible == true) { loadApps() }
        }
        if session.phase == .windows && before != .windows {
            windows.removeAllItems()
            windows.addItem(withTitle: "请选择授权窗口…")
            for choice in session.windows {
                let item = NSMenuItem(title: plain(choice.title), action: nil, keyEquivalent: "")
                item.toolTip = item.title
                windows.menu?.addItem(item)
            }
            windows.selectItem(at: 0)
        }
        if session.phase == .ready && before == .binding { prompt.stringValue = session.nextGoal ?? "" }
        render()
        if session.phase == .ready && before != .ready && !editing { focus() }
    }

    func failed() {
        session.fail()
        clearDraft()
        render()
    }

    func focus() {
        if !prompt.isHidden { window?.makeFirstResponder(prompt) }
    }

    func opened() {
        if session.phase == .select { loadApps() }
        focus()
    }

    private func clearDraft() {
        window?.makeFirstResponder(self)
        settings.discard()
        editing = false
        prompt.stringValue = ""
        target = nil
        applications.removeAll()
        apps.removeAllItems()
        windows.removeAllItems()
    }

    func releaseTarget() {
        clearDraft()
        if let command = session.release() { emit(command) }
        render()
    }

    @discardableResult
    func checkTarget(exited: NSRunningApplication? = nil) -> Bool {
        guard let target else { return true }
        guard let live = target.live else { return preview }
        if live == exited || live.isTerminated || NSRunningApplication(processIdentifier: live.processIdentifier) != live {
            if session.phase == .select { loadApps() } else { releaseTarget() }
            return false
        }
        return true
    }

    @objc private func loadApps() {
        guard session.phase == .select else { return }
        if preview {
            applications = [Application(name: "示例编辑器", pid: 217, live: nil)]
        } else {
            applications = NSWorkspace.shared.runningApplications.compactMap { app in
                guard app.activationPolicy == .regular, !app.isTerminated,
                      app.processIdentifier > 0, app.processIdentifier != getpid() else { return nil }
                return Application(name: app.localizedName ?? "未命名应用", pid: Int(app.processIdentifier), live: app)
            }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        }
        apps.removeAllItems()
        apps.addItem(withTitle: "离线练习 · 模拟文档")
        for app in applications { apps.addItem(withTitle: app.description) }
        apps.selectItem(at: 0)
        picked()
    }
    @objc private func picked() {
        if session.phase == .select {
            let index = apps.indexOfSelectedItem - 1
            target = applications.indices.contains(index) ? applications[index] : nil
        }
        render()
    }
    @objc private func connect() {
        guard !editing, !authorize.isHidden, authorize.isEnabled, checkTarget() else { return }
        let command = session.phase == .windows ? session.bind(windows.indexOfSelectedItem - 1)
            : session.list(target?.pid, instance: target?.instance)
        if let command { render(); emit(command) }
    }

    @objc func configure() {
        guard !models.isHidden else { return }
        window?.makeFirstResponder(nil)
        settings.begin()
        editing = true
        render()
    }
    @objc private func changeTarget() { releaseTarget() }
    @objc private func fillExample() {
        guard !fill.isHidden, let example else { return }
        prompt.stringValue = example
        updateSubmit()
        focus()
        prompt.currentEditor()?.selectedRange = NSRange(location: example.utf16.count, length: 0)
    }
    private func updateSubmit() {
        let text = prompt.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        prompt.font = .systemFont(ofSize: text == example ? 15 : 18)
        let valid = !text.isEmpty && text.utf16.count <= 800 && plain(text) == text
        send.isEnabled = valid
        send.toolTip = valid ? "回车提交" : "请输入一行不超过 800 字的指令"
    }
    func controlTextDidChange(_ obj: Notification) { updateSubmit() }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if selector == #selector(NSResponder.cancelOperation(_:)) { dismiss(); return true }
        if selector == #selector(NSResponder.insertNewline(_:)) { submit(); return true }
        return false
    }
    @objc private func submit() {
        guard !editing, !prompt.isHidden, send.isEnabled, checkTarget() else { return }
        let local = prompt.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(":")
        let (model, reviewer) = session.binding?.practice == false && !local ? settings.configs : (nil, nil)
        guard let command = session.submit(prompt.stringValue, model: model, reviewer: reviewer,
                                           lookahead: settings.lookahead) else { return }
        window?.makeFirstResponder(self)
        prompt.stringValue = ""
        render()
        emit(command)
    }
    @objc private func answer(_ sender: DeskButton) {
        // A mouse-down attached to a withdrawn question must never decide the
        // next one. Each question gets new controls, even on a rapid re-prompt.
        guard sender === yes || sender === no || sender === correct, window?.isVisible == true,
              NSApp.currentEvent?.type != .keyDown, let id = session.question?.id else { return }
        if sender === yes || sender === correct, let event = NSApp.currentEvent,
           event.type == .leftMouseUp, event.clickCount > 1 { return }
        guard checkTarget() else { return }
        guard let command = session.answer(id, allow: sender === yes, correct: sender === correct) else { return }
        render()
        emit(command)
    }
    @objc private func cancel() {
        if let command = session.stop() { render(); emit(command) }
    }
    @objc private func conceal() { dismiss() }
    @objc private func terminate() { emit(["type": "quit"]) }

    private func render() {
        let w = bounds.width
        let choosing = session.phase == .select
        let selecting = session.phase == .windows
        let ready = session.phase == .ready
        let active = session.active
        let q = session.question
        let bound = session.binding
        let isPractice = bound?.practice == true
        let control = !editing && (ready || selecting || choosing)
        let app = target?.description
        func place(_ view: NSView, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ visible: Bool = true) {
            view.isHidden = !visible
            if visible { view.frame = NSRect(x: x, y: y, width: width, height: height) }
        }
        title.stringValue = editing ? "模型设置" : q != nil ? "等待确认" : active ? "执行中" : "Freedive"
        place(title, 62, 16, 83, 24)
        place(shortcut, 144, 19, max(0, w - 365), 20, !editing && w >= 410)
        place(hide, w - 44, 12, 30, 30)
        place(quit, w - 76, 12, 30, 30)
        place(models, w - 131, 12, 54, 30, control)
        select.title = session.canContinue ? "取消接续" : "切换应用"
        select.setAccessibilityLabel(select.title)
        place(select, w - 213, 12, 82, 30, control && (!choosing || session.canContinue))
        place(settings, 0, 48, w, 292, editing)
        place(apps, 17, 53, w - 197, 29, control && choosing)
        place(refresh, w - 178, 51, 31, 30, control && choosing)
        place(windows, 17, 53, w - 162, 29, control && selecting)
        let action = selecting ? "授权读取控件" : app == nil ? "进入练习" : "读取窗口标题"
        authorize.title = action
        authorize.setAccessibilityLabel(action)
        authorize.isEnabled = choosing || windows.indexOfSelectedItem > 0
        place(authorize, w - 137, 48, 120, 34, control && !ready)
        place(prompt, 19, 56, w - 134, 27, control && ready)
        place(send, w - 101, 50, 83, 34, control && ready)
        place(fill, w - 101, 88, 86, 26, control && ready && example != nil)
        updateSubmit()
        var y: CGFloat = control ? 93 : 53
        let provider = isPractice || settings.summary.isEmpty ? "本地解析" : settings.summary
        let origin = [app, bound.map { plain($0.target.title) }].compactMap { $0 }.joined(separator: "  ›  ")
        scope.stringValue = isPractice ? "离线练习   ·   本地解析" : origin + (ready ? "   ·   " + provider : "")
        scope.toolTip = scope.stringValue
        let showScope = !editing && (ready || selecting || active)
        place(scope, 19, y, w - (fill.isHidden ? 39 : 125), 20, showScope)
        if showScope { y += 25 }
        let text = NSMutableAttributedString()
        func line(_ label: String, _ size: CGFloat = 13, _ color: NSColor = DeskStyle.mist) {
            let style = NSMutableParagraphStyle()
            style.lineBreakMode = .byWordWrapping
            style.lineSpacing = 2
            style.paragraphSpacing = 5
            let value = label.components(separatedBy: "\n").map(plain).joined(separator: "\n")
            text.append(NSAttributedString(string: (text.length > 0 ? "\n" : "") + value, attributes: [
                .font: NSFont.systemFont(ofSize: size), .foregroundColor: color, .paragraphStyle: style
            ]))
        }
        if let q {
            line(q.kind == "done" ? "核验结果" : "第 \(q.step) 步", 13, DeskStyle.ice)
            line(q.detail, 16, DeskStyle.paper)
            line("当前窗口   " + origin)
            line("原指令   " + session.goal)
        } else {
            if active { line(session.goal, 15, DeskStyle.paper) }
            if choosing && app != nil {
                line("仅获取所选进程的窗口标题。下一步再授权读取控件。")
            }
            if control && !isPractice && !settings.summary.isEmpty {
                line("提交真实任务后，操作名称和核验记录将发给以下服务，可能产生费用。\n" + provider, 13, DeskStyle.ice)
            }
            if session.problem || !choosing || app == nil {
                line(session.message, 13, session.problem ? DeskStyle.coral : DeskStyle.mist)
            }
        }
        output.textStorage?.setAttributedString(text)
        output.setAccessibilityLabel(text.string)
        output.frame.size.width = w - 40
        var h: CGFloat = 22
        if let manager = output.layoutManager, let box = output.textContainer {
            manager.ensureLayout(for: box)
            h = max(22, ceil(manager.usedRect(for: box).height) + 4)
        }
        let height = min(h, q == nil ? 104 : 202)
        place(scroll, 20, y, w - 40, height, !editing)
        output.frame.size = NSSize(width: w - 40, height: h)
        output.scrollToBeginningOfDocument(nil)
        y += height
        place(stop, 14, y + 10, 62, 34, !editing && active)
        stop.isEnabled = session.phase == .running
        yes?.removeFromSuperview()
        no?.removeFromSuperview()
        correct?.removeFromSuperview()
        yes = nil
        no = nil
        correct = nil
        if let q, !editing {
            let approve = DeskButton(q.kind == "done" ? "确认结束" : "允许这一次", .approve)
            let reject = DeskButton("拒绝", .decline)
            yes = approve
            no = reject
            button(approve, #selector(answer(_:)), "只确认本次请求")
            button(reject, #selector(answer(_:)), "拒绝本次请求")
            if q.canCorrect {
                let feedback = DeskButton("拒绝并纠正", .decline)
                correct = feedback
                button(feedback, #selector(answer(_:)), "拒绝本次操作并撤回这条顺序建议")
                place(feedback, w - 330, y + 10, 112, 34)
            }
            place(reject, w - 210, y + 10, 68, 34)
            place(approve, w - 134, y + 10, 116, 34)
        }
        (window?.contentView as? DeskGlass)?.setWorking(active && q == nil)
        let total: CGFloat = editing ? 340 : y + (active ? 60 : 17)
        if window != nil {
            resize(total)
        } else { setFrameSize(NSSize(width: w, height: total)) }
        needsDisplay = true
    }
}
