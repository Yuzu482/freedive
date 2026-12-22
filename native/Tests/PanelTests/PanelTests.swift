import XCTest
import AppKit
import PresenceCore
@testable import Freedive

final class PanelTests: XCTestCase {
    @MainActor
    private func panel(_ width: CGFloat) -> (NSWindow, DeskCard) {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let card = DeskCard(width: width)
        let window = NSPanel(contentRect: card.bounds, styleMask: [.borderless, .nonactivatingPanel],
                             backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.contentView = card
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
                if let folder = ProcessInfo.processInfo.environment["FREEDIVE_PANEL_PREVIEWS"] {
                    let image = try XCTUnwrap(card.bitmapImageRepForCachingDisplay(in: card.bounds))
                    card.cacheDisplay(in: card.bounds, to: image)
                    let data = try XCTUnwrap(image.representation(using: .png, properties: [:]))
                    try data.write(to: URL(fileURLWithPath: folder).appendingPathComponent("example-\(Int(width)).png"))
                }
                XCTAssertTrue(NSApp.sendAction(fill.action!, to: fill.target, from: fill))
                XCTAssertEqual(field.stringValue, "勾选 网格 和 标尺")
                XCTAssertTrue(events.isEmpty)
                XCTAssertTrue(send.isEnabled)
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
            if let folder = ProcessInfo.processInfo.environment["FREEDIVE_PANEL_PREVIEWS"] {
                let image = try XCTUnwrap(board.bitmapImageRepForCachingDisplay(in: board.bounds))
                board.cacheDisplay(in: board.bounds, to: image)
                let data = try XCTUnwrap(image.representation(using: .png, properties: [:]))
                try data.write(to: URL(fileURLWithPath: folder).appendingPathComponent("practice.png"))
            }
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
                    if let folder = ProcessInfo.processInfo.environment["FREEDIVE_PANEL_PREVIEWS"] {
                        let image = try XCTUnwrap(card.bitmapImageRepForCachingDisplay(in: card.bounds))
                        card.cacheDisplay(in: card.bounds, to: image)
                        let data = try XCTUnwrap(image.representation(using: .png, properties: [:]))
                        try data.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(phase)-\(Int(width)).png"))
                    }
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
