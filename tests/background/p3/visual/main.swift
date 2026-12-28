import AppKit

// Only the companion test process may launch this invisible, inert window.
// The visual source below is the child's own drawing surface.
final class Panel: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
guard isatty(STDIN_FILENO) == 0, CommandLine.arguments.count == 2,
      Bundle.main.bundleIdentifier == "local.freedive.P3Visual",
      Bundle.main.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true,
      ProcessInfo.processInfo.environment["FREEDIVE_OWN_TEST_CHILD"] == "background-only"
else { exit(61) }
let scenario = CommandLine.arguments[1]
let app = NSApplication.shared
if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
guard app.activationPolicy() == .prohibited else { exit(62) }

let gardenPanel = Panel(contentRect:NSRect(x:30,y:40,width:240,height:128),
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

guard ["positive","denied","double","shift","ineffective","expired"].contains(scenario)
else { ChildGuard.stop("scenario","launch") }

@MainActor final class Actions: NSObject {
    @objc func inspect(_ sender:NSButton) {
        ChildGuard.check("inspect")
        guard sender === button, sender.window === gardenPanel, marker.state == .off,
              Log.writes == 0, Log.seq == 3, scenario == "positive" || scenario == "ineffective"
        else { ChildGuard.stop("unexpected-write","inspect") }
        Log.writes += 1
        if scenario == "positive" { marker.state = .on }
        NSAccessibility.post(element:marker,notification:.valueChanged)
        Log.send("change")
    }
}

let view = gardenPanel.contentView!
let actions = Actions()
let button = NSButton(title:"Inspector",target:actions,action:#selector(Actions.inspect(_:)))
button.frame = NSRect(x:20,y:68,width:120,height:40)
button.setAccessibilityIdentifier("inspector")
button.isTransparent = true
let marker = NSButton(checkboxWithTitle:"Preview",target:nil,action:nil)
marker.frame = NSRect(x:20,y:20,width:126,height:24)
marker.setAccessibilityIdentifier("preview")

// A custom button face with an ordinary named AXPress target. Present the
// same BGRA backing store to the window and to the local frame provider.
// This tests host-provided pixels, never reads the user's screen.
let face = NSImageView(frame:button.frame)
face.imageScaling = .scaleNone
face.setAccessibilityElement(false)
view.addSubview(face)
view.addSubview(button)
view.addSubview(marker)

@MainActor enum Log {
    static var writes = 0
    static var seq = 0
    static func send(_ kind:String, _ pixels:Data? = nil) {
        ChildGuard.check(kind)
        var record:[String:Any] = [
            "kind":kind,"pid":getpid(),"safe":true,"actions":writes,"checked":marker.state == .on,
            "seq":seq,"width":Int(gardenPanel.frame.width),"height":Int(gardenPanel.frame.height),
            "uptime":String(DispatchTime.now().uptimeNanoseconds)]
        if let pixels { record["pixels"] = pixels.base64EncodedString() }
        var data = try! JSONSerialization.data(withJSONObject:record)
        data.append(10)
        FileHandle.standardOutput.write(data)
    }
    static func frame() {
        ChildGuard.check("frame")
        guard button.window === gardenPanel, face.window === gardenPanel, face.frame == button.frame,
              writes == 0, seq < 3 else { ChildGuard.stop("frame","scope") }
        seq += 1
        let w = Int(face.frame.width), h = Int(face.frame.height)
        var surface = [UInt8](repeating:255,count:4*w*h)
        let x = (w-16)/2 + (seq == 3 && scenario == "shift" ? 1 : 0)
        for dx in scenario == "double" ? [x,8] : [x] {
            for i in 0..<192 {
                let n = (i*79+i/17*31)%197
                let j = 4*((i/16+(h-12)/2)*w+i%16+dx)
                surface[j] = UInt8(n)
                surface[j+1] = UInt8(230-n)
                surface[j+2] = 160
            }
        }
        let bits = CGBitmapInfo.byteOrder32Little.union(CGBitmapInfo(rawValue:CGImageAlphaInfo.premultipliedFirst.rawValue))
        guard let source = CGDataProvider(data:Data(surface) as CFData),
              let image = CGImage(width:w,height:h,bitsPerComponent:8,bitsPerPixel:32,bytesPerRow:4*w,
                                  space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:bits,provider:source,
                                  decode:nil,shouldInterpolate:false,intent:.defaultIntent)
        else { ChildGuard.stop("image","source") }
        face.image = NSImage(cgImage:image,size:face.frame.size)
        // Use the actual frame conversion. All pixels outside the custom face
        // are intentionally blank, including the window's title bar.
        let local = face.convert(face.bounds,to:nil)
        let width = Int(gardenPanel.frame.width), height = Int(gardenPanel.frame.height)
        var bytes = [UInt8](repeating:255,count:4*width*height)
        for row in 0..<h {
            let dst = 4*((height-Int(local.maxY)+row)*width+Int(local.minX))
            bytes[dst..<(dst+4*w)] = surface[4*w*row..<(4*w*(row+1))]
        }
        send("frame",Data(bytes))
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
            case "frame": Log.frame()
            case "close": Log.send("closed"); exit(0)
            default: ChildGuard.stop("invalid-command","input")
            }
        }
    }
    DispatchQueue.main.async { exit(0) }
}
app.run()
