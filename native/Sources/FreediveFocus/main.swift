import AppKit
import ApplicationServices
import PresenceCore

// A user-triggered one-shot only returns the front window identity to the
// parent. The observer protocol never sends titles, PIDs or AX handles.
struct Target: Decodable, Hashable {
    let pid: pid_t
    let title: String
    let windowID: UInt32?
}
struct Event: Encodable {
    let generation: UInt64
    let event: String
    let index: Int?
    let uptime: Double
    let launches: [Double]?
    let affected: [Int]?
    let sample: String?
    let checkboxTracking: Bool?
    let earlyPress: Bool?
    let flowAccess: Bool?
    let buttonWatch: Bool?
    let buttonSteps: Bool?
    let attempt: Int?
    let effect: ButtonChange?
}
#if FREEDIVE_EARLY_AX
let earlyPress = CommandLine.arguments.dropFirst().elementsEqual(["--early-checkbox-press"])
#else
let earlyPress = false
#endif
#if FREEDIVE_AX_FLOW
let flowAccess = CommandLine.arguments.dropFirst().elementsEqual(["--ax-control-flow"])
#else
let flowAccess = false
#endif
let workspace = NSWorkspace.shared
let center = workspace.notificationCenter
#if FREEDIVE_BUTTON_STEP
if CommandLine.arguments.dropFirst().elementsEqual(["--button-version"]) {
    print("freedive-button-v1")
    exit(0)
}
let buttonSteps = CommandLine.arguments.dropFirst().elementsEqual(["--resident-buttons"])
#else
let buttonSteps = false
#endif
let resident = buttonSteps || CommandLine.arguments.dropFirst().elementsEqual(["--resident"])
var contentRevision: UInt64 = 0
func consoleAvailable() -> Bool {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    return session["kCGSSessionOnConsoleKey"] as? Bool == true &&
        session["CGSSessionScreenIsLocked"] as? Bool != true
}
struct CurrentWindow: Encodable {
    let pid: pid_t
    let window_id: UInt32
    let name: String
    let bundle: String
    let title: String
    let launched: Double
}

#if FREEDIVE_SWITCH
if CommandLine.arguments.dropFirst().elementsEqual(["--switch"]) {
    switchWindow()
    exit(0)
}
#endif

if CommandLine.arguments.dropFirst().elementsEqual(["--permission"]) {
    print(AXIsProcessTrusted() ? (consoleAvailable() ? "ready" : "locked") : "permission")
    exit(0)
}

let practice = CommandLine.arguments.dropFirst().first == "--practice-window"
if practice || CommandLine.arguments.dropFirst().elementsEqual(["--current-window"]) {
    guard AXIsProcessTrusted(), consoleAvailable(), let app = workspace.frontmostApplication else { exit(77) }
    // Enforce the practice scope before requesting a focused AX window or its title.
    if practice {
        guard CommandLine.arguments.count == 3,
              pid_t(CommandLine.arguments[2]) == app.processIdentifier,
              app.bundleIdentifier == "local.freedive.practice" else { exit(67) }
    }
    guard let name = app.localizedName, let bundle = app.bundleIdentifier else { exit(77) }
    let pid = app.processIdentifier
    let launched = startTime(pid)
    var value: CFTypeRef?
    guard launched > 0, let window = readFocus(pid),
          AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &value) == .success,
          let title = value as? String, !title.isEmpty,
          let id = windowID(window, pid: pid), let check = readFocus(pid), CFEqual(window, check),
          workspace.frontmostApplication?.isEqual(app) == true, consoleAvailable(),
          !app.isTerminated, startTime(pid) == launched else { exit(66) }
    let row = CurrentWindow(pid: pid, window_id: id, name: name, bundle: bundle, title: title, launched: launched)
    guard let data = try? JSONEncoder().encode(row) else { exit(70) }
    FileHandle.standardOutput.write(data)
    exit(0)
}
guard let line = readLine(), let targets = try? JSONDecoder().decode([Target].self, from: Data(line.utf8)),
      (1...32).contains(targets.count), Set(targets).count == targets.count,
      targets.allSatisfy({ $0.pid > 0 && !$0.title.isEmpty }) else { exit(64) }
guard AXIsProcessTrusted() else { exit(77) }
let pids = Set(targets.map(\.pid))
var owners = [pid_t: NSRunningApplication]()
var observers = [AXObserver]()
var state = FocusState()
let reads = DispatchQueue(label: "freedive.focus.read")
var pending: DispatchWorkItem?

// launchDate can be nil for apps started directly, outside LaunchServices.
@Sendable func startTime(_ pid: pid_t) -> Double {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return 0 }
    return Double(info.pbi_start_tvsec) + Double(info.pbi_start_tvusec) / 1_000_000
}

func emit(_ event: String, affected: [Int]? = nil, sample: String? = nil,
          attempt: Int? = nil, effect: ButtonChange? = nil) {
    let record = Event(generation: state.generation, event: event, index: state.current,
                       uptime: ProcessInfo.processInfo.systemUptime,
                       launches: event == "ready" ? targets.map { startTime($0.pid) } : nil,
                       affected: affected, sample: sample, checkboxTracking: event == "ready" ? true : nil,
                       earlyPress: event == "ready" && earlyPress ? true : nil,
                       flowAccess: event == "ready" && flowAccess ? true : nil,
                       buttonWatch: event == "ready" && resident && targets.count == 1 ? true : nil,
                       buttonSteps: event == "ready" && buttonSteps && targets.count == 1 ? true : nil,
                       attempt: attempt, effect: effect)
    guard var data = try? JSONEncoder().encode(record) else { exit(70) }
    data.append(10)
    do { try FileHandle.standardOutput.write(contentsOf: data) } catch { exit(0) }
}

func front() -> pid_t? {
    if resident && !consoleAvailable() { return nil }
    guard let app = workspace.frontmostApplication, let owner = owners[app.processIdentifier],
          !owner.isTerminated, owner.isEqual(app) else { return nil }
    return app.processIdentifier
}

func readFocus(_ pid: pid_t) -> AXUIElement? {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.12)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value) == .success,
          let window = value, CFGetTypeID(window) == AXUIElementGetTypeID() else { return nil }
    return (window as! AXUIElement)
}

// Public AX and WindowServer coordinates are in global points. Never infer an ID
// from stacking order or a title when two windows share the same rectangle.
func windowID(_ element: AXUIElement, pid: pid_t) -> UInt32? {
    func attribute<T>(_ key: String, _ kind: AXValueType, _ result: inout T) -> Bool {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, key as CFString, &raw) == .success,
              let raw, CFGetTypeID(raw) == AXValueGetTypeID() else { return false }
        return withUnsafeMutablePointer(to: &result) { AXValueGetValue(raw as! AXValue, kind, $0) }
    }
    var origin = CGPoint.zero
    var size = CGSize.zero
    guard attribute(kAXPositionAttribute, .cgPoint, &origin), attribute(kAXSizeAttribute, .cgSize, &size),
          let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] else { return nil }
    let matches = rows.compactMap { row -> UInt32? in
        guard row[kCGWindowOwnerPID as String] as? pid_t == pid, row[kCGWindowLayer as String] as? Int == 0,
              let bounds = row[kCGWindowBounds as String] as? NSDictionary,
              let r = CGRect(dictionaryRepresentation: bounds),
              abs(r.minX-origin.x) <= 1, abs(r.minY-origin.y) <= 1,
              abs(r.width-size.width) <= 1, abs(r.height-size.height) <= 1 else { return nil }
        return row[kCGWindowNumber as String] as? UInt32
    }
    return matches.count == 1 ? matches[0] : nil
}

func resolve(_ window: AXUIElement, _ pid: pid_t, _ title: String) -> Int? {
    let candidates = targets.indices.filter { targets[$0].pid == pid && targets[$0].title == title }
    if candidates.count == 1, let i = candidates.first, targets[i].windowID == nil { return i }
    guard !candidates.isEmpty, let id = windowID(window, pid: pid) else { return nil }
    return candidates.first { targets[$0].windowID == id }
}

var focusedWindow: AXUIElement?
func candidate(_ pid: pid_t) -> (Int, AXUIElement)? {
    guard let window = readFocus(pid) else { return nil }
    AXUIElementSetMessagingTimeout(window, 0.12)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &value) == .success,
          let title = value as? String,
          let index = resolve(window, pid, title),
          let check = readFocus(pid), CFEqual(check, window) else { return nil }
    return (index, window)
}

// Drop late reads including A -> B -> A. Retry transient empty focus only within this generation.
func schedule(_ ticket: UInt64, attempt: Int = 0) {
    let job = DispatchWorkItem {
        guard ticket == state.generation else { return }
        guard let pid = front() else { emit("unknown"); return }
        reads.async {
            let result = candidate(pid)
            DispatchQueue.main.async {
                guard ticket == state.generation else { return }
                guard front() == pid else { invalidate("resync"); return }
                if let (index, window) = result, state.publish(index, for: ticket) {
                    focusedWindow = window
                    emit("observed")
                }
                else if attempt < 2 { schedule(ticket, attempt: attempt + 1) }
                else { emit("unknown") }
            }
        }
    }
    pending = job
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds([5, 20, 60][attempt]), execute: job)
}

func invalidate(_ reason: String) {
    focusedWindow = nil
    pending?.cancel()
    let ticket = state.invalidate()
    emit(reason)
    schedule(ticket)
}

// Foreground identity is separate from the freshness of each authorized window.
// Never query titles or control values to route notifications.
func changed(_ pid: pid_t, _ element: AXUIElement, _ name: String) {
    contentRevision &+= 1
    guard let current = state.current, let focusedWindow,
          front() == targets[current].pid else { invalidate(name); return }
    let sameApp = targets[current].pid == pid
    if sameApp && (name == kAXFocusedWindowChangedNotification ||
                   name == kAXMainWindowChangedNotification ||
                   name == kAXWindowCreatedNotification ||
                   CFEqual(element, focusedWindow) && name != kAXValueChangedNotification &&
                   !((flowAccess || resident) && name == kAXLayoutChangedNotification)) {
        invalidate(name)
        return
    }
    let scope = targets.indices.filter { targets[$0].pid == pid }
    // A destroyed element may no longer expose its parent. Dirty the PID's
    // controls, without assuming another window took keyboard focus.
    if name == kAXUIElementDestroyedNotification {
        emit("content", affected: scope)
        return
    }
    AXUIElementSetMessagingTimeout(element, 0.03)
    var raw: CFTypeRef?
    var window: AXUIElement?
    if AXUIElementCopyAttributeValue(element, kAXWindowAttribute as CFString, &raw) == .success,
       let raw, CFGetTypeID(raw) == AXUIElementGetTypeID() {
        window = (raw as! AXUIElement)
    } else if AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &raw) == .success,
              raw as? String == kAXWindowRole {
        window = element
    }
    if let window {
        if sameApp && CFEqual(window, focusedWindow) {
            emit("content", affected: [current])
            return
        }
        AXUIElementSetMessagingTimeout(window, 0.03)
        if let id = windowID(window, pid: pid) {
            let indices = scope.filter { targets[$0].windowID == id }
            if !indices.isEmpty {
                emit("content", affected: indices)
                return
            }
        }
    }
    emit("content", affected: scope)
}

final class Sink {
    let receive: (AXUIElement, String) -> Void
    init(_ receive: @escaping (AXUIElement, String) -> Void) { self.receive = receive }
}
var sinks = [Sink]()
defer { withExtendedLifetime(sinks) {} }

for pid in pids {
    guard let owner = NSRunningApplication(processIdentifier: pid) else { exit(66) }
    owners[pid] = owner
    let sink = Sink { element, name in changed(pid, element, name) }
    sinks.append(sink)
    var ref: AXObserver?
    guard AXObserverCreate(pid, { _, element, name, ptr in
        if let ptr { Unmanaged<Sink>.fromOpaque(ptr).takeUnretainedValue().receive(element, name as String) }
    }, &ref) == .success, let observer = ref else { exit(69) }
    observers.append(observer)
    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
    let app = AXUIElementCreateApplication(pid)
    for key in [kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification,
                kAXWindowCreatedNotification, kAXUIElementDestroyedNotification,
                kAXWindowMiniaturizedNotification, kAXWindowDeminiaturizedNotification,
                kAXTitleChangedNotification, kAXValueChangedNotification, kAXMovedNotification, kAXResizedNotification]
                + ((flowAccess || resident) ? [kAXLayoutChangedNotification] : []) {
        let result = AXObserverAddNotification(observer, app, key as CFString, Unmanaged.passUnretained(sink).toOpaque())
        if key == kAXFocusedWindowChangedNotification && result != .success { exit(69) }
    }
}
for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didDeactivateApplicationNotification,
             NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.didWakeNotification,
             NSWorkspace.didHideApplicationNotification, NSWorkspace.didUnhideApplicationNotification,
             NSWorkspace.didTerminateApplicationNotification] {
    _ = center.addObserver(forName: name, object: nil, queue: .main) { note in
        if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
           name == NSWorkspace.didTerminateApplicationNotification && owners[app.processIdentifier] != nil {
            state.invalidate()
            emit("terminated")
            exit(0)
        }
        if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
           [NSWorkspace.didTerminateApplicationNotification, NSWorkspace.didHideApplicationNotification,
            NSWorkspace.didUnhideApplicationNotification].contains(name),
           let current = state.current, targets[current].pid != app.processIdentifier,
           front() == targets[current].pid { return }
        invalidate(name.rawValue)
    }
}
let probe = ControlProbe(requireNativeAction: resident)
let checkboxTracking = CheckboxTracking()
func checkCheckboxes(_ request: CheckboxCheck) {
    guard targets.indices.contains(request.index), request.index == state.current,
          let pid = front(), targets[request.index].pid == pid,
          targets[request.index].windowID != nil, focusedWindow != nil else { emit("denied"); return }
    let generation = state.generation
    reads.async {
        let result = candidate(pid)
        let ok = result.map { index, window in
            guard index == request.index else { return false }
#if FREEDIVE_EARLY_AX
            if request.local != nil {
                guard earlyPress else { return false }
                return checkboxTracking.local(request, window: window, generation: generation) {
                    guard let (fresh, other) = candidate(pid), fresh == index, CFEqual(other, window) else { return false }
                    return DispatchQueue.main.sync {
                        state.generation == generation && state.current == index &&
                            front() == pid && focusedWindow == window
                    }
                }
            }
#endif
            return checkboxTracking.check(request, window: window, generation: generation)
        } ?? false
        if ok && request.start {
            reads.asyncAfter(deadline: .now() + .seconds(120)) { checkboxTracking.forget(request.key) }
        }
        DispatchQueue.main.async {
            emit(ok && state.generation == generation && result?.1 == focusedWindow &&
                 request.index == state.current && front() == pid ? "matched" : "denied")
        }
    }
}
#if FREEDIVE_AX_FLOW
let flowTracking = FlowTracking()
func checkFlow(_ request: FlowCheck) {
    guard flowAccess, targets.indices.contains(request.index), request.index == state.current,
          let pid = front(), targets[request.index].pid == pid,
          targets[request.index].windowID != nil, focusedWindow != nil else { emit("denied"); return }
    let generation = state.generation
    reads.async {
        let result = candidate(pid)
        let ok = result.map { index, window in
            guard index == request.index else { return false }
            return flowTracking.check(request, window: window, generation: generation) {
                guard let (fresh, other) = candidate(pid), fresh == index, CFEqual(other, window) else { return false }
                return DispatchQueue.main.sync {
                    state.generation == generation && state.current == index &&
                        front() == pid && focusedWindow == window
                }
            }
        } ?? false
        if request.phase == .before && request.completed == 0 {
            reads.asyncAfter(deadline: .now() + .seconds(120)) { flowTracking.forget(request.flowKey) }
        }
        DispatchQueue.main.async {
            emit(ok && state.generation == generation && result?.1 == focusedWindow &&
                 request.index == state.current && front() == pid ? "matched" : "denied")
        }
    }
}
#endif
func checkControl(_ request: Probe) {
    guard targets.indices.contains(request.index), let current = state.current,
          let pid = front(), targets[current].pid == pid,
          owners[targets[request.index].pid]?.isTerminated == false else { emit("denied"); return }
    let generation = state.generation
    let target = targets[request.index]
    reads.async {
        let ok = probe.check(request, target: target, generation: generation)
        if ok && !request.verify && request.button != nil {
            reads.asyncAfter(deadline: .now() + .seconds(120)) { probe.forget(request.id) }
        } else if ok && request.verify && (request.watch == true || request.button != nil) {
            reads.asyncAfter(deadline: .now() + .milliseconds(buttonSteps && request.button?.next != nil ? 1500 : 900)) { probe.forget(request.id) }
        }
        DispatchQueue.main.async {
            emit(ok && generation == state.generation && front() == pid ? "matched" : "denied")
        }
    }
}

#if FREEDIVE_BUTTON_STEP
func requestButtonStep(_ request: ButtonStepRequest) {
    guard buttonSteps, targets.count == 1, state.current == 0, let pid = front(),
          targets[0].pid == pid, targets[0].windowID != nil, focusedWindow != nil,
          consoleAvailable(), owners[pid]?.isTerminated == false else { emit("denied"); return }
    let generation = state.generation, version = contentRevision
    reads.async {
        let result = candidate(pid)
        let ok = result.map { index, window in
            guard index == 0 else { return false }
            return probe.step(request, generation: generation, revision: version, window: window) {
                guard let (i, latest) = candidate(pid), i == 0, CFEqual(latest, window) else { return false }
                return DispatchQueue.main.sync {
                    generation == state.generation && state.current == 0 && contentRevision == version &&
                    front() == pid && focusedWindow == window && consoleAvailable() &&
                    owners[pid]?.isTerminated == false
                }
            }
        } ?? false
        DispatchQueue.main.async {
            emit(ok && generation == state.generation && state.current == 0 && front() == pid &&
                 result?.1 == focusedWindow ? "matched" : "denied")
        }
    }
}
#endif

func sampleControl(_ request: CheckSample) {
    if request.forget {
        reads.async { probe.forget(request.sample) }
        return
    }
    guard targets.indices.contains(request.index), let current = state.current,
          let pid = front(), targets[current].pid == pid,
          owners[targets[request.index].pid]?.isTerminated == false else { return }
    let generation = state.generation
    let target = targets[request.index]
    if let attempt = request.button {
        guard resident, targets.count == 1, current == request.index, focusedWindow != nil else { return }
        let version = contentRevision
        reads.async {
            let effect = probe.sampleButton(request, generation: generation, target: target, revision: version)
            DispatchQueue.main.async {
                if generation == state.generation && state.current == current && front() == pid {
                    emit("button", sample: request.sample, attempt: attempt, effect: effect)
                }
            }
        }
        return
    }
    reads.async {
        guard probe.changed(request, generation: generation, target: target) else { return }
        DispatchQueue.main.async {
            if generation == state.generation && front() == pid {
                emit("checkbox", sample: request.sample)
            }
        }
    }
}

func confirm() {
    let ticket = state.generation
    guard let index = state.current, let pid = front(), targets[index].pid == pid else {
        if state.current != nil { invalidate("resync") }
        emit("checked")
        return
    }
    reads.async {
        let result = candidate(pid)
        DispatchQueue.main.async {
            if state.generation == ticket && (result?.0 != index || result?.1 != focusedWindow || front() != pid) { invalidate("resync") }
            emit("checked")
        }
    }
}

Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
    if resident && !consoleAvailable() { exit(78) }
    emit("heartbeat")
}
DispatchQueue.global().async {
    while let line = readLine() {
#if FREEDIVE_BUTTON_STEP
        if buttonSteps && line.first == "{",
           let request = try? JSONDecoder().decode(ButtonStepRequest.self, from: Data(line.utf8)) {
            DispatchQueue.main.async { requestButtonStep(request) }
            continue
        }
#endif
#if FREEDIVE_AX_FLOW
        if flowAccess && line.first == "{" {
            if let request = try? JSONDecoder().decode(FlowCheck.self, from: Data(line.utf8)) {
                DispatchQueue.main.async { checkFlow(request) }
                continue
            }
            if let release = try? JSONDecoder().decode(FlowRelease.self, from: Data(line.utf8)) {
                reads.async { flowTracking.forget(release.releaseFlow) }
                continue
            }
        }
#endif
        if line.first == "{", let request = try? JSONDecoder().decode(Probe.self, from: Data(line.utf8)) {
            DispatchQueue.main.async { checkControl(request) }
        } else if line.first == "{", let request = try? JSONDecoder().decode(CheckSample.self, from: Data(line.utf8)) {
            DispatchQueue.main.async { sampleControl(request) }
        } else if line.first == "{", let request = try? JSONDecoder().decode(CheckboxCheck.self, from: Data(line.utf8)) {
            DispatchQueue.main.async { checkCheckboxes(request) }
        } else if line.first == "{", let request = try? JSONDecoder().decode(CheckboxRelease.self, from: Data(line.utf8)) {
            DispatchQueue.main.async { reads.async { checkboxTracking.forget(request.releaseCheckboxes) } }
        }
        if line == "check" { DispatchQueue.main.async { confirm() } }
        if line == "refresh" { DispatchQueue.main.async { invalidate("refresh") } }
    }
    exit(0)
}
invalidate("ready")
RunLoop.main.run()
