import AppKit

// Only the companion test process may launch this invisible, inert window.
// All changes are local to these widgets, including the popup's value setter.
final class Panel: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
guard isatty(STDIN_FILENO) == 0, CommandLine.arguments.count == 2,
      Bundle.main.bundleIdentifier == "local.freedive.P2Controls",
      Bundle.main.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true,
      ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only"
else { exit(61) }
let scenario = CommandLine.arguments[1]
let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(62) }

let gardenPanel = Panel(contentRect:NSRect(x:30,y:40,width:560,height:420),
    styleMask:[.titled,.closable,.miniaturizable,.resizable], backing:.buffered, defer:false)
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
// A non-key window otherwise looks like a dialog to AX.
gardenPanel.setAccessibilitySubrole(.standardWindow)
ChildGuard.install()

@MainActor class Editor: NSTextView {
    override func setAccessibilityValue(_ value: Any?) {
        ChildGuard.check("editor")
        guard window === gardenPanel, string.isEmpty, let text = value as? String,
              text == "Blue\nSea" else { ChildGuard.stop("unexpected-text","editor") }
        // Avoid the shared field editor and any request for focus.
        string = scenario == "wrong-text" ? text + "!" : text
        Log.changed("Editor",self)
    }
}

// An explicit disabled flag must take priority over a writable AXValue.
// The other scenarios use ordinary NSTextView attribute availability.
@MainActor final class DisabledEditor: Editor {
    override func isAccessibilityEnabled() -> Bool { false }
    override func isAccessibilitySelectorAllowed(_ selector: Selector) -> Bool {
        switch selector {
        case #selector(isAccessibilityEnabled), #selector(setAccessibilityValue(_:)): return true
        default: return super.isAccessibilitySelectorAllowed(selector)
        }
    }
}

// AXAllowedValues is an array of NSNumber in AppKit. Model a control that
// explicitly publishes these choices. There is no NSMenu to open, even by AX.
@MainActor final class SizePicker: NSView {
    var options: [NSNumber]? = [100,150,200]
    var current: NSNumber = 100
    override func accessibilityAllowedValues() -> [NSNumber]? { options }
    override func accessibilityValue() -> Any? { current }
    override func setAccessibilityValue(_ value: Any?) {
        ChildGuard.check("size")
        guard window === gardenPanel, self === sizePicker, let n = value as? NSNumber,
              n == 150, current == 100, options == [100,150,200]
        else { ChildGuard.stop("unexpected-option","size") }
        current = n
        Log.changed("Size",self)
    }
    override func isAccessibilitySelectorAllowed(_ selector: Selector) -> Bool {
        switch selector {
        case #selector(setAccessibilityValue(_:)): return true
        case #selector(accessibilityAllowedValues): return options != nil
        case #selector(accessibilityPerformPress), #selector(accessibilityPerformShowMenu): return false
        default: return super.isAccessibilitySelectorAllowed(selector)
        }
    }
}

@MainActor final class Actions: NSObject {
    @objc func color(_ sender: NSButton) {
        guard sender === red, sender.state == .on else { ChildGuard.stop("unexpected-radio","radio") }
        Log.changed("Red",sender)
    }
    @objc func tab(_ sender: NSButton) {
        guard sender === details, sender.state == .on else { ChildGuard.stop("unexpected-tab","tab") }
        Log.changed("Details",sender)
    }
    @objc func inspect(_ sender: NSButton) {
        guard sender === inspector, sidebar.superview == nil else { ChildGuard.stop("unexpected-button","inspector") }
        if scenario != "no-sidebar" { view.addSubview(sidebar) }
        if scenario == "late-editor" { view.addSubview(editor) }
        Log.changed("Inspector",sender)
    }
}
let view = gardenPanel.contentView!
let actions = Actions()
@MainActor func button(_ title:String, _ x:Int, _ selector:Selector) -> NSButton {
    let b = NSButton(radioButtonWithTitle:title,target:actions,action:selector)
    b.frame = NSRect(x:x,y:208,width:112,height:26)
    b.setAccessibilityIdentifier(title)
    b.setAccessibilityLabel(title)
    return b
}
let editorFrame = NSRect(x:26,y:260,width:450,height:120)
let editor = scenario == "disabled-editor" ? DisabledEditor(frame:editorFrame) : Editor(frame:editorFrame)
editor.isRichText = false
editor.isEditable = true
editor.allowsUndo = false
editor.isContinuousSpellCheckingEnabled = false
editor.isAutomaticTextReplacementEnabled = false
editor.setAccessibilityLabel("Editor")
editor.setAccessibilityIdentifier("editor")
if scenario == "occupied" { editor.string = "Private draft" }
var red = button("Red",26,#selector(Actions.color(_:)))
let details = button("Details",164,#selector(Actions.tab(_:)))
details.setAccessibilitySubrole(.init(rawValue:"AXTabButton"))
if scenario == "satisfied" { red.state = .on }
let sizePicker = SizePicker(frame:NSRect(x:26,y:144,width:126,height:34))
sizePicker.setAccessibilityElement(true)
sizePicker.setAccessibilityRole(.popUpButton)
sizePicker.setAccessibilityEnabled(true)
sizePicker.setAccessibilityLabel("Size")
sizePicker.setAccessibilityIdentifier("size")
if scenario == "duplicates" { sizePicker.options = [100,150,150] }
if scenario == "no-options" { sizePicker.options = nil }
let inspector = NSButton(title:"Inspector",target:actions,action:#selector(Actions.inspect(_:)))
inspector.frame = NSRect(x:172,y:144,width:118,height:34)
inspector.setAccessibilityIdentifier("inspector")
let sidebar = NSTextField(labelWithString:"Expanded")
sidebar.frame = NSRect(x:26,y:64,width:208,height:26)
sidebar.setAccessibilityLabel("Sidebar")
sidebar.setAccessibilityIdentifier("sidebar")
// A self-drawn surface can expose a buffer to its host without recording
// the screen. Its pixels never come from the compositor or any other app.
let canvas = NSImageView(frame:NSRect(x:0,y:0,width:128,height:80))
if scenario == "canvas" {
    canvas.setAccessibilityElement(false)
    gardenPanel.setContentSize(canvas.frame.size)
    view.addSubview(canvas)
} else {
    if scenario != "late-editor" { view.addSubview(editor) }
    for control in [red,details,sizePicker,inspector] as [NSView] { view.addSubview(control) }
}
@MainActor enum Log {
    static func canvasFrame(mark:Bool) {
        guard scenario == "canvas", canvas.window === gardenPanel else { ChildGuard.stop("canvas","scope") }
        var bytes = [UInt8](repeating:0,count:128*80*4)
        for i in stride(from:3,to:bytes.count,by:4) { bytes[i] = 255 }
        if mark {
            for i in 0..<(16*12) {
                let n = UInt8((i*79+i/17*31)%197)
                let j = 4*((15+i/16)*128+18+i%16)
                bytes[j] = n
                bytes[j+1] = 230-n
                bytes[j+2] = 160
            }
        }
        let data = Data(bytes)
        let bits = CGBitmapInfo.byteOrder32Little.union(CGBitmapInfo(rawValue:CGImageAlphaInfo.premultipliedFirst.rawValue))
        guard let source = CGDataProvider(data:data as CFData),
              let image = CGImage(width:128,height:80,bitsPerComponent:8,bitsPerPixel:32,bytesPerRow:512,
                                  space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:bits,provider:source,
                                  decode:nil,shouldInterpolate:false,intent:.defaultIntent) else {
            ChildGuard.stop("canvas","image")
        }
        canvas.image = NSImage(cgImage:image,size:canvas.frame.size)
        Log.send("frame",data.base64EncodedString())
    }
    static var count = 0
    static var invalidated = false
    static func send(_ kind:String, _ label:String = "") {
        ChildGuard.check(kind)
        let record:[String:Any] = [
            "kind":kind, "safe":true, "pid":getpid(), "actions":count, "label":label,
            "uptime":String(DispatchTime.now().uptimeNanoseconds),
            "state":["text":editor.string,"red":red.state == .on,"details":details.state == .on,
                     "size":sizePicker.current,"sidebar":sidebar.superview === view] as [String:Any]]
        var data = try! JSONSerialization.data(withJSONObject:record)
        data.append(10)
        FileHandle.standardOutput.write(data)
    }
    static func changed(_ name:String, _ sender:NSView) {
        guard sender.window === gardenPanel, !invalidated, count < 5 else { ChildGuard.stop("unexpected-write",name) }
        count += 1
        send("change",name)
        NSAccessibility.post(element:sender,notification:.valueChanged)
        NSAccessibility.post(element:gardenPanel,notification:.layoutChanged)
    }
    static func invalidate() {
        ChildGuard.check("invalidate")
        guard !invalidated else { ChildGuard.stop("repeated","invalidate") }
        invalidated = true
        switch scenario {
        case "replace" where count == 1 && details.state == .on:
            // Same label, same AX identifier and geometry, different AX object.
            let replacement = button("Red",26,#selector(Actions.color(_:)))
            view.replaceSubview(red,with:replacement)
            red = replacement
        case "options-change" where count == 0:
            // Preserve both the old value and the approved target.
            sizePicker.options = [100,150,250]
        case "rollback" where count == 1 && sidebar.superview === view:
            sidebar.removeFromSuperview()
        default: ChildGuard.stop("unexpected-command","invalidate")
        }
        NSAccessibility.post(element:gardenPanel,notification:.layoutChanged)
        send("invalidated")
    }
}

ChildGuard.check("launch")
gardenPanel.orderBack(nil)
ChildGuard.check("ordered")
Timer.scheduledTimer(withTimeInterval:0.25,repeats:true) { _ in
    MainActor.assumeIsolated { ChildGuard.check("timer") }
}
DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(250)) { Log.send("ready") }
DispatchQueue.global().async {
    while let command = readLine() {
        DispatchQueue.main.async {
            switch command {
            case "state": Log.send("state")
            case "mark", "blank": Log.canvasFrame(mark:command == "mark")
            case "invalidate": Log.invalidate()
            case "close": Log.send("closed"); exit(0)
            default: ChildGuard.stop("invalid-command","input")
            }
        }
    }
    DispatchQueue.main.async { exit(0) }
}
app.run()
