import XCTest
import AppKit
import PresenceCore
@testable import Freedive

final class PanelTests: XCTestCase {
    @MainActor
    private func image(_ view: NSView, region: NSRect? = nil) throws -> NSBitmapImageRep {
        view.layoutSubtreeIfNeeded()
        let rect = region ?? view.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
            pixelsWide: Int(rect.width * 2), pixelsHigh: Int(rect.height * 2),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = rect.size
        view.cacheDisplay(in: rect, to: bitmap)
        return bitmap
    }
    @MainActor
    private func preview(_ view: NSView, _ name: String) throws {
        guard let folder = ProcessInfo.processInfo.environment["FREEDIVE_PANEL_PREVIEWS"] else { return }
        let bitmap = try image(view.window?.contentView ?? view)
        let data = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
    }

    @MainActor
    private func panel(_ width: CGFloat) -> (NSWindow, DeskCard) {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let card = DeskCard(width: width)
        let window = AssistantPanel(contentRect: card.bounds, styleMask: [.borderless, .nonactivatingPanel],
                                    backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.install(card)
        XCTAssertFalse(window.isVisible)
        return (window, card)
    }
    private func message(_ phase: String, text: String = "勾选 “同步网格”", title: String = "文档设置") throws -> DeskView {
        var body = ["kind":"view","phase":phase,"app":"示例编辑器","title":title,"scope":"current",
                    "message":phase == "approval" ? "请核对本次操作" : text]
        if ["working","approval"].contains(phase) { body["task"] = "now" }
        if phase == "approval" { body["detail"] = text; body["question"] = "one" }
        return try JSONDecoder().decode(DeskView.self, from: JSONSerialization.data(withJSONObject: body))
    }

    func testDeskControls() async throws {
        try await MainActor.run {
            let (window, card) = panel(520)
            defer { window.close() }
            var events = [[String:Any]]()
            card.emit = { events.append($0) }
            let field = try XCTUnwrap(card.subviews.compactMap { $0 as? NSTextField }.first { $0.isEditable })
            let buttons = card.subviews.compactMap { $0 as? NSButton }
            @MainActor func click(_ name: String) throws {
                let b = try XCTUnwrap(buttons.first { $0.title == name })
                XCTAssertFalse(b.isHidden)
                XCTAssertTrue(b.isEnabled)
                XCTAssertTrue(NSApp.sendAction(b.action!, to: b.target, from: b))
            }
            @MainActor func enter(_ goal: String) {
                field.stringValue = goal
                card.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
            }
            card.render(try message("ready"))
            enter("勾选 同步网格")
            try click("开始")
            XCTAssertEqual(events.last?["op"] as? String, "run")
            XCTAssertEqual(events.last?["mode"] as? String, "act")
            card.render(try message("approval"))
            XCTAssertTrue(buttons.allSatisfy { $0.keyEquivalent.isEmpty })
            XCTAssertTrue(card.control(field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:))))
            XCTAssertEqual(events.count, 1)
            try click("允许这一次")
            XCTAssertEqual(events.last?["allow"] as? Bool, true)
            XCTAssertTrue(buttons.filter { $0.title == "拒绝" || $0.title == "允许这一次" }.allSatisfy { !$0.isEnabled })
            card.render(try message("approval"))
            try click("拒绝")
            XCTAssertEqual(events.last?["allow"] as? Bool, false)
            card.render(try message("working"))
            XCTAssertTrue(field.isHidden)
            try click("改指令")
            XCTAssertFalse(field.isHidden)
            let mode = try XCTUnwrap(card.subviews.compactMap { $0 as? NSSegmentedControl }.first)
            mode.selectedSegment = 1
            enter("查看当前状态")
            try click("替换")
            XCTAssertEqual(events.last?["op"] as? String, "replace")
            XCTAssertEqual(events.last?["mode"] as? String, "read")
            card.render(try message("working"))
            try click("停止")
            XCTAssertEqual(events.last?["op"] as? String, "stop")
            var hidden = false
            card.dismiss = { hidden = true }
            try click("收起")
            XCTAssertTrue(hidden)
            try click("退出")
            XCTAssertEqual(events.last?["op"] as? String, "quit")
            XCTAssertFalse(window.isVisible)
        }
    }

    func testReflowAndDraftDuringApproval() async throws {
        try await MainActor.run {
            for width: CGFloat in [336, 424, 425, 520] {
                let (window, card) = panel(width)
                defer { window.close() }
                let buttons = card.subviews.compactMap { $0 as? NSButton }
                let field = try XCTUnwrap(card.subviews.compactMap { $0 as? NSTextField }.first { $0.isEditable })
                let text = try XCTUnwrap(card.subviews.compactMap { $0 as? NSScrollView }.first?.documentView as? NSTextView)
                var events = [[String:Any]]()
                card.emit = { events.append($0) }
                @MainActor func click(_ title: String) throws {
                    let button = try XCTUnwrap(buttons.first { $0.title == title })
                    XCTAssertFalse(button.isHidden)
                    XCTAssertTrue(button.isEnabled)
                    XCTAssertTrue(NSApp.sendAction(button.action!, to: button.target, from: button))
                }
                @MainActor func checkPositions() {
                    let visible = card.subviews.filter { !$0.isHidden }
                    for (i, v) in visible.enumerated() {
                        XCTAssertTrue(card.bounds.contains(v.frame))
                        XCTAssertTrue(visible.dropFirst(i + 1).allSatisfy { !$0.frame.intersects(v.frame) })
                    }
                    XCTAssertFalse(window.isVisible)
                }
                checkPositions()
                XCTAssertEqual(card.bounds.height, DeskCard.compactHeight)
                let help = "可输入单步指令，或用「自主：」描述目标。\n流程窗口标记 @local.example「文档设置」"
                card.render(try message("ready", text: help))
                let compact = card.bounds.height
                XCTAssertLessThan(compact, 160)
                XCTAssertTrue(text.string.contains("DeepSeek"))
                XCTAssertFalse(text.string.contains("@local.example"))
                try click("帮助")
                checkPositions()
                XCTAssertGreaterThan(card.bounds.height, compact)
                XCTAssertTrue(text.string.contains(help))
                try click("帮助")
                XCTAssertEqual(card.bounds.height, compact)
                field.stringValue = "/stop"
                card.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
                checkPositions()
                XCTAssertGreaterThan(card.bounds.height, compact)
                field.stringValue = "勾选 同步网格"
                card.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
                XCTAssertEqual(card.bounds.height, compact)
                try click("开始")
                card.render(try message("working", text: "正在核对控件"))
                checkPositions()
                XCTAssertTrue(field.isHidden)
                XCTAssertLessThan(card.bounds.height, compact)
                card.render(try message("approval"))
                checkPositions()
                XCTAssertTrue(text.string.contains("原指令  勾选 同步网格"))
                XCTAssertTrue(text.string.contains("文档设置"))
                try click("改指令")
                field.stringValue = "取消勾选 标尺"
                card.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
                card.render(try message("working"))
                card.render(try message("approval", text: "勾选 “标尺”"))
                checkPositions()
                XCTAssertFalse(field.isHidden)
                XCTAssertEqual(field.stringValue, "取消勾选 标尺")
                XCTAssertTrue(text.string.contains("勾选 “标尺”"))
                XCTAssertEqual(events.count, 1)
                try click("替换")
                XCTAssertEqual(events.last?["op"] as? String, "replace")
                XCTAssertEqual(events.last?["goal"] as? String, "取消勾选 标尺")
                card.opening()
                checkPositions()
                XCTAssertTrue(field.stringValue.isEmpty)
                XCTAssertFalse(buttons.contains { $0.title == "允许这一次" && !$0.isHidden })
            }
        }
    }

    func testPanelStaysOnScreenWhileGrowing() async {
        await MainActor.run {
            let screen = NSRect(x: -1280, y: 40, width: 1280, height: 720)
            var frame = NSRect(x: -940, y: 600, width: 520, height: 80)
            let grown = DeskCard.resized(frame, height: 322, in: screen)
            XCTAssertEqual(grown.maxY, frame.maxY)
            XCTAssertEqual(grown.minX, frame.minX)
            frame.origin = NSPoint(x: -330, y: 55)
            let clamped = DeskCard.resized(frame, height: 322, in: screen)
            XCTAssertTrue(screen.contains(clamped))
            XCTAssertEqual(clamped.minY, screen.minY)
        }
    }

    func testGlassKeepsControlsReachableAndRespectsAccessibility() async throws {
        try await MainActor.run {
            for width: CGFloat in [336, 520] {
                let (window, card) = panel(width)
                defer { window.close() }
                let surface = try XCTUnwrap(window.contentView as? DeskGlass)
                let backdrop = try XCTUnwrap(surface.subviews.compactMap { $0 as? NSVisualEffectView }.first)
                XCTAssertEqual(backdrop.blendingMode, .behindWindow)
                #if compiler(>=6.2)
                if #available(macOS 26.0, *) {
                    let glass = try XCTUnwrap(surface.subviews.compactMap { $0 as? NSGlassEffectView }.first)
                    XCTAssertTrue(glass.contentView === card)
                }
                #endif
                @MainActor func checkControls() {
                    surface.layoutSubtreeIfNeeded()
                    let lens = surface.bounds.insetBy(dx: DeskGlass.margin, dy: DeskGlass.margin)
                    XCTAssertEqual(surface.convert(card.bounds, from: card), lens)
                    XCTAssertEqual(card.bounds.width, width)
                    for control in card.subviews.compactMap({ $0 as? NSControl }) where !control.isHidden {
                        if let field = control as? NSTextField, !field.isEditable { continue }
                        let center = NSPoint(x: control.bounds.midX, y: control.bounds.midY)
                        let point = control.convert(center, to: surface.superview)
                        let hit = surface.hitTest(point)
                        XCTAssertTrue(hit === control || hit?.isDescendant(of: control) == true)
                    }
                }
                surface.adapt(solid: false, motion: true)
                card.render(try message("ready"))
                checkControls()
                card.render(try message("working"))
                checkControls()
                let stroke = try XCTUnwrap(surface.layer?.sublayers?.first { $0.animation(forKey: "sweep") != nil })
                XCTAssertFalse(stroke.isHidden)
                surface.adapt(solid: false, motion: false)
                XCTAssertTrue(stroke.isHidden)
                XCTAssertNil(stroke.animation(forKey: "sweep"))
                XCTAssertFalse(backdrop.isHidden)
                surface.adapt(solid: true, motion: true)
                XCTAssertTrue(card.solidBackground)
                XCTAssertTrue(backdrop.isHidden)
                XCTAssertTrue(stroke.isHidden)
                checkControls()
                surface.adapt(solid: false, motion: true)
                XCTAssertFalse(card.solidBackground)
                XCTAssertFalse(stroke.isHidden)
                card.render(try message("approval"))
                checkControls()
                XCTAssertTrue(stroke.isHidden)
                XCTAssertNil(stroke.animation(forKey: "sweep"))
                card.editInstruction()
                checkControls()
                card.opening()
                checkControls()
                XCTAssertFalse(window.isVisible)
            }
        }
    }

    func testCompactEditorShortcutDoesNotApprove() async throws {
        try await MainActor.run {
            let (window, card) = panel(520)
            defer { window.close() }
            var events = [[String:Any]]()
            card.emit = { events.append($0) }
            let field = try XCTUnwrap(card.subviews.compactMap { $0 as? NSTextField }.first { $0.isEditable })
            card.render(try message("ready"))
            card.render(try message("approval"))
            XCTAssertTrue(field.isHidden)
            XCTAssertTrue(window.firstResponder === card)
            let shortcut = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command,
                timestamp: 0, windowNumber: 0, context: nil, characters: "l", charactersIgnoringModifiers: "l",
                isARepeat: false, keyCode: 37))
            XCTAssertTrue(window.performKeyEquivalent(with: shortcut))
            XCTAssertFalse(field.isHidden)
            XCTAssertTrue(window.firstResponder === field.currentEditor())
            XCTAssertTrue(card.control(field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:))))
            XCTAssertTrue(events.isEmpty)
            XCTAssertFalse(window.isVisible)
        }
    }

    func testPracticeExamplesDoNotSubmitOrReplaceADraft() async throws {
        try await MainActor.run {
            let ready = try JSONDecoder().decode(DeskView.self, from: Data(
                #"{"kind":"view","phase":"ready","scope":"one","app":"Freedive 练习","title":"显示选项","message":"就绪","practice":true}"#.utf8))
            let done = try JSONDecoder().decode(DeskView.self, from: Data(
                #"{"kind":"view","phase":"result","scope":"two","app":"Freedive 练习","title":"显示选项","message":"已核验 2 项。","practice":true}"#.utf8))
            for width: CGFloat in [336, 520] {
                let (window, card) = panel(width)
                defer { window.close() }
                var events = [[String:Any]]()
                card.emit = { events.append($0) }
                let field = try XCTUnwrap(card.subviews.compactMap { $0 as? NSTextField }.first { $0.isEditable })
                let mode = try XCTUnwrap(card.subviews.compactMap { $0 as? NSSegmentedControl }.first)
                let buttons = card.subviews.compactMap { $0 as? NSButton }
                let fill = try XCTUnwrap(buttons.first { $0.title == "填入示例" })
                let send = try XCTUnwrap(buttons.first { $0.title == "开始" })
                card.render(try message("ready", title: "显示选项"))
                XCTAssertTrue(fill.isHidden)
                card.render(ready)
                card.layoutSubtreeIfNeeded()
                XCTAssertFalse(fill.isHidden)
                XCTAssertTrue(fill.isEnabled)
                XCTAssertTrue(card.bounds.contains(fill.frame))
                XCTAssertTrue(card.subviews.allSatisfy { $0 === fill || $0.isHidden || !$0.frame.intersects(fill.frame) })
                let scroll = try XCTUnwrap(card.subviews.compactMap { $0 as? NSScrollView }.first)
                let text = try XCTUnwrap(scroll.documentView as? NSTextView)
                XCTAssertTrue(text.string.contains("勾选 网格 和 标尺"))
                XCTAssertFalse(text.string.contains("显示网格"))
                try preview(card, "example-\(Int(width))")
                XCTAssertTrue(NSApp.sendAction(fill.action!, to: fill.target, from: fill))
                XCTAssertEqual(field.stringValue, "勾选 网格 和 标尺")
                XCTAssertTrue(events.isEmpty)
                XCTAssertTrue(send.isEnabled)
                try preview(card, "filled-\(Int(width))")
                field.stringValue = "自己的草稿"
                card.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
                XCTAssertFalse(fill.isEnabled)
                XCTAssertTrue(NSApp.sendAction(fill.action!, to: fill.target, from: fill))
                XCTAssertEqual(field.stringValue, "自己的草稿")
                field.stringValue = ""
                card.render(done)
                XCTAssertTrue(fill.isHidden)
                mode.selectedSegment = 1
                XCTAssertTrue(NSApp.sendAction(mode.action!, to: mode.target, from: mode))
                XCTAssertFalse(fill.isHidden)
                XCTAssertTrue(NSApp.sendAction(fill.action!, to: fill.target, from: fill))
                XCTAssertEqual(field.stringValue, "哪些复选框已选中？")
                XCTAssertTrue(events.isEmpty)
                XCTAssertTrue(NSApp.sendAction(send.action!, to: send.target, from: send))
                XCTAssertEqual(events.count, 1)
                XCTAssertEqual(events[0]["mode"] as? String, "read")
                card.render(try message("approval"))
                XCTAssertTrue(fill.isHidden)
                XCTAssertTrue(NSApp.sendAction(fill.action!, to: fill.target, from: fill))
                XCTAssertTrue(field.stringValue.isEmpty)
                XCTAssertEqual(events.count, 1)
                XCTAssertFalse(window.isVisible)
            }
        }
    }

    func testPracticeWindowOffscreen() async throws {
        try await MainActor.run {
            let app = NSApplication.shared
            app.setActivationPolicy(.prohibited)
            let board = PracticeView(key: "Control+Option+Space")
            let window = NSPanel(contentRect: board.bounds, styleMask: [.borderless, .nonactivatingPanel],
                                 backing: .buffered, defer: true)
            window.isReleasedWhenClosed = false
            window.contentView = board
            defer { window.close() }
            let buttons = board.subviews.compactMap { $0 as? NSButton }
            XCTAssertEqual(buttons.map(\.title), ["网格","标尺","参考线"])
            XCTAssertTrue(buttons.allSatisfy { $0.state == .off })
            try preview(board, "practice-empty")
            // Compare the picture alone, excluding both the checkboxes and status.
            @MainActor func artwork() throws -> Data {
                let rect = NSRect(x: 0, y: 0, width: board.bounds.width, height: 186)
                let bitmap = try image(board, region: rect)
                let bytes = try XCTUnwrap(bitmap.bitmapData)
                return Data(bytes: bytes, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
            }
            let initial = try artwork()
            var layers: Set<Data> = [initial]
            for item in buttons {
                item.state = .on
                XCTAssertTrue(NSApp.sendAction(item.action!, to: item.target, from: item))
                let layer = try artwork()
                XCTAssertTrue(layers.insert(layer).inserted)
                item.state = .off
                XCTAssertTrue(NSApp.sendAction(item.action!, to: item.target, from: item))
                let restored = try artwork()
                XCTAssertTrue(initial == restored)
            }
            for item in board.subviews {
                XCTAssertTrue(board.bounds.contains(item.frame))
                if let label = item as? NSTextField {
                    XCTAssertLessThanOrEqual(label.intrinsicContentSize.width, label.frame.width)
                }
            }
            for b in buttons.prefix(2) {
                b.state = .on
                XCTAssertTrue(NSApp.sendAction(b.action!, to: b.target, from: b))
            }
            let status = try XCTUnwrap(board.subviews.first(where: { $0.identifier?.rawValue == "practice-selection" }) as? NSTextField)
            XCTAssertEqual(status.stringValue, "已选中   网格、标尺")
            try preview(board, "practice")
            let guides = buttons[2]
            guides.state = .on
            XCTAssertTrue(NSApp.sendAction(guides.action!, to: guides.target, from: guides))
            XCTAssertEqual(status.stringValue, "已选中   网格、标尺、参考线")
            try preview(board, "practice-guides")
            XCTAssertFalse(window.isVisible)
        }
    }

    func testReplayedSessionsOffscreen() async throws {
        guard let input = ProcessInfo.processInfo.environment["FREEDIVE_PANEL_REPLAY"] else {
            throw XCTSkip("Private background transcripts are optional")
        }
        let rows = try JSONDecoder().decode([[DeskView]].self, from: Data(contentsOf: URL(fileURLWithPath: input)))
        XCTAssertFalse(rows.isEmpty)
        try await MainActor.run {
            for width: CGFloat in [336, 520] {
                let (window, card) = panel(width)
                defer { window.close() }
                let buttons = card.subviews.compactMap { $0 as? NSButton }
                let allow = try XCTUnwrap(buttons.first { $0.title == "允许这一次" })
                let decline = try XCTUnwrap(buttons.first { $0.title == "拒绝" })
                let stop = try XCTUnwrap(buttons.first { $0.title == "停止" })
                let goal = try XCTUnwrap(card.subviews.compactMap { $0 as? NSTextField }.first { $0.isEditable })
                let scroll = try XCTUnwrap(card.subviews.compactMap { $0 as? NSScrollView }.first)
                let text = try XCTUnwrap(scroll.documentView as? NSTextView)
                var events = [[String:Any]]()
                card.emit = { events.append($0) }
                for run in rows {
                    card.opening()
                    XCTAssertTrue(goal.stringValue.isEmpty && !goal.isEnabled)
                    for item in run {
                        card.render(item)
                        card.layoutSubtreeIfNeeded()
                        XCTAssertEqual(allow.isHidden, !item.canAnswer)
                        XCTAssertEqual(decline.isHidden, !item.canAnswer)
                        XCTAssertEqual(stop.isHidden, !item.canReplace)
                        XCTAssertEqual(goal.isEnabled, item.canRun || item.canReplace)
                        if item.canAnswer {
                            XCTAssertTrue(text.string.contains(try XCTUnwrap(item.detail)))
                            XCTAssertTrue(text.string.contains(try XCTUnwrap(item.title)))
                            // Exercise the local target/action callbacks. This offscreen
                            // test has no connections to an SDK, model, stdin or IPC.
                            let before = events.count
                            XCTAssertTrue(NSApp.sendAction(allow.action!, to: allow.target, from: allow))
                            XCTAssertTrue(NSApp.sendAction(allow.action!, to: allow.target, from: allow))
                            XCTAssertEqual(events.count, before + 1)
                            XCTAssertEqual(events.last?["question"] as? String, item.question)
                            XCTAssertEqual(events.last?["task"] as? String, item.task)
                            XCTAssertEqual(events.last?["scope"] as? String, item.scope)
                        } else if [.result, .error, .working, .stopping].contains(item.phase) {
                            XCTAssertEqual(text.string, item.message)
                        }
                        XCTAssertFalse(window.isVisible)
                    }
                }
                XCTAssertEqual(events.count, rows.flatMap { $0 }.filter(\.canAnswer).count)
            }
        }
    }

    func testOffscreenLayout() async throws {
        try await MainActor.run {
            for width: CGFloat in [336, 520] {
                let (window, card) = panel(width)
                defer { window.close() }
                for phase in ["ready","approval","working","stopping","result","error"] {
                    let long = String(repeating: "当前窗口里有三个复选框，其中已勾选网格。", count: 22)
                    let label = String(repeating: "会议记录草稿 ", count: 12)
                    let text = phase == "result" ? long : phase == "error" ? "无法确认目标，请重新唤醒。" :
                        phase == "working" ? "第 1 步已派发，等待 NEXT 回执" :
                        phase == "stopping" ? "已停止后续操作，等待在途调用结束" :
                        "勾选 \"同步网格\"\n这是独立首步，后续规划失败也可能保留此操作。"
                    card.render(try message(phase, text: text, title: width == 336 ? label : "文档设置"))
                    card.layoutSubtreeIfNeeded()
                    let visible = card.subviews.filter { !$0.isHidden }
                    let buttons = visible.compactMap { $0 as? NSButton }
                    for item in visible {
                        XCTAssertTrue(card.bounds.contains(item.frame))
                        XCTAssertTrue(buttons.allSatisfy { $0 === item || !$0.frame.intersects(item.frame) })
                    }
                    for b in buttons {
                        XCTAssertLessThan((b.title as NSString).size(withAttributes: [.font:NSFont.systemFont(ofSize:13)]).width, b.frame.width)
                    }
                    try preview(card, "\(phase)-\(Int(width))")
                    let scroller = try XCTUnwrap(visible.compactMap { $0 as? NSScrollView }.first)
                    if phase == "result", let textView = scroller.documentView as? NSTextView {
                        textView.layoutManager?.ensureLayout(for: textView.textContainer!)
                        textView.scrollToEndOfDocument(nil)
                        XCTAssertGreaterThan(scroller.contentView.bounds.minY, 0)
                    }
                    XCTAssertFalse(window.isVisible)
                }
            }
        }
    }
}
