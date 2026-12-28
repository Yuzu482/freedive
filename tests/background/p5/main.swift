import AppKit
import QuartzCore

// Standalone target. No SDK, input command, screenshot, or exported pixels.
// Only normal AppKit mouse callbacks can change the indicator to on.
guard isatty(STDIN_FILENO) == 0, CommandLine.arguments.count == 2,
      Bundle.main.bundleIdentifier == "local.freedive.P5Surface",
      Bundle.main.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true,
      ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only"
else { exit(61) }
let scenario = CommandLine.arguments[1]
let adaptive = ["adaptive-ax-change","adaptive","adaptive-denied","adaptive-structure","adaptive-near","adaptive-partial"].contains(scenario)
let moving = ["animation","caret","repaint","mixed","moving-denied","adaptive","adaptive-denied"].contains(scenario)
let duringApproval = ["near-button","near-result","late-copy","wide-redraw","scattered","adaptive-structure","adaptive-near"].contains(scenario)
guard moving || duringApproval || adaptive ||
      ["positive","denied","shift","ineffective","rollback","double","toggle","wrong-window","overlay","dim","post-near"].contains(scenario)
else { exit(62) }
let parent = getppid()
let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard parent > 1, app.activationPolicy() == .prohibited, !app.isActive else { exit(63) }

final class Panel: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ rect:NSRect,to screen:NSScreen?) -> NSRect { rect }
}

// All monitors, including those to the right of the main screen. Order the
// window at zero alpha first, in case the compositor adjusts its position.
let displays = NSScreen.screens.map(\.frame)
guard let right = displays.map(\.maxX).max(), let base = displays.first, right.isFinite else { exit(64) }
let content = NSRect(x:ceil(right)+256,y:floor(base.minY)+40,width:scenario == "toggle" ? 800 : 280,height:scenario == "toggle" ? 600 : 168)
let style: NSWindow.StyleMask = [.titled,.closable,.miniaturizable,.resizable]
guard content.maxX < 32767, displays.allSatisfy({ !$0.intersects(content) }) else { exit(65) }
let gardenPanel = Panel(contentRect:content,styleMask:style,backing:.buffered,defer:false)
gardenPanel.alphaValue = 0
gardenPanel.animationBehavior = .none
gardenPanel.ignoresMouseEvents = true
gardenPanel.isMovable = false
gardenPanel.isRestorable = false
gardenPanel.isReleasedWhenClosed = false
gardenPanel.isExcludedFromWindowsMenu = true
gardenPanel.hidesOnDeactivate = false
gardenPanel.hasShadow = false
gardenPanel.tabbingMode = .disallowed
gardenPanel.collectionBehavior = [.stationary,.transient,.ignoresCycle]
gardenPanel.colorSpace = .sRGB
gardenPanel.title = "Garden"
gardenPanel.setAccessibilitySubrole(.standardWindow)

// AppKit may constrain the initial rect even for a custom NSWindow.
// Move the still invisible, unordered window, then check the actual frame.
gardenPanel.setFrameOrigin(content.origin)
let placement = gardenPanel.frame
guard placement.minX >= content.minX else { exit(66) }
guard placement.width == content.width else { exit(69) }
guard gardenPanel.contentView?.bounds.size == content.size else { exit(70) }

@MainActor func send(_ row:[String:Any]) {
    var data = try! JSONSerialization.data(withJSONObject:row)
    data.append(10)
    FileHandle.standardOutput.write(data)
}

let number = gardenPanel.windowNumber
@MainActor enum Safety {
    static func stop(_ reason:String) -> Never {
        gardenPanel.alphaValue = 0
        send(["kind":"stop","safe":false,"pid":getpid(),"reason":reason])
        exit(68)
    }

    static func check() {
        guard getppid() == parent, app.activationPolicy() == .prohibited, !app.isActive,
              !NSRunningApplication.current.isActive, !gardenPanel.isKeyWindow, !gardenPanel.isMainWindow,
              gardenPanel.ignoresMouseEvents, gardenPanel.title == "Garden",
              number > 0, gardenPanel.windowNumber == number else { stop("identity") }
        guard gardenPanel.frame == placement, !NSScreen.screens.isEmpty,
              NSScreen.screens.allSatisfy({ !$0.frame.intersects(gardenPanel.frame) }) else { stop("display") }
    }
}

// Keep a second window unordered until the overlay case reaches approval.
// As with the main window it can never become key or cover a real display.
@MainActor func floatPanel() -> Panel? {
    guard scenario == "overlay" else { return nil }
    let at = NSPoint(x:placement.minX+40,y:placement.minY+76)
    let panel = Panel(contentRect:NSRect(origin:at,size:NSSize(width:104,height:60)),
        styleMask:.borderless,backing:.buffered,defer:false)
    panel.alphaValue = 0
    panel.animationBehavior = .none
    panel.ignoresMouseEvents = true
    panel.isMovable = false
    panel.isRestorable = false
    panel.hasShadow = false
    panel.level = .floating
    panel.setFrameOrigin(at)
    guard placement.contains(panel.frame) else { Safety.stop("panel") }
    return panel
}

@MainActor final class Canvas: NSView {
    private var button = NSRect(x:Int.random(in:54...86),y:Int.random(in:92...104),width:16,height:16)
    private let lamp = NSRect(x:196,y:44,width:16,height:16)
    private var downs = 0, ups = 0
    private var active = false, moved = false
    private var drawnIndicator = false
    private var cover:Panel?
    private var interfered = false, paintedInterference = false
    private let animates = ["animation","mixed","moving-denied","adaptive","adaptive-denied"].contains(scenario)
    private let blinks = ["caret","mixed","adaptive"].contains(scenario)
    private let redraws = ["repaint","mixed","adaptive"].contains(scenario)
    private let strip = NSRect(x:136,y:96,width:56,height:16)
    private let caret = NSRect(x:246,y:119,width:2,height:18)
    private let tile = NSRect(x:45,y:22,width:36,height:16)
    private var tick = 0
    private var paints = [0,0,0], painted = [-1,-1,-1]

    override func acceptsFirstMouse(for event:NSEvent?) -> Bool { true }
    override func shouldDelayWindowOrdering(for event:NSEvent) -> Bool { true }

    func emit(_ kind:String) {
        Safety.check()
        guard window === gardenPanel, gardenPanel.isVisible, gardenPanel.alphaValue == 1 else { Safety.stop("window") }
        var row:[String:Any] = ["kind":kind,"safe":true,"pid":getpid(),"number":number,
              "width":Int(placement.width),"height":Int(placement.height),
              "downs":downs,"ups":ups,"active":active,
              "uptime":String(DispatchTime.now().uptimeNanoseconds)]
        if moving { row["paints"] = paints }
        if adaptive { row["indicator"] = drawnIndicator }
        if duringApproval || scenario == "post-near" { row["interference"] = paintedInterference }
        send(row)
    }

    // Updates are driven by the child's own clock, independently of reads
    // and approvals. Counters advance on a changed draw, never on a tick.
    func startMotion() {
        guard moving else { return }
        Timer.scheduledTimer(withTimeInterval:0.02,repeats:true) { _ in
            MainActor.assumeIsolated { self.advance() }
        }
    }

    private func advance() {
        Safety.check()
        tick += 1
        if animates { setNeedsDisplay(strip) }
        if blinks && tick % (adaptive ? 2 : 4) == 0 { setNeedsDisplay(caret) }
        if redraws { setNeedsDisplay(tile) }
        gardenPanel.displayIfNeeded()
        CATransaction.flush()
    }

    private func countPaint(_ index:Int,_ value:Int) {
        if painted[index] != value {
            paints[index] += 1
            painted[index] = value
        }
    }

    private func drawMotion(_ ctx:CGContext,_ dirtyRect:NSRect) {
        if animates && dirtyRect.intersects(strip) {
            let x = tick % 47
            ctx.setFillColor(gray:adaptive ? 0.46 : 0.9,alpha:1)
            ctx.fill(NSRect(x:strip.minX+CGFloat(x),y:strip.minY,width:adaptive ? 3 : 10,height:strip.height))
            countPaint(0,x)
        }
        if blinks && dirtyRect.intersects(caret) {
            let visible = (tick/(adaptive ? 2 : 4)) % 2
            if visible == 1 {
                ctx.setFillColor(gray:0.95,alpha:1)
                ctx.fill(caret)
            }
            countPaint(1,visible)
        }
        if redraws && dirtyRect.intersects(tile) {
            let shade = adaptive ? 20 + (tick*3) % 5 : (tick*17) % 61
            ctx.setFillColor(gray:CGFloat(20+shade)/100,alpha:1)
            ctx.fill(adaptive ? NSRect(x:tile.minX,y:tile.minY,width:10,height:10) : tile)
            countPaint(2,shade)
        }
    }

    override func draw(_ dirtyRect:NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { Safety.stop("draw") }
        ctx.setShouldAntialias(false)
        ctx.setFillColor(gray:0.42,alpha:1)
        ctx.fill(bounds)
        func glyph(_ rect:NSRect,_ kind:Int, reversed:Bool = false) {
            for i in 0..<256 {
                let j = reversed ? 255-i : i
                let n = CGFloat(20 + (j*79 + (j/17)*31)%201)
                let (b,g,r):(CGFloat,CGFloat,CGFloat)
                switch kind {
                case 0: (b,g,r) = (n,250-n,54)
                case 1: (b,g,r) = (200,n,245-n)
                case 2: (b,g,r) = (245-n,55,n)
                case 3: (b,g,r) = (n,38,250-n)
                default: (b,g,r) = (floor((245-n)/4)+60,74,floor(n/4)+60)
                }
                ctx.setFillColor(red:r/255,green:g/255,blue:b/255,alpha:1)
                ctx.fill(CGRect(x:rect.minX+CGFloat(i%16),y:rect.maxY-CGFloat(i/16)-1,width:1,height:1))
            }
        }
        if moving { drawMotion(ctx,dirtyRect) }
        if dirtyRect.intersects(button) { glyph(button,["toggle","dim"].contains(scenario) && active ? 3 : 0,reversed:adaptive && active) }
        if scenario == "double" { glyph(button.offsetBy(dx:84,dy:0),0) }
        if dirtyRect.intersects(lamp) {
            if adaptive {
                drawnIndicator = active && scenario != "adaptive-partial"
                glyph(lamp,1,reversed:drawnIndicator)
            }
            else { glyph(lamp,active ? (scenario == "dim" ? 4 : 2) : 1) }
        }
        if interfered {
            ctx.setFillColor(gray:0.91,alpha:1)
            switch scenario {
            case "adaptive-structure": ctx.fill(NSRect(x:160,y:22,width:16,height:14))
            case "near-button","near-result","post-near","adaptive-near":
                // Outside P5's three-pixel border but within the eight-pixel guard.
                let box = scenario == "near-result" ? lamp : button
                ctx.fill(NSRect(x:box.maxX+4,y:box.minY+2,width:2,height:12))
            case "late-copy": glyph(NSRect(x:236,y:92,width:16,height:16),0)
            case "wide-redraw": ctx.fill(NSRect(x:12,y:12,width:150,height:50))
            case "scattered":
                // Few pixels, many dirty tiles. Avoid both guarded areas.
                for x in stride(from:8,to:276,by:16) {
                    for y in stride(from:8,to:164,by:16) {
                        let dot = NSRect(x:x,y:y,width:1,height:1)
                        if ![button,lamp].contains(where:{ $0.insetBy(dx:-10,dy:-10).intersects(dot) }) {
                            ctx.fill(dot)
                        }
                    }
                }
            default: Safety.stop("unexpected-paint")
            }
            paintedInterference = true
        }
    }

    func repaint() {
        Safety.check()
        needsDisplay = true
        gardenPanel.display()
        CATransaction.flush()
    }

    private func verify(_ event:NSEvent, _ type:NSEvent.EventType) {
        Safety.check()
        guard event.type == type, event.window === gardenPanel, event.windowNumber == number,
              event.clickCount == 1, button.contains(convert(event.locationInWindow,from:nil)),
              (moving && !["moving-denied","adaptive-denied"].contains(scenario)) || scenario == "adaptive-partial" ||
              ["positive","ineffective","rollback","toggle","dim","post-near"].contains(scenario) else { Safety.stop("unexpected-input") }
    }

    override func mouseDown(with event:NSEvent) {
        verify(event,.leftMouseDown)
        guard downs == 0, ups == 0 else { Safety.stop("repeat-down") }
        downs += 1
        emit("down")
    }

    override func mouseUp(with event:NSEvent) {
        verify(event,.leftMouseUp)
        guard downs == 1, ups == 0 else { Safety.stop("repeat-up") }
        ups += 1
        active = scenario != "ineffective"
        if scenario == "post-near" { interfered = true }
        repaint()
        emit("up")
        if scenario == "rollback" {
            DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(30)) {
                self.active = false
                self.repaint()
            }
        }
    }

    func command(_ line:String) {
        switch line {
        case "state": emit("state")
        case "close": emit("closed"); exit(0)
#if FREEDIVE_TEST_PASSIVE_GROUP
        case "change-role":
            guard scenario == "adaptive-ax-change", !interfered, downs == 0, ups == 0 else { Safety.stop("role") }
            interfered = true
            setAccessibilityRole(.button)
            guard accessibilityRole() == .button else { Safety.stop("unchanged") }
            emit("role-changed")
#endif
        case "interfere":
            guard duringApproval, !interfered, downs == 0, ups == 0 else { Safety.stop("interfere") }
            interfered = true
            repaint()
            DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(70)) { self.emit("changed") }
        case "cover":
            guard cover == nil, let overlay = floatPanel(), !overlay.isVisible, downs == 0, ups == 0 else { Safety.stop("cover") }
            cover = overlay
            Safety.check()
            overlay.orderBack(nil)
            guard placement.contains(overlay.frame), overlay.isVisible, !overlay.isKeyWindow
            else { Safety.stop("cover-position") }
            overlay.alphaValue = 1
            CATransaction.flush()
            DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(70)) { self.emit("covered") }
        case "move":
            guard scenario == "shift", !moved, downs == 0, ups == 0 else { Safety.stop("move") }
            moved = true
            button.origin.x += 2
            repaint()
            DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(70)) { self.emit("moved") }
        default: Safety.stop("unsupported")
        }
    }
}

for event in [NSApplication.didBecomeActiveNotification,NSWindow.didBecomeKeyNotification,
              NSWindow.didBecomeMainNotification,NSApplication.didChangeScreenParametersNotification,
              NSWindow.willMoveNotification,NSWindow.didMoveNotification,NSWindow.didResizeNotification] {
    let layout = [NSWindow.willMoveNotification,NSWindow.didMoveNotification,NSWindow.didResizeNotification]
    NotificationCenter.default.addObserver(forName:event,object:layout.contains(event) ? gardenPanel : nil,queue:.main) { _ in
        MainActor.assumeIsolated { Safety.stop("interrupted") }
    }
}
let canvas = Canvas(frame:gardenPanel.contentView!.bounds)
#if FREEDIVE_TEST_PASSIVE_GROUP
// Add one real, passive AX child. The button and status lamp remain
// purely drawn pixels. The target exposes no AX action for either one.
canvas.setAccessibilityElement(true)
canvas.setAccessibilityRole(.group)
canvas.setAccessibilityChildren([])
#else
canvas.setAccessibilityElement(false)
#endif
gardenPanel.contentView!.addSubview(canvas)
Safety.check()
gardenPanel.orderBack(nil)
Safety.check()
DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(200)) {
    Safety.check()
    guard gardenPanel.isVisible else { Safety.stop("ordering") }
    gardenPanel.alphaValue = 1
    canvas.repaint()
    canvas.startMotion()
    DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(250)) { canvas.emit("ready") }
}
Timer.scheduledTimer(withTimeInterval:0.1,repeats:true) { _ in MainActor.assumeIsolated { Safety.check() } }
DispatchQueue.global().async {
    while let line = readLine() { DispatchQueue.main.async { canvas.command(line) } }
    DispatchQueue.main.async { exit(0) }
}
app.run()
