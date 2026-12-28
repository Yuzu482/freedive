import AppKit
import Dispatch

// Both test applications use the same title and a fresh window. Their
// only shared data is a selection and a receipt in this runner's fixture.
// Never follow a filename from AX, stdin, the host or an external profile.
let identifier = Bundle.main.bundleIdentifier ?? ""
guard CommandLine.arguments.count == 1,
      ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only",
      Bundle.main.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true,
      ["local.freedive.P8Shelf","local.freedive.P8Reader"].contains(identifier)
else { exit(62) }
let shelf = identifier == "local.freedive.P8Shelf"
let home = Bundle.main.bundleURL.deletingLastPathComponent()
guard home.lastPathComponent.hasPrefix("freedive-p8-ax-") else { exit(63) }
let directory = home.appendingPathComponent("samples", isDirectory:true)
let docs = ["Pine.txt","Cedar.txt"]
let selection = directory.appendingPathComponent("selection")
let receipt = directory.appendingPathComponent("receipt")
let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(64) }
final class TestWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
let gardenPanel = TestWindow(contentRect:NSRect(x:20,y:20,width:480,height:280),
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

let view = gardenPanel.contentView!
let captions = shelf ? ["Locate","Record"] : ["Open Note","Inspect"]
let indicators = shelf ? ["Located","Recorded"] : ["Loaded","Repeated"]
var buttons = [NSButton]()
var flags = [NSButton]()
var retired: NSButton?
var changes = [String]()
var selected = ""
var document = ""
var mutation = ""

@MainActor enum Fixture {
    static func report(_ kind:String) {
        ChildGuard.check(kind)
        let info:[String:Any] = ["kind":kind,"safe":true,"pid":getpid(),"bundle":identifier,
            "window":gardenPanel.windowNumber,"changes":changes,"flags":flags.map { $0.state == .on },
            "file":selected,"mutation":mutation,"uptime":String(DispatchTime.now().uptimeNanoseconds)]
        var bytes = try! JSONSerialization.data(withJSONObject:info)
        bytes.append(10)
        FileHandle.standardOutput.write(bytes)
    }

    static func act(_ index:Int) throws -> Bool {
        switch (shelf,index) {
        case (true,0):
            // Locate the most recently edited text sample. The runner changes
            // which one is newer and independently checks the selected file.
            let dates = try docs.map {
                try directory.appendingPathComponent($0).resourceValues(forKeys:[.contentModificationDateKey])
                    .contentModificationDate
            }
            guard let a=dates[0], let b=dates[1], a != b else { ChildGuard.stop("samples","locate") }
            selected = docs[a>b ? 0 : 1]
            try selected.write(to:selection, atomically:true, encoding:.utf8)
        case (false,0):
            selected = try String(contentsOf:selection, encoding:.utf8)
            guard docs.contains(selected) else { ChildGuard.stop("samples","selection") }
            document = try String(contentsOf:directory.appendingPathComponent(selected), encoding:.utf8)
            guard !document.isEmpty else { ChildGuard.stop("samples","empty") }
        case (false,1):
            let lines = document.split(separator:"\n")
            if Set(lines).count == lines.count { return false }
            try selected.write(to:receipt, atomically:true, encoding:.utf8)
        case (true,1):
            let checked = try String(contentsOf:receipt, encoding:.utf8)
            guard checked == selected else { ChildGuard.stop("samples","receipt") }
        default: ChildGuard.stop("unknown","action")
        }
        return true
    }
}

@MainActor final class Handler:NSObject {
    @objc func press(_ sender:NSButton) {
        ChildGuard.check("press")
        let i = changes.count
        guard mutation.isEmpty, i < buttons.count, sender === buttons[i], sender.window === gardenPanel,
              sender.title == captions[i], flags[i].state == .off else { ChildGuard.stop("wrong-target","press") }
        do {
            if try Fixture.act(i) {
                flags[i].state = .on
                NSAccessibility.post(element:flags[i],notification:.valueChanged)
            }
        } catch { ChildGuard.stop("file","press") }
        changes.append(captions[i])
        NSAccessibility.post(element:gardenPanel,notification:.layoutChanged)
        Fixture.report("change")
    }
}
let handler = Handler()
@MainActor func button(_ i:Int) -> NSButton {
    let b = NSButton(title:captions[i],target:handler,action:#selector(Handler.press(_:)))
    b.setAccessibilityIdentifier("action-\(i)")
    b.frame = NSRect(x:24,y:202-54*i,width:168,height:34)
    view.addSubview(b)
    return b
}
for i in 0..<2 {
    buttons.append(button(i))
    let flag = NSButton(checkboxWithTitle:indicators[i],target:nil,action:nil)
    flag.frame = NSRect(x:224,y:202-54*i,width:192,height:34)
    flag.setAccessibilityIdentifier("marker-\(i)")
    flag.state = .off
    view.addSubview(flag)
    flags.append(flag)
}

extension Fixture {
    static func handle(_ command:String) {
        ChildGuard.check("command")
        switch command {
        case "state": Fixture.report("state")
        case "close":
            Fixture.report("closed")
            gardenPanel.orderOut(nil)
            exit(0)
        default:
            guard !shelf, mutation.isEmpty, changes.isEmpty else { ChildGuard.stop("unexpected","mutation") }
            mutation = command
            switch command {
            case "panel":
                let layer=NSView(frame:NSRect(x:20,y:15,width:330,height:82))
                layer.setAccessibilityElement(true)
                layer.setAccessibilityRole(.sheet)
                layer.setAccessibilityLabel("Unexpected")
                layer.setAccessibilityIdentifier("unexpected-panel")
                layer.setAccessibilityChildren([])
                view.addSubview(layer)
            case "replace":
                // Same caption, geometry, enabled state and AX identifier. Keep
                // the retired object alive to prevent object-address recycling.
                retired = buttons[0]
                buttons[0].removeFromSuperview()
                buttons[0] = button(0)
            case "window":
                gardenPanel.setAccessibilitySubrole(.dialog)
            default: ChildGuard.stop("unknown","command")
            }
            NSAccessibility.post(element:gardenPanel,notification:.layoutChanged)
            Fixture.report("changed")
        }
    }
}

ChildGuard.check("startup")
gardenPanel.orderBack(nil)
gardenPanel.displayIfNeeded()
DispatchQueue.main.asyncAfter(deadline:.now()+0.25) {
    guard gardenPanel.windowNumber>0 else { ChildGuard.stop("window","order") }
    Fixture.report("ready")
}
Timer.scheduledTimer(withTimeInterval:0.25,repeats:true) { _ in
    MainActor.assumeIsolated { ChildGuard.check("monitor") }
}
Timer.scheduledTimer(withTimeInterval:30,repeats:false) { _ in
    MainActor.assumeIsolated { ChildGuard.stop("time","timeout") }
}
DispatchQueue.global().async {
    while let line=readLine() {
        DispatchQueue.main.async { Fixture.handle(line) }
    }
    DispatchQueue.main.async { exit(0) }
}
app.run()
