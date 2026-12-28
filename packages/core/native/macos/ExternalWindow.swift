// Opt-in receiver for an isolated disposable child of the trusted SDK host.
// CGEvent.postToPid addresses a PROCESS. Window hints are not routing guarantees.
// Never attach this adapter to a working desktop application. A successful
// post is not evidence of delivery or completion. The SDK independently checks
// the window and a second visual indicator after every action.
import AppKit
import ApplicationServices
import Darwin
import os
@preconcurrency import ScreenCaptureKit

private typealias JSON = [String: Any]
private enum Failure: String, Error {
    case invalid, unavailable, inactive, permission, stale, ambiguous, blocked, capture, expired, changed
}

private func number(_ raw: Any?) throws -> Double {
    guard let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
          n.doubleValue.isFinite else { throw Failure.invalid }
    return n.doubleValue
}

private func integer(_ raw: Any?, _ range: ClosedRange<Int>) throws -> Int {
    guard let n = Int(exactly:try number(raw)), range.contains(n) else { throw Failure.invalid }
    return n
}

private func text(_ raw: Any?, _ max: Int) throws -> String {
    guard let s = raw as? String, s.utf16.count <= max,
          !s.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
          !s.unicodeScalars.contains(where:{ CharacterSet.controlCharacters.contains($0) })
    else { throw Failure.invalid }
    return s
}

private func uptime() -> UInt64 { DispatchTime.now().uptimeNanoseconds }

private func fresh(_ at: UInt64, _ now: UInt64) -> Bool {
    now >= at && now - at <= 120_000_000
}

// Only fixed internal labels may accompany an expired read. No OS error,
// request text, pixel contents or timestamps leave on the failure path.
private struct Deadline: Error {
    let rule, phase: StaticString
    let axStop: UInt64?
    init(_ rule: StaticString,_ phase: StaticString, axStop: UInt64? = nil) {
        self.rule = rule; self.phase = phase; self.axStop = axStop
    }
}

private func wireError(_ error: Error) -> Failure {
    error is Deadline ? .expired : (error as? Failure ?? .unavailable)
}

private func failureReply(_ n: Int, _ error: Error, pairedRead: Bool) -> JSON {
    var reply: JSON = ["n":n,"ok":false,"error":wireError(error).rawValue]
    if pairedRead, let expiry = error as? Deadline {
        reply["reason"] = String(describing:expiry.rule)
        reply["phase"] = String(describing:expiry.phase)
    }
    return reply
}

private struct WindowTiming {
#if FREEDIVE_WINDOW_TIMING
    private var zero: UInt64?
    private var row: JSON?

    mutating func begin(_ op: String, delivered: Int, at now: UInt64 = uptime()) {
        guard ["prime","snap","frame","prefetch","review","press"].contains(op) else { return }
        if zero == nil { zero = now }
        row = ["v":1,"op":op,"seq":op == "press" ? delivered : delivered+1]
        mark("beginUs",now)
    }

    mutating func record(_ error: Error?, at now: UInt64 = uptime()) -> JSON? {
        guard row != nil else { return nil }
        defer { row = nil }
        mark("endUs",now)
        row?["result"] = error.map { wireError($0).rawValue } ?? "ok"
        if let expired = error as? Deadline {
            if let stop = expired.axStop { mark("axStopUs",stop) }
            row?["reason"] = String(describing:expired.rule)
            row?["phase"] = String(describing:expired.phase)
        }
        return row
    }

    mutating func rootBatch(count: Int, actions: Int, lanes: Int) {
        row?["rootChildren"] = count
        row?["rootActionReads"] = actions
        row?["rootLanes"] = lanes
    }

    // Emit only whitelisted operation names, relative times, sequence
    // numbers and closed error codes. Never echo requests or system errors.
    mutating func emit(_ error: Error? = nil) {
        guard let event = record(error),
              var data = try? JSONSerialization.data(withJSONObject:event) else { return }
        data.append(10)
        try? FileHandle.standardError.write(contentsOf:data)
    }
#endif

    // Keep observation off the production path, including clock reads.
    mutating func mark(_ name: StaticString, _ at: @autoclosure () -> UInt64 = uptime()) {
#if FREEDIVE_WINDOW_TIMING
        guard let zero, row != nil else { return }
        let value = at()
        row?[String(describing:name)] = value >= zero ? Int64((value-zero)/1000) : -Int64((zero-value)/1000)
#endif
    }
}

// Capture latency and frame age are different. Never re-date a cached
// image. Only accept a host-clock sample produced during this request.
private func sampleTime(_ time: CMTime, _ requested: UInt64, _ received: UInt64,
                        _ timing: inout WindowTiming) throws -> UInt64 {
    timing.mark("receivedUs",received)
    guard time.isNumeric, time.epoch == 0,
          let at = UInt64(exactly:time.convertScale(1_000_000_000,method:.roundTowardZero).value)
    else { throw Deadline("invalid-pts","sample") }
    timing.mark("ptsUs",at)
    guard at >= requested else { throw Deadline("cached-pts","sample") }
    guard at <= received else { throw Deadline("future-pts","sample") }
    guard fresh(requested,received) else { throw Deadline("sample-age","sample") }
    return at
}

private func sessionAvailable() -> Bool {
    guard let state = CGSessionCopyCurrentDictionary() as? JSON,
          state[kCGSessionOnConsoleKey as String] as? Bool == true,
          state[kCGSessionLoginDoneKey as String] as? Bool == true,
          state["CGSSessionScreenIsLocked"] as? Bool != true,
          (state[kCGSessionUserIDKey as String] as? NSNumber)?.uint32Value == getuid(),
          CGDisplayIsAsleep(CGMainDisplayID()) == 0 else { return false }
    return true
}

private func access() throws {
    guard sessionAvailable() else { throw Failure.inactive }
    guard CGPreflightScreenCaptureAccess(), AXIsProcessTrusted(), CGPreflightPostEventAccess()
    else { throw Failure.permission }
}

private struct ProcessStamp: Equatable {
    let pid: pid_t
    let parent: pid_t
    let seconds, micros: UInt64

    init(_ target: pid_t, _ host: pid_t) throws {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.stride)
        guard host > 1, getppid() == host, target > 1, target != getpid(), target != host,
              proc_pidinfo(target, PROC_PIDTBSDINFO, 0, &info, size) == size,
              info.pbi_pid == UInt32(target), info.pbi_ppid == UInt32(host),
              info.pbi_uid == getuid(), info.pbi_ruid == getuid(), info.pbi_start_tvsec != 0
        else { throw Failure.stale }
        pid = target
        parent = host
        seconds = info.pbi_start_tvsec
        micros = info.pbi_start_tvusec
    }

    func check() throws {
        var pipe = pollfd(fd:STDIN_FILENO, events:0, revents:0)
        guard poll(&pipe, 1, 0) == 0 else { throw Failure.stale }
        try checkIdentity()
    }

    func checkIdentity() throws {
        guard try ProcessStamp(pid,parent) == self else { throw Failure.stale }
    }
}

private enum Scope: String {
    case offscreen = "offscreen-child"
    case isolated = "isolated-front"

    func permits(_ rect: CGRect, on displays: [CGRect]) -> Bool {
        guard !displays.isEmpty, !rect.isEmpty else { return false }
        switch self {
        case .offscreen: return !displays.contains(where:{ $0.intersects(rect) })
        case .isolated: return displays.contains(where:{ $0.contains(rect) })
        }
    }
}

// Resolve the owner window separately. This check is only for *other*
// windows of that same PID. Off-display panels can have isOnScreen == false.
private func conflicts(_ layer: Int, _ visible: Bool, _ rect: CGRect, _ frame: CGRect) -> Bool {
    layer == 0 || visible || (!rect.isEmpty && rect.intersects(frame))
}

// AppKit can keep non-presented, untitled surfaces at layer zero. Only
// an explicitly numbered foreground window may register such siblings.
// A hidden sibling is never eligible as a destination, even after a swap.
private func auxiliary(_ id: CGWindowID, _ visible: Bool, _ rect: CGRect, _ owner: CGRect) -> Bool {
    id != 0 && !visible && !rect.isEmpty && !rect.intersects(owner)
}

private func windowOwner(_ raw: Any?) throws -> pid_t {
    guard let value = raw as? NSNumber, CFGetTypeID(value) == CFNumberGetTypeID(),
          let pid = pid_t(exactly:value), pid >= 0 else { throw Failure.unavailable }
    return pid
}

private func checkWindows(_ rows: [NSDictionary], pid: pid_t, number: CGWindowID, frame: CGRect,
                          foreground: Bool, hidden: [CGWindowID:CGRect]) throws {
    var remaining = hidden, found = false
    // The compositor returns all apps. Bridge only this process's entries
    // to Swift dictionaries. An unknown owner is not proof of a different PID.
    for item in rows {
        guard try windowOwner(item[kCGWindowOwnerPID]) == pid else { continue }
        guard let row = item as? JSON, let id = row[kCGWindowNumber as String] as? UInt32,
              let layer = row[kCGWindowLayer as String] as? Int,
              let data = row[kCGWindowBounds as String] as? JSON,
              let rect = CGRect(dictionaryRepresentation:data as CFDictionary)
        else { throw Failure.unavailable }
        let flag = row[kCGWindowIsOnscreen as String]
        guard flag == nil || flag is Bool else { throw Failure.unavailable }
        let visible = flag as? Bool == true
        if id == number {
            guard !found, layer == 0, rect == frame, !foreground || visible,
                  row[kCGWindowAlpha as String] as? Double == 1 else { throw Failure.stale }
            found = true
        } else if let previous = remaining.removeValue(forKey:id) {
            let title = row[kCGWindowName as String]
            guard foreground, layer == 0, previous == rect, auxiliary(id,visible,rect,frame),
                  title == nil || title as? String == "" else { throw Failure.ambiguous }
        } else if conflicts(layer,visible,rect,frame) { throw Failure.ambiguous }
    }
    guard found, remaining.isEmpty else { throw Failure.stale }
}

private struct Selection {
    let pid: pid_t
    let scope: Scope
    let title, bundle: String
    let requested: CGWindowID
    let motion: Bool
    let adaptive: Bool
    let staged: Bool
    let paired: Bool
    let overlap: Bool

    // Bind, warm, arm, press and 13 frames. Frame four needs a prime
    // and a review, whereas the other twelve use prime, snap and frame.
    // Only the overlap protocol splits capture out of the fourth review.
    var messageLimit: Int { overlap ? 43 : staged ? 42 : (motion ? 17 : 16) }

    init(_ request: JSON) throws {
        var keys: Set<String> = ["n","op","pid","number","title","bundle","window","epoch",
                                 "scope","disposable","dedicatedDesktop"]
        // An older helper rejects unknown bind keys. Never negotiate an
        // adaptive request down to a plain motion or static binding.
        func enabled(_ key: String) throws -> Bool {
            guard let raw = request[key] else { return false }
            guard let flag = raw as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(),
                  flag.boolValue else { throw Failure.invalid }
            keys.insert(key)
            return true
        }
        motion = try enabled("motion")
        adaptive = try enabled("adaptive")
        staged = try enabled("staged")
        paired = try enabled("paired")
        overlap = try enabled("overlap")
        guard !adaptive || motion, !staged || adaptive, !paired || staged, !overlap || paired,
              Set(request.keys) == keys,
              let mode = Scope(rawValue:try text(request["scope"],32)),
              let disposable = request["disposable"] as? NSNumber,
              CFGetTypeID(disposable) == CFBooleanGetTypeID(), disposable.boolValue,
              let dedicated = request["dedicatedDesktop"] as? NSNumber,
              CFGetTypeID(dedicated) == CFBooleanGetTypeID(), dedicated.boolValue == (mode == .isolated)
        else { throw Failure.invalid }
        scope = mode
        pid = pid_t(try integer(request["pid"],2...Int(Int32.max)))
        requested = CGWindowID(try integer(request["number"],0...Int(UInt32.max)))
        title = try text(request["title"],512)
        bundle = try text(request["bundle"],256)
        // The host binds a unique token/epoch pair for this entire pipe.
        // Subsequent requests may never change either field or re-bind it.
        _ = try text(request["window"],20)
        _ = try text(request["epoch"],128)
    }

    func process() throws {
        guard let app = NSRunningApplication(processIdentifier:pid), !app.isTerminated,
              app.bundleIdentifier == bundle, !app.isHidden else { throw Failure.stale }
        switch scope {
        case .offscreen:
            guard app.activationPolicy == .prohibited, !app.isActive, let url = app.bundleURL,
                  Bundle(url:url)?.object(forInfoDictionaryKey:"LSBackgroundOnly") as? Bool == true
            else { throw Failure.blocked }
        case .isolated:
            guard app.activationPolicy == .regular, app.isActive,
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
            else { throw Failure.inactive }
        }
    }

    var trackHidden: Bool { adaptive && scope == .isolated && requested != 0 }

    // At this point seq counts *delivered* frames. Only the check of
    // frame three gates a speculative fourth capture. Give this one pass
    // the normal three lanes rather than throttling it to two.
    func throttleRoot(afterCapture: Bool, delivered: Int) -> Bool {
        paired && afterCapture && !(overlap && delivered == 2)
    }

    @MainActor func uniqueWindow() async throws -> (SCWindow,[CGWindowID:CGRect]) {
        let content = try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:false)
        let owned = content.windows.filter { $0.owningApplication?.processID == pid }
        let pinned = trackHidden
        guard let chosen = owned.first(where:{ $0.windowLayer == 0 && (!pinned || $0.windowID == requested) }),
              chosen.windowID != 0, requested == 0 || chosen.windowID == requested,
              chosen.title == title, chosen.owningApplication?.bundleIdentifier == bundle,
              !pinned || chosen.isOnScreen
        else { throw Failure.ambiguous }
        var hidden = [CGWindowID:CGRect]()
        for w in owned where w.windowID != chosen.windowID {
            let layer = Int(w.windowLayer)
            if pinned && layer == 0 && w.title == "" && w.owningApplication?.bundleIdentifier == bundle &&
                auxiliary(w.windowID,w.isOnScreen,w.frame,chosen.frame) {
                guard hidden.updateValue(w.frame,forKey:w.windowID) == nil else { throw Failure.ambiguous }
            } else if conflicts(layer,w.isOnScreen,w.frame,chosen.frame) { throw Failure.ambiguous }
        }
        return (chosen,hidden)
    }
}

// Only immutable coordinates and process identity cross the worker boundary.
// Each pass reads both the active display list and the selected CG window.
private struct WindowLocation: Sendable {
    let pid: pid_t
    let number: CGWindowID
    let frame: CGRect
    let scope: Scope

    func check() throws {
        var displays = [CGDirectDisplayID](repeating:0,count:32)
        var count: UInt32 = 0
        guard CGGetOnlineDisplayList(32,&displays,&count) == .success, count > 0, count < 32,
              scope.permits(frame,on:displays.prefix(Int(count)).map(CGDisplayBounds))
        else { throw Failure.inactive }
        // Use the selected window ID only. Never capture a display, a
        // rectangle of the desktop, or a neighbouring application.
        guard let entries = CGWindowListCopyWindowInfo(.optionIncludingWindow,number) as? [JSON],
              entries.count == 1, let row = entries.first,
              row[kCGWindowNumber as String] as? UInt32 == number,
              try windowOwner(row[kCGWindowOwnerPID as String]) == pid,
              row[kCGWindowLayer as String] as? Int == 0,
              row[kCGWindowAlpha as String] as? Double == 1,
              let bounds = row[kCGWindowBounds as String] as? JSON,
              CGRect(dictionaryRepresentation:bounds as CFDictionary) == frame,
              scope == .offscreen || row[kCGWindowIsOnscreen as String] as? Bool == true
        else { throw Failure.stale }
    }
}

private func requireOwner(_ element: AXUIElement, _ pid: pid_t) throws {
    var owner: pid_t = 0
    guard AXUIElementGetPid(element,&owner) == .success, owner == pid else { throw Failure.stale }
}

private func owned(_ element: AXUIElement, _ pid: pid_t, matching bound: AXUIElement? = nil,
                   fresh: Bool = false) throws -> AXUIElement {
    try requireOwner(element,pid)
    if let bound {
        guard CFEqual(element,bound) else { throw Failure.stale }
        if element !== bound { try requireOwner(bound,pid) }
        if !fresh { return bound }
    }
    guard AXUIElementSetMessagingTimeout(element,0.08) == .success else { throw Failure.unavailable }
    return element
}

private struct Part: Equatable {
    let node, parent: AXUIElement
    let role: String
    let kind: String?
    let rect: CGRect

    static func == (a: Part, b: Part) -> Bool {
        CFEqual(a.node,b.node) && CFEqual(a.parent,b.parent) &&
            a.role == b.role && a.kind == b.kind && a.rect == b.rect
    }
}

// Keep only immutable request descriptors. The CF arrays are never mutated,
// and each CopyMultiple call produces an independent set of values.
private struct Keys: @unchecked Sendable {
    let names: [String]
    let raw: CFArray
    let unique: Bool
    init(_ names: [String]) {
        self.names = names
        raw = names as CFArray
        unique = Set(names).count == names.count
    }

    static let flags = [kAXModalAttribute,"AXContainsProtectedContent",kAXHiddenAttribute]
    static let chrome = [kAXZoomButtonAttribute,kAXMinimizeButtonAttribute,kAXCloseButtonAttribute,
        kAXFullScreenButtonAttribute,kAXToolbarButtonAttribute,kAXTitleUIElementAttribute]
    private static let common = flags + [kAXRoleAttribute,kAXSubroleAttribute,kAXPositionAttribute,
        kAXSizeAttribute,kAXChildrenAttribute]
    static let application = Keys([kAXWindowsAttribute,kAXFrontmostAttribute,
        kAXFocusedWindowAttribute,kAXMainWindowAttribute])
    static let window = Keys(common + chrome + [kAXTitleAttribute,kAXMinimizedAttribute])
    static let child = Keys(common + [kAXParentAttribute,kAXWindowAttribute,kAXTopLevelUIElementAttribute])
}

private struct Attributes {
    private var values = [String:CFTypeRef]()

    init(_ element: AXUIElement, _ keys: Keys) throws {
        var raw: CFArray?
        guard keys.unique, AXUIElementCopyMultipleAttributeValues(element,keys.raw,[],&raw) == .success,
              let rows = raw as? [AnyObject], rows.count == keys.names.count else { throw Failure.unavailable }
        for (key,item) in zip(keys.names,rows) {
            if CFGetTypeID(item) == CFNullGetTypeID() { continue }
            if CFGetTypeID(item) == AXValueGetTypeID(), AXValueGetType(item as! AXValue) == .axError {
                var error = AXError.success
                guard AXValueGetValue(item as! AXValue,.axError,&error),
                      error == .noValue || error == .attributeUnsupported else { throw Failure.unavailable }
            } else { values[key] = item }
        }
    }
    subscript(_ key: String) -> CFTypeRef? { values[key] }

    func clear(_ keys: [String]) -> Bool {
        keys.allSatisfy { key in
            guard let flag = values[key] else { return true }
            return CFGetTypeID(flag) == CFBooleanGetTypeID() && flag as? Bool == false
        }
    }
    func matches(_ key: String,_ other: AXUIElement) -> Bool {
        values[key].map { CFEqual($0,other) } == true
    }
    func kind() throws -> String? {
        guard let value = values[kAXSubroleAttribute] else { return nil }
        guard let name = value as? String else { throw Failure.blocked }
        return name
    }
    func bounds() throws -> CGRect {
        var p = CGPoint.zero, s = CGSize.zero
        guard let pos = values[kAXPositionAttribute], CFGetTypeID(pos) == AXValueGetTypeID(),
              let dim = values[kAXSizeAttribute], CFGetTypeID(dim) == AXValueGetTypeID(),
              AXValueGetValue(pos as! AXValue,.cgPoint,&p), AXValueGetValue(dim as! AXValue,.cgSize,&s),
              p.x.isFinite, p.y.isFinite, s.width.isFinite, s.height.isFinite, s.width > 0, s.height > 0
        else { throw Failure.stale }
        return CGRect(origin:p,size:s)
    }
}

// A bound five-child root with one two-call job reaches the same
// throughput with two workers in the measured slow AX service. Restrict
// only that shape. Keep the other review and driver schedules separate.
private func limitRoot(count: Int, actions: Int, review: Bool, overlap: Bool, throttle: Bool) -> Bool {
    count == 5 && actions == 1 && (review ? overlap : throttle)
}

private func siblingLanes(_ count: Int, reviewRoot: Bool, pairedRoot: Bool = false) -> Int {
    if reviewRoot && (4...5).contains(count) { return count }
    if pairedRoot && count == 5 { return 2 }
    return min(3,count)
}

// Each lane operates on a distinct sibling handle. The first error
// closes admission, including follow-up action reads. Already running calls
// join here before the serial verifier can access any result or return.
private func readSiblings<Value: Sendable>(_ count: Int, reviewRoot: Bool = false,
    pairedRoot: Bool = false,
    budget: AXBudget? = nil,
    longer: (Int) -> Bool = { _ in false },
    _ read: @Sendable (Int, @Sendable () throws -> Void) throws -> Value) throws -> [Value] {
    guard (0...127).contains(count) else { throw Failure.blocked }
    if count == 0 { return [] }
    if count == 1 { return [try read(0,{ try budget?.check() })] }
    // Start two-trip reads first. Return each answer at its original
    // index so chrome and title adjacency cannot depend on completion order.
    let order = (0..<count).sorted { longer($0) && !longer($1) }
    let state = OSAllocatedUnfairLock(initialState:(next:0, failure:(any Error)?.none,
        rows:[Value?](repeating:nil,count:count)))
    @Sendable func active() throws {
        if let error = state.withLock({ $0.failure }) { throw error }
        try budget?.check()
    }
    let lanes = siblingLanes(count,reviewRoot:reviewRoot,pairedRoot:pairedRoot)
    DispatchQueue.concurrentPerform(iterations:lanes) { _ in
        while let i = state.withLock({ queue -> Int? in
            guard queue.failure == nil, queue.next < count else { return nil }
            defer { queue.next += 1 }
            return order[queue.next]
        }) {
            do {
                let value = try read(i,active)
                state.withLock { $0.rows[i] = value }
            } catch {
                state.withLock { if $0.failure == nil { $0.failure = error } }
                return
            }
        }
    }
    return try state.withLock { queue in
        if let error = queue.failure { throw error }
        return try queue.rows.map { value in
            guard let value else { throw Failure.unavailable }
            return value
        }
    }
}

// AXUIElement is a CF handle. The serial owner verifies PID and configures
// timeouts before dispatch. Only one lane reads a given child, with no writes
// to the shared parent or root. A result is transferred once, after the join.
private struct ChildRead: @unchecked Sendable {
    let child, parent, root: AXUIElement
    let chrome: Bool
    let expected: Part?

    struct Row: @unchecked Sendable {
        let fields: Attributes
        let part: Part
        let chrome: Bool
    }

    func copy(_ active: () throws -> Void) throws -> Row {
        try active()
        let a = try Attributes(child,.child)
        guard a.clear(Keys.flags), a.matches(kAXParentAttribute,parent), a.matches(kAXWindowAttribute,root),
              let role = a[kAXRoleAttribute] as? String else { throw Failure.blocked }
        let part = try Part(node:child,parent:parent,role:role,kind:a.kind(),rect:a.bounds())
        if let expected, part != expected { throw Failure.stale }
        if !chrome {
            try active()
            var names: CFArray?
            guard AXUIElementCopyActionNames(child,&names) == .success,
                  let actions = names as? [String], actions.isEmpty else { throw Failure.blocked }
        }
        return Row(fields:a,part:part,chrome:chrome)
    }
}

// At review the already-bound window can be read alongside the application.
// At the post boundary only the application and display are independent.
// Resolve the live root from the new catalog *after* both reads have joined.
private enum BoundaryRead: Sendable { case application, window, display }

private func readBoundary<Value: Sendable>(staged: Bool, bound: Bool, final: Bool,
    display: Bool, read: @Sendable (BoundaryRead) throws -> Value) throws ->
    (app: Value, pinned: Value?, display: Value?) {
    let paired = staged && bound && !final
    guard !display || (staged && bound) else { throw Failure.invalid }
    let jobs: [BoundaryRead] = [.application] + (paired ? [.window] : []) + (display ? [.display] : [])
    let rows = try readSiblings(jobs.count) { i,_ in try read(jobs[i]) }
    return (rows[0],paired ? rows[1] : nil,display ? rows[jobs.count-1] : nil)
}

private func windowAX(_ target: Selection, _ frame: CGRect, _ application: AXUIElement,
                      repeating bound: [Part]? = nil, final: Bool = false,
                      reviewing: Bool = false, throttleRoot: Bool = false, third: Bool = false,
                      location: WindowLocation? = nil, budget: AXBudget? = nil,
                      milestone: (StaticString,UInt64) -> Void = { _,_ in },
                      rootBatch: (Int,Int,Int) -> Void = { _,_,_ in },
                      rootChecked: () -> Void = {}) throws -> [Part] {
    try requireOwner(application,target.pid)
    // Both handles are already pinned to this process and use independent
    // messaging timeouts. Read new values on every pass. Each lane owns one
    // handle until the pair joins. Application and window cannot alias.
    struct Boundary: @unchecked Sendable {
        let application: AXUIElement
        let root: AXUIElement?
        let location: WindowLocation?
        struct Row: @unchecked Sendable {
            let fields: Attributes?
#if FREEDIVE_WINDOW_TIMING
            let end = uptime()
#endif
        }
        func read(_ task: BoundaryRead) throws -> Row {
            switch task {
            case .application: return try Row(fields:Attributes(application,.application))
            case .window:
                guard let root else { throw Failure.stale }
                return try Row(fields:Attributes(root,.window))
            case .display:
                guard let location else { throw Failure.stale }
                try location.check()
                return Row(fields:nil)
            }
        }
    }
    let handles = Boundary(application:application,root:bound?.first?.node,location:location)
    if target.staged, !final, let pinned = handles.root {
        try requireOwner(pinned,target.pid)
        guard !CFEqual(pinned,application) else { throw Failure.stale }
    }
    let boundary = try readBoundary(staged:target.staged,bound:handles.root != nil,final:final,
                                    display:location != nil) { job in
        try budget?.check()
        return try handles.read(job)
    }
    guard let app = boundary.app.fields else { throw Failure.unavailable }
#if FREEDIVE_WINDOW_TIMING
    if let display = boundary.display {
        milestone("displayEndUs",display.end)
        milestone("appReadEndUs",boundary.app.end)
    }
#endif
    guard let windows = app[kAXWindowsAttribute] as? [AXUIElement],
          windows.count == 1, let liveRoot = windows.first else { throw Failure.ambiguous }
    // At the posting boundary use only handles returned by this scan.
    // The bound tree constrains identity and order, never the values read.
    let root = try owned(liveRoot,target.pid,matching:bound?.first?.node,fresh:final)
    guard !CFEqual(root,application) else { throw Failure.stale }
    let win: Attributes
    if let row = boundary.pinned {
        guard let fields = row.fields else { throw Failure.unavailable }
        win = fields
    } else {
        try budget?.check()
        win = try Attributes(root,.window)
    }
#if FREEDIVE_WINDOW_TIMING
    if location != nil { milestone("windowReadEndUs",boundary.pinned?.end ?? uptime()) }
#endif
    let subrole = try win.kind()
    guard win[kAXRoleAttribute] as? String == kAXWindowRole,
          subrole == nil || subrole == kAXStandardWindowSubrole,
          win[kAXTitleAttribute] as? String == target.title,
          win.clear(Keys.flags + [kAXMinimizedAttribute]), try win.bounds() == frame
    else { throw Failure.stale }
    if target.scope == .isolated {
        guard app[kAXFrontmostAttribute] as? Bool == true,
              app.matches(kAXFocusedWindowAttribute,root), app.matches(kAXMainWindowAttribute,root)
        else { throw Failure.inactive }
    } else if !app.clear([kAXFrontmostAttribute]) { throw Failure.inactive }
    rootChecked()
    var stack = [(root,win)], parts = [Part(node:root,parent:root,role:kAXWindowRole,kind:subrole,rect:frame)]
    if let bound, bound.first != parts.first { throw Failure.stale }
    var icon: CGRect?
    while let (node,attrs) = stack.popLast() {
        guard let list = attrs[kAXChildrenAttribute] as? [AXUIElement],
              list.count + parts.count <= 128 else { throw Failure.blocked }
        func query(_ child: AXUIElement,_ expected: Part?) throws -> ChildRead {
            if let expected, !CFEqual(expected.parent,node) { throw Failure.stale }
            let handle = try owned(child,target.pid,matching:expected?.node,fresh:final)
            let chrome = CFEqual(node,root) && Keys.chrome.contains(where:{ win.matches($0,child) })
            return ChildRead(child:handle,parent:node,root:root,chrome:chrome,expected:expected)
        }
        // Only a live, ordered list matching the bound tree can be batched.
        // Never speculate into descendants or fall back on a partial batch.
        let rows = try bound.map { previous in
            let end = parts.count + list.count
            guard end <= previous.count, end == previous.count || !CFEqual(previous[end].parent,node)
            else { throw Failure.stale }
            let reviewRoot = target.paired && (reviewing || final) && CFEqual(node,root)
            // Frame three competes with the independent driver's scan.
            // Admit all five direct jobs only on this bound tree, and
            // only if exactly one needs a second round trip (below).
            let candidate = third && target.overlap && !reviewing && !final &&
                CFEqual(node,root) && list.count == 5
            if candidate || siblingLanes(list.count,reviewRoot:reviewRoot) > 3 {
                // Reject aliases before configuring or dispatching any lane.
                for (i,child) in list.enumerated() {
                    guard !CFEqual(child,application), !CFEqual(child,root),
                          !list.prefix(i).contains(where:{ CFEqual($0,child) })
                    else { throw Failure.blocked }
                }
            }
            let inputs = try list.enumerated().map { try query($1,previous[parts.count+$0]) }
            // Keep the identity and alias checks above, even for a narrowed
            // batch. Re-read all child values and action lists on every pass.
            let direct = CFEqual(node,root)
            let actions = inputs.count(where:{ !$0.chrome })
            let limited = direct && limitRoot(count:inputs.count,actions:actions,
                review:reviewRoot,overlap:target.overlap,throttle:throttleRoot)
            let wide = (reviewRoot || (candidate && actions == 1)) && !limited
#if FREEDIVE_WINDOW_TIMING
            if direct && location != nil { milestone("rootBatchStartUs",uptime()) }
#endif
            let rows = try readSiblings(inputs.count,reviewRoot:wide,pairedRoot:limited,budget:budget,
                                        longer:{ !inputs[$0].chrome }) { try inputs[$0].copy($1) }
#if FREEDIVE_WINDOW_TIMING
            if direct {
                if location != nil { milestone("rootBatchEndUs",uptime()) }
                rootBatch(rows.count,actions,
                          siblingLanes(rows.count,reviewRoot:wide,pairedRoot:limited))
            }
#endif
            return rows
        }
        for (i,child) in list.enumerated() {
            guard !parts.contains(where:{ CFEqual($0.node,child) }) else { throw Failure.blocked }
            let row = try rows?[i] ?? query(child,nil).copy({})
            let a = row.fields, kind = row.part.kind, role = row.part.role, rect = row.part.rect
            parts.append(row.part)
            if row.chrome {
                guard role == kAXButtonRole || role == kAXStaticTextRole,
                      rect.maxY <= frame.minY + 44 else { throw Failure.blocked }
                if let icon, win.matches(kAXTitleUIElementAttribute,child) {
                    guard role == kAXStaticTextRole, a.matches(kAXTopLevelUIElementAttribute,root),
                          frame.contains(rect), rect.height <= 24,
                          (0...2).contains(rect.minX-icon.maxX), abs(rect.midY-icon.midY) <= 1
                    else { throw Failure.blocked }
                }
                continue
            }
            if role == kAXImageRole {
                guard target.trackHidden, icon == nil, CFEqual(node,root), kind == nil,
                      a.matches(kAXTopLevelUIElementAttribute,root), i+1 < list.count,
                      win.matches(kAXTitleUIElementAttribute,list[i+1]),
                      a[kAXChildrenAttribute] == nil || (a[kAXChildrenAttribute] as? [AXUIElement])?.isEmpty == true,
                      frame.contains(rect), rect.width == 18, rect.height == 18, rect.maxY <= frame.minY+44
                else { throw Failure.blocked }
                icon = rect
                continue
            }
            guard role == kAXGroupRole, kind == nil || kind == kAXUnknownSubrole, frame.contains(rect)
            else { throw Failure.blocked }
            stack.append((row.part.node,a))
        }
    }
    return parts
}

// Authority for one visual action. The native guard is single-use even
// when the request fails. No transport accepts unbound points or replays.
private struct Grant: Equatable {
    let id: String
    let point: CGPoint
    init(_ request: JSON, _ frame: CGRect) throws {
        id = try text(request["id"],36)
        point = CGPoint(x:try number(request["x"]),y:try number(request["y"]))
        guard UUID(uuidString:id) != nil, point.x >= 8, point.x < frame.width - 8,
              point.y >= 44, point.y < frame.height - 8 else { throw Failure.blocked }
    }
}

private struct Frame {
    let at: UInt64
    let pixels: Data
}

// Take an owned, tightly packed copy before releasing the pixel-buffer
// lock. Never export row padding or retain a pointer into the live buffer.
private func packedPixels(_ source: UnsafeRawPointer, row: Int, height: Int, stride: Int) throws -> Data {
    guard row > 0, height > 0, stride >= row, stride <= Int.max/height else { throw Failure.capture }
    let bytes = height*row
    if row == stride { return Data(bytes:source,count:bytes) }
    guard let dest = malloc(bytes) else { throw Failure.capture }
    for i in 0..<height {
        dest.advanced(by:i*row).copyMemory(from:source.advanced(by:i*stride),byteCount:row)
    }
    return Data(bytesNoCopy:dest,count:bytes,deallocator:.free)
}

// One read-only permission query per prime. No window handle, pixels or
// input capabilities go to the worker. Only its own capture may join it.
private struct Readiness: Sendable {
    let seq: Int
    let began, ended: UInt64
    let allowed: Bool

    func requireReady(for proof: Prime, at now: UInt64) throws {
        guard seq == proof.seq, began >= proof.checked, ended >= began, now >= ended
        else { throw Failure.stale }
        if seq == 4 {
            guard let accepted = proof.reviewAccepted, accepted >= proof.checked, began >= accepted
            else { throw Failure.stale }
        }
        guard allowed else { throw Failure.permission }
        try proof.validate(now,"request")
    }
}

// A prime is one completed pre-capture AX check, not a frame or a grant.
// The checks bound both time spent acquiring the proof and idle time after it.
private struct Prime {
    let seq: Int
    let started, checked: UInt64
    var reviewAccepted: UInt64? = nil
    private(set) var readiness: Task<Readiness,Never>? = nil

    func preparingAccess(_ paired: Bool) -> Prime {
        // Frame three may hand off its AX proof, never a permission result.
        // Wait for the explicit fourth prime before starting this probe.
        guard paired, readiness == nil, seq != 4 || reviewAccepted != nil else { return self }
        var next = self
        next.readiness = Task.detached { [seq] in
            let began = uptime()
            async let screen = CGPreflightScreenCaptureAccess()
            async let input = CGPreflightPostEventAccess()
            let (canSee,canPost) = await (screen,input)
            return Readiness(seq:seq,began:began,ended:uptime(),allowed:canSee && canPost)
        }
        return next
    }
    func validate(_ now: UInt64, _ phase: StaticString = "take") throws {
        guard checked >= started, now >= checked else { throw Deadline("prime-clock",phase) }
        guard now-checked <= 60_000_000 else { throw Deadline("prime-idle",phase) }
        guard fresh(started,now) else { throw Deadline("prime-age",phase) }
    }
}

// The time spent waiting for the host to request the pixels is charged to
// the original capture. The presentation timestamp is never replaced.
private struct HeldFrame {
    let seq: Int
    let requested: UInt64
    let image: Frame

    func validate(_ now: UInt64, _ phase: StaticString = "take") throws {
        guard image.at >= requested, now >= image.at else { throw Deadline("frame-clock",phase) }
        guard fresh(requested,now) else { throw Deadline("frame-age",phase) }
    }
}

// The paired arm carries only the parsed intent. It cannot authorize a
// capture, review or press until the following full window check succeeds.
private struct PendingArm {
    let action: Grant
    let motion: MotionCheck
#if FREEDIVE_WINDOW_TIMING
    let accepted = uptime()
#endif
}

private enum CaptureStage {
    case idle
    case pending(PendingArm)
    case closed
    // A full post-check can also open the next exposure within a pair.
    // Never carry it across arm or press. The host still has to accept it.
    case between(Prime)
    case primed(Prime)
    case buffered(HeldFrame)
    // No pixels have been delivered. Only the bound review can consume #4.
    case prefetched(third: UInt64, frame: HeldFrame)

    // Called on the serial command pipe after the mandatory bind and warm.
    // seq counts delivered frames only. No new capture may straddle either
    // approval or the one permitted press.
    func next(seq: Int, armed: Bool, spent: Bool, overlap: Bool = false) -> String? {
        guard (0..<13).contains(seq) else { return nil }
        if case .pending = self {
            return seq == 2 && !armed && !spent ? "prime" : nil
        }
        if case .idle = self {
            if seq == 2 && !armed && !spent { return "arm" }
            if seq == 4 && armed && !spent { return "press" }
        }
        guard armed == (seq == 2 || seq == 3), spent == (seq >= 4) else { return nil }
        switch self {
        case .pending, .closed: return nil
        case .idle: return "prime"
        case .between(let proof):
            return (seq == 1 || seq == 3) && proof.seq == seq + 1 ? "prime" : nil
        case .primed(let proof):
            guard proof.seq == seq + 1 else { return nil }
            if seq == 3 && overlap { return proof.reviewAccepted != nil ? "prefetch" : nil }
            return seq == 3 ? "review" : "snap"
        case .buffered(let held):
            return seq != 3 && held.seq == seq + 1 ? "frame" : nil
        case .prefetched(_,let held):
            return overlap && seq == 3 && held.seq == 4 ? "review" : nil
        }
    }

    // Consume before any fallible AX work. Only a successful prime can
    // reopen this pipe. A failed scan must not allow another arm or prime.
    mutating func takeArm() throws -> PendingArm {
        guard case .pending(let arm) = self else { throw Failure.stale }
        self = .closed
        return arm
    }

    mutating func acceptPair(_ next: Int, at now: UInt64) throws -> Prime {
        guard case .between(var proof) = self else { throw Failure.stale }
        self = .idle
        guard (next == 2 || next == 4), proof.seq == next else { throw Failure.stale }
        try proof.validate(now)
        if next == 4 {
            guard proof.reviewAccepted == nil, proof.readiness == nil else { throw Failure.stale }
            proof.reviewAccepted = now
        }
        self = .primed(proof)
        return proof
    }

    mutating func takePrime(_ next: Int, at now: UInt64) throws -> Prime {
        guard case .primed(let proof) = self, proof.seq == next else { throw Failure.stale }
        self = .idle
        try proof.validate(now)
        return proof
    }

    mutating func takeFrame(_ next: Int, at now: UInt64) throws -> HeldFrame {
        guard case .buffered(let held) = self, held.seq == next, next != 4 else { throw Failure.stale }
        self = .idle
        try held.validate(now)
        return held
    }

    mutating func takePrefetch(after third: UInt64, at now: UInt64) throws -> HeldFrame {
        guard case .prefetched(let original,let held) = self else { throw Failure.stale }
        // No replay or replacement once review begins, including on expiry.
        // Only the end of a successful independent review reopens the pipe.
        self = .closed
        guard original == third, held.seq == 4, held.requested > third else { throw Failure.stale }
        try held.validate(now)
        try checkPostTime(third,held.image.at,now,"review-start")
        return held
    }
}

// The SDK searches the whole review frame for competing matches. Independently
// require unchanged BGRA bytes around both witnesses and bounded changes
// elsewhere. A few widely scattered pixels can be a full-window transition.
private struct MotionCheck: Sendable {
    private let width, height: Int
    private let protected: [CGRect]
    private let adaptive: Bool

    init(_ request: JSON, _ grant: Grant, width: Int, height: Int, adaptive: Bool = false) throws {
        self.width = width
        self.height = height
        self.adaptive = adaptive
        let bounds = CGRect(x:0,y:0,width:width,height:height)
        let content = CGRect(x:8,y:44,width:width-16,height:height-52)
        func rect(_ key: String) throws -> CGRect {
            guard let raw = request[key] as? JSON, raw.count == 4 else { throw Failure.invalid }
            let box = CGRect(x:try integer(raw["x"],0...width), y:try integer(raw["y"],0...height),
                             width:try integer(raw["width"],6...512), height:try integer(raw["height"],6...512))
            guard content.contains(box) else { throw Failure.blocked }
            return box
        }
        let box = try rect("box"), marker = try rect("marker")
        guard grant.point == CGPoint(x:box.midX,y:box.midY),
              box.maxX < marker.minX || marker.maxX < box.minX ||
              box.maxY < marker.minY || marker.maxY < box.minY else { throw Failure.blocked }
        protected = [box,marker].map { $0.insetBy(dx:-8,dy:-8).intersection(bounds) }
    }

    func verify(_ a: Data, _ b: Data) throws {
        guard a.count == width*height*4, b.count == a.count else { throw Failure.invalid }
        try a.withUnsafeBytes { (lhs: UnsafeRawBufferPointer) in
            try b.withUnsafeBytes { (rhs: UnsafeRawBufferPointer) in
                guard let left = lhs.baseAddress, let right = rhs.baseAddress else { throw Failure.invalid }
                for rect in protected {
                    let length = 4*Int(rect.width)
                    for y in Int(rect.minY)..<Int(rect.maxY) {
                        let i = 4*(width*y+Int(rect.minX))
                        guard memcmp(left+i,right+i,length) == 0 else { throw Failure.changed }
                    }
                }
                let columns = (width+15)/16, rows = (height+15)/16
                var tilesLeft = (columns*rows+3)/4, pixelsLeft = width*height/16
                var lastRow = [Int](repeating:-1,count:columns)
                var strong = [Int](repeating:0,count:adaptive ? columns : 0)
                for y in 0..<height {
                    let start = 4*width*y
                    if memcmp(left+start,right+start,width*4) == 0 { continue }
                    for x in stride(from:0,to:width,by:16) {
                        let i = start+4*x, length = min(16,width-x)*4
                        if memcmp(left+i,right+i,length) == 0 { continue }
                        if lastRow[x/16] != y/16 {
                            lastRow[x/16] = y/16
                            if adaptive { strong[x/16] = 0 }
                            tilesLeft -= 1
                            guard tilesLeft >= 0 else { throw Failure.changed }
                        }
                        for k in stride(from:i,to:i+length,by:4) {
                            if left.loadUnaligned(fromByteOffset:k,as:UInt32.self) !=
                               right.loadUnaligned(fromByteOffset:k,as:UInt32.self) {
                                pixelsLeft -= 1
                                guard pixelsLeft >= 0 else { throw Failure.changed }
                                if adaptive {
                                    // BGRA. Count a strong change once per pixel,
                                    // even if all three colour channels moved.
                                    guard lhs[k+3] == rhs[k+3] else { throw Failure.changed }
                                    if abs(Int(lhs[k])-Int(rhs[k])) >= 32 ||
                                       abs(Int(lhs[k+1])-Int(rhs[k+1])) >= 32 ||
                                       abs(Int(lhs[k+2])-Int(rhs[k+2])) >= 32 {
                                        strong[x/16] += 1
                                        guard strong[x/16] <= 64 else { throw Failure.changed }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

// Immutable copies only. No AX object, permission, grant, mutable session
// state or pipe is available to this child. A failed check never releases
// pixels; the caller still joins both other checks before returning success.
private struct PixelCheck: Sendable {
    let rule: MotionCheck
    let previous, current: Data

    struct Completion: Sendable {
#if FREEDIVE_WINDOW_TIMING
        let began, ended: UInt64
#endif
    }

    func run() async throws -> Completion {
#if FREEDIVE_WINDOW_TIMING
        let began = uptime()
#endif
        try rule.verify(previous,current)
#if FREEDIVE_WINDOW_TIMING
        return Completion(began:began,ended:uptime())
#else
        return Completion()
#endif
    }
}

// A review narrows the post deadline. It never renews the third-frame lease.
private func checkPostTime(_ third: UInt64, _ review: UInt64?, _ now: UInt64, _ phase: StaticString) throws {
    guard fresh(third,now) else { throw Deadline("third-age",phase) }
    guard let fourth = review else { return }
    guard fourth > third, now >= fourth else { throw Deadline("review-clock",phase) }
    guard now-fourth <= 60_000_000 else { throw Deadline("review-age",phase) }
}

// Admission is based only on the original image times, never on an
// estimate. An expired pass cannot enqueue another attribute/action read.
// Outstanding calls still join. The separate post gate is mandatory.
private struct AXBudget: Sendable {
    let third, fourth: UInt64
    let final: Bool

    func check(_ now: UInt64 = uptime()) throws {
        do { try checkPostTime(third,fourth,now,final ? "post-ax" : "review-ax") }
        catch let error as Deadline { throw Deadline(error.rule,error.phase,axStop:now) }
    }
}

// This probe belongs to one press and cannot produce or reuse a grant.
private func postPermission() async -> (began: UInt64, ended: UInt64, allowed: Bool) {
    let began = uptime()
    let allowed = CGPreflightPostEventAccess()
    return (began,uptime(),allowed)
}

@MainActor private final class Window {
    let target: Selection
    let stamp: ProcessStamp
    let application: AXUIElement
    let parts: [Part]
    let hidden: [CGWindowID:CGRect]
    let number: CGWindowID
    let width, height: Int
    let frame: CGRect
    let filter: SCContentFilter
    let config: SCStreamConfiguration
    var seq = 0
    var timing = WindowTiming()
    private var grant: Grant?
    private var saved: Frame?
    private var spent = false
    private var motion: MotionCheck?
    private var reviewed: (third: UInt64, fourth: UInt64)?
    private var stage = CaptureStage.idle

    init(_ selection: Selection, _ parent: pid_t) async throws {
        let mark = try ProcessStamp(selection.pid,parent)
        let age = Date().timeIntervalSince1970 - Double(mark.seconds)
        guard age >= 0 && age <= 300 else { throw Failure.stale }
        try access()
        try selection.process()
        let (chosen,siblings) = try await selection.uniqueWindow()
        hidden = siblings
        guard let w = Int(exactly:chosen.frame.width), let h = Int(exactly:chosen.frame.height),
              (17...16384).contains(w), (53...16384).contains(h), w*h <= 4096*2160
        else { throw Failure.ambiguous }
        try mark.check()
        target = selection
        stamp = mark
        number = chosen.windowID
        frame = chosen.frame
        width = w
        height = h
        application = try owned(AXUIElementCreateApplication(selection.pid),selection.pid)
        parts = try windowAX(selection,chosen.frame,application)
        filter = SCContentFilter(desktopIndependentWindow:chosen)
        let options = SCStreamConfiguration()
        options.width = w
        options.height = h
        options.scalesToFit = true
        options.preservesAspectRatio = true
        options.captureResolution = .nominal
        options.ignoreGlobalClipSingleWindow = true
        options.ignoreShadowsSingleWindow = true
        options.showsCursor = false
        options.capturesAudio = false
        options.colorSpaceName = CGColorSpace.sRGB
        options.pixelFormat = kCVPixelFormatType_32BGRA
        if #available(macOS 14.2, *) { options.includeChildWindows = false }
        config = options
        try check()
    }

    func warm() async throws {
        // The SDK has now checked the original AX grant again after bind.
        try access()
        try check()
        // Start the capture service before measuring a live decision. This
        // cold sample is discarded and cannot mint a frame, grant or receipt.
        _ = try await SCScreenshotManager.captureSampleBuffer(contentFilter:filter,configuration:config)
        try check()
    }

    func requireNext(_ op: String) throws {
        if target.staged {
            guard stage.next(seq:seq,armed:grant != nil,spent:spent,overlap:target.overlap) == op
            else { throw Failure.invalid }
        } else if op == "prime" || op == "snap" || op == "prefetch" { throw Failure.invalid }
    }

    private func checkProcess() throws {
        try stamp.check()
        guard sessionAvailable() else { throw Failure.inactive }
        try target.process()
    }

    private var location: WindowLocation {
        WindowLocation(pid:target.pid,number:number,frame:frame,scope:target.scope)
    }

    private func checkIdentity() throws {
        try checkProcess()
        try location.check()
    }

    private func checkCompositor(final: Bool) throws {
        // AX queries can take several refresh cycles. Check compositor
        // identity again after them, including non-AX panels before posting.
        if final || target.trackHidden {
            guard let windows = CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements],kCGNullWindowID) as? [NSDictionary]
            else { throw Failure.unavailable }
            try checkWindows(windows,pid:target.pid,number:number,frame:frame,
                             foreground:target.scope == .isolated,hidden:hidden)
        }
        try stamp.check()
    }

    private func readWindowAX(final: Bool, afterCapture: Bool = false, budget: AXBudget? = nil) throws {
        let reviewing = target.paired && seq == 3 && grant != nil && !spent && reviewed == nil
        let concurrent = target.overlap && (reviewing || final)
        guard concurrent == (budget != nil), budget == nil || budget?.final == final else { throw Failure.invalid }
        if concurrent {
            timing.mark("identityStartUs")
            try checkProcess()
        } else { try checkIdentity() }
        timing.mark("axBeginUs")
        guard try windowAX(target,frame,application,repeating:parts,final:final,
                           reviewing:reviewing,
                           throttleRoot:target.throttleRoot(afterCapture:afterCapture,delivered:seq),
                           third:afterCapture && seq == 2,
                           location:concurrent ? location : nil,budget:budget,
                           milestone:{ timing.mark($0,$1) },
                           rootBatch:{ count,actions,lanes in
#if FREEDIVE_WINDOW_TIMING
                               timing.rootBatch(count:count,actions:actions,lanes:lanes)
#endif
                           },
                           rootChecked:{ timing.mark("rootCheckedUs") }) == parts
        else { throw Failure.stale }
        timing.mark("axEndUs")
    }

    private func finishCheck(final: Bool) throws -> UInt64 {
        try checkCompositor(final:final)
        let checked = uptime()
        timing.mark("checkedUs",checked)
        return checked
    }

    @discardableResult
    private func check(final: Bool = false, afterCapture: Bool = false, budget: AXBudget? = nil) throws -> UInt64 {
        try readWindowAX(final:final,afterCapture:afterCapture,budget:budget)
        return try finishCheck(final:final)
    }

    // Both protocols use the same physical capture and timestamp checks.
    // Callers must finish the full post-capture check before releasing pixels.
    private nonisolated static func copyPixels(_ buffer: CMSampleBuffer, _ width: Int,
                                               _ height: Int) throws -> Data {
        guard buffer.isValid, buffer.dataReadiness == .ready, let image = buffer.imageBuffer,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
              CVPixelBufferGetWidth(image) == width, CVPixelBufferGetHeight(image) == height,
              CVPixelBufferGetBytesPerRow(image) >= width*4,
              CVPixelBufferLockBaseAddress(image,.readOnly) == kCVReturnSuccess
        else { throw Failure.capture }
        defer { CVPixelBufferUnlockBaseAddress(image,.readOnly) }
        guard let source = CVPixelBufferGetBaseAddress(image) else { throw Failure.capture }
        return try packedPixels(source,row:width*4,height:height,stride:CVPixelBufferGetBytesPerRow(image))
    }

    private func grab(_ at: UInt64) async throws -> Frame {
        timing.mark("requestUs",at)
        timing.mark("callUs")
        if target.overlap && (seq == 2 || seq == 3) {
            // Copy this one requested sample on its delivery queue. Only
            // owned bytes leave the callback. Charge the full queue delay
            // to the original presentation time, including the return hop.
            let w = width, h = height
            let (image,received,copied): (Frame,UInt64,UInt64) = try await withCheckedThrowingContinuation { reply in
                SCScreenshotManager.captureSampleBuffer(contentFilter:filter,configuration:config) { buffer,error in
                    let arrived = uptime()
                    do {
                        guard let buffer, error == nil else { throw Failure.capture }
                        var clock = WindowTiming()
                        let pts = try sampleTime(buffer.presentationTimeStamp,at,arrived,&clock)
                        let pixels = try Window.copyPixels(buffer,w,h)
                        reply.resume(returning:(Frame(at:pts,pixels:pixels),arrived,uptime()))
                    } catch { reply.resume(throwing:error) }
                }
            }
            timing.mark("receivedUs",received)
            timing.mark("ptsUs",image.at)
            timing.mark("copiedUs",copied)
            return image
        }
        let buffer = try await SCScreenshotManager.captureSampleBuffer(contentFilter:filter,configuration:config)
        let captured = try sampleTime(buffer.presentationTimeStamp,at,uptime(),&timing)
        let pixels = try Self.copyPixels(buffer,width,height)
        timing.mark("copiedUs")
        return Frame(at:captured,pixels:pixels)
    }

    private func image() async throws -> Frame {
        try check()
        let at = uptime()
        let current = try await grab(at)
        try check()
        guard fresh(at,uptime()) else { throw Deadline("frame-age","image") }
        return current
    }

    func prime() throws -> JSON {
        guard target.staged else { throw Failure.invalid }
        let start = uptime()
        if target.paired && (seq == 1 || seq == 3) {
            // A lost or expired handoff is terminal. Do not refresh its
            // time, scan a replacement, or capture until an explicit snap.
            guard case .between(let proof) = stage else { throw Failure.stale }
            timing.mark("primeStartUs",proof.started)
            timing.mark("primeEndUs",proof.checked)
            if seq == 3 {
                guard let third = saved, grant != nil, !spent, reviewed == nil,
                      proof.started >= third.at, fresh(third.at,start)
                else { throw Deadline("third-age","prime-start") }
                timing.mark("thirdUs",third.at)
            }
            let accepted = try stage.acceptPair(seq+1,at:start)
            if seq == 3 { stage = .primed(accepted.preparingAccess(true)) }
            return ["seq":accepted.seq]
        }
        timing.mark("primeStartUs",start)
        let pending: PendingArm?
        if target.paired && seq == 2 {
            guard grant == nil, motion == nil, saved != nil, !spent, reviewed == nil else { throw Failure.stale }
            let arm = try stage.takeArm()
#if FREEDIVE_WINDOW_TIMING
            timing.mark("armAcceptedUs",arm.accepted)
#endif
            pending = arm
        } else { pending = nil }
        if seq == 3 {
            guard let third = saved, fresh(third.at,start) else { throw Deadline("third-age","prime-start") }
            timing.mark("thirdUs",third.at)
        }
        try check()
        let proof = Prime(seq:seq+1,started:start,checked:uptime())
        timing.mark("primeEndUs",proof.checked)
        try proof.validate(proof.checked,"prime-end")
        if seq == 3 {
            guard let third = saved, fresh(third.at,proof.checked) else { throw Deadline("third-age","prime-end") }
        }
        if let pending {
            // This scan began after approval and used no earlier AX data.
            // Keep the original prime timestamps for the capture checks.
            grant = pending.action
            motion = pending.motion
        }
        stage = .primed(proof.preparingAccess(target.paired))
        return ["seq":proof.seq]
    }

    private func stagedCapture(reviewing third: UInt64? = nil) async throws -> HeldFrame {
        guard target.staged, (seq == 3) == (third != nil) else { throw Failure.invalid }
        let start = uptime()
        if case .primed(let proof) = stage {
            timing.mark("primeStartUs",proof.started)
            timing.mark("primeEndUs",proof.checked)
        }
        let proof = try stage.takePrime(seq+1,at:start)
        if let third, !fresh(third,start) { throw Deadline("third-age","take") }
        // The pre-check may overlap a driver scan. Recheck permissions and
        // live process, session, display and compositor identity at capture.
        // Both permission probes are read-only. Join them before the
        // final identity checks and never start capture on a partial grant.
        guard sessionAvailable() else { throw Failure.inactive }
        if target.paired {
            guard let probe = proof.readiness else { throw Failure.stale }
            guard AXIsProcessTrusted() else { throw Failure.permission }
            let access = await probe.value
            timing.mark("permissionStartUs",access.began)
            timing.mark("permissionEndUs",access.ended)
            try access.requireReady(for:proof,at:uptime())
        } else {
            async let screen = CGPreflightScreenCaptureAccess()
            async let input = CGPreflightPostEventAccess()
            guard AXIsProcessTrusted(), await screen, await input else { throw Failure.permission }
        }
        timing.mark("permissionUs")
        try checkIdentity()
        timing.mark("identityUs")
        try checkCompositor(final:false)
        let at = uptime()
        timing.mark("preflightUs",at)
        try proof.validate(at,"request")
        if let third, !fresh(third,at) { throw Deadline("third-age","request") }
        let held = HeldFrame(seq:proof.seq,requested:at,image:try await grab(at))
        try proof.validate(held.image.at,"pts")
        try held.validate(uptime(),"copy")
        return held
    }

    func snap() async throws -> JSON {
        let held = try await stagedCapture()
        stage = .buffered(held)
        return ["seq":held.seq,"at":String(held.image.at)]
    }

    // The host has matched image three but its independent AX scan may
    // still be in flight. Reserve one image in this process only. The
    // header conveys neither pixels, a fresh lease, nor a posting grant.
    func prefetch() async throws -> JSON {
        guard target.overlap, seq == 3, !spent, grant != nil, motion != nil,
              let third = saved, reviewed == nil else { throw Failure.stale }
        timing.mark("thirdUs",third.at)
        let held = try await stagedCapture(reviewing:third.at)
        try checkPostTime(third.at,held.image.at,uptime(),"copy")
        stage = .prefetched(third:third.at,frame:held)
        return ["seq":held.seq,"at":String(held.image.at)]
    }

    private func finish(_ held: HeldFrame, budget: AXBudget? = nil) throws -> Prime? {
        let start = uptime()
        try held.validate(start,"before-check")
        let end = try check(afterCapture:true,budget:budget)
        try held.validate(uptime(),"after-check")
        guard target.paired, held.seq == 1 || held.seq == 3 else { return nil }
        // Each pair has identical post/pre identity, AX and compositor
        // requirements. Keep the original clocks, including SDK and pipe
        // delays. The fourth frame still needs its own review and access
        // checks. No permission result from frame three is retained.
        timing.mark("primeStartUs",start)
        timing.mark("primeEndUs",end)
        return Prime(seq:held.seq+1,started:start,checked:end).preparingAccess(true)
    }

    // Overlap the read-only comparison with the *closing* checks of this
    // exact frame. The fourth pass only starts inside an admitted review.
    // Structured children are joined on rejection, including AX expiry.
    private func closePair(_ held: HeldFrame, _ previous: Frame, _ motion: MotionCheck,
                           budget: AXBudget?) async throws -> Prime? {
        guard target.overlap, held.seq == seq+1, held.image.at > previous.at,
              (held.seq == 3 && budget == nil) ||
              (held.seq == 4 && budget?.third == previous.at && budget?.fourth == held.image.at &&
               budget?.final == false)
        else { throw Failure.stale }
        let pair = PixelCheck(rule:motion,previous:previous.pixels,current:held.image.pixels)
        async let screen = CGPreflightScreenCaptureAccess()
        async let match = pair.run()
        let proof = try finish(held,budget:budget)
        guard await screen else { throw Failure.permission }
        try held.validate(uptime(),"permission")
        let done = try await match
#if FREEDIVE_WINDOW_TIMING
        timing.mark("compareStartUs",done.began)
        timing.mark("compareEndUs",done.ended)
        timing.mark("compareJoinUs")
#else
        _ = done
#endif
        try held.validate(uptime(),"release")
        return proof
    }

    func capture() async throws -> Frame {
        guard seq < (target.motion ? 13 : 12), seq < 2 || (seq == 2 && grant != nil) || spent
        else { throw Failure.invalid }
        let current: Frame
        let held: HeldFrame?
        var pair: Prime?
        if target.staged {
            if case .buffered(let frame) = stage {
                timing.mark("requestUs",frame.requested)
                timing.mark("ptsUs",frame.image.at)
            }
            let pending = try stage.takeFrame(seq+1,at:uptime())
            // These pixels were acquired under the snap permission check.
            // Recheck screen access concurrently with live AX validation.
            // The original request time includes both waits.
            if target.overlap && pending.seq == 3 {
                guard let motion, let second = saved else { throw Failure.stale }
                pair = try await closePair(pending,second,motion,budget:nil)
            } else {
                async let screen = CGPreflightScreenCaptureAccess()
                pair = try finish(pending)
                guard await screen else { throw Failure.permission }
                try pending.validate(uptime(),"permission")
            }
            current = pending.image
            held = pending
        } else {
            guard CGPreflightScreenCaptureAccess() else { throw Failure.permission }
            current = try await image()
            held = nil
        }
        seq += 1
        if seq == 2 && target.motion { saved = current }
        if seq == 3 {
            if target.motion && !target.overlap {
                guard let motion, let second = saved, current.at > second.at else { throw Failure.stale }
                try motion.verify(second.pixels,current.pixels)
            }
            saved = current
        }
        try held?.validate(uptime(),"release")
        if let pair { stage = .between(pair) }
        return current
    }

    func arm(_ request: JSON) throws {
        let keys: Set<String> = ["n","op","id","x","y"]
        guard seq == 2, grant == nil, !spent,
              Set(request.keys) == (target.motion ? keys.union(["box","marker"]) : keys)
        else { throw Failure.invalid }
        try access()
        if target.paired {
            guard case .idle = stage, target.motion, saved != nil, motion == nil, reviewed == nil
            else { throw Failure.stale }
            // Check process, focus, display and compositor now. The next
            // explicit prime performs the full AX and compositor pass once.
            try checkIdentity()
            try checkCompositor(final:false)
        } else { try check() }
        let approved = try Grant(request,frame)
        if target.motion {
            let comparison = try MotionCheck(request,approved,width:width,height:height,adaptive:target.adaptive)
            if target.paired {
                stage = .pending(PendingArm(action:approved,motion:comparison))
                return
            }
            motion = comparison
        }
        grant = approved
    }

    private func validate(_ request: JSON, _ approved: Grant, at: UInt64) throws {
        guard Set(request.keys) == ["n","op","id","x","y","at","seq"],
              try Grant(request,frame) == approved, request["at"] as? String == String(at),
              try integer(request["seq"],3...4) == seq else { throw Failure.stale }
    }

    private func finalImage(_ current: Frame) async throws -> Frame {
        guard fresh(current.at,uptime()) else { throw Deadline("third-age","review-start") }
        // Permission preflight can overlap the final capture, but must
        // succeed before the pixels leave the native process or input starts.
        async let permission: Void = access()
        let last = try await image()
        try await permission
        return last
    }

    func review(_ request: JSON) async throws -> Frame {
        guard target.motion, seq == 3, !spent, let current = saved, let approved = grant,
              let motion, reviewed == nil else { throw Failure.stale }
        try validate(request,approved,at:current.at)
        timing.mark("thirdUs",current.at)
        let last: Frame
        if target.staged {
            let held: HeldFrame
            if target.overlap {
                // Preserve both original clocks. Never recapture if the
                // driver or the audit took longer than the frame allowed.
                if case .prefetched(_,let pending) = stage {
                    timing.mark("requestUs",pending.requested)
                    timing.mark("ptsUs",pending.image.at)
                }
                held = try stage.takePrefetch(after:current.at,at:uptime())
            } else {
                held = try await stagedCapture(reviewing:current.at)
            }
            if target.overlap {
                let budget = AXBudget(third:current.at,fourth:held.image.at,final:false)
                _ = try await closePair(held,current,motion,budget:budget)
            } else if target.paired {
                // The preflight probe may have finished before review began.
                // Recheck screen access before releasing the fourth frame.
                async let screen = CGPreflightScreenCaptureAccess()
                _ = try finish(held)
                guard await screen else { throw Failure.permission }
                try held.validate(uptime(),"permission")
            } else {
                _ = try finish(held)
            }
            last = held.image
        } else {
            last = try await finalImage(current)
        }
        if !target.overlap { try motion.verify(current.pixels,last.pixels) }
        let checked = uptime()
        if target.paired { timing.mark("reviewCheckedUs",checked) }
        try checkPostTime(current.at,last.at,checked,"review-end")
        reviewed = (current.at,last.at)
        saved = nil
        if target.overlap { stage = .idle }
        seq = 4
        return last
    }

    func press(_ request: JSON) async throws -> JSON {
        guard !spent, let approved = grant else { throw Failure.stale }
        spent = true
        grant = nil
        let third: UInt64
        if target.motion {
            guard seq == 4, let reviewed else { throw Failure.stale }
            try validate(request,approved,at:reviewed.fourth)
            third = reviewed.third
            timing.mark("thirdUs",third)
            timing.mark("reviewUs",reviewed.fourth)
            try checkPostTime(third,reviewed.fourth,uptime(),"press-start")
            if target.paired {
                // Both reads are fresh and start after approval, pixel review
                // and consumption of the one-shot grant. Join before the
                // final compositor check, event construction and time gate.
                guard AXIsProcessTrusted() else { throw Failure.permission }
                async let probe = postPermission()
                let budget = target.overlap ? AXBudget(third:third,fourth:reviewed.fourth,final:true) : nil
                let ax = Result { try readWindowAX(final:true,budget:budget) }
                let permission = await probe
                timing.mark("postPermissionStartUs",permission.began)
                timing.mark("postPermissionEndUs",permission.ended)
                timing.mark("postPermissionJoinedUs")
                guard permission.allowed else { throw Failure.permission }
                try ax.get()
                guard sessionAvailable() else { throw Failure.inactive }
                _ = try finishCheck(final:true)
            } else {
                guard CGPreflightPostEventAccess() else { throw Failure.permission }
                try check(final:true)
            }
        } else {
            guard seq == 3, let current = saved else { throw Failure.stale }
            saved = nil
            try validate(request,approved,at:current.at)
            third = current.at
            let last = try await finalImage(current)
            guard last.pixels == current.pixels else { throw Failure.changed }
            try check(final:true)
        }
        let point = CGPoint(x:frame.minX+approved.point.x,y:frame.minY+approved.point.y)
        guard frame.contains(point) else { throw Failure.unavailable }
        // The destination window belongs to another process. The AppKit
        // constructor uses a bottom-left origin here. Preserve the top-left
        // *local* offset in the CGEvent together with the window number.
        // Reassigning CGEvent.location to a screen point loses this offset.
        let local = NSPoint(x:approved.point.x,y:CGDisplayBounds(CGMainDisplayID()).maxY-approved.point.y)
        func event(_ type: NSEvent.EventType) throws -> CGEvent {
            // Construct an AppKit mouse event with the actual window number.
            // The two public CGEvent fields below alone are only hit-test hints.
            guard let event = NSEvent.mouseEvent(with:type,location:local,modifierFlags:[],
                timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:Int(number),context:nil,
                eventNumber:0,clickCount:1,pressure:type == .leftMouseDown ? 1 : 0)?.cgEvent
            else { throw Failure.unavailable }
            event.flags = []
            event.setIntegerValueField(.mouseEventClickState,value:1)
            event.setIntegerValueField(.mouseEventWindowUnderMousePointer,value:Int64(number))
            event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent,value:Int64(number))
            guard event.location == approved.point, let copy = NSEvent(cgEvent:event),
                  copy.windowNumber == Int(number), copy.type == type, copy.clickCount == 1
            else { throw Failure.stale }
            return event
        }
        let down = try event(.leftMouseDown), up = try event(.leftMouseUp)
        // No fallback to CGEvent.post. These fields are hints to the app,
        // not a guarantee that AppKit will deliver to the intended view.
        try stamp.check()
        let postTime = uptime()
        do { try checkPostTime(third,reviewed?.fourth,postTime,"post") }
        catch {
            if target.overlap { timing.mark("postGateUs",postTime) }
            throw error
        }
        down.postToPid(target.pid)
        // A closed pipe may cancel a pending click, but must not split
        // an in-flight pair. Never send the release to a recycled PID.
        try stamp.checkIdentity()
        up.postToPid(target.pid)
        if target.overlap { timing.mark("postGateUs",postTime) }
        timing.mark("postUs",postTime)
        return ["id":approved.id,"seq":seq,"posted":true]
    }
}

// No screen or AX dependencies. Model the entire staged pipe including
// the two explicit action boundaries and the last legal readback.
private func stageSelfTest(_ bind: JSON) throws {
    let motion = bind.merging(["motion":true]) { _,v in v }
    let adaptive = motion.merging(["adaptive":true]) { _,v in v }
    let stagedBind = adaptive.merging(["staged":true]) { _,v in v }
    let staged = try Selection(stagedBind)
    let pairedBind = stagedBind.merging(["paired":true]) { _,v in v }
    let paired = try Selection(pairedBind)
    let overlap = try Selection(pairedBind.merging(["overlap":true]) { _,v in v })
    guard try Selection(bind).messageLimit == 16, try Selection(motion).messageLimit == 17,
          try Selection(adaptive).messageLimit == 17, try !Selection(adaptive).staged,
          staged.staged, staged.motion, staged.adaptive, staged.messageLimit == 42,
          !staged.paired, paired.paired, paired.messageLimit == staged.messageLimit,
          !paired.overlap, overlap.overlap, overlap.paired, overlap.messageLimit == 43,
          (try? Selection(stagedBind.merging(["overlap":true]) { _,v in v })) == nil,
          (try? Selection(adaptive.merging(["paired":true]) { _,v in v })) == nil,
          (try? Selection(bind.merging(["staged":true]) { _,v in v })) == nil,
          (try? Selection(motion.merging(["staged":true]) { _,v in v })) == nil
    else { throw Failure.invalid }
    for bad in [false,1,0,"true",NSNull()] as [Any] {
        guard (try? Selection(adaptive.merging(["staged":bad]) { _,v in v })) == nil,
              (try? Selection(stagedBind.merging(["paired":bad]) { _,v in v })) == nil,
              (try? Selection(pairedBind.merging(["overlap":bad]) { _,v in v })) == nil
        else { throw Failure.invalid }
    }
    for seq in 0..<13 {
        guard !staged.throttleRoot(afterCapture:true,delivered:seq),
              !overlap.throttleRoot(afterCapture:false,delivered:seq),
              paired.throttleRoot(afterCapture:true,delivered:seq),
              overlap.throttleRoot(afterCapture:true,delivered:seq) == (seq != 2)
        else { throw Failure.invalid }
    }
    let proof = Prime(seq:1,started:10,checked:60_000_010)
    // No OS probes in this test. Late, denied or cross-frame results cannot
    // move the prime. The fourth probe requires its own accepted handoff.
    let ready = Readiness(seq:1,began:proof.checked,ended:120_000_010,allowed:true)
    try ready.requireReady(for:proof,at:120_000_010)
    guard (try? ready.requireReady(for:proof,at:120_000_011)) == nil,
          proof.preparingAccess(false).readiness == nil,
          Prime(seq:4,started:10,checked:11).preparingAccess(true).readiness == nil
    else { throw Failure.invalid }
    for bad in [Readiness(seq:2,began:proof.checked,ended:120_000_010,allowed:true),
                Readiness(seq:1,began:proof.checked-1,ended:120_000_010,allowed:true),
                Readiness(seq:1,began:proof.checked+1,ended:proof.checked,allowed:true),
                Readiness(seq:1,began:proof.checked,ended:120_000_011,allowed:true),
                Readiness(seq:1,began:proof.checked,ended:120_000_010,allowed:false)] {
        guard (try? bad.requireReady(for:proof,at:120_000_010)) == nil else { throw Failure.invalid }
    }
    try proof.validate(120_000_010)
    // Test each clock independently, including backwards time.
    guard (try? proof.validate(60_000_009)) == nil,
          (try? Prime(seq:1,started:10,checked:9).validate(10)) == nil,
          (try? Prime(seq:1,started:10,checked:20).validate(60_000_021)) == nil,
          (try? Prime(seq:1,started:10,checked:100_000_000).validate(120_000_011)) == nil
    else { throw Failure.invalid }
    let sample = Frame(at:120_000_010,pixels:Data([1,2,3,4]))
    let held = HeldFrame(seq:1,requested:120_000_005,image:sample)
    try held.validate(240_000_005)
    guard (try? held.validate(240_000_006)) == nil, (try? held.validate(sample.at-1)) == nil,
          (try? HeldFrame(seq:1,requested:sample.at+1,image:sample).validate(sample.at+2)) == nil
    else { throw Failure.invalid }
    var stage = CaptureStage.primed(proof)
    guard stage.next(seq:1,armed:false,spent:false) == nil,
          (try? stage.takePrime(1,at:120_000_011)) == nil,
          (try? stage.takePrime(1,at:120_000_010)) == nil else { throw Failure.invalid }
    stage = .buffered(held)
    guard stage.next(seq:1,armed:false,spent:false) == nil,
          (try? stage.takeFrame(1,at:240_000_006)) == nil,
          (try? stage.takeFrame(1,at:240_000_005)) == nil else { throw Failure.invalid }
    // Only the full post-check of frame one may serve as the second prime.
    // A late host cannot ask for a second chance or reset either deadline.
    let boundary = Prime(seq:2,started:10,checked:60_000_010)
    stage = .between(boundary)
    guard stage.next(seq:1,armed:false,spent:false) == "prime",
          stage.next(seq:1,armed:true,spent:false) == nil,
          stage.next(seq:2,armed:false,spent:false) == nil,
          stage.next(seq:3,armed:true,spent:false) == nil,
          stage.next(seq:4,armed:false,spent:true) == nil,
          (try? stage.takePrime(2,at:60_000_010)) == nil,
          try stage.acceptPair(2,at:80_000_010).checked == boundary.checked,
          (try? stage.acceptPair(2,at:80_000_010)) == nil,
          stage.next(seq:1,armed:false,spent:false) == "snap"
    else { throw Failure.invalid }
    let original = try stage.takePrime(2,at:120_000_010)
    guard original.started == boundary.started, original.checked == boundary.checked,
          (try? original.validate(120_000_011,"pts")) == nil,
          (try? stage.takePrime(2,at:120_000_010)) == nil else { throw Failure.invalid }
    for invalid in [proof, Prime(seq:2,started:1,checked:59_999_999),
                    Prime(seq:2,started:1,checked:100_000_000)] {
        stage = .between(invalid)
        guard (try? stage.acceptPair(2,at:120_000_002)) == nil,
              (try? stage.acceptPair(2,at:invalid.checked)) == nil,
              (try? stage.takePrime(2,at:invalid.checked)) == nil else { throw Failure.invalid }
    }
    let review = Prime(seq:4,started:10,checked:60_000_010)
    stage = .between(review)
    guard stage.next(seq:3,armed:true,spent:false) == "prime",
          stage.next(seq:3,armed:false,spent:false) == nil,
          stage.next(seq:3,armed:true,spent:true) == nil,
          stage.next(seq:1,armed:false,spent:false) == nil,
          try stage.acceptPair(4,at:100_000_010).started == review.started,
          stage.next(seq:3,armed:true,spent:false) == "review",
          stage.next(seq:3,armed:true,spent:false,overlap:true) == "prefetch",
          let accepted = try? stage.takePrime(4,at:120_000_010),
          accepted.checked == review.checked, accepted.reviewAccepted == 100_000_010,
          (try? stage.takePrime(4,at:120_000_010)) == nil else { throw Failure.invalid }
    let access = Readiness(seq:4,began:100_000_010,ended:110_000_010,allowed:true)
    try access.requireReady(for:accepted,at:120_000_010)
    guard (try? access.requireReady(for:review,at:120_000_010)) == nil,
          (try? access.requireReady(for:accepted,at:120_000_011)) == nil else { throw Failure.invalid }
    for bad in [Readiness(seq:4,began:100_000_009,ended:110_000_010,allowed:true),
                Readiness(seq:3,began:100_000_010,ended:110_000_010,allowed:true),
                Readiness(seq:4,began:100_000_010,ended:110_000_010,allowed:false)] {
        guard (try? bad.requireReady(for:accepted,at:120_000_010)) == nil else { throw Failure.invalid }
    }
    try prefetchSelfTest(review)
    stage = .between(accepted)
    guard (try? stage.acceptPair(4,at:120_000_010)) == nil else { throw Failure.invalid }
    for (proof,next,at) in [(boundary,4,80_000_010 as UInt64), (review,2,80_000_010),
                             (review,4,120_000_011), (review,4,60_000_009)] {
        stage = .between(proof)
        guard (try? stage.acceptPair(next,at:at)) == nil,
              (try? stage.acceptPair(proof.seq,at:proof.checked)) == nil else { throw Failure.invalid }
    }
    var messages = 2, armed = false, spent = false
    for seq in 0..<13 {
        if seq == 2 {
            guard stage.next(seq:seq,armed:armed,spent:spent) == "arm" else { throw Failure.invalid }
            armed = true
            messages += 1
        } else if seq == 4 {
            guard stage.next(seq:seq,armed:armed,spent:spent) == "press" else { throw Failure.invalid }
            armed = false
            spent = true
            messages += 1
        }
        guard stage.next(seq:seq,armed:armed,spent:spent) == "prime" else { throw Failure.invalid }
        let next = seq+1
        stage = .primed(Prime(seq:next,started:proof.started,checked:proof.checked))
        guard stage.next(seq:seq,armed:armed,spent:spent) == (next == 4 ? "review" : "snap"),
              try stage.takePrime(next,at:sample.at).seq == next,
              (try? stage.takePrime(next,at:sample.at)) == nil else { throw Failure.invalid }
        messages += 2
        if next == 4 { continue }
        stage = .buffered(HeldFrame(seq:next,requested:held.requested,image:sample))
        guard stage.next(seq:seq,armed:armed,spent:spent) == "frame" else { throw Failure.invalid }
        let value = try stage.takeFrame(next,at:240_000_005)
        guard value.image.at == sample.at, value.image.pixels == sample.pixels,
              (try? stage.takeFrame(next,at:240_000_005)) == nil else { throw Failure.invalid }
        messages += 1
    }
    guard messages == staged.messageLimit, messages + 1 == overlap.messageLimit,
          stage.next(seq:13,armed:false,spent:true) == nil,
          stage.next(seq:3,armed:false,spent:false) == nil, stage.next(seq:5,armed:true,spent:true) == nil,
          CaptureStage.buffered(HeldFrame(seq:4,requested:held.requested,image:sample))
            .next(seq:3,armed:true,spent:false) == nil else { throw Failure.invalid }
}

private func prefetchSelfTest(_ unaccepted: Prime) throws {
    let third: UInt64 = 1_000
    let fourth = Frame(at:third + 60_000_000,pixels:Data([1,2,3,4]))
    let held = HeldFrame(seq:4,requested:fourth.at-1,image:fourth)
    let end = third + 120_000_000
    var stage = CaptureStage.primed(unaccepted)
    guard stage.next(seq:3,armed:true,spent:false,overlap:true) == nil else { throw Failure.invalid }
    stage = .prefetched(third:third,frame:held)
    guard stage.next(seq:3,armed:true,spent:false,overlap:true) == "review",
          stage.next(seq:3,armed:true,spent:false) == nil,
          stage.next(seq:4,armed:true,spent:false,overlap:true) == nil,
          stage.next(seq:3,armed:false,spent:false,overlap:true) == nil,
          stage.next(seq:3,armed:true,spent:true,overlap:true) == nil,
          (try? stage.takeFrame(4,at:end)) == nil,
          (try? stage.takePrime(4,at:end)) == nil else { throw Failure.invalid }
    let once = try stage.takePrefetch(after:third,at:end)
    guard once.requested == held.requested, once.image.at == fourth.at,
          once.image.pixels == fourth.pixels,
          stage.next(seq:4,armed:true,spent:false,overlap:true) == nil,
          (try? stage.takePrefetch(after:third,at:end)) == nil else { throw Failure.invalid }
    // A mismatched binding, an invalid timestamp, or a one-nanosecond
    // overrun of either clock must consume the reservation without retry.
    let older = Frame(at:fourth.at-1,pixels:fourth.pixels)
    for (candidate,source,now) in [
        (held,third+1,end),
        (held,third,fourth.at-1),
        (held,third,end+1),
        (HeldFrame(seq:4,requested:older.at,image:older),third,end),
        (HeldFrame(seq:4,requested:fourth.at+1,image:fourth),third,end),
        (HeldFrame(seq:4,requested:third,image:fourth),third,end),
        (HeldFrame(seq:3,requested:held.requested,image:fourth),third,end)
    ] {
        stage = .prefetched(third:third,frame:candidate)
        guard (try? stage.takePrefetch(after:source,at:now)) == nil,
              (try? stage.takePrefetch(after:third,at:fourth.at)) == nil,
              stage.next(seq:3,armed:true,spent:false,overlap:true) == nil
        else { throw Failure.invalid }
    }
}

private func motionSelfTest(_ bind: JSON, _ id: String) throws {
    func mayPost(_ third: UInt64, _ review: UInt64, _ now: UInt64) -> Bool {
        (try? checkPostTime(third,review,now,"test")) != nil
    }
    let enabled = bind.merging(["motion":true]) { _,value in value }
    let guarded = enabled.merging(["adaptive":true]) { _,value in value }
    guard try !Selection(bind).motion, try Selection(enabled).motion,
          try !Selection(bind).adaptive, try !Selection(enabled).adaptive,
          try Selection(guarded).motion, try Selection(guarded).adaptive,
          (try? Selection(bind.merging(["adaptive":true]) { _,v in v })) == nil,
          (try? Selection(guarded.merging(["unknown":true]) { _,v in v })) == nil,
          (try? Selection(guarded.merging(["dedicatedDesktop":true]) { _,v in v })) == nil,
          mayPost(0,60_000_000,120_000_000),
          !mayPost(0,59_999_999,120_000_000),
          !mayPost(0,80_000_000,120_000_001),
          !mayPost(0,120_000_000,119_999_999),
          !mayPost(100,100,101) else { throw Failure.invalid }
    for value in [false,1,0,"true",NSNull()] as [Any] {
        guard (try? Selection(bind.merging(["motion":value]) { _,v in v })) == nil,
              (try? Selection(guarded.merging(["motion":value]) { _,v in v })) == nil,
              (try? Selection(enabled.merging(["adaptive":value]) { _,v in v })) == nil
        else { throw Failure.invalid }
    }
    let w = 131, h = 129
    let frame = CGRect(x:0,y:0,width:w,height:h)
    let button = ["x":32,"y":48,"width":16,"height":16]
    let marker = ["x":85,"y":80,"width":16,"height":16]
    let request: JSON = ["id":id,"x":40,"y":56,"box":button,"marker":marker]
    let grant = try Grant(request,frame)
    let motion = try MotionCheck(request,grant,width:w,height:h)
    let adaptive = try MotionCheck(request,grant,width:w,height:h,adaptive:Selection(guarded).adaptive)
    // Paired arm only permits the third preflight. Failures consume the
    // pending request even when no frame was acquired and no input sent.
    let candidate = PendingArm(action:grant,motion:adaptive)
    var pending = CaptureStage.pending(candidate)
    guard pending.next(seq:2,armed:false,spent:false) == "prime",
          pending.next(seq:2,armed:true,spent:false) == nil,
          pending.next(seq:2,armed:false,spent:true) == nil,
          pending.next(seq:1,armed:false,spent:false) == nil,
          pending.next(seq:3,armed:true,spent:false) == nil,
          pending.next(seq:4,armed:true,spent:false) == nil,
          (try? pending.takePrime(3,at:10)) == nil,
          (try? pending.takeFrame(3,at:10)) == nil,
          (try? pending.acceptPair(4,at:10)) == nil,
          try pending.takeArm().action == grant, (try? pending.takeArm()) == nil,
          pending.next(seq:2,armed:false,spent:false) == nil,
          pending.next(seq:2,armed:true,spent:false) == nil
    else { throw Failure.invalid }
    let third = Prime(seq:3,started:10,checked:60_000_010)
    try third.validate(third.checked,"prime-end")
    pending = .primed(third)
    guard pending.next(seq:2,armed:false,spent:false) == nil,
          pending.next(seq:2,armed:true,spent:false) == "snap",
          (try? pending.takeArm()) == nil,
          (try? pending.takePrime(3,at:120_000_011)) == nil,
          (try? pending.takePrime(3,at:120_000_010)) == nil else { throw Failure.invalid }
    for invalid in [["box":marker],["marker":button],["marker":marker.merging(["y":43]){ _,v in v }],
                    ["marker":marker.merging(["width":5]){ _,v in v }],["marker":["x":true]]] as [JSON] {
        let changed = request.merging(invalid){ _,v in v }
        guard (try? MotionCheck(changed,grant,width:w,height:h)) == nil else { throw Failure.invalid }
    }
    let base = Data(count:w*h*4)
    func reject(_ pixels: Data) throws {
        if (try? motion.verify(base,pixels)) != nil || (try? adaptive.verify(base,pixels)) != nil {
            throw Failure.invalid
        }
    }
    func rejectAdaptive(_ a: Data, _ b: Data) throws {
        try motion.verify(a,b)
        do { try adaptive.verify(a,b) } catch Failure.changed { return }
        throw Failure.invalid
    }
    try motion.verify(base,base)
    try adaptive.verify(base,base)
    try reject(base.dropLast(1))
    var plane = base
    for (x,y) in [(24,40),(55,71),(77,72),(108,103)] {
        plane = base
        plane[(y*w+x)*4+3] = 1
        try reject(plane)
    }
    plane = base
    for (x,y) in [(23,40),(56,71),(76,72),(109,103),(130,128)] { plane[(y*w+x)*4] = 1 }
    try motion.verify(base,plane)
    // Ceil(9*9/4) = 21 distinct tiles, even with partial edge tiles.
    plane = base
    for i in 0..<21 { plane[((i/9)*w+i%9)*16*4] = 1 }
    try motion.verify(base,plane)
    try adaptive.verify(base,plane)
    plane[(2*w+3)*16*4] = 1
    try reject(plane)
    // Count pixels, not bytes. A single further changed channel must fail.
    plane = base
    let limit = w*h/16
    for i in 0..<(limit*4) { plane[i] = 255 }
    try motion.verify(base,plane)
    plane[limit*4] = 1
    try reject(plane)
    // Low-amplitude repaint still consumes the normal area budget.
    plane = base
    for i in 0..<limit { plane[i*4+1] = 31 }
    try adaptive.verify(base,plane)
    plane[limit*4+1] = 1
    try reject(plane)
    // A single alpha change in a partial edge tile is sufficient.
    plane = base
    plane[plane.count-1] = 1
    try rejectAdaptive(base,plane)
    // Four neighbouring cells, 64 strong pixels each. Exercise counts
    // across scan lines and their reset at the next tile row.
    plane = base
    for y in 0..<32 {
        for x in [0,1,2,3,16,17,18,19] {
            for c in 0..<3 { plane[4*(y*w+x)+c] = 32 }
        }
    }
    try adaptive.verify(base,plane)
    for c in 0..<3 {
        var excess = plane
        excess[4*(31*w+31)+c] = 32
        try rejectAdaptive(base,excess)
        try rejectAdaptive(excess,base)
    }
}

// Pure scheduling checks. No application, display, permission or AX handle.
private func budgetSelfTest() throws {
    for final in [true,false] {
        let expected = final ? "post-ax" : "review-ax"
        for (fourth,limit,reason) in [(UInt64(70_000_000),UInt64(120_000_001),"third-age"),
                                      (40_000_000,100_000_000,"review-age")] {
            let budget = AXBudget(third:1,fourth:fourth,final:final)
            try budget.check(limit)
            do {
                try budget.check(limit+1)
                throw Failure.invalid
            } catch let error as Deadline {
                guard String(describing:error.phase) == expected, String(describing:error.rule) == reason,
                      error.axStop == limit+1, wireError(error) == .expired else { throw Failure.invalid }
            }
            // A past deadline must stop even a single child. Worker errors
            // must survive the join without becoming a generic failure.
            for n in [1,5] {
                do {
                    _ = try readSiblings(n,pairedRoot:true,budget:budget) { _,active -> Int in
                        try active()
                        throw Failure.invalid
                    }
                    throw Failure.invalid
                } catch let error as Deadline {
                    guard String(describing:error.phase) == expected, error.axStop != nil else { throw Failure.invalid }
                }
            }
        }
    }
    for n in [4,5,6] {
        for actions in [0,1,2] {
            let expected = n == 5 && actions == 1
            guard limitRoot(count:n,actions:actions,review:true,overlap:true,throttle:false) == expected,
                  limitRoot(count:n,actions:actions,review:false,overlap:false,throttle:true) == expected,
                  !limitRoot(count:n,actions:actions,review:true,overlap:false,throttle:true),
                  !limitRoot(count:n,actions:actions,review:false,overlap:true,throttle:false)
            else { throw Failure.invalid }
        }
    }
}

private func siblingSelfTest() throws {
    try budgetSelfTest()
    for staged in [false,true] {
        for bound in [false,true] {
            for final in [false,true] {
                for display in [false,true] {
                    let paired = staged && bound && !final
                    let visits = OSAllocatedUnfairLock(initialState:[BoundaryRead]())
                    if display && !(staged && bound) {
                        do {
                            _ = try readBoundary(staged:staged,bound:bound,final:final,display:true) { _ -> Int in
                                throw Failure.unavailable
                            }
                            throw Failure.blocked
                        } catch Failure.invalid {}
                        continue
                    }
                    let row = try readBoundary(staged:staged,bound:bound,final:final,display:display) { task in
                        visits.withLock { $0.append(task) }
                        return task
                    }
                    guard row.app == .application, row.pinned == (paired ? .window : nil),
                          row.display == (display ? .display : nil),
                          visits.withLock({ $0.count == 1 + (paired ? 1 : 0) + (display ? 1 : 0) })
                    else { throw Failure.invalid }
                }
            }
        }
    }
    for final in [false,true] {
        for bad in [BoundaryRead.application,.window,.display] {
            if final && bad == .window { continue }
            let running = OSAllocatedUnfairLock(initialState:0)
            do {
                _ = try readBoundary(staged:true,bound:true,final:final,display:true) { task in
                    running.withLock { $0 += 1 }
                    defer { running.withLock { $0 -= 1 } }
                    guard task != bad else { throw Failure.stale }
                    return task
                }
                throw Failure.invalid
            } catch Failure.stale {
                guard running.withLock({ $0 == 0 }) else { throw Failure.invalid }
            }
        }
    }
    guard Keys.application.unique, Keys.window.unique, Keys.child.unique,
          !Keys([kAXRoleAttribute,kAXRoleAttribute]).unique,
          (try? readSiblings(128) { i,_ in i }) == nil,
          (try? readSiblings(-1) { i,_ in i }) == nil else { throw Failure.invalid }
    for (count,review,paired,cap) in [(0,false,false,0),(1,false,false,1),(2,false,false,2),
            (3,false,false,3),(4,false,false,3),(5,false,false,3),(127,false,false,3),
            (3,true,false,3),(4,true,false,4),(5,true,false,5),(6,true,false,3),(127,true,false,3),
            (4,false,true,3),(5,false,true,2),(6,false,true,3),(5,true,true,5)] {
        guard siblingLanes(count,reviewRoot:review,pairedRoot:paired) == cap else { throw Failure.invalid }
        let visits = OSAllocatedUnfairLock(initialState:(count:0,running:0,peak:0))
        let rows = try readSiblings(count,reviewRoot:review,pairedRoot:paired,longer:{ $0 % 2 == 1 }) { i,active in
            try active()
            visits.withLock {
                $0.count += 1
                $0.running += 1
                $0.peak = max($0.peak,$0.running)
            }
            defer { visits.withLock { $0.running -= 1 } }
            return i
        }
        guard rows == Array(0..<count), visits.withLock({
            $0.count == count && $0.running == 0 && $0.peak <= cap
        }) else { throw Failure.invalid }
    }
    // A stale sibling at any position fails the whole widened batch. No
    // already-running read may outlive the error seen by the serial verifier.
    for (count,paired) in [(4,false),(5,false),(5,true)] {
        for bad in 0..<count {
            let live = OSAllocatedUnfairLock(initialState:0)
            do {
                _ = try readSiblings(count,reviewRoot:!paired,pairedRoot:paired,longer:{ $0 == count-2 }) { i,active in
                    live.withLock { $0 += 1 }
                    defer { live.withLock { $0 -= 1 } }
                    guard i != bad else { throw Failure.stale }
                    try active()
                    return i
                }
                throw Failure.invalid
            } catch Failure.stale {
                guard live.withLock({ $0 == 0 }) else { throw Failure.invalid }
            }
        }
    }
    let attempts = OSAllocatedUnfairLock(initialState:0)
    do {
        let _: [Int] = try readSiblings(127) { _,_ in
            attempts.withLock { $0 += 1 }
            throw Failure.changed
        }
        throw Failure.invalid
    } catch Failure.changed {
        guard attempts.withLock({ (1...3).contains($0) }) else { throw Failure.invalid }
    }
    // A failure in a later group also discards earlier successful rows.
    do {
        _ = try readSiblings(127) { i,_ in
            if i == 93 { throw Failure.stale }
            return i
        }
        throw Failure.invalid
    } catch Failure.stale {}
}

private func timingSelfTest() throws {
    var timing = WindowTiming()
    func sample(_ value: CMTime,_ requested: UInt64,_ received: UInt64) throws -> UInt64 {
        try sampleTime(value,requested,received,&timing)
    }
    let time = CMTime(value:4,timescale:1_000_000)
    guard try sample(time,3999,4001) == 4000 else { throw Failure.invalid }
    func expires(_ rule: String, _ check: () throws -> Void) throws {
        do { try check() } catch let e as Deadline {
            guard wireError(e) == .expired, String(describing:e.rule) == rule else { throw Failure.invalid }
            return
        }
        throw Failure.invalid
    }
    try expires("invalid-pts") { _ = try sample(.invalid,3999,4001) }
    try expires("cached-pts") { _ = try sample(time,4001,4002) }
    try expires("future-pts") { _ = try sample(time,3998,3999) }
    try expires("sample-age") { _ = try sample(time,0,120_000_001) }
    try expires("prime-age") { try Prime(seq:1,started:1,checked:99_000_000).validate(120_000_002) }
    try expires("prime-idle") { try Prime(seq:1,started:1,checked:99).validate(60_000_100) }
    try expires("third-age") { try checkPostTime(100,95_000_000,120_000_101,"post") }
    try expires("review-age") { try checkPostTime(100,50_000_000,110_000_001,"post") }
    let expired = Deadline("prime-idle","pts")
    let report = failureReply(17,expired,pairedRead:true)
    guard wireError(Failure.inactive) == .inactive,
          failureReply(17,expired,pairedRead:false).count == 3,
          failureReply(17,Failure.stale,pairedRead:true).count == 3,
          report.count == 5, report["n"] as? Int == 17,
          report["error"] as? String == "expired", report["ok"] as? Bool == false,
          report["reason"] as? String == "prime-idle", report["phase"] as? String == "pts",
          JSONSerialization.isValidJSONObject(report) else { throw Failure.invalid }
#if FREEDIVE_WINDOW_TIMING
    timing.begin("private",delivered:0,at:1000)
    guard timing.record(nil) == nil else { throw Failure.invalid }
    timing.begin("snap",delivered:4,at:2000)
    timing.mark("requestUs",3000)
    _ = try sample(time,3000,5000)
    let failure = Deadline("prime-idle","pts")
    guard let event = timing.record(failure,at:6100),
          event["result"] as? String == "expired", event["reason"] as? String == "prime-idle",
          event["phase"] as? String == "pts", event["seq"] as? Int == 5,
          event["beginUs"] as? Int64 == 0, event["endUs"] as? Int64 == 4,
          event["requestUs"] as? Int64 == 1, event["ptsUs"] as? Int64 == 2,
          event["receivedUs"] as? Int64 == 3, JSONSerialization.isValidJSONObject(event),
          timing.record(nil) == nil else { throw Failure.invalid }
    timing.begin("press",delivered:4,at:8000)
    guard let press = timing.record(nil,at:8100), press["seq"] as? Int == 4,
          press["result"] as? String == "ok", press["beginUs"] as? Int64 == 6,
          press["reason"] == nil, press["ptsUs"] == nil else { throw Failure.invalid }
    timing.begin("prime",delivered:2,at:11_000)
    timing.mark("armAcceptedUs",9_000)
    guard let third = timing.record(nil,at:12_000), third["seq"] as? Int == 3,
          third["armAcceptedUs"] as? Int64 == 7, third["beginUs"] as? Int64 == 9
    else { throw Failure.invalid }
    timing.begin("snap",delivered:2,at:13_000)
    guard let snap = timing.record(nil,at:14_000), snap["armAcceptedUs"] == nil
    else { throw Failure.invalid }
    for op in ["prefetch","review"] {
        timing.begin(op,delivered:3,at:op == "prefetch" ? 15_000 : 18_000)
        timing.mark("requestUs",15_000)
        timing.mark("ptsUs",16_000)
        guard let row = timing.record(nil,at:op == "prefetch" ? 17_000 : 19_000),
              row["op"] as? String == op, row["seq"] as? Int == 4,
              row["requestUs"] as? Int64 == 13, row["ptsUs"] as? Int64 == 14
        else { throw Failure.invalid }
    }
#endif
}

private func pixelSelfTest() throws {
    for stride in [12,16,64] {
        var source = [UInt8](repeating:255,count:stride*3)
        for y in 0..<3 {
            for x in 0..<12 { source[y*stride+x] = UInt8(y*12+x) }
        }
        let pixels = try source.withUnsafeBytes {
            guard let raw = $0.baseAddress,
                  (try? packedPixels(raw,row:12,height:3,stride:11)) == nil,
                  (try? packedPixels(raw,row:12,height:3,stride:Int.max)) == nil else { throw Failure.invalid }
            return try packedPixels(raw,row:12,height:3,stride:stride)
        }
        source[0] = 255
        guard pixels == Data(0..<36) else { throw Failure.invalid }
    }
}

private func selfTest() throws {
    try siblingSelfTest()
    try timingSelfTest()
    try pixelSelfTest()
    guard try windowOwner(NSNumber(value:Int32(7))) == 7,
          try windowOwner(NSNumber(value:UInt64(Int32.max))) == Int32.max,
          (try? windowOwner(NSNumber(value:true))) == nil, (try? windowOwner("7")) == nil,
          (try? windowOwner(7.5)) == nil, (try? windowOwner(NSNumber(value:UInt32.max))) == nil,
          (try? windowOwner(-1)) == nil, (try? windowOwner(nil)) == nil
    else { throw Failure.invalid }
    let frame = CGRect(x:17,y:20,width:280,height:196)
    let other = CGRect(x:500,y:0,width:1024,height:768)
    let display = CGRect(x:0,y:0,width:600,height:400)
    let id = UUID().uuidString
    let bind: JSON = ["n":1,"op":"bind","pid":7,"number":1,"window":"1","epoch":id,
                      "title":"Example","bundle":"local.example","scope":"offscreen-child",
                      "disposable":true,"dedicatedDesktop":false]
    try stageSelfTest(bind)
    try motionSelfTest(bind,id)
    var dedicated = bind
    dedicated["dedicatedDesktop"] = true
    dedicated["scope"] = "isolated-front"
    guard try Selection(bind).scope == .offscreen, try Selection(dedicated).scope == .isolated,
          (try? Selection(bind.filter { $0.key != "disposable" })) == nil,
          (try? Selection(bind.filter { $0.key != "dedicatedDesktop" })) == nil,
          auxiliary(1,false,other,frame), !auxiliary(1,true,other,frame),
          !auxiliary(1,false,frame,frame), !auxiliary(0,false,other,frame),
          !auxiliary(1,false,.zero,frame),
          conflicts(0,false,other,frame), conflicts(3,true,other,frame),
          conflicts(3,false,frame.offsetBy(dx:10,dy:10),frame), !conflicts(3,false,other,frame)
    else { throw Failure.invalid }
    for bad in [["scope":"isolated-front"],["disposable":0],["disposable":1],
                ["disposable":false],["dedicatedDesktop":true],["dedicatedDesktop":0]] as [JSON] {
        guard (try? Selection(bind.merging(bad){ _,v in v })) == nil else { throw Failure.invalid }
    }
    // A sibling which was invisible at registration is never a destination.
    func window(_ id: UInt32,_ rect: CGRect,_ visible: Bool) -> JSON {
        [kCGWindowOwnerPID as String:Int32(7),kCGWindowNumber as String:id,
         kCGWindowLayer as String:0,kCGWindowBounds as String:rect.dictionaryRepresentation,
         kCGWindowAlpha as String:1.0,kCGWindowIsOnscreen as String:visible]
    }
    let main = window(1,frame,true), hidden = window(2,other,false)
    func accepts(_ rows: [JSON]) -> Bool {
        do {
            try checkWindows(rows as [NSDictionary],pid:7,number:1,frame:frame,foreground:true,hidden:[2:other])
            return true
        } catch { return false }
    }
    guard accepts([hidden,main]), !accepts([hidden]), !accepts([main]),
          accepts([hidden,main,[kCGWindowOwnerPID as String:8]]),
          !accepts([hidden,main,[:]]), !accepts([hidden,main,[kCGWindowOwnerPID as String:true]]),
          !accepts([hidden,main,[kCGWindowOwnerPID as String:7]]),
          !accepts([main,main,hidden]), !accepts([hidden,main,hidden]),
          !accepts([window(1,frame,false),hidden]), !accepts([main,window(2,other,true)]),
          !accepts([main,window(2,other.offsetBy(dx:1,dy:0),false)]),
          !accepts([main,window(3,other,false)]), !accepts([main,hidden,window(3,frame,true)]),
          !accepts([main,hidden.merging([kCGWindowName as String:"Panel"]){ _,v in v }])
    else { throw Failure.invalid }
    let good: JSON = ["id":id,"x":42,"y":45.5]
    let approval = try Grant(good,frame)
    guard fresh(42,120_000_042), !fresh(42,41), !fresh(42,120_000_043),
          Scope.offscreen.permits(frame,on:[other]), !Scope.offscreen.permits(frame,on:[other,display]),
          Scope.isolated.permits(frame,on:[display]), !Scope.isolated.permits(frame,on:[other]),
          !Scope.offscreen.permits(frame,on:[]), !Scope.isolated.permits(frame,on:[frame.offsetBy(dx:1,dy:0)]),
          try Grant(good,frame) == approval, try Grant(["id":id,"x":42.5,"y":45.5],frame) != approval
    else { throw Failure.invalid }
    for bad in [["x":true],["x":7],["x":272],["y":43],["y":188],["id":"bad"]] as [JSON] {
        guard (try? Grant(good.merging(bad){ _,v in v },frame)) == nil else { throw Failure.invalid }
    }
}

private func send(_ message: JSON) throws {
    var data = try JSONSerialization.data(withJSONObject:message,options:.withoutEscapingSlashes)
    data.append(10)
    try FileHandle.standardOutput.write(contentsOf:data)
}

@main private struct ExternalWindow {
    @MainActor static func main() async {
        signal(SIGPIPE,SIG_IGN)
        var n = 0
        var target: Window?
        var pairedRead = false
        do {
            let args = Array(CommandLine.arguments.dropFirst())
            if args == ["--self-test"] {
                try selfTest()
                try send(["ok":true])
                return
            }
            if args == ["--check"] {
                try send(["ok":true,"screen":CGPreflightScreenCaptureAccess(),"ax":AXIsProcessTrusted(),
                          "post":CGPreflightPostEventAccess(),"session":sessionAvailable()])
                return
            }
            let host = getppid()
            guard args.isEmpty, host > 1, isatty(STDIN_FILENO) == 0 else { throw Failure.invalid }
            for try await line in FileHandle.standardInput.bytes.lines {
                pairedRead = false
                n += 1
                let maxMessages = target?.target.messageLimit ?? 16
                guard line.utf8.count <= 8192, n <= maxMessages,
                      let q = try JSONSerialization.jsonObject(with:Data(line.utf8)) as? JSON,
                      try integer(q["n"],1...maxMessages) == n, let op = q["op"] as? String,
                      (n == 2) == (op == "warm")
                else { throw Failure.invalid }
                var reply: JSON = [:]
                var payload: Data?
                if n > 2 {
                    guard let target else { throw Failure.invalid }
#if FREEDIVE_WINDOW_TIMING
                    target.timing.begin(op,delivered:target.seq)
#endif
                    try target.requireNext(op)
                    // Before a successful press, requireNext only permits
                    // the press itself at seq 4. No action errors are enriched.
                    pairedRead = target.target.paired && target.seq >= 4 && op != "press"
                }
                switch op {
                case "bind":
                    guard n == 1 else { throw Failure.invalid }
                    let bound = try await Window(Selection(q),host)
                    target = bound
                    reply = ["number":bound.number,"width":bound.width,"height":bound.height]
                case "warm":
                    guard let target, q.count == 2 else { throw Failure.invalid }
                    try await target.warm()
                case "prime":
                    guard let target, q.count == 2 else { throw Failure.invalid }
                    reply = try target.prime()
                case "snap":
                    guard let target, q.count == 2 else { throw Failure.invalid }
                    reply = try await target.snap()
                case "prefetch":
                    guard let target, q.count == 2 else { throw Failure.invalid }
                    reply = try await target.prefetch()
                case "frame", "review":
                    guard let target, op == "review" || q.count == 2 else { throw Failure.invalid }
                    let frame = try await (op == "review" ? target.review(q) : target.capture())
                    reply = ["seq":target.seq,"at":String(frame.at),"pixelBytes":frame.pixels.count]
                    payload = frame.pixels
                case "arm":
                    guard let target else { throw Failure.invalid }
                    try target.arm(q)
                case "press":
                    guard let target else { throw Failure.invalid }
                    reply = try await target.press(q)
                default: throw Failure.invalid
                }
                reply["n"] = n
                reply["ok"] = true
                try send(reply)
                // A frame is one JSON header and precisely pixelBytes raw
                // BGRA bytes. Never insert a newline into or after the body.
                if let payload { try FileHandle.standardOutput.write(contentsOf:payload) }
#if FREEDIVE_WINDOW_TIMING
                target?.timing.emit()
#endif
            }
        } catch {
#if FREEDIVE_WINDOW_TIMING
            target?.timing.emit(error)
#endif
            try? send(failureReply(n,error,pairedRead:pairedRead))
            exit(1)
        }
    }
}
