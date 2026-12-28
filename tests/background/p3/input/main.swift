import AppKit

// A non-key fixture has no shared field editor. A private NSTextView below
// provides real AppKit editing and notifications without taking focus.
final class Panel: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
guard isatty(STDIN_FILENO) == 0, CommandLine.arguments.count == 2,
      ["complete","no-effect","denied"].contains(CommandLine.arguments[1]),
      Bundle.main.bundleIdentifier == "local.freedive.P3Input",
      Bundle.main.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true,
      ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only"
else { exit(61) }
let scenario = CommandLine.arguments[1]
let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(62) }
let gardenPanel = Panel(contentRect:NSRect(x:30,y:40,width:460,height:240),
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

let collection = NSView(frame:NSRect(x:24,y:20,width:408,height:128))
collection.setAccessibilityElement(true)
collection.setAccessibilityRole(.list)
collection.setAccessibilityLabel("Projects")
collection.setAccessibilityIdentifier("projects")
gardenPanel.contentView!.addSubview(collection)
for (index,label) in ["FD-QA-27","Other"].enumerated() {
    let row = NSView(frame:NSRect(x:8,y:74-index*54,width:360,height:42))
    row.setAccessibilityElement(true)
    row.setAccessibilityRole(.group)
    row.setAccessibilityLabel(label)
    row.setAccessibilityIdentifier("row-" + String(index))
    row.setAccessibilityChildren([])
    collection.addSubview(row)
}
collection.setAccessibilityChildren(collection.subviews)
collection.setAccessibilityVisibleChildren(collection.subviews)

@MainActor final class Filter: NSTextField {
    let editor = NSTextView(frame:NSRect(x:0,y:0,width:400,height:30))
    private var actions = 0
    private var events = 0

    override func accessibilitySelectedTextRange() -> NSRange { editor.selectedRange() }
    override func accessibilitySelectedText() -> String? {
        (editor.string as NSString).substring(with:editor.selectedRange())
    }
    override func accessibilityNumberOfCharacters() -> Int { editor.string.utf16.count }
    override func isAccessibilitySelectorAllowed(_ selector:Selector) -> Bool {
        switch selector {
        case #selector(accessibilitySelectedTextRange), #selector(accessibilitySelectedText),
             #selector(accessibilityNumberOfCharacters), #selector(setAccessibilitySelectedText(_:)),
             #selector(setAccessibilityValue(_:)): return true
        default: return super.isAccessibilitySelectorAllowed(selector)
        }
    }
    override func setAccessibilityValue(_ value:Any?) {
        ChildGuard.stop("unexpected-value","filter")
    }
    override func setAccessibilitySelectedText(_ value:String?) {
        ChildGuard.check("insert")
        guard scenario != "denied", actions == 0, window === gardenPanel, let value,
              value == "FD-QA-27", stringValue.isEmpty, editor.string.isEmpty,
              editor.selectedRange() == NSRange(location:0,length:0)
        else { ChildGuard.stop("unexpected-insert","filter") }
        actions += 1
        editor.insertText(value,replacementRange:editor.selectedRange())
    }
    @objc func didEdit(_ notification:Notification) {
        ChildGuard.check("event")
        guard notification.object as? NSTextView === editor, actions == 1, events == 0,
              editor.string == "FD-QA-27" else { ChildGuard.stop("unexpected-event","filter") }
        events += 1
        stringValue = editor.string
        if scenario == "complete" {
            for row in collection.subviews where row.accessibilityLabel()?.contains(stringValue) != true {
                row.removeFromSuperview()
            }
            collection.setAccessibilityChildren(collection.subviews)
            collection.setAccessibilityVisibleChildren(collection.subviews)
            NSAccessibility.post(element:collection,notification:.layoutChanged)
        }
        NSAccessibility.post(element:self,notification:.valueChanged)
        emit("change")
    }
    func emit(_ kind:String) {
        ChildGuard.check(kind)
        let row:[String:Any] = ["kind":kind,"pid":getpid(),"safe":true,"actions":actions,
            "events":events,"value":editor.string,"rows":collection.subviews.compactMap { $0.accessibilityLabel() },
            "uptime":String(DispatchTime.now().uptimeNanoseconds)]
        var data = try! JSONSerialization.data(withJSONObject:row)
        data.append(10)
        FileHandle.standardOutput.write(data)
    }
}
let field = Filter(frame:NSRect(x:24,y:156,width:408,height:30))
field.setAccessibilityLabel("Filter Projects")
field.setAccessibilityIdentifier("filter")
field.isEditable = true
field.isSelectable = true
field.editor.isRichText = false
field.editor.isAutomaticTextReplacementEnabled = false
field.editor.isAutomaticDashSubstitutionEnabled = false
field.editor.isContinuousSpellCheckingEnabled = false
NotificationCenter.default.addObserver(field,selector:#selector(Filter.didEdit(_:)),
    name:NSText.didChangeNotification,object:field.editor)
gardenPanel.contentView!.addSubview(field)
ChildGuard.check("launch")
gardenPanel.orderBack(nil)
ChildGuard.check("ordered")
Timer.scheduledTimer(withTimeInterval:0.25,repeats:true) { _ in
    MainActor.assumeIsolated { ChildGuard.check("timer") }
}
DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(250)) { field.emit("ready") }
DispatchQueue.global().async {
    while let command = readLine() {
        DispatchQueue.main.async {
            switch command {
            case "state": field.emit("state")
            case "close": field.emit("closed"); exit(0)
            default: ChildGuard.stop("invalid-command","input")
            }
        }
    }
    DispatchQueue.main.async { exit(0) }
}
app.run()
