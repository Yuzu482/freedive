import AppKit

// No global event source, accessibility action, focus change or screen capture.
// Only the owner of the inherited input pipe can talk to this test window.
final class Panel: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
guard isatty(STDIN_FILENO) == 0, CommandLine.arguments.count == 2,
      Bundle.main.bundleIdentifier == "local.freedive.P4Canvas",
      Bundle.main.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true,
      ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only"
else { exit(61) }
let scenario = CommandLine.arguments[1]
guard ["positive","delayed","denied","double","shift","ineffective","rollback","satisfied","expired",
       "ax-present","ax-added","ax-readback","repaint","revoked"].contains(scenario)
else { exit(62) }
let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(63) }

let gardenPanel = Panel(contentRect:NSRect(x:30,y:40,width:280,height:168),
    styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
gardenPanel.alphaValue = 0
gardenPanel.isOpaque = false
gardenPanel.backgroundColor = .clear
gardenPanel.hasShadow = false
gardenPanel.animationBehavior = .none
gardenPanel.ignoresMouseEvents = true
gardenPanel.isExcludedFromWindowsMenu = true
gardenPanel.isReleasedWhenClosed = false
gardenPanel.hidesOnDeactivate = false
gardenPanel.collectionBehavior = [.transient,.ignoresCycle,.stationary]
gardenPanel.title = "Garden"
gardenPanel.setAccessibilitySubrole(.standardWindow)
ChildGuard.install()

struct Request: Decodable {
    let command: String
    let pid: Int32
    let number: Int
    let window: String
    let epoch: String
    let id: String?
    let x, y: Double?
}

@MainActor final class Canvas: NSView {
    // Only the child knows the per-instance hit location. The host requests
    // a search area. The child never advertises the location to the matcher.
    private var button = NSRect(x:Int.random(in:54...86),y:Int.random(in:92...104),width:16,height:16)
    private let marker = NSRect(x:196,y:44,width:16,height:16)
    private var active = scenario == "satisfied"
    private var shifted = false
    private var requested = false
    private var downs = 0, ups = 0, sequence = 0, observations = 0
    private var token: String?
    private let epoch = UUID().uuidString
    private var surface: FreediveCanvasSurface?
    private var grant: Request?
    private var capturedAt: UInt64 = 0
    private var sending = false
    private var clickPoint: NSPoint?
    private var control: NSButton?

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func shouldDelayWindowOrdering(for event: NSEvent) -> Bool { true }

    // A real, enabled AX sibling outside both glyphs. The drawing surface is
    // unchanged, so only the window's native preflight can veto the capture.
    func addControl() {
        ChildGuard.check("control")
        guard control == nil, let view = gardenPanel.contentView, window === gardenPanel,
              (!requested && downs == 0 && ups == 0 &&
                ((scenario == "ax-present" && sequence == 0 && token == nil) ||
                 (scenario == "ax-added" && sequence == 2 && token != nil))) ||
              (scenario == "ax-readback" && sequence == 5 && requested && downs == 1 && ups == 1)
        else { ChildGuard.stop("control-state","control") }
        let details = NSButton(title:"Details",target:self,action:#selector(unexpectedPress(_:)))
        details.frame = NSRect(x:154,y:86,width:108,height:34)
        details.isEnabled = true
        details.setAccessibilityIdentifier("details")
        view.addSubview(details)
        guard details.window === gardenPanel, details.isEnabled, !details.isHiddenOrHasHiddenAncestor
        else { ChildGuard.stop("missing-control","control") }
        control = details
    }

    @objc private func unexpectedPress(_ sender:NSButton) {
        ChildGuard.stop("unexpected-control-press","control")
    }

    private func stamp(_ rect:NSRect, _ kind:Int, _ context:CGContext) {
        for i in 0..<256 {
            let n = CGFloat(20 + (i*79 + (i/17)*31)%201)
            let (b,g,r):(CGFloat,CGFloat,CGFloat)
            switch kind {
            case 0: (b,g,r) = (n,250-n,54)
            case 1: (b,g,r) = (200,n,245-n)
            default: (b,g,r) = (245-n,55,n)
            }
            context.setFillColor(red:r/255,green:g/255,blue:b/255,alpha:1)
            context.fill(CGRect(x:rect.minX + CGFloat(i%16),y:rect.maxY - CGFloat(i/16) - 1,width:1,height:1))
        }
    }

    override func draw(_ dirtyRect:NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { ChildGuard.stop("drawing","draw") }
        context.setShouldAntialias(false)
        context.setFillColor(gray:0.42,alpha:1)
        context.fill(bounds)
        stamp(button,0,context)
        if scenario == "double" { stamp(button.offsetBy(dx:84,dy:0),0,context) }
        stamp(marker,active ? 2 : 1,context)
    }

    // Render this same NSView into a one-pixel-per-point, private window
    // buffer. Its title bar is blank. No other window or desktop is read.
    private func render() -> Data {
        let width = Int(gardenPanel.frame.width), height = Int(gardenPanel.frame.height)
        let bits = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let context = CGContext(data:nil,width:width,height:height,bitsPerComponent:8,
                bytesPerRow:width*4,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:bits),
              let memory = context.data else { ChildGuard.stop("bitmap","render") }
        context.setFillColor(gray:0.55,alpha:1)
        context.fill(CGRect(origin:.zero,size:gardenPanel.frame.size))
        let position = convert(bounds,to:nil)
        context.translateBy(x:position.minX,y:position.minY)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext:context,flipped:false)
        draw(bounds)
        NSGraphicsContext.restoreGraphicsState()
        context.flush()
        return Data(bytes:memory,count:4*width*height)
    }

    func emit(_ kind:String, _ pixels:Data? = nil) {
        ChildGuard.check(kind)
        var result:[String:Any] = [
            "kind":kind,"safe":true,"pid":getpid(),"number":gardenPanel.windowNumber,"epoch":epoch,
            "seq":sequence,"width":Int(gardenPanel.frame.width),"height":Int(gardenPanel.frame.height),
            "uptime":String(DispatchTime.now().uptimeNanoseconds)
        ]
        if let pixels {
            result["pixels"] = pixels.base64EncodedString()
            result["at"] = String(capturedAt)
        } else {
            result["downs"] = downs
            result["ups"] = ups
            result["active"] = active
            if let point = clickPoint {
                result["x"] = point.x
                result["y"] = gardenPanel.frame.height - point.y
            }
        }
        var data = try! JSONSerialization.data(withJSONObject:result)
        data.append(10)
        FileHandle.standardOutput.write(data)
    }

    func capture() {
        ChildGuard.check("capture")
        guard token != nil, window === gardenPanel, sequence < 16, control == nil
        else { ChildGuard.stop("binding","capture") }
        sequence += 1
        if ups > 0 {
            observations += 1
            // Exercise a late effect and a transient first positive read.
            if observations == 2 {
                if scenario == "delayed" { active = true }
                if scenario == "rollback" { active = false }
                needsDisplay = true
            }
        }
        guard let frame = surface?.capture(render:{ render() }), frame.seq == sequence
        else { ChildGuard.stop("frame","capture") }
        capturedAt = frame.at
        // The pixels are already correct. A new AX control appearing before
        // the frame returns must still invalidate this second result sample.
        if scenario == "ax-readback" && sequence == 5 { addControl() }
        emit("frame",frame.pixels)
    }

    private func verifyEvent(_ event:NSEvent, _ kind:NSEvent.EventType) {
        ChildGuard.check("pointer")
        guard sending, event.window === gardenPanel, window === gardenPanel, event.type == kind,
              event.windowNumber == gardenPanel.windowNumber, event.clickCount == 1,
              event.locationInWindow == clickPoint, button.contains(convert(event.locationInWindow,from:nil))
        else { ChildGuard.stop("unexpected-event","pointer") }
    }

    override func mouseDown(with event:NSEvent) {
        verifyEvent(event,.leftMouseDown)
        guard downs == 0 && ups == 0 else { ChildGuard.stop("repeat","down") }
        downs += 1
        emit("down")
    }

    override func mouseUp(with event:NSEvent) {
        verifyEvent(event,.leftMouseUp)
        guard downs == 1 && ups == 0 else { ChildGuard.stop("repeat","up") }
        ups += 1
        if ["positive","rollback","ax-readback"].contains(scenario) { active = true }
        needsDisplay = true
        emit("up")
    }

    func command(_ text:String) {
        ChildGuard.check("command")
        switch text {
        case "state": emit("state")
        case "frame": capture()
        case "close": surface?.invalidate(); emit("closed"); exit(0)
        case "add-control": addControl(); emit("added")
        case "move":
            guard scenario == "shift", !shifted, sequence == 2, !requested else { ChildGuard.stop("move","command") }
            shifted = true
            button.origin.x += 1
            needsDisplay = true
            emit("moved")
        default:
            guard let request = try? JSONDecoder().decode(Request.self,from:Data(text.utf8)),
                  request.pid == getpid(), request.number == gardenPanel.windowNumber,
                  request.epoch == epoch, window === gardenPanel else { ChildGuard.stop("scope","command") }
            if request.command == "bind" {
                guard token == nil, sequence == 0, !request.window.isEmpty else { ChildGuard.stop("rebind","command") }
                surface = FreediveCanvasSurface(view:self,token:request.window,epoch:epoch)
                guard surface != nil else { ChildGuard.stop("binding","init") }
                token = request.window
                emit("bound")
                return
            }
            if request.command == "grant" {
                guard grant == nil, !requested, sequence == 2, request.window == token,
                      let id = request.id, UUID(uuidString:id) != nil,
                      request.x?.isFinite == true, request.y?.isFinite == true
                else { ChildGuard.stop("grant","command") }
                grant = request
                emit("granted")
                return
            }
            guard request.command == "press", !requested, let surface, control == nil,
                  request.window == token, sequence == 3, !active, !shifted, downs == 0, ups == 0,
                  let press = try? JSONDecoder().decode(FreediveCanvasSurface.Press.self,from:Data(text.utf8)),
                  UUID(uuidString:press.id) != nil, press.seq == sequence, press.at == String(capturedAt)
            else { ChildGuard.stop("invalid-press","command") }
            requested = true
            // The independent oracle checks where the SDK chose to click.
            let point = NSPoint(x:press.x,y:gardenPanel.frame.height-press.y)
            guard convert(point,from:nil) == NSPoint(x:button.midX,y:button.midY)
            else { ChildGuard.stop("miss","command") }
            clickPoint = point
            if scenario == "repaint" { button.origin.x += 1 }
            sending = true
            let verdict = surface.press(press,authorized:{
                ChildGuard.check("grant")
                return scenario != "revoked" && self.window === gardenPanel && self.control == nil &&
                    self.grant?.id == press.id && self.grant?.x == press.x && self.grant?.y == press.y
            },render:{ render() })
            sending = false
            if ["expired","repaint","revoked"].contains(scenario) {
                guard downs == 0, ups == 0, verdict == (scenario == "expired" ? .expired : .refused)
                else { ChildGuard.stop("expected-refusal","command") }
                // The adverse condition may go away, but the opportunity is spent.
                if scenario == "repaint" { button.origin.x -= 1 }
                guard surface.press(press,authorized:{ true },render:{ render() }) == .refused,
                      downs == 0, ups == 0 else { ChildGuard.stop("replay","command") }
                emit(scenario == "expired" ? "expired" : "refused")
                return
            }
            guard verdict == .sent else { ChildGuard.stop("unexpected-refusal","command") }
            guard downs == 1, ups == 1 else { ChildGuard.stop("not-delivered","command") }
            emit("receipt")
        }
    }
}

let canvas = Canvas(frame:gardenPanel.contentView!.bounds)
canvas.setAccessibilityElement(false)
gardenPanel.contentView!.addSubview(canvas)
if scenario == "ax-present" { canvas.addControl() }
ChildGuard.check("launch")
gardenPanel.orderBack(nil)
ChildGuard.check("ordered")
Timer.scheduledTimer(withTimeInterval:0.25,repeats:true) { _ in
    MainActor.assumeIsolated { ChildGuard.check("timer") }
}
DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(250)) { canvas.emit("ready") }
DispatchQueue.global().async {
    while let command = readLine() {
        DispatchQueue.main.async { canvas.command(command) }
    }
    DispatchQueue.main.async { exit(0) }
}
app.run()
