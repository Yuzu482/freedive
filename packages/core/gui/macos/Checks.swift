import AppKit

// Foundation only. Neither self-test mode registers a shortcut, contacts a
// provider, creates a window or enumerates a single running application.
func selfTest() throws {
    var session = Session()
    var lines = Lines()
    let greeting = #"{"type":"ready"}"# + "\n"
    for byte in greeting.utf8 { try lines.parse(Data([byte]), onLine: { try session.receive($0) }) }
    guard session.phase == .select, session.list(-1) == nil, session.list(51)?["pid"] as? Int == 51 else {
        throw HostError.protocolError
    }
    try session.receive(Data(#"{"type":"windows","pid":51,"windows":[{"window":"w1","title":"示例"}]}"#.utf8))
    guard session.bind(-1) == nil, session.bind(0)?["window"] as? String == "w1" else { throw HostError.protocolError }
    var stale = session
    do {
        try stale.receive(Data(#"{"type":"bound","pid":51,"window":"w2","title":"示例","practice":false}"#.utf8))
        throw HostError.resources
    } catch HostError.protocolError {}
    try session.receive(Data(#"{"type":"bound","pid":51,"window":"w1","title":"示例","practice":false}"#.utf8))
    let model: Command = ["provider":"ollama", "model":"test"]
    guard session.submit("a\nb", model:nil, reviewer:nil) == nil,
          session.submit("勾选网格", model:model, reviewer:model)?["reviewer"] != nil else { throw HostError.protocolError }
    let ask = Data(#"{"type":"approval","id":"one","kind":"action","step":1,"detail":"勾选网格"}"#.utf8)
    try session.receive(ask)
    guard session.answer("other", allow:true) == nil else { throw HostError.protocolError }
    var stopped = session
    guard stopped.stop() != nil, stopped.answer("one", allow:true) == nil else { throw HostError.protocolError }
    var withdrawn = session
    try withdrawn.receive(Data(#"{"type":"withdraw","id":"one"}"#.utf8))
    guard withdrawn.answer("one", allow:true) == nil,
          session.answer("one", allow:false)?["allow"] as? Bool == false,
          session.answer("one", allow:true) == nil, session.release() != nil else { throw HostError.protocolError }
    try session.receive(ask)
    try session.receive(Data(#"{"type":"released","message":"结果未确认"}"#.utf8))
    guard session.problem, session.question == nil, session.binding == nil, session.list(nil) != nil else {
        throw HostError.protocolError
    }
    try session.receive(Data(#"{"type":"bound","pid":42,"window":"p","title":"离线练习","practice":true}"#.utf8))
    guard let command = session.submit("练习", model:model, reviewer:model), command.count == 2 else {
        throw HostError.protocolError
    }
}

@MainActor
func exercise() throws -> Never {
    let host = HostPipe()
    var session = Session()
    var rejected = false
    var complete = false
    host.receive = { line in
        try session.receive(line)
        let event = try JSONSerialization.jsonObject(with: line) as? Command
        switch event?["type"] as? String {
        case "ready":
            guard let command = session.list(nil) else { throw HostError.protocolError }
            host.send(command)
        case "bound":
            guard let target = session.binding, target.practice, let example = target.example,
                  let command = session.submit(example, model:nil, reviewer:nil) else { throw HostError.protocolError }
            host.send(command)
        case "approval":
            guard !rejected, let q = session.question, q.kind == "action",
                  let command = session.answer(q.id, allow:false) else { throw HostError.protocolError }
            rejected = true
            host.send(command)
        case "result":
            guard rejected, event?["status"] as? String == "denied", event?["dispatched"] as? Int == 0 else {
                throw HostError.protocolError
            }
            complete = true
            host.quit()
        default: break
        }
    }
    host.disconnected = {
        guard complete else { exit(1) }
        print(#"{"ok":true,"platform":"darwin","status":"denied","dispatched":0}"#)
        exit(0)
    }
    try host.launch()
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { host.close() }
    dispatchMain()
}

// Draw real AppKit controls in a never-ordered, offscreen panel using only
// synthetic practice events. No desktop capture or window enumeration.
@MainActor
func renderPreview(in folder: URL) throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let card = DeskCard(preview: true)
    card.setShortcut("⌥ 空格")
    let panel = AssistantPanel(card)
    defer { panel.close() }
    var sent: Command?
    card.emit = { sent = $0 }
    func click(_ title: String) throws {
        guard let button = card.subviews.compactMap({ $0 as? DeskButton }).first(where: {
            $0.title == title && !$0.isHidden && $0.isEnabled
        }), let action = button.action, NSApp.sendAction(action, to:button.target, from:button) else {
            throw HostError.preview
        }
    }
    func capture(_ name: String) throws {
        guard !panel.isVisible, let glass = panel.contentView else { throw HostError.preview }
        glass.layoutSubtreeIfNeeded()
        let rect = glass.bounds
        guard let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(rect.width * 2),
            pixelsHigh: Int(rect.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
            throw HostError.preview
        }
        image.size = rect.size
        glass.cacheDisplay(in: rect, to: image)
        guard let png = image.representation(using: .png, properties: [:]) else { throw HostError.preview }
        try png.write(to: folder.appendingPathComponent(name + ".png"), options: .atomic)
    }
    try card.receive(Data(#"{"type":"ready"}"#.utf8))
    try card.receive(Data(#"{"type":"bound","pid":42,"window":"p","title":"Freedive · 练习文档","practice":true,"goal":"先勾选网格和标尺，然后在标题中输入“海风”，再点击预览"}"#.utf8))
    try click("填入示例")
    panel.makeFirstResponder(card)
    try capture("practice")
    try click("开始")
    guard sent?["type"] as? String == "submit", sent?.count == 2 else { throw HostError.preview }
    try card.receive(Data(#"{"type":"approval","id":"demo","kind":"action","step":1,"detail":"勾选「网格」"}"#.utf8))
    try capture("approval")
    try card.receive(Data(#"{"type":"withdraw","id":"demo"}"#.utf8))
    try card.receive(Data(#"{"type":"result","status":"denied","dispatched":0,"receipts":0,"verified":0,"message":"审批未通过，已停止。"}"#.utf8))
    try click("模型")
    try capture("models")
    card.releaseTarget()
    guard sent?["type"] as? String == "release" else { throw HostError.preview }
    try card.receive(Data(#"{"type":"released"}"#.utf8))
    func choose() throws {
        guard let menu = card.subviews.compactMap({ $0 as? NSPopUpButton }).first(where: { !$0.isHidden }),
              menu.numberOfItems >= 2, let action = menu.action else { throw HostError.preview }
        menu.selectItem(at: 1)
        guard NSApp.sendAction(action, to: menu.target, from: menu) else { throw HostError.preview }
    }
    try choose()
    try capture("apps")
    try click("读取窗口标题")
    guard sent?["type"] as? String == "list", sent?["pid"] as? Int == 217 else { throw HostError.preview }
    try card.receive(Data(#"{"type":"windows","pid":217,"windows":[{"window":"demo","title":"海风 · 文档设置"}]}"#.utf8))
    try choose()
    try capture("windows")
    try click("授权读取控件")
    guard sent?["type"] as? String == "bind", sent?["window"] as? String == "demo" else { throw HostError.preview }
}
