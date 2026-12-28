import AppKit
import Dispatch

// A disposable background-only AppKit application. It has no way to type,
// move the pointer, activate another process, or read another application.
#if SDK_DESKTOP_PROOF
// Use an actual NSWindow with the same no-focus and transparency guards.
typealias TestWindowBase = NSWindow
let fixtureMask: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
#else
typealias TestWindowBase = NSPanel
let fixtureMask: NSWindow.StyleMask = [.titled, .nonactivatingPanel]
#endif
final class Panel: TestWindowBase {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
#if NAVIGATION_PROOF
// Handle only a real key event addressed to this disposable process.
final class FixtureApplication: NSApplication {
    override func sendEvent(_ event: NSEvent) {
        if CommandLine.arguments.last == "find", event.type == .keyDown,
           event.modifierFlags.contains(.command), event.charactersIgnoringModifiers == "f",
           windows.first is Panel {
            guard Log.safe(), count == 0 else { Log.stop("unexpected-key") }
            let field = NSTextField(frame:NSRect(x:24,y:40,width:240,height:26))
            configure(field,"Search")
            Log.changed("Caption",field)
            return
        }
        super.sendEvent(event)
    }
}
let app = FixtureApplication.shared
#else
let app = NSApplication.shared
#endif
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(61) }
#if BUTTON_PROOF
guard Bundle.main.object(forInfoDictionaryKey: "LSBackgroundOnly") as? Bool == true,
      Bundle.main.object(forInfoDictionaryKey: "LSUIElement") == nil else { exit(61) }
#endif
guard ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only" else { exit(62) }
guard Bundle.main.bundleIdentifier == "local.freedive.Meadow" else { exit(63) }
guard CommandLine.arguments.count == 3, CommandLine.arguments[1] == "mixed" else { exit(64) }
let scenario=CommandLine.arguments[2]
let size=NSSize(width: 600,height: 490)
let gardenPanel = Panel(contentRect: NSRect(origin: NSPoint(x: 30, y: 40), size: size),
                  styleMask: fixtureMask, backing: .buffered, defer: false)
gardenPanel.alphaValue = 0
gardenPanel.level = .normal
gardenPanel.isOpaque = false
gardenPanel.backgroundColor = .clear
#if SDK_DESKTOP_PROOF
// AppKit infers AXDialog from a window that cannot become main. Model a
// document window explicitly. Never relax the driver's dialog exclusion.
if scenario != "dialog" { gardenPanel.setAccessibilitySubrole(.standardWindow) }
#else
gardenPanel.isFloatingPanel = false
#endif
gardenPanel.hasShadow = false
gardenPanel.animationBehavior = .none
gardenPanel.ignoresMouseEvents = true
gardenPanel.isExcludedFromWindowsMenu = true
gardenPanel.collectionBehavior = [.transient, .ignoresCycle, .stationary]
gardenPanel.hidesOnDeactivate = false
gardenPanel.isReleasedWhenClosed = false
gardenPanel.title = "Garden"
#if RESIDENT_PROOF
ChildGuard.install()
#endif
let view = gardenPanel.contentView!
#if SDK_DESKTOP_PROOF
let sidebar = NSTextField(labelWithString:"Collapsed")
if scenario == "sidebar" {
    sidebar.frame = NSRect(x:28,y:160,width:204,height:24)
    sidebar.setAccessibilityLabel("Sidebar")
    sidebar.setAccessibilityIdentifier("sidebar-result")
    view.addSubview(sidebar)
}
// Native, read-only accessibility regions in the transparent child. Keep
// widget state separate from the host's candidate and verdict calculations.
let collection = NSView(frame:NSRect(x:24,y:40,width:408,height:128))
let isList = scenario.hasPrefix("filter-")
let isTable = scenario == "selection"
let regionRows = ["Blue 海","Green"].enumerated().map { index, label in
    let row = NSView(frame:NSRect(x:8,y:74-index*54,width:360,height:42))
    row.setAccessibilityElement(true)
    row.setAccessibilityRole(isTable ? .row : .group)
    row.setAccessibilityLabel(label)
    row.setAccessibilityIdentifier("row-" + String(index))
    row.setAccessibilityChildren([])
    return row
}
@MainActor enum ResultScene {
    static func updateRows(_ rows: [NSView], selected: Int? = nil) {
        for row in collection.subviews where !rows.contains(row) { row.removeFromSuperview() }
        for row in rows where row.superview == nil { collection.addSubview(row) }
        collection.setAccessibilityChildren(rows)
        if let i=selected {
            for (j,row) in rows.enumerated() { row.setAccessibilitySelected(j == i) }
            collection.setAccessibilityRows(rows)
            collection.setAccessibilityVisibleRows(rows)
            collection.setAccessibilitySelectedRows([rows[i]])
        } else {
            collection.setAccessibilityVisibleChildren(rows)
        }
        NSAccessibility.post(element:collection,notification:.layoutChanged)
    }
}
if isList || isTable {
    collection.setAccessibilityElement(true)
    collection.setAccessibilityRole(isTable ? .table : .list)
    collection.setAccessibilityLabel("Results")
    collection.setAccessibilityIdentifier("result-region")
    view.addSubview(collection)
    ResultScene.updateRows(regionRows,selected:isTable ? 1 : nil)
}
#endif
// All state is synthetic. Expose a real native text setter and physical
// AppKit button actions. The in-window sheet never becomes a separate window.
var count = 0
var active: NSView?
var commands = [String:NSButton]()
var indicators = [String:NSButton]()
#if BUTTON_PAIR_PROOF
let labels = ["Outline","Guides","Caption","Review","Back","Outline Copy","Caption Copy","Back Copy","Reviewed"]
#else
let labels = ["Outline","Guides","Caption","Review","Back","Outline Copy","Caption Copy","Back Copy"]
#endif
@MainActor final class Draft:NSTextField {
    override func setAccessibilityValue(_ value: Any?) {
        guard Log.safe(), window === gardenPanel, active == nil,
              let s=value as? String, stringValue.isEmpty, !s.isEmpty, s.count<80 else { Log.stop("bad-text") }
        // A non-key panel has no field editor. Implement the native AX setter
        // against the control's actual text storage. Never request focus.
        stringValue = scenario == "wrong-text" ? s+"!" : s
        #if SDK_DESKTOP_PROOF
        if isList {
            guard s == "Blue 海" && count == 0 else { Log.stop("unexpected-filter") }
            switch scenario {
            case "filter-hit", "filter-rollback": ResultScene.updateRows([regionRows[0]])
            case "filter-wrong": ResultScene.updateRows([regionRows[1]])
            case "filter-silent": break
            default: Log.stop("unexpected-scenario")
            }
        }
        #endif
        Log.changed("Caption",self)
    }
}
var caption = Draft(frame:NSRect(x:28,y:305,width:220,height:30))
@MainActor enum Log {
    static func safe() -> Bool {
        #if RESIDENT_PROOF
        ChildGuard.check("state")
        #endif
        return !app.isActive && !NSRunningApplication.current.isActive && !gardenPanel.isKeyWindow &&
            !gardenPanel.isMainWindow && gardenPanel.ignoresMouseEvents &&
            gardenPanel.alphaValue == 0 && app.activationPolicy() == .prohibited
    }
    static func send(_ kind:String,_ extra:[String:Any]=[:]) {
        var row=extra
        row["kind"]=kind
        row["safe"]=safe()
        row["actions"]=count
        row["states"]=indicators.filter{$0.value.state == .on}.map{$0.key}.sorted()
        row["text"]=caption.stringValue
        #if SDK_DESKTOP_PROOF
        if scenario == "sidebar" { row["sidebar"] = sidebar.stringValue }
        if isList || isTable {
            row["members"] = regionRows.indices.filter { regionRows[$0].superview === collection }
            // Only table rows expose AXSelected. Querying it on group rows
            // inside an AXValue setter can make AppKit return -25205 even
            // though the text and list have already changed.
            if isTable {
                row["selection"] = regionRows.indices.filter { regionRows[$0].isAccessibilitySelected() }
            }
        }
        #endif
        row["sheet"]=active?.accessibilityLabel() ?? ""
        #if BUTTON_PROOF
        row["direct"] = (commands["Outline"] as? ToggleButton)?.on ?? false
        row["scene"] = commands.values.filter { $0.window === gardenPanel && $0.title.hasSuffix(" Options") }.map { $0.title }.sorted()
        #endif
        row["uptime"]=String(DispatchTime.now().uptimeNanoseconds)
        var out=try! JSONSerialization.data(withJSONObject:row)
        out.append(10)
        FileHandle.standardOutput.write(out)
    }
    static func stop(_ reason:String)->Never { send("stop",["reason":reason]);exit(68) }
    static func changed(_ name:String,_ item:NSView) {
        guard safe(), count<3 else {stop("unsafe")}
        count+=1
        send("change",["label":name])
        NSAccessibility.post(element:item,notification:.valueChanged)
        NSAccessibility.post(element:gardenPanel,notification:.layoutChanged)
    }
}
@MainActor final class Handler:NSObject {
    #if BUTTON_PAIR_PROOF || SDK_DESKTOP_PROOF
    @objc func mark(_ sender:NSButton) {
        guard Log.safe(), sender === indicators["Reviewed"], sender.window === gardenPanel,
              count == 1, active == nil, sender.state == (scenario == "uncheck" ? .off : .on)
        else { Log.stop("unexpected-checkbox") }
        Log.changed("Reviewed",sender)
        if scenario == "rollback-after" || scenario == "second-reset" {
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(305)) {
                guard Log.safe(), count == 2 else { Log.stop("late-reset") }
                let box = indicators[scenario == "rollback-after" ? "Outline active" : "Reviewed"]!
                box.state = .off
                NSAccessibility.post(element:box,notification:.valueChanged)
            }
        }
    }
    #endif
    @objc func press(_ sender:NSButton) {
        let name=sender.title
        guard Log.safe(),sender.window===gardenPanel,sender===commands[name],
              (active==nil) == (name != "Back") else {Log.stop("wrong-layer")}
        #if NAVIGATION_PROOF
        guard count < 2 else { Log.stop("extra") }
        switch (scenario, name, count) {
        case ("popup","Review",0),("wrong","Review",0),("denied","Review",0),("menu","Review",0):
            Layout.showSheet("Inspector")
        case ("popup","Back",1),("menu","Back",1):
            active?.removeFromSuperview()
            active=nil
            Layout.button("Available",view,16,65)
        default: Log.stop("unexpected")
        }
        Log.changed(name,sender)
        #elseif BUTTON_PROOF
        guard name == "Outline", count == 0 || (count == 1 && scenario == "stable") else {Log.stop("extra-click")}
        #if BUTTON_PAIR_PROOF
        ButtonScene.show(["uncheck","rollback-after","second-reset","replace-next"].contains(scenario) ? "state" : scenario)
        if scenario == "replace-next" {
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(240)) {
                guard count == 1, Log.safe(), let box=indicators["Reviewed"] else { Log.stop("replacement") }
                box.removeFromSuperview()
                let fresh=NSButton(checkboxWithTitle:"Reviewed",target:handler,action:#selector(Handler.mark(_:)))
                fresh.frame=box.frame
                fresh.setAccessibilityIdentifier("marker-Reviewed")
                view.addSubview(fresh)
                indicators["Reviewed"]=fresh
                NSAccessibility.post(element:gardenPanel,notification:.layoutChanged)
            }
        }
        #else
        ButtonScene.show(scenario)
        #endif
        Log.changed(name,sender)
        return
        #else
        switch name {
        case "Outline","Guides":
            #if SDK_DESKTOP_PROOF
            if scenario == "sidebar" && name == "Outline" {
                sidebar.stringValue = "Expanded"
                NSAccessibility.post(element:sidebar,notification:.valueChanged)
            }
            if isTable && name == "Outline" { ResultScene.updateRows(regionRows,selected:0) }
            #endif
            let marker=indicators[name+" active"]!
            if !(scenario=="noeffect" && name=="Guides") {marker.state = .on}
            NSAccessibility.post(element:marker,notification:.valueChanged)
        case "Review":
            Layout.showSheet(scenario=="unexpected" ? "Different" : "Inspector")
        case "Back":
            active?.removeFromSuperview()
            active=nil
            indicators["Reviewed"]!.state = .on
        default: Log.stop("decoy")
        }
        Log.changed(name,sender)
        #endif
    }
}
let handler=Handler()
@MainActor enum Layout {
static func button(_ title:String,_ parent:NSView,_ x:Int,_ y:Int) {
    #if BUTTON_PROOF
    let b = (title == "Outline" && ["direct","shape-direct","local-direct"].contains(scenario))
        ? ToggleButton(title:title,target:handler,action:#selector(Handler.press(_:)))
        : NSButton(title:title,target:handler,action:#selector(Handler.press(_:)))
    #else
    let b=NSButton(title:title,target:handler,action:#selector(Handler.press(_:)))
    #endif
    b.frame=NSRect(x:x,y:y,width:164,height:36)
    b.setAccessibilityIdentifier("button-"+title)
    parent.addSubview(b)
    commands[title]=b
}
static func showSheet(_ title:String) {
    let layer=NSView(frame:NSRect(x:24,y:20,width:476,height:164))
    layer.setAccessibilityElement(true)
    #if NAVIGATION_PROOF
    layer.setAccessibilityRole(scenario=="menu" ? .menu : .sheet)
    #else
    layer.setAccessibilityRole(.sheet)
    #endif
    layer.setAccessibilityLabel(title)
    layer.setAccessibilityIdentifier("review-panel")
    let name=NSTextField(labelWithString:title)
    name.frame=NSRect(x:15,y:113,width:200,height:26)
    layer.addSubview(name)
    button("Back",layer,20,25)
    button("Back Copy",layer,216,25)
    #if NAVIGATION_PROOF
    if scenario=="menu" {
        commands["Back"]!.setAccessibilityRole(.menuItem)
        commands["Back Copy"]!.setAccessibilityRole(.menuItem)
    }
    #endif
    layer.setAccessibilityChildren(layer.subviews)
    active=layer
    view.addSubview(layer)
}
}
for name in [NSApplication.didBecomeActiveNotification, NSWindow.didBecomeKeyNotification, NSWindow.didBecomeMainNotification] {
    NotificationCenter.default.addObserver(forName:name,object:nil,queue:.main){_ in
        MainActor.assumeIsolated {Log.stop("activated")}
    }
}
for (i,name) in ["Outline","Guides","Review","Outline Copy"].enumerated(){
    Layout.button(name,view,24+(i%2)*190,436-(i/2)*50)
}
for (i,name) in ["Outline active","Guides active","Reviewed"].enumerated(){
    let box=NSButton(checkboxWithTitle:name,target:nil,action:nil)
    box.frame=NSRect(x:18+i*190,y:228,width:175,height:34)
    box.state = .off
    #if BUTTON_PAIR_PROOF || SDK_DESKTOP_PROOF
    if name == "Reviewed" {
        box.target = handler
        box.action = #selector(Handler.mark(_:))
        if scenario == "uncheck" { box.state = .on }
    }
    #endif
    box.setAccessibilityIdentifier("marker-"+name)
    view.addSubview(box)
    indicators[name]=box
}
@MainActor func configure(_ field:NSTextField,_ title:String){
    field.setAccessibilityLabel(title)
    field.setAccessibilityIdentifier("field-"+title)
    field.isEditable=true
    field.isSelectable=true
    view.addSubview(field)
}
configure(caption,"Caption")
let other=NSTextField(frame:NSRect(x:280,y:305,width:196,height:30))
configure(other,"Caption Copy")
#if SDK_DESKTOP_PROOF
// Different display names, order and roles must not change the private
// identities used to check which native object actually received an action.
if scenario == "localized" {
    caption.setAccessibilityLabel("图注")
    indicators["Reviewed"]!.title = "Show Line Numbers"
    (caption.frame,other.frame) = (other.frame,caption.frame)
}
if scenario == "ambiguous" { other.setAccessibilityLabel("图注") }
if scenario == "duplicate" { other.setAccessibilityLabel("Caption") }
if scenario == "subroles" {
    // Use the same native operations with the AX pairs exposed by AccessKit.
    commands["Outline"]!.setAccessibilitySubrole(.unknown)
    indicators["Outline active"]!.setAccessibilitySubrole(.toggle)
    indicators["Reviewed"]!.setAccessibilitySubrole(.toggle)
    caption.setAccessibilitySubrole(.unknown)
    // Keep an incompatible pair, a window action and a secure field out of the view.
    commands["Outline Copy"]!.setAccessibilitySubrole(.toggle)
    commands["Review"]!.setAccessibilitySubrole(.closeButton)
    other.setAccessibilitySubrole(.secureTextField)
    // Both look actionable by role alone. The window owns the first one,
    // and the second must be skipped before reading the child's text.
    let zoom = gardenPanel.standardWindowButton(.zoomButton)!
    zoom.setAccessibilityLabel("Window toggle")
    zoom.setAccessibilitySubrole(.unknown)
    let group=NSView(frame:NSRect(x:24,y:40,width:230,height:60))
    group.setAccessibilityElement(true)
    group.setAccessibilityRole(.group)
    group.setAccessibilityProtectedContent(true)
    let draft=NSTextField(frame:NSRect(x:4,y:4,width:200,height:30))
    draft.setAccessibilityLabel("Protected draft")
    draft.setAccessibilitySubrole(.unknown)
    group.addSubview(draft)
    group.setAccessibilityChildren([draft])
    view.addSubview(group)
}
#endif
#if NAVIGATION_PROOF
if scenario=="field" { caption.stringValue = "Spring" }
if scenario=="scroll" {
    let region=NSScrollView(frame:NSRect(x:28,y:24,width:408,height:120))
    region.hasVerticalScroller=true
    region.autohidesScrollers=false
    region.scrollerStyle = .legacy
    region.setAccessibilityLabel("Pages")
    let content=NSView(frame:NSRect(x:0,y:0,width:360,height:1350))
    Layout.button("Pages",content,22,642)
    Layout.button("Pages Copy",content,206,642)
    region.documentView=content
    view.addSubview(region)
    region.contentView.scroll(to:NSPoint(x:0,y:600))
    region.reflectScrolledClipView(region.contentView)
}
#endif
#if BUTTON_PROOF
if scenario.hasPrefix("shape-") { ButtonScene.show(String(scenario.dropFirst(6))) }
#endif
guard Log.safe() else { Log.stop("startup") }
gardenPanel.orderBack(nil)
gardenPanel.displayIfNeeded()
DispatchQueue.main.asyncAfter(deadline:.now()+0.25){
    guard Log.safe(),gardenPanel.windowNumber>0 else {Log.stop("order")}
    Log.send("ready",["pid":getpid(),"wid":gardenPanel.windowNumber,"visible":gardenPanel.isVisible,
                      "layout":"mixed","labels":labels])
}
Timer.scheduledTimer(withTimeInterval:0.3,repeats:true){ _ in
    #if RESIDENT_PROOF
    MainActor.assumeIsolated { ChildGuard.check("monitor") }
    #endif
    MainActor.assumeIsolated { if !Log.safe() || getppid()==1 || !other.stringValue.isEmpty {Log.stop("monitor")} }
}
Timer.scheduledTimer(withTimeInterval:110,repeats:false){ _ in MainActor.assumeIsolated {Log.stop("timeout")} }
DispatchQueue.global().async {
    while let line=readLine(){
        DispatchQueue.main.async {
            switch line {
            case "state":
                Log.send("state")
                #if BUTTON_PROOF
                ButtonScene.scheduleUpdate()
                #endif
            case "invalidate":
                #if BUTTON_PROOF
                guard count==0 else {Log.stop("wrong-count")}
                if scenario == "race" { ButtonScene.show("state") }
                else if scenario.hasPrefix("local-") {
                    ButtonScene.show(String(scenario.dropFirst(6)))
                } else { Log.stop("unexpected-scene") }
                #else
                guard count==1 else {Log.stop("wrong-count")}
                switch scenario {
                case "edit": caption.stringValue="Already edited"
                #if SDK_DESKTOP_PROOF
                case "filter-rollback": ResultScene.updateRows(regionRows)
                case "subrole-change":
                    // Same object, label, identifier and frame. Only the AX subrole changes.
                    commands["Guides"]!.setAccessibilitySubrole(.unknown)
                case "late-alias": other.setAccessibilityLabel("图注")
                #endif
                case "replace":
                    guard let b=commands["Guides"] else {Log.stop("missing")}
                    b.removeFromSuperview()
                    Layout.button("Guides",view,214,436)
                case "reset": indicators["Outline active"]!.state = .off
                case "reopen":
                    active?.removeFromSuperview()
                    Layout.showSheet("Inspector")
                case "intrude": Layout.showSheet("Unexpected")
                default: Log.stop("invalid-case")
                }
                #endif
                NSAccessibility.post(element:gardenPanel,notification:.layoutChanged)
                Log.send("invalidated")
            case "close":
                Log.send("closed")
                gardenPanel.orderOut(nil)
                exit(0)
            default: Log.stop("unknown")
            }
        }
    }
    DispatchQueue.main.async {exit(0)}
}
app.run()
