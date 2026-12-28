import AppKit

// A named, closed menu in a nonactivating test window. The app supplies
// the menu hierarchy over AX. AppKit routes the item to its real action.
final class Panel: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
guard isatty(STDIN_FILENO) == 0, CommandLine.arguments.count == 2,
      Bundle.main.bundleIdentifier == "local.freedive.P3Menu",
      Bundle.main.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true,
      ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only"
else { exit(61) }
let scenario = CommandLine.arguments[1]
let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(62) }
let gardenPanel = Panel(contentRect:NSRect(x:30,y:40,width:430,height:240),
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
NotificationCenter.default.addObserver(forName:NSMenu.didBeginTrackingNotification,object:nil,queue:.main) { _ in
    MainActor.assumeIsolated { ChildGuard.stop("tracking","menu") }
}

@MainActor final class MenuControl: NSView {
    override func isAccessibilityExpanded() -> Bool { false }
    override func isAccessibilitySelectorAllowed(_ selector:Selector) -> Bool {
        switch selector {
        case #selector(isAccessibilityExpanded): return true
        case #selector(accessibilityPerformPress), #selector(accessibilityPerformShowMenu): return false
        default: return super.isAccessibilitySelectorAllowed(selector)
        }
    }
}

let root = MenuControl(frame:NSRect(x:22,y:150,width:130,height:36))
root.setAccessibilityElement(true)
root.setAccessibilityRole(.menuButton)
root.setAccessibilityIdentifier("view-menu")
root.setAccessibilityLabel("View")
root.setAccessibilityEnabled(true)
let marker = NSButton(checkboxWithTitle:"Grid active",target:nil,action:nil)
marker.frame = NSRect(x:22,y:68,width:190,height:32)
marker.state = scenario == "satisfied" ? .on : .off
marker.isEnabled = false
gardenPanel.contentView!.addSubview(root)
gardenPanel.contentView!.addSubview(marker)

let menu = NSMenu(title:"View")
let submenu = NSMenu(title:"Guides")
let guides = NSMenuItem(title:"Guides",action:nil,keyEquivalent:"")
menu.autoenablesItems = false
submenu.autoenablesItems = false
let actions = Actions()
@MainActor final class Actions: NSObject {
    var count = 0
    var replaced = false
    var retired: NSMenuItem?
    @objc func grid(_ sender:NSMenuItem) {
        ChildGuard.check("grid")
        guard sender === submenu.item(at:0), sender.menu === submenu, submenu.supermenu === menu,
              sender.title == "Grid", sender.isEnabled, count == 0, !replaced,
              ["complete","no-effect"].contains(scenario), marker.state == .off else {
            ChildGuard.stop("unexpected-press","grid")
        }
        count += 1
        if scenario != "no-effect" { marker.state = .on }
        NSAccessibility.post(element:marker,notification:.valueChanged)
        emit("change","Grid")
    }

    func item() -> NSMenuItem {
        let item = NSMenuItem(title:"Grid",action:#selector(Actions.grid(_:)),keyEquivalent:"")
        item.target = self
        item.isEnabled = scenario != "disabled"
        item.setAccessibilityIdentifier("grid-slot")
        return item
    }

    func replace() {
        guard scenario == "replace", count == 0, !replaced else { ChildGuard.stop("invalid","invalidate") }
        replaced = true
        retired = submenu.item(at:0)
        submenu.removeItem(at:0)
        submenu.addItem(item())
        NSAccessibility.post(element:root,notification:.layoutChanged)
        emit("invalidated")
    }

    func emit(_ kind:String, _ label:String = "") {
        ChildGuard.check(kind)
        let row:[String:Any] = ["kind":kind,"pid":getpid(),"safe":true,"actions":count,
            "label":label,"checked":marker.state == .on,"uptime":String(DispatchTime.now().uptimeNanoseconds)]
        var data = try! JSONSerialization.data(withJSONObject:row)
        data.append(10)
        FileHandle.standardOutput.write(data)
    }
}
submenu.addItem(actions.item())
if scenario == "duplicate" { submenu.addItem(actions.item()) }
guides.submenu = submenu
menu.addItem(guides)
menu.setAccessibilityParent(root)
root.setAccessibilityChildren([menu])
ChildGuard.check("launch")
gardenPanel.orderBack(nil)
ChildGuard.check("ordered")
Timer.scheduledTimer(withTimeInterval:0.25,repeats:true) { _ in
    MainActor.assumeIsolated { ChildGuard.check("timer") }
}
DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(250)) { actions.emit("ready") }
DispatchQueue.global().async {
    while let command = readLine() {
        DispatchQueue.main.async {
            switch command {
            case "state": actions.emit("state")
            case "invalidate": actions.replace()
            case "close": actions.emit("closed"); exit(0)
            default: ChildGuard.stop("invalid-command","input")
            }
        }
    }
    DispatchQueue.main.async { exit(0) }
}
app.run()
