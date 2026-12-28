import AppKit

// In-memory configuration only. Keys stay in secure editors until submission,
// and are never reused after a change of provider or compatible endpoint.
@MainActor
final class ModelPanel: NSView, NSTextFieldDelegate {
    private let mode = DeskMode(labels: ["执行", "复核"], trackingMode: .selectOne, target: nil, action: nil)
    private let runner = Slot("执行", local: "本地解析")
    private let reviewer = Slot("复核", local: "不启用")
    private let planningLabel = NSTextField(labelWithString: "后续规划")
    private let planning = NSPopUpButton()
    private let footer = NSTextField(wrappingLabelWithString: "")
    private let done = DeskButton("完成", .approve)
    private let clear = DeskButton("清除设置", .link)
    private var beforeEditing: (Command?, Command?, Int)?
    var onDone: () -> Void = {}
    override var isFlipped: Bool { true }
    var summary: String {
        [runner.name.map { "执行 " + $0 }, reviewer.name.map { "复核 " + $0 },
         lookahead.map { $0 == "overlap" ? "并行规划" : "串行对照" }].compactMap { $0 }.joined(separator: " + ")
    }
    var lookahead: String? {
        guard planning.isEnabled else { return nil }
        switch planning.indexOfSelectedItem {
        case 1: return "serial"
        case 2: return "overlap"
        default: return nil
        }
    }
    var configs: (Command?, Command?) { (runner.configuration, reviewer.configuration) }
    func begin() {
        let (model, review) = configs
        beforeEditing = (model, review, planning.indexOfSelectedItem)
        switchSlot()
    }
    func discard() {
        guard let backup = beforeEditing else { return }
        runner.restore(backup.0)
        reviewer.restore(backup.1)
        planning.selectItem(at: backup.2)
        beforeEditing = nil
    }

    init() {
        super.init(frame: .zero)
        for item: NSView in [mode, runner, reviewer, planningLabel, planning, footer, done, clear] { addSubview(item) }
        mode.selectedSegment = 0
        mode.target = self
        mode.action = #selector(switchSlot)
        mode.controlSize = .small
        mode.setWidth(57, forSegment: 0)
        mode.setWidth(57, forSegment: 1)
        mode.setAccessibilityLabel("模型用途")
        planningLabel.font = .systemFont(ofSize: 13, weight: .medium)
        planningLabel.textColor = DeskStyle.mist
        planning.addItems(withTitles: ["关闭", "串行对照", "并行（实验）"])
        planning.setAccessibilityLabel("后续规划")
        planning.toolTip = "需先配置执行模型。串行会等候下一步建议，并行允许在等待建议时执行已获准的当前操作。"
        planning.isEnabled = false
        runner.onServiceChange = { [weak self] in
            guard let self else { return }
            self.planning.selectItem(at: 0)
            self.planning.isEnabled = self.runner.name != nil
        }
        footer.font = .systemFont(ofSize: 12)
        done.target = self
        done.action = #selector(apply)
        clear.target = self
        clear.action = #selector(reset)
        switchSlot()
    }
    required init?(coder: NSCoder) { nil }

    override func layout() {
        super.layout()
        mode.frame = NSRect(x: 16, y: 3, width: 126, height: 26)
        planningLabel.frame = NSRect(x: bounds.width - 213, y: 6, width: 61, height: 21)
        planning.frame = NSRect(x: bounds.width - 150, y: 2, width: 131, height: 27)
        for slot in [runner, reviewer] { slot.frame = NSRect(x: 19, y: 40, width: bounds.width - 38, height: 132) }
        footer.frame = NSRect(x: 20, y: 178, width: bounds.width - 40, height: 65)
        clear.frame = NSRect(x: 10, y: 244, width: 86, height: 34)
        done.frame = NSRect(x: bounds.width - 99, y: 244, width: 80, height: 34)
    }

    @objc private func switchSlot() {
        runner.isHidden = mode.selectedSegment != 0
        reviewer.isHidden = !runner.isHidden
        footer.stringValue = "配置和密钥仅本次启动有效。练习不调用模型。真实任务会向启用的服务发送操作名称和核验记录，可能计费。开启后续规划会增加执行模型请求，操作仍逐步审批。"
        footer.textColor = DeskStyle.mist
    }
    @objc private func reset() {
        // Closing the panel must never restore a key after explicit clearing.
        beforeEditing = (nil, nil, 0)
        runner.reset()
        reviewer.reset()
        switchSlot()
    }
    @objc private func apply() {
        window?.makeFirstResponder(nil)
        for (index, slot) in [runner, reviewer].enumerated() {
            if let error = slot.error {
                mode.selectedSegment = index
                switchSlot()
                footer.stringValue = error
                footer.textColor = DeskStyle.coral
                return
            }
        }
        beforeEditing = nil
        onDone()
    }

    @MainActor
    private final class Slot: NSView, NSTextFieldDelegate {
        var onServiceChange: () -> Void = {}
        private let provider = NSPopUpButton()
        private let model = NSTextField()
        private let key = NSSecureTextField()
        private let url = NSTextField()
        private let ids = ["", "ollama", "deepseek", "openai", "anthropic", "compatible"]
        private let labels = ["服务", "模型 ID", "地址", "API 密钥"].map { NSTextField(labelWithString: $0) }
        private var id: String { ids[provider.indexOfSelectedItem] }
        private var optionalKey: Bool { id == "ollama" || id == "compatible" }
        override var isFlipped: Bool { true }
        var name: String? {
            if id == "compatible", let parts = URLComponents(string: url.stringValue),
               let host = parts.host, let scheme = parts.scheme {
                return scheme + "://" + host + (parts.port.map { ":\($0)" } ?? "")
            }
            return id.isEmpty ? nil : provider.titleOfSelectedItem
        }
        var configuration: Command? {
            guard !id.isEmpty else { return nil }
            var value: Command = ["provider": id, "model": model.stringValue]
            if !key.stringValue.isEmpty { value["apiKey"] = key.stringValue }
            if id == "compatible" { value["baseURL"] = url.stringValue }
            return value
        }
        var error: String? {
            guard !id.isEmpty else { return nil }
            let value = model.stringValue
            guard !value.isEmpty, value.utf16.count <= 256, value == plain(value),
                  value == value.trimmingCharacters(in: .whitespacesAndNewlines) else { return "请填写有效的模型 ID。" }
            let secret = key.stringValue
            guard (optionalKey || !secret.isEmpty), secret.utf8.count <= 4096,
                  secret.utf8.allSatisfy({ (33...126).contains($0) }) else { return "请核对 API 密钥，避免空格或换行。" }
            if id == "compatible" {
                let raw = url.stringValue
                guard raw.utf8.count <= 2048, let parts = URLComponents(string: raw),
                      let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
                      parts.query == nil, parts.fragment == nil,
                      parts.scheme == "https" || (parts.scheme == "http" && ["127.0.0.1", "[::1]", "localhost"].contains(host))
                else { return "请使用受信任的 HTTPS 服务或本机回环地址，不要在地址内放置密钥。" }
            }
            return nil
        }

        init(_ role: String, local: String) {
            super.init(frame: .zero)
            provider.addItems(withTitles: [local, "Ollama", "DeepSeek", "OpenAI", "Anthropic", "OpenAI 兼容"])
            provider.target = self
            provider.action = #selector(changeProvider)
            for (item, label) in zip([provider, model, url, key] as [NSControl], labels) {
                label.font = .systemFont(ofSize: 13, weight: .medium)
                label.textColor = DeskStyle.mist
                item.setAccessibilityLabel(role + "模型" + label.stringValue)
                addSubview(item)
                addSubview(label)
            }
            for field in [model, url, key] {
                field.usesSingleLineMode = true
                field.bezelStyle = .roundedBezel
                field.font = .systemFont(ofSize: 13)
                field.cell?.isScrollable = true
                field.delegate = self
            }
            changeProvider()
        }
        required init?(coder: NSCoder) { nil }

        override func layout() {
            super.layout()
            for (i, item) in ([provider, model, url, key] as [NSControl]).enumerated() {
                let y = CGFloat(i) * 34
                labels[i].frame = NSRect(x: 0, y: y + 4, width: 77, height: 21)
                item.frame = NSRect(x: 80, y: y, width: bounds.width - 80, height: 27)
            }
        }

        func reset() {
            provider.selectItem(at: 0)
            changeProvider()
        }
        func restore(_ config: Command?) {
            guard let config, let providerID = config["provider"] as? String,
                  let index = ids.firstIndex(of: providerID) else { reset(); return }
            provider.selectItem(at: index)
            changeProvider()
            model.stringValue = config["model"] as? String ?? ""
            url.stringValue = config["baseURL"] as? String ?? ""
            key.stringValue = config["apiKey"] as? String ?? ""
        }
        @objc private func changeProvider() {
            let disabled = id.isEmpty
            model.isEnabled = !disabled
            key.isEnabled = !disabled
            url.isEnabled = id == "compatible"
            for field in [model, url, key] { field.stringValue = "" }
            let base = ["ollama": "http://127.0.0.1:11434", "deepseek": "https://api.deepseek.com",
                        "openai": "https://api.openai.com/v1", "anthropic": "https://api.anthropic.com"]
            url.placeholderString = disabled ? "—" : base[id] ?? "https://…/v1"
            model.placeholderString = disabled ? "无需模型" : "填写服务提供的模型名称"
            key.placeholderString = disabled ? "—" : optionalKey ? "可选" : "必填"
            onServiceChange()
        }
        func controlTextDidChange(_ notification: Notification) {
            if notification.object as? NSTextField === url { key.stringValue = ""; onServiceChange() }
        }
    }
}
