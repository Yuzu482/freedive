// One trusted host, one process, one pinned window. Reads never activate the
// target or prompt for Accessibility permission. Window IDs are session-local.
import ApplicationServices
import Darwin
import Foundation

typealias JSON = [String: Any]
enum Failure: String, Error {
    case stale, permission, invalid, unavailable, ambiguous, limit, blocked, unknown
}

func integer(_ value: Any?, maximum: Int = 9_007_199_254_740_991) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          number.intValue > 0, number.intValue <= maximum,
          number.doubleValue == Double(number.intValue) else { return nil }
    return number.intValue
}

func plain(_ value: String, _ limit: Int) -> Bool {
    !value.isEmpty && value.utf16.count <= limit && !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        !value.unicodeScalars.contains {
            $0.value < 32 || (0x7f...0x9f).contains($0.value) || (0x202a...0x202e).contains($0.value) ||
                (0x2066...0x2069).contains($0.value)
        }
}

func nameKey(_ name: String) -> String {
    name.precomposedStringWithCompatibilityMapping.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()
}

struct AXHandle: Equatable {
    let element: AXUIElement
    static func == (a: Self, b: Self) -> Bool { CFEqual(a.element, b.element) }
}

struct Control<Element: Equatable>: Equatable {
    let element: Element
    let identifier: String?
    let frame: CGRect
    let role: String
    let label: String
    let enabled: Bool
    let checked: Bool?
    let value: String?

    func sameIdentity(as other: Self) -> Bool {
        element == other.element && identifier == other.identifier && role == other.role && label == other.label
    }

    func project(_ ref: String) -> JSON {
        var row: JSON = ["ref":ref, "role":role, "label":label, "enabled":enabled]
        row["checked"] = checked
        row["value"] = value
        return row
    }
}

// The latest read is a single-use admission. Stable references identify native
// objects, never a label, ordinal or rectangle. A missing object retires its ref.
struct Snapshot<Element: Equatable> {
    var revision = 0
    var admitted = false
    var nextRef = 0
    var controls = [Control<Element>]()
    var refs = [String]()

    mutating func observe(_ rows: [Control<Element>], panel: Bool) throws -> JSON {
        let rows = panel ? [] : rows
        guard rows.count <= 128 else { throw Failure.limit }
        var current: [String] = []
        for row in rows {
            let ref: String
            if let index = controls.firstIndex(where: { row.sameIdentity(as: $0) }) {
                ref = refs[index]
            } else {
                nextRef += 1
                ref = "c" + String(nextRef)
            }
            guard !current.contains(ref) else { throw Failure.ambiguous }
            current.append(ref)
        }
        revision += 1
        admitted = !panel
        controls = rows
        refs = current
        return ["revision":revision, "panel":panel, "controls":zip(rows, refs).map { $0.project($1) }]
    }

    mutating func consume(_ request: JSON) throws -> Control<Element> {
        defer { admitted = false }
        guard admitted, integer(request["revision"]) == revision, let ref = request["ref"] as? String,
              let i = refs.firstIndex(of:ref) else { throw Failure.stale }
        let target = controls[i]
        guard target.enabled else { throw Failure.blocked }
        let key = nameKey(target.label)
        guard controls.filter({ $0.role == target.role && nameKey($0.label) == key }).count == 1 else {
            throw Failure.ambiguous
        }
        var fields: Set<String> = ["id", "op", "pid", "window", "revision", "ref", "action"]
        switch (target.role, request["action"] as? String) {
        case ("check", "check"):
            fields.insert("checked")
            guard let checked = request["checked"] as? NSNumber, CFGetTypeID(checked) == CFBooleanGetTypeID(),
                  let previous = target.checked, previous != checked.boolValue else { throw Failure.blocked }
        case ("text", "fill"):
            fields.insert("value")
            guard target.value == "", let text = request["value"] as? String, plain(text, 1024) else {
                throw Failure.blocked
            }
        case ("button", "press"): break
        default: throw Failure.invalid
        }
        guard Set(request.keys) == fields else { throw Failure.invalid }
        return target
    }

    func validate(_ rows: [Control<Element>], panel: Bool) throws {
        guard !panel else { throw Failure.blocked }
        guard rows == controls else { throw Failure.stale }
    }
}

typealias Row = Control<AXHandle>

struct ProcessStamp: Equatable {
    let pid: pid_t
    let seconds: UInt64
    let micros: UInt64

    init(_ pid: pid_t) throws {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.stride)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size, info.pbi_pid == UInt32(pid),
              info.pbi_start_tvsec != 0 else { throw Failure.unavailable }
        self.pid = pid
        seconds = info.pbi_start_tvsec
        micros = info.pbi_start_tvusec
    }
}

struct Window {
    let handle: AXHandle
    let title: String
    let token: String
}

func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef? {
    var value: CFTypeRef?
    switch AXUIElementCopyAttributeValue(element, name as CFString, &value) {
    case .success: return value
    case .attributeUnsupported, .noValue: return nil
    case .apiDisabled: throw Failure.permission
    case .invalidUIElement: throw Failure.stale
    default: throw Failure.unavailable
    }
}

func string(_ element: AXUIElement, _ name: String) throws -> String? {
    guard let raw = try attribute(element, name) else { return nil }
    guard let text = raw as? String else { throw Failure.unavailable }
    return text
}

func owner(_ element: AXUIElement, _ pid: pid_t) throws {
    var actual: pid_t = 0
    guard AXUIElementGetPid(element, &actual) == .success, actual == pid else { throw Failure.stale }
    AXUIElementSetMessagingTimeout(element, 0.15)
}

func frame(_ element: AXUIElement) throws -> CGRect {
    var point = CGPoint.zero, size = CGSize.zero
    guard let pos = try attribute(element, kAXPositionAttribute), CFGetTypeID(pos) == AXValueGetTypeID(),
          let dim = try attribute(element, kAXSizeAttribute), CFGetTypeID(dim) == AXValueGetTypeID(),
          AXValueGetValue(pos as! AXValue, .cgPoint, &point), AXValueGetValue(dim as! AXValue, .cgSize, &size),
          point.x.isFinite, point.y.isFinite, size.width.isFinite, size.height.isFinite,
          size.width > 0, size.height > 0 else { throw Failure.unavailable }
    return CGRect(origin:point, size:size)
}

func children(_ element: AXUIElement, _ attr: String, _ budget: Int) throws -> [AXUIElement] {
    guard let raw = try attribute(element, attr) else {
        if attr == kAXWindowsAttribute { throw Failure.unavailable }
        return []
    }
    guard let rows = raw as? [AXUIElement] else { throw Failure.unavailable }
    guard rows.count <= budget else { throw Failure.limit }
    return rows
}

let roles = [kAXButtonRole:"button", kAXCheckBoxRole:"check", kAXTextFieldRole:"text"]
let overlays = [kAXMenuRole, kAXSheetRole, kAXDrawerRole, kAXPopoverRole, kAXDialogSubrole, kAXSystemDialogSubrole]

func isPanel(_ element: AXUIElement, _ role: String, _ subrole: String?) throws -> Bool {
    if overlays.contains(role) || overlays.contains(subrole ?? "") { return true }
    return try attribute(element, kAXModalAttribute) as? Bool == true
}

func control(_ element: AXUIElement, _ window: AXUIElement, _ role: String) throws -> Row? {
    guard let parent = try attribute(element, kAXWindowAttribute), CFEqual(parent, window) else { throw Failure.stale }
    let title = try string(element, kAXTitleAttribute)
    let label = try title?.isEmpty == false ? title : string(element, kAXDescriptionAttribute)
    guard let label, !label.isEmpty else { return nil }
    guard plain(label, 256) else { throw Failure.limit }
    guard let enabled = try attribute(element, kAXEnabledAttribute) as? Bool else { throw Failure.unavailable }
    var checked: Bool?, text: String?, capable: Bool
    if role == "text" {
        guard let value = try string(element, kAXValueAttribute) else { throw Failure.unavailable }
        guard value.utf16.count <= 1024 else { throw Failure.limit }
        text = value
        var writable = DarwinBoolean(false)
        capable = AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &writable) == .success &&
            writable.boolValue
    } else {
        if role == "check" {
            guard let value = try attribute(element, kAXValueAttribute) as? NSNumber,
                  value.doubleValue == 0 || value.doubleValue == 1 else { throw Failure.blocked }
            checked = value.boolValue
        }
        var actions: CFArray?
        capable = AXUIElementCopyActionNames(element, &actions) == .success &&
            (actions as? [String])?.contains(kAXPressAction) == true
    }
    return Row(element:AXHandle(element:element), identifier:try string(element, kAXIdentifierAttribute),
               frame:try frame(element), role:role, label:label, enabled:enabled && capable, checked:checked, value:text)
}

final class Driver {
    private var stamp: ProcessStamp?
    private var windows = [Window]()
    private var bound: Window?
    private var nextWindow = Int.random(in:1_000_000_000...1_000_000_000_000)
    private var snapshot = Snapshot<AXHandle>()

    private func catalog(_ pid: pid_t) throws -> Bool {
        guard AXIsProcessTrusted() else { throw Failure.permission }
        let current = try ProcessStamp(pid)
        guard stamp == nil || stamp == current else { throw Failure.stale }
        stamp = current
        let app = AXUIElementCreateApplication(pid)
        try owner(app, pid)
        guard try attribute(app, kAXHiddenAttribute) as? Bool != true else { throw Failure.blocked }
        let all = try children(app, kAXWindowsAttribute, 64)
        var listed = [Window](), hasPanel = false
        for item in all {
            try owner(item, pid)
            guard let role = try string(item, kAXRoleAttribute) else { throw Failure.unavailable }
            let subrole = try string(item, kAXSubroleAttribute)
            if try isPanel(item, role, subrole) { hasPanel = true; continue }
            guard role == kAXWindowRole, subrole == nil || subrole == kAXStandardWindowSubrole,
                  try attribute(item, kAXMinimizedAttribute) as? Bool != true else { continue }
            let handle = AXHandle(element:item)
            if let bound, bound.handle != handle { continue }
            let title = try string(item, kAXTitleAttribute) ?? ""
            guard title.utf16.count <= 512 else { throw Failure.limit }
            guard plain(title, 512) else { continue }
            guard !listed.contains(where:{ $0.handle == handle }) else { throw Failure.ambiguous }
            let token: String
            if let old = windows.first(where:{ $0.handle == handle && $0.title == title }) {
                token = old.token
            } else {
                nextWindow += 1
                token = String(nextWindow)
            }
            listed.append(Window(handle:handle, title:title, token:token))
        }
        windows = listed
        guard try ProcessStamp(pid) == current else { throw Failure.stale }
        return hasPanel
    }

    private func scan(_ window: Window, _ pid: pid_t) throws -> (rows: [Row], panel: Bool) {
        let start = ProcessInfo.processInfo.systemUptime
        let panel = try catalog(pid)
        guard windows.contains(where:{ $0.token == window.token && $0.handle == window.handle }) else {
            throw Failure.stale
        }
        if panel { return ([], true) }
        let root = window.handle.element
        let bounds = try frame(root)
        var stack = [root], rows = [Row](), budget = 1024
        while let element = stack.popLast() {
            guard budget > 0, ProcessInfo.processInfo.systemUptime - start < 1.5 else { throw Failure.limit }
            budget -= 1
            try owner(element, pid)
            guard let role = try string(element, kAXRoleAttribute) else { throw Failure.unavailable }
            let subrole = try string(element, kAXSubroleAttribute)
            if try isPanel(element, role, subrole) { return ([], true) }
            if role == kAXWindowRole && !CFEqual(element, root) { throw Failure.ambiguous }
            // Never request a secure field's value, label, or descendants.
            if subrole == kAXSecureTextFieldSubrole { continue }
            if let kind = roles[role], subrole == nil, let row = try control(element, root, kind) {
                guard bounds.intersects(row.frame), !rows.contains(where:{ $0.element == row.element }) else {
                    throw Failure.ambiguous
                }
                rows.append(row)
                guard rows.count <= 128 else { throw Failure.limit }
            }
            let nested = try children(element, kAXChildrenAttribute, budget - stack.count)
            stack.append(contentsOf:nested.reversed())
        }
        guard ProcessInfo.processInfo.systemUptime - start < 1.5,
              try ProcessStamp(pid) == stamp else { throw Failure.stale }
        return (rows, false)
    }

    private func run(_ request: JSON) throws -> JSON {
        guard let op = request["op"] as? String, ["list","read","write"].contains(op),
              let number = integer(request["pid"], maximum:Int(Int32.max))
            else { throw Failure.invalid }
        let pid = pid_t(number)
        guard stamp == nil || stamp?.pid == pid else { throw Failure.stale }
        if op == "list" {
            guard request.count == 3 else { throw Failure.invalid }
            guard bound == nil else { throw Failure.stale }
            snapshot.admitted = false
            _ = try catalog(pid)
            return ["windows":windows.map { ["window":$0.token, "title":$0.title] }]
        }
        guard let key = request["window"] as? String, let window = windows.first(where:{ $0.token == key }),
              bound == nil || bound?.token == key else { throw Failure.stale }
        switch op {
        case "read":
            guard request.count == 4 else { throw Failure.invalid }
            bound = window
            let state = try scan(window, pid)
            return try snapshot.observe(state.rows, panel:state.panel)
        case "write":
            let target = try snapshot.consume(request)
            let state = try scan(window, pid)
            try snapshot.validate(state.rows, panel:state.panel)
            let element = target.element.element
            try owner(element, pid)
            guard try (string(window.handle.element, kAXTitleAttribute) ?? "") == window.title,
                  try string(element, kAXSubroleAttribute) == nil,
                  let role = try string(element, kAXRoleAttribute), roles[role] == target.role,
                  try control(element, window.handle.element, target.role) == target,
                  try ProcessStamp(pid) == stamp else { throw Failure.stale }
            AXUIElementSetMessagingTimeout(element, 0.4)
            defer { AXUIElementSetMessagingTimeout(element, 0.15) }
            let result: AXError
            if target.role == "text", let value = request["value"] as? String {
                result = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFString)
            } else {
                result = AXUIElementPerformAction(element, kAXPressAction as CFString)
            }
            // A timeout is an uncertain write. Never retry it or verify by receipt.
            guard result == .success else { throw Failure.unknown }
            return ["delivered":true]
        default: throw Failure.invalid
        }
    }

    func reply(_ line: String) -> JSON {
        var id = 0
        do {
            guard line.utf8.count <= 16_384,
                  let request = try JSONSerialization.jsonObject(with:Data(line.utf8)) as? JSON,
                  let valid = integer(request["id"]) else { throw Failure.invalid }
            id = valid
            var result = try run(request)
            result["id"] = id
            result["ok"] = true
            return result
        } catch {
            snapshot.admitted = false
            snapshot.controls.removeAll()
            snapshot.refs.removeAll()
            return ["id":id, "ok":false, "error":(error as? Failure ?? .invalid).rawValue]
        }
    }
}

func send(_ object: JSON) {
    guard var data = try? JSONSerialization.data(withJSONObject:object) else { exit(70) }
    data.append(10)
    do { try FileHandle.standardOutput.write(contentsOf:data) } catch { exit(0) }
}

// Exercise the same admission code with synthetic element identities. No AX
// calls, application enumeration, prompts, windows or input events.
func selfTest() throws {
    func verify(_ ok: Bool) throws {
        if !ok { throw Failure.unknown }
    }
    func denies(_ expected: Failure, _ operation: () throws -> Void) throws {
        do { try operation() }
        catch let value as Failure where value == expected { return }
        throw Failure.unknown
    }
    func box(_ id: Int, checked: Bool = false, enabled: Bool = true) -> Control<Int> {
        Control(element:id, identifier:nil, frame:.zero, role:"check", label:"Grid",
                enabled:enabled, checked:checked, value:nil)
    }
    let button = Control(element:2, identifier:nil, frame:.zero, role:"button", label:"Preview",
                         enabled:true, checked:nil, value:nil)
    let text = Control(element:3, identifier:nil, frame:.zero, role:"text", label:"Title",
                       enabled:true, checked:nil, value:"")
    var state = Snapshot<Int>()
    let rows = [box(1), button, text]
    let view = try state.observe(rows, panel:false)
    try verify(JSONSerialization.isValidJSONObject(view))
    let initial = state.refs
    var op: JSON = ["id":1, "pid":1, "window":"1", "op":"write", "revision":1,
                    "action":"check", "ref":initial[0], "checked":true]
    try verify(try state.consume(op) == rows[0])
    try denies(.stale) { _ = try state.consume(op) }
    try denies(.stale) { try state.validate([box(5), button, text], panel:false) }
    try denies(.blocked) { try state.validate(rows, panel:true) }
    try denies(.stale) { try state.validate([box(1, checked:true), button, text], panel:false) }
    _ = try state.observe([button, box(1, checked:true)], panel:false)
    try verify(state.refs == [initial[1], initial[0]])
    try denies(.stale) { _ = try state.consume(op) }
    _ = try state.observe([box(1, checked:true)], panel:false)
    op["revision"] = state.revision
    try denies(.blocked) { _ = try state.consume(op) }
    _ = try state.observe([box(1, enabled:false)], panel:false)
    op["revision"] = state.revision
    try denies(.blocked) { _ = try state.consume(op) }
    _ = try state.observe([box(1), box(4)], panel:false)
    op["revision"] = state.revision
    try denies(.ambiguous) { _ = try state.consume(op) }
    _ = try state.observe(rows, panel:true)
    try verify(!state.admitted && state.refs.isEmpty)
    _ = try state.observe(rows, panel:false)
    try verify(Set(state.refs).isDisjoint(with:initial))
    op.removeValue(forKey:"checked")
    op["revision"] = state.revision
    op["ref"] = state.refs[1]
    op["action"] = "press"
    try verify(try state.consume(op) == button)
    _ = try state.observe(rows, panel:false)
    op["revision"] = state.revision
    op["ref"] = state.refs[2]
    op["action"] = "fill"
    op["value"] = "demo"
    try verify(try state.consume(op) == text)
    _ = try state.observe(rows, panel:false)
    op["revision"] = state.revision
    op["value"] = "two\nlines"
    try denies(.blocked) { _ = try state.consume(op) }
    try denies(.limit) { _ = try state.observe(Array(repeating:button, count:129), panel:false) }
    let driver = Driver()
    try verify(driver.reply(#"{"id":true,"op":"list","pid":1}"#)["error"] as? String == "invalid")
    try verify(driver.reply(#"{"id":1,"op":"read","pid":1,"window":"1"}"#)["error"] as? String == "stale")
}

if CommandLine.arguments.dropFirst() == ["--check-access"] {
    // This never requests permission or enumerates any application.
    send(["trusted": AXIsProcessTrusted()])
} else if CommandLine.arguments.dropFirst() == ["--self-test"] {
    do {
        try selfTest()
        send(["ok":true, "platform":"darwin"])
    } catch {
        send(["ok":false, "platform":"darwin"])
        exit(1)
    }
} else {
    guard CommandLine.arguments.count == 1 else { exit(64) }
    let driver = Driver()
    while let line = readLine() {
        autoreleasepool { send(driver.reply(line)) }
    }
}
