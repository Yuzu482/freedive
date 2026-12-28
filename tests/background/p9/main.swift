import AppKit
import Dispatch

// Private background-only targets with identical titles and controls.
// No model, file access, global input, permission requests or focus changes.
let identifier = Bundle.main.bundleIdentifier ?? ""
guard CommandLine.arguments.count == 1,
      ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only",
      Bundle.main.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true,
      Bundle.main.bundleURL.deletingLastPathComponent().lastPathComponent.hasPrefix("freedive-p9-ax-"),
      ["local.freedive.P9First","local.freedive.P9Second"].contains(identifier)
else { exit(62) }

let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(64) }
final class TestWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
let gardenPanel = TestWindow(contentRect:NSRect(x:20,y:20,width:440,height:190),
    styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
gardenPanel.setAccessibilitySubrole(.standardWindow)
gardenPanel.alphaValue = 0
gardenPanel.isOpaque = false
gardenPanel.backgroundColor = .clear
gardenPanel.hasShadow = false
gardenPanel.animationBehavior = .none
gardenPanel.ignoresMouseEvents = true
gardenPanel.isExcludedFromWindowsMenu = true
gardenPanel.collectionBehavior = [.transient,.ignoresCycle,.stationary]
gardenPanel.hidesOnDeactivate = false
gardenPanel.isReleasedWhenClosed = false
gardenPanel.title = "Garden"
ChildGuard.install()

let labels = ["Grid","Rulers"]
var boxes = [NSButton]()
var changed = [String]()
var visit = 0

@MainActor final class Handler:NSObject {
    // Only actual button callbacks enter this trace. Fixture preparation
    // occurs before a new session opens and never calls an action.
    @objc func check(_ sender:NSButton) {
        ChildGuard.check("check")
        guard visit>0, boxes.contains(where:{ $0 === sender }),
              sender.window === gardenPanel, sender.state == .on,
              labels.contains(sender.title), !changed.contains(sender.title)
        else { ChildGuard.stop("unexpected-checkbox","check") }
        changed.append(sender.title)
        NSAccessibility.post(element:sender,notification:.valueChanged)
        report("change")
    }

    func report(_ kind:String) {
        ChildGuard.check(kind)
        let info:[String:Any] = ["kind":kind,"safe":true,"pid":getpid(),"bundle":identifier,
            "window":gardenPanel.windowNumber,"visit":visit,"changes":changed,
            "flags":boxes.map { $0.state == .on },"uptime":String(DispatchTime.now().uptimeNanoseconds)]
        var bytes = try! JSONSerialization.data(withJSONObject:info)
        bytes.append(10)
        FileHandle.standardOutput.write(bytes)
    }

    func handle(_ command:String) {
        ChildGuard.check("command")
        switch command {
        case "reset":
            // Replace controls and reverse their display order across visits.
            // Every transition starts with exactly the same two unchecked items.
            visit += 1
            changed = []
            for box in boxes { box.removeFromSuperview() }
            boxes = []
            for (i,label) in labels.enumerated() {
                let box = NSButton(checkboxWithTitle:label,target:self,action:#selector(Handler.check(_:)))
                box.frame = NSRect(x:24,y:100-48*((i+visit)%2),width:180,height:34)
                box.setAccessibilityIdentifier("marker-\(visit)-\(i)")
                box.state = .off
                gardenPanel.contentView!.addSubview(box)
                boxes.append(box)
            }
            gardenPanel.displayIfNeeded()
            NSAccessibility.post(element:gardenPanel,notification:.layoutChanged)
            report("reset")
        case "state": report("state")
        case "close":
            report("closed")
            gardenPanel.orderOut(nil)
            exit(0)
        default: ChildGuard.stop("unexpected","command")
        }
    }
}
let handler = Handler()
ChildGuard.check("startup")
gardenPanel.orderBack(nil)
gardenPanel.displayIfNeeded()
DispatchQueue.main.asyncAfter(deadline:.now()+0.25) {
    guard gardenPanel.windowNumber>0 else { ChildGuard.stop("window","order") }
    handler.report("ready")
}
Timer.scheduledTimer(withTimeInterval:0.25,repeats:true) { _ in
    MainActor.assumeIsolated { ChildGuard.check("monitor") }
}
Timer.scheduledTimer(withTimeInterval:30,repeats:false) { _ in
    MainActor.assumeIsolated { ChildGuard.stop("time","timeout") }
}
DispatchQueue.global().async {
    while let line=readLine() {
        DispatchQueue.main.async { handler.handle(line) }
    }
    DispatchQueue.main.async { exit(0) }
}
app.run()
