// One trusted host, one process, one pinned window. Reads never activate the
// target or prompt for Accessibility permission. Window IDs are session-local.
import ApplicationServices
import Darwin
import Foundation

typealias JSON = [String: Any]
enum Failure: String, Error {
    case stale, permission, invalid, unavailable, inactive, ambiguous, limit, blocked, unknown
}

// State is sampled at the operation boundary. Never enumerate other apps,
// prompt for permission, wake the display, or infer an unlock from AX trust.
enum DesktopState: String {
    case available, missing, switched, locked

    static func classify(console: Bool?, loggedIn: Bool?, owner: Bool?, locked: Bool?) -> Self {
        // The lock hint is optional and may only veto. A missing hint never
        // replaces the AX identity, grant and preflight checks.
        if locked == true { return .locked }
        guard let console, let loggedIn, let owner else { return .missing }
        return console && loggedIn && owner ? .available : .switched
    }

    static func current() -> Self {
        guard let state = CGSessionCopyCurrentDictionary() as? [String:Any] else { return .missing }
        return classify(console:state[kCGSessionOnConsoleKey as String] as? Bool,
                        loggedIn:state[kCGSessionLoginDoneKey as String] as? Bool,
                        owner:(state[kCGSessionUserIDKey as String] as? NSNumber).map { $0.uint32Value == getuid() },
                        locked:state["CGSSessionScreenIsLocked"] as? Bool)
    }

    static func requireActive() throws {
        guard current() == .available else { throw Failure.inactive }
    }
}

func integer(_ value: Any?, maximum: Int = 9_007_199_254_740_991) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          number.intValue > 0, number.intValue <= maximum,
          number.doubleValue == Double(number.intValue) else { return nil }
    return number.intValue
}

func plain(_ value: String, _ limit: Int, allowLF: Bool = false) -> Bool {
    !value.isEmpty && value.utf16.count <= limit && !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        !value.unicodeScalars.contains {
            ($0.value < 32 && !(allowLF && $0.value == 10)) ||
                (0x7f...0x9f).contains($0.value) || (0x202a...0x202e).contains($0.value) ||
                (0x2066...0x2069).contains($0.value)
        }
}

func nameKey(_ name: String) -> String {
    name.precomposedStringWithCompatibilityMapping
        .split(whereSeparator:{ $0.isWhitespace || $0 == "\u{feff}" }).joined(separator:" ").lowercased()
}

struct AXHandle: Equatable {
    let element: AXUIElement
    static func == (a: Self, b: Self) -> Bool { CFEqual(a.element, b.element) }
}

// A popup can be selected without opening its menu only if AX offers
// a closed, unambiguous domain of values and a writable AXValue.
struct PopupDomain: Equatable {
    let options: [String]
    let numeric: Bool

    static func option(_ raw: Any, numeric: Bool) -> String? {
        if !numeric {
            guard let text = raw as? String, plain(text, 256) else { return nil }
            return text
        }
        guard let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              (-9_007_199_254_740_991...9_007_199_254_740_991).contains(n.intValue),
              n.doubleValue == Double(n.intValue) else { return nil }
        return String(n.intValue)
    }

    init?(current: String, numeric: Bool, allowed: [Any]) {
        guard (1...64).contains(allowed.count) else { return nil }
        var keys = Set<String>(), labels = [String]()
        for raw in allowed {
            guard let option = Self.option(raw, numeric:numeric),
                  keys.insert(nameKey(option)).inserted else { return nil }
            labels.append(option)
        }
        guard labels.contains(where:{ $0.utf8.elementsEqual(current.utf8) }) else { return nil }
        self.options = labels
        self.numeric = numeric
    }

    func assignment(_ text: String) -> CFTypeRef? {
        guard options.contains(where:{ $0.utf8.elementsEqual(text.utf8) }) else { return nil }
        if numeric { return Int(text).map { NSNumber(value:$0) } }
        return text as CFString
    }

    static func == (a: Self, b: Self) -> Bool {
        a.numeric == b.numeric && a.options.elementsEqual(b.options, by:{ $0.utf8.elementsEqual($1.utf8) })
    }
}

struct Control<Element: Equatable>: Equatable {
    let element: Element
    let identifier: String?
    let frame: CGRect
    let role: String
    let subrole: String?
    let label: String
    var enabled: Bool
    let checked: Bool?
    var value: String?
    var multiline = false
    var occupied = false
    var selected: Bool? = nil
    var domain: PopupDomain? = nil
    var canInsert = false

    // Do not copy an existing document into the driver. Only fetch AXValue
    // for an empty editor or a length-compatible echo of this driver's write.
    mutating func readEditor(count: NSNumber?, approval: EditorWrite<Element>?,
                             read: () throws -> String?) rethrows {
        value = ""
        occupied = true
        guard let count, CFGetTypeID(count) != CFBooleanGetTypeID(), count.doubleValue >= 0,
              count.doubleValue == Double(count.intValue) else { enabled = false; return }
        if count.intValue == 0 {
            if try read() == "" { occupied = false } else { enabled = false }
            return
        }
        guard let approval, sameIdentity(as:approval.target),
              count.intValue == approval.value.utf16.count, let actual = try read(),
              actual.utf8.elementsEqual(approval.value.utf8) else { return }
        value = approval.value
        occupied = false
    }

    func sameIdentity(as other: Self) -> Bool {
        element == other.element && identifier == other.identifier && role == other.role &&
            subrole == other.subrole && label == other.label && multiline == other.multiline &&
            domain == other.domain
    }

    func project(_ ref: String) -> JSON {
        var row: JSON = ["ref":ref, "role":role, "label":label, "enabled":enabled]
        row["checked"] = checked
        row["value"] = value
        if multiline { row["multiline"] = true }
        if occupied { row["occupied"] = true }
        if canInsert { row["canInsert"] = true }
        row["selected"] = selected
        if role == "popup" { row["options"] = domain?.options ?? [] }
        return row
    }
}

struct EditorWrite<Element: Equatable> {
    let target: Control<Element>
    let value: String

    func confirmed(by rows: [Control<Element>]) -> Bool {
        rows.contains { target.sameIdentity(as:$0) && !$0.occupied && $0.value == value }
    }
}

// Keep no more than one task's worth of exact echoes. A disappearing or
// externally edited document loses its proof independently of its siblings.
struct EditorWrites<Element: Equatable> {
    private var entries = [EditorWrite<Element>]()

    func approval(for row: Control<Element>) -> EditorWrite<Element>? {
        entries.first { $0.target.sameIdentity(as:row) }
    }

    mutating func delivered(_ target: Control<Element>, _ value: String) {
        entries.removeAll { $0.target.sameIdentity(as:target) }
        if entries.count == 9 { entries.removeFirst() }
        entries.append(EditorWrite(target:target, value:value))
    }

    mutating func reconcile(_ rows: [Control<Element>]) {
        entries.removeAll { !$0.confirmed(by:rows) }
    }
}

// Read-only evidence has a separate identity space. Its values never become
// actions, and changes to its contents must not retire a surviving region.
struct Region<Element: Equatable>: Equatable {
    let element: Element
    let identifier: String?
    let role: String
    let subrole: String?
    var label = ""
    var items = [String]()
    var selection: [Int]? = nil
    var complete = false

    func sameIdentity(as other: Self) -> Bool {
        element == other.element && identifier == other.identifier &&
            role == other.role && subrole == other.subrole
    }

    mutating func invalidate() {
        complete = false
        items = []
        selection = nil
    }

    func project(_ ref: String) -> JSON {
        ["ref":ref, "role":role, "label":label, "items":items, "selected":selection ?? [],
         "selectionKnown":selection != nil, "complete":complete]
    }
}

struct MenuQuery: Equatable {
    let path: [String]
    let scope: String
    init(_ request: JSON) throws {
        guard let path = request["menuPath"] as? [String], (2...5).contains(path.count),
              path.allSatisfy({ plain($0,96) && $0 == $0.trimmingCharacters(in:.whitespacesAndNewlines) }),
              let scope = (request["menuScope"] ?? "bar") as? String,
              scope == "window" || scope == "bar" else { throw Failure.invalid }
        self.path = path
        self.scope = scope
    }
}

// The menu path and every native ancestor are pinned together. A menu
// entry is not one of the ordinary controls and cannot receive a press ref.
struct MenuEntry<Element: Equatable>: Equatable {
    let query: MenuQuery
    let ancestors: [Element]
    let ids: [String?]
    let enabled: Bool
    var generation: UInt64 = 0

    func project(_ ref: String) -> JSON {
        ["ref":ref, "path":query.path, "label":query.path.last!, "scope":query.scope, "enabled":enabled]
    }
}

// The driver never turns canvas pixels into system input. A trusted adapter
// must already own a single surface. This projection can veto its delivery,
// but cannot grant another process a write or issue a reusable control ref.
struct CanvasPart<Element: Equatable>: Equatable {
    let element: Element
    let parent: Element?
    let role: String
    let subrole: String?
    let id: String?
    let rect: CGRect
    var flags: [Bool?] = []
    var chrome: [Element?] = []
}

// AppKit's document icon is a sibling of the actual AXTitleUIElement.
// A generic image (even a small title-bar image) is not a decoration.
private struct DocumentIcon {
    let icon: CGRect
    let actions: [String]
    let children: Int?
    let subrole: String?
    let direct, nextIsTitle: Bool
    let window, top: Bool?

    func accepts(title: CGRect, bounds: CGRect) -> Bool {
        direct && nextIsTitle && window == true && top == true && subrole == nil &&
        actions.isEmpty && (children ?? 0) == 0 && bounds.contains(icon) && bounds.contains(title) &&
        icon.width == 18 && icon.height == 18 && icon.maxY <= bounds.minY + 44 &&
        title.maxY <= bounds.minY + 44 && title.height <= 24 &&
        (0...2).contains(title.minX - icon.maxX) && abs(icon.midY - title.midY) <= 1
    }
}

// AppKit may add an ownerless decoration under the zoom button's passive
// group. Keep the button and first group in the projection. Only its single
// terminal, non-interactive child can be folded. A nil relationship means
// missing, false means an explicit reference to a different window.
struct ZoomBranch {
    let button: CGRect
    let group: CGRect?

    static func anchor(rootChild: Bool, role: String, subrole: String?, rect: CGRect,
                       bounds: CGRect, children: Int, top: Bool?) -> ZoomBranch? {
        guard rootChild, role == kAXButtonRole, top != false, children <= 1,
              subrole == kAXZoomButtonSubrole || subrole == kAXFullScreenButtonSubrole,
              bounds.contains(rect), rect.maxY <= bounds.minY + 44 else { return nil }
        return ZoomBranch(button:rect, group:nil)
    }

    func acceptsShape(role: String, subrole: String?, rect: CGRect, children: Int?,
                      window: Bool?, top: Bool?) -> Bool {
        guard let children, role == kAXGroupRole, subrole == nil || subrole == kAXUnknownSubrole,
              button.contains(rect) else { return false }
        guard let group else { return window == true && top != false && children <= 1 }
        return group.contains(rect) && children == 0 && window == nil && top == nil
    }

    func accepts(role: String, subrole: String?, rect: CGRect, actions: [String], children: Int?,
                 window: Bool?, top: Bool?) -> Bool {
        actions.isEmpty && acceptsShape(role:role,subrole:subrole,rect:rect,children:children,window:window,top:top)
    }
}

struct Canvas<Element: Equatable>: Equatable {
    let root: Element
    let bounds: CGRect
    let parts: [CanvasPart<Element>]
    let generation: UInt64
    let foreground: Bool
    var appFlags: [Bool?] = []

    // Do the projection independently of the host. Both witnesses must fit
    // inside the content inset. Reject padding, large or unsupported planes,
    // boxes touching one another and anything in the title/resize bands.
    func checkBoxes(_ request: JSON) throws {
        guard let width = integer(request["frameWidth"], maximum:16384),
              let height = integer(request["frameHeight"], maximum:16384),
              width * height <= 4096 * 2160 else { throw Failure.invalid }
        let sx = CGFloat(width) / bounds.width, sy = CGFloat(height) / bounds.height
        guard sx >= 1, sx <= 4, sy >= 1, sy <= 4,
              abs(sx - sy) <= 0.5 / bounds.width + 0.5 / bounds.height,
              bounds.width > 16, bounds.height > 52 else { throw Failure.invalid }
        let content = CGRect(x:8, y:44, width:bounds.width - 16, height:bounds.height - 52)
        func rect(_ key: String) throws -> CGRect {
            guard let box = request[key] as? JSON, box.count == 4,
                  let x = integer(box["x"], maximum:width),
                  let y = integer(box["y"], maximum:height),
                  let w = integer(box["width"], maximum:512), w >= 6, x + w <= width,
                  let h = integer(box["height"], maximum:512), h >= 6, y + h <= height
            else { throw Failure.invalid }
            let pixels = CGRect(x:x, y:y, width:w, height:h)
            let points = CGRect(x:CGFloat(x)/sx, y:CGFloat(y)/sy, width:CGFloat(w)/sx, height:CGFloat(h)/sy)
            guard content.contains(points) else { throw Failure.blocked }
            return pixels
        }
        let box = try rect("box"), marker = try rect("resultBox")
        guard box.maxX < marker.minX || marker.maxX < box.minX ||
              box.maxY < marker.minY || marker.maxY < box.minY else { throw Failure.blocked }
    }
}

// Stamp the completed native scan before any timing output, encoding or IPC.
// A shared boundary must age even while the first frame is still in flight.
struct CanvasScan<Element: Equatable> {
    let surface: Canvas<Element>
    let at = DispatchTime.now().uptimeNanoseconds
}

struct CanvasCheck<Element: Equatable> {
    let canvas: Canvas<Element>
    let at: UInt64
    let revision: Int
    let nextCanvas: Bool

    func requireFresh(_ now: UInt64 = DispatchTime.now().uptimeNanoseconds) throws {
        guard now >= at, now - at <= 120_000_000 else { throw Failure.stale }
    }

    func confirm(_ current: Canvas<Element>?, now: UInt64? = nil) throws {
        guard current == canvas else { throw Failure.stale }
        try requireFresh(now ?? DispatchTime.now().uptimeNanoseconds)
    }

    // A different live child list cannot pass confirm(). Detect it before
    // issuing any sibling requests. Never use the old list as a work queue.
    func requireRootOrder(_ children: [Element]) throws {
        var i = 0
        for part in canvas.parts where part.parent == canvas.root {
            guard i < children.count, part.element == children[i] else { throw Failure.stale }
            i += 1
        }
        guard i == children.count else { throw Failure.stale }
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
    var regions = [Region<Element>]()
    var regionRefs = [String]()
    private var collected = false
    private var nextRegion = 0
    private(set) var menu: MenuEntry<Element>?
    private(set) var menuRef: String?
    private(set) var bounds: CGRect?
    private(set) var geometryAt: UInt64?
    private(set) var canvasRef: String?
    // Scheduling only. nextCanvas identifies a paired capture on this
    // particular binding. A different surface must not inherit its hint.
    private(set) var pairedCanvas = false
    private var canvas: Canvas<Element>?
    private var canvasAt: UInt64?

    // This clock starts as the last AX projection leaves the helper, before
    // the host captures its new frame. Include the pipe and final AX scan in
    // the budget. A caller cannot extend it with a timestamp in a request.
    func requireFreshGeometry(_ now: UInt64 = DispatchTime.now().uptimeNanoseconds) throws {
        guard let geometryAt, now >= geometryAt, now - geometryAt <= 120_000_000 else { throw Failure.stale }
    }

    mutating func observe(_ rows: [Control<Element>], panel: Bool, regions evidence: [Region<Element>]? = nil,
                          requestedMenu: Bool = false, entry: MenuEntry<Element>? = nil,
                          geometry: CGRect? = nil, observeCanvas: Bool = false,
                          scan: CanvasScan<Element>? = nil) throws -> JSON {
        guard !observeCanvas || (geometry == nil && !requestedMenu && entry == nil && evidence == nil && rows.isEmpty),
              observeCanvas || scan == nil else { throw Failure.invalid }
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
        admitted = !panel && !observeCanvas
        controls = rows
        refs = current
        var result: JSON = ["revision":revision, "panel":panel, "controls":zip(rows, refs).map { $0.project($1) }]
        let fresh = panel ? [] : evidence ?? []
        var ids = [String]()
        for region in fresh {
            if let i = regions.firstIndex(where:{ $0.sameIdentity(as:region) }) {
                ids.append(regionRefs[i])
            } else {
                nextRegion += 1
                ids.append("r" + String(nextRegion))
            }
        }
        regions = fresh
        regionRefs = ids
        collected = evidence != nil && !panel
        if evidence != nil { result["regions"] = zip(fresh, ids).map { $0.project($1) } }
        if requestedMenu { result["menu"] = NSNull() }
        if requestedMenu, let entry, !panel {
            if menu != entry { menuRef = "m" + String(revision) }
            menu = entry
            result["menu"] = entry.project(menuRef!)
        } else {
            menu = nil
            menuRef = nil
        }
        bounds = panel ? nil : geometry
        if let bounds {
            let rects: [JSON] = zip(rows, refs).map { row,ref in
                ["ref":ref, "x":row.frame.minX - bounds.minX, "y":row.frame.minY - bounds.minY,
                 "width":row.frame.width, "height":row.frame.height]
            }
            result["geometry"] = ["width":bounds.width, "height":bounds.height, "rects":rects] as JSON
        }
        if observeCanvas { result["canvas"] = NSNull() }
        if let scan, !panel {
            let surface = scan.surface
            if canvas != surface {
                canvasRef = "v" + String(revision)
                pairedCanvas = false
            }
            canvas = surface
            result["canvas"] = ["width":surface.bounds.width, "height":surface.bounds.height,
                                "ref":canvasRef!, "foreground":surface.foreground] as JSON
            canvasAt = scan.at
        } else {
            canvas = nil
            pairedCanvas = false
            canvasRef = nil
            canvasAt = nil
        }
        geometryAt = bounds == nil ? nil : DispatchTime.now().uptimeNanoseconds
        return result
    }

    mutating func discard() {
        admitted = false
        controls.removeAll()
        refs.removeAll()
        regions.removeAll()
        regionRefs.removeAll()
        bounds = nil
        geometryAt = nil
        canvas = nil
        pairedCanvas = false
        canvasRef = nil
        canvasAt = nil
        menu = nil
        menuRef = nil
    }

    // Consume before the fresh scan. An error cannot revive this check.
    mutating func takeCanvas(_ request: JSON) throws -> CanvasCheck<Element> {
        defer { canvasAt = nil }
        guard let canvas, let at = canvasAt, let ref = canvasRef, request["ref"] as? String == ref,
              integer(request["revision"]) == revision else { throw Failure.stale }
        var keys: Set<String> = ["id","pid","window","op","revision","ref","frameWidth","frameHeight","box","resultBox"]
        if let next = request["nextCanvas"] {
            guard let value = next as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID(), value.boolValue
            else { throw Failure.invalid }
            keys.insert("nextCanvas")
        }
        guard request["op"] as? String == "validateCanvas", Set(request.keys) == keys else { throw Failure.invalid }
        try canvas.checkBoxes(request)
        let check = CanvasCheck(canvas:canvas, at:at, revision:revision, nextCanvas:request["nextCanvas"] != nil)
        try check.confirm(canvas)
        return check
    }

    // The full post-capture traversal can also precede one subsequent capture.
    // Only publish that new, read-only revision if the original check passed.
    mutating func finishCanvas(_ check: CanvasCheck<Element>, scan: CanvasScan<Element>?, panel: Bool) throws -> JSON {
        guard !panel, let scan, scan.at > check.at, revision == check.revision,
              canvasAt == nil, canvas == check.canvas else { throw Failure.stale }
        try check.confirm(scan.surface)
        guard check.nextCanvas else { return ["valid":true] }
        var next = self
        let view = try next.observe([], panel:false, observeCanvas:true, scan:scan)
        next.pairedCanvas = true
        try check.requireFresh()
        self = next
        return ["valid":true, "next":view]
    }

    mutating func consume(_ request: JSON) throws -> Control<Element> {
        defer { admitted = false }
        guard admitted, integer(request["revision"]) == revision, let ref = request["ref"] as? String,
              let i = refs.firstIndex(of:ref) else { throw Failure.stale }
        guard (bounds != nil) == (request["action"] as? String == "visualPress") else { throw Failure.stale }
        let target = controls[i]
        guard target.enabled else { throw Failure.blocked }
        let key = nameKey(target.label)
        guard controls.filter({ $0.role == target.role && nameKey($0.label) == key }).count == 1 else {
            throw Failure.ambiguous
        }
        var fields = try writeFields(request, allowAbsence:target.role == "button")
        switch (target.role, request["action"] as? String) {
        case ("check", "check"):
            fields.insert("checked")
            guard let checked = request["checked"] as? NSNumber, CFGetTypeID(checked) == CFBooleanGetTypeID(),
                  let previous = target.checked, previous != checked.boolValue else { throw Failure.blocked }
        case ("text", "fill"), ("text", "insert"):
            fields.insert("value")
            if request["action"] as? String == "insert" {
                guard target.canInsert, !target.multiline,
                      let required = request["regionRefs"] as? [String], !required.isEmpty else { throw Failure.blocked }
            }
            guard !target.occupied, target.value == "", let text = request["value"] as? String,
                  plain(text, 1024, allowLF:target.multiline) else {
                throw Failure.blocked
            }
        case ("radio", "select"), ("tab", "select"):
            guard target.selected == false else { throw Failure.blocked }
        case ("popup", "select"):
            fields.insert("value")
            guard let value = request["value"] as? String, value != target.value,
                  target.domain?.assignment(value) != nil else { throw Failure.blocked }
        case ("button", "press"), ("button", "visualPress"): break
        default: throw Failure.invalid
        }
        guard Set(request.keys) == fields else { throw Failure.invalid }
        return target
    }

    mutating func consumeMenu(_ request: JSON) throws -> MenuEntry<Element> {
        defer { admitted = false }
        guard admitted, integer(request["revision"]) == revision, let menu, let ref = menuRef,
              request["ref"] as? String == ref else { throw Failure.stale }
        guard menu.enabled else { throw Failure.blocked }
        guard request["action"] as? String == "menu",
              try Set(request.keys) == writeFields(request, allowAbsence:true) else { throw Failure.invalid }
        return menu
    }

    private func writeFields(_ request: JSON, allowAbsence: Bool) throws -> Set<String> {
        var fields: Set<String> = ["id", "op", "pid", "window", "revision", "ref", "action"]
        if request["regionRefs"] != nil {
            guard let required = request["regionRefs"] as? [String], required.count <= 9,
                  Set(required).count == required.count else { throw Failure.invalid }
            // An empty list explicitly binds an appearance check to the full
            // prior projection. Missing or partial evidence cannot prove absence.
            if required.isEmpty {
                guard allowAbsence else { throw Failure.invalid }
                guard collected, regions.allSatisfy({ $0.complete }) else { throw Failure.stale }
            }
            guard required.allSatisfy({ id in
                guard let i = regionRefs.firstIndex(of:id) else { return false }
                return regions[i].complete
            }) else { throw Failure.stale }
            fields.insert("regionRefs")
        }
        return fields
    }

    func validate(_ rows: [Control<Element>], panel: Bool, regions fresh: [Region<Element>]? = nil,
                  required: [String]? = nil) throws {
        guard !panel else { throw Failure.blocked }
        guard rows == controls else { throw Failure.stale }
        guard let required else { return }
        if required.isEmpty {
            guard collected, let fresh, fresh == regions, fresh.allSatisfy({ $0.complete }) else { throw Failure.stale }
            return
        }
        // A new peer can make a once-unique match ambiguous. Ignore order and
        // unrelated value changes, but never reuse an old identity after removal.
        guard let fresh, fresh.count == regions.count else { throw Failure.stale }
        for (i, old) in regions.enumerated() {
            guard let now = fresh.first(where:{ $0.sameIdentity(as:old) }), now.label == old.label,
                  !required.contains(regionRefs[i]) || (now.complete && now == old) else { throw Failure.stale }
        }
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

func attributeResult(_ name: String, _ status: AXError, _ value: CFTypeRef?) throws -> CFTypeRef? {
    switch status {
    case .success: return value
    case .attributeUnsupported, .noValue: return nil
    case .failure, .notImplemented:
        // Some popup providers report an unimplemented menu domain as
        // a generic failure. The item stays visible but cannot be selected.
        guard name == kAXAllowedValuesAttribute else { throw Failure.unavailable }
        return nil
    case .apiDisabled: throw Failure.permission
    case .invalidUIElement: throw Failure.stale
    default: throw Failure.unavailable
    }
}

func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef? {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, name as CFString, &value)
    return try attributeResult(name, status, value)
}

// Share immutable query descriptions only. Opening and closing still issue
// separate AX calls. No handles, field values or errors survive in the plan.
private struct CanvasKeys: @unchecked Sendable {
    let names: [String]
    let raw: CFArray
    let indices: [String:Int]

    init(_ names: [String]) {
        self.names = names
        raw = names as CFArray
        var indices = [String:Int](minimumCapacity:names.count)
        for i in names.indices { indices[names[i]] = i }
        self.indices = indices
    }

    static let chrome = [kAXZoomButtonAttribute,kAXFullScreenButtonAttribute,kAXMinimizeButtonAttribute,
                         kAXCloseButtonAttribute,kAXToolbarButtonAttribute,kAXTitleUIElementAttribute]
    private static let common = [kAXRoleAttribute,kAXSubroleAttribute,kAXModalAttribute,"AXContainsProtectedContent",
                                 kAXHiddenAttribute,kAXPositionAttribute,kAXSizeAttribute,kAXChildrenAttribute,kAXIdentifierAttribute]
    static let app = CanvasKeys([kAXHiddenAttribute,kAXWindowsAttribute,
                                 kAXFrontmostAttribute,kAXFocusedWindowAttribute,kAXMainWindowAttribute])
    static let window = CanvasKeys(common + chrome + [kAXTitleAttribute,kAXMinimizedAttribute])
    static let child = CanvasKeys(common + [kAXParentAttribute,kAXWindowAttribute,kAXTopLevelUIElementAttribute])
}

// One synchronous round trip per node, without reading any widget value.
// A successful batch can still contain an error for an individual attribute.
private struct CanvasAttributes {
    private let keys: CanvasKeys
    private let values: [CFTypeRef?]

    init(_ element: AXUIElement, _ keys: CanvasKeys) throws {
        var raw: CFArray?
        let status = AXUIElementCopyMultipleAttributeValues(element, keys.raw, [], &raw)
        guard status == .success, let rows = raw as? [AnyObject] else {
            _ = try attributeResult("canvas",status,nil)
            throw Failure.unavailable
        }
        try self.init(keys,rows)
    }

    init(_ keys: CanvasKeys, _ rows: [AnyObject]) throws {
        guard rows.count == keys.names.count, keys.indices.count == rows.count else { throw Failure.unavailable }
        self.keys = keys
        var fields = [CFTypeRef?](repeating:nil,count:rows.count)
        for i in rows.indices {
            let raw = rows[i]
            // AX permits CFNull for unsupported attributes. Only explicitly
            // optional fields may be absent in the checks below.
            if CFGetTypeID(raw) == CFNullGetTypeID() { continue }
            if CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetType(raw as! AXValue) == .axError {
                var status = AXError.success
                guard AXValueGetValue(raw as! AXValue,.axError,&status), status != .success
                else { throw Failure.unavailable }
                _ = try attributeResult(keys.names[i],status,nil)
            } else { fields[i] = raw }
        }
        values = fields
    }

    private func field(_ key: String) throws -> CFTypeRef? {
        // A missing optional value and a field we never requested differ.
        guard let index = keys.indices[key] else { throw Failure.unavailable }
        return values[index]
    }

    func text(_ key: String) throws -> String? {
        guard let value = try field(key) else { return nil }
        guard let text = value as? String else { throw Failure.unavailable }
        return text
    }

    func flag(_ key: String) throws -> Bool? {
        guard let value = try field(key) else { return nil }
        guard CFGetTypeID(value) == CFBooleanGetTypeID(), let result = value as? Bool
        else { throw Failure.unavailable }
        return result
    }

    func handle(_ key: String) throws -> AXHandle? {
        guard let value = try field(key) else { return nil }
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw Failure.unavailable }
        return AXHandle(element:value as! AXUIElement)
    }

    func list(_ key: String, _ budget: Int) throws -> [AXHandle]? {
        guard let value = try field(key) else { return nil }
        guard CFGetTypeID(value) == CFArrayGetTypeID(), let rows = value as? [AnyObject]
        else { throw Failure.unavailable }
        guard rows.count <= budget else { throw Failure.limit }
        return try rows.map { row in
            guard CFGetTypeID(row) == AXUIElementGetTypeID() else { throw Failure.unavailable }
            return AXHandle(element:row as! AXUIElement)
        }
    }

    func rect() throws -> CGRect {
        var p = CGPoint.zero, s = CGSize.zero
        guard let pos = try field(kAXPositionAttribute), CFGetTypeID(pos) == AXValueGetTypeID(),
              let dim = try field(kAXSizeAttribute), CFGetTypeID(dim) == AXValueGetTypeID(),
              AXValueGetValue(pos as! AXValue,.cgPoint,&p), AXValueGetValue(dim as! AXValue,.cgSize,&s),
              p.x.isFinite, p.y.isFinite, s.width.isFinite, s.height.isFinite, s.width > 0, s.height > 0
        else { throw Failure.unavailable }
        return CGRect(origin:p,size:s)
    }
}

// NSTextView can omit AXEnabled even when AXValue is writable. An
// explicitly disabled, malformed or temporarily unavailable flag vetoes
// the write. A provider reporting no value must also omit the attribute.
func editorEnabled(_ status: AXError, _ raw: CFTypeRef?, declared: Bool?, writable: Bool, empty: Bool) throws -> Bool {
    if let flag = try attributeResult(kAXEnabledAttribute, status, raw) {
        return writable && CFGetTypeID(flag) == CFBooleanGetTypeID() && (flag as? Bool) == true
    }
    return raw == nil && writable && empty &&
        (status == .attributeUnsupported || (status == .noValue && declared == false))
}

func string(_ element: AXUIElement, _ name: String) throws -> String? {
    guard let raw = try attribute(element, name) else { return nil }
    guard let text = raw as? String else { throw Failure.unavailable }
    return text
}

@discardableResult
func owner(_ element: AXUIElement, _ pid: pid_t, configure: Bool = true) throws -> Bool {
    var actual: pid_t = 0
    guard AXUIElementGetPid(element, &actual) == .success, actual == pid else { throw Failure.stale }
    return configure && AXUIElementSetMessagingTimeout(element, 0.15) == .success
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

func elements(_ element: AXUIElement, _ attr: String, _ budget: Int) throws -> [AXUIElement]? {
    guard let raw = try attribute(element, attr) else {
        if attr == kAXWindowsAttribute { throw Failure.unavailable }
        return nil
    }
    guard let rows = raw as? [AXUIElement] else { throw Failure.unavailable }
    guard rows.count <= budget else { throw Failure.limit }
    return rows
}

// AccessKit reports explicit subroles even for ordinary controls. Only accept
// the observed pairs. AXUnknown must never act as a wildcard or a primary role.
func controlKind(_ role: String, _ subrole: String?) -> String? {
    switch role {
    case kAXButtonRole where subrole == nil || subrole == kAXUnknownSubrole: return "button"
    case kAXCheckBoxRole where subrole == nil || subrole == kAXToggleSubrole: return "check"
    case kAXTextFieldRole where subrole == nil || subrole == kAXUnknownSubrole: return "text"
    case kAXTextAreaRole where subrole == nil || subrole == kAXUnknownSubrole: return "text"
    case kAXRadioButtonRole where subrole == nil || subrole == kAXUnknownSubrole: return "radio"
    case kAXRadioButtonRole where subrole == "AXTabButton": return "tab"
    case kAXPopUpButtonRole where subrole == nil || subrole == kAXUnknownSubrole: return "popup"
    default: return nil
    }
}

func protectedContent(_ element: AXUIElement, _ subrole: String?) throws -> Bool {
    if subrole == kAXSecureTextFieldSubrole { return true }
    guard let flag = try attribute(element, "AXContainsProtectedContent") else { return false }
    return (flag as? Bool) != false
}

// Exclude title-bar actions by identity even when a provider gives one
// the role and subrole of an ordinary control.
func windowButtons(_ window: AXUIElement) throws -> [CFTypeRef] {
    try [kAXCloseButtonAttribute, kAXMinimizeButtonAttribute, kAXZoomButtonAttribute,
         kAXFullScreenButtonAttribute, kAXToolbarButtonAttribute].compactMap { try attribute(window, $0) }
}

let overlays = [kAXMenuRole, kAXSheetRole, kAXDrawerRole, kAXPopoverRole, kAXDialogSubrole, kAXSystemDialogSubrole]

func isPanel(_ element: AXUIElement, _ role: String, _ subrole: String?) throws -> Bool {
    if overlays.contains(role) || overlays.contains(subrole ?? "") { return true }
    return try attribute(element, kAXModalAttribute) as? Bool == true
}

// A replacement of the empty selection is a distinct, single AX edit.
// Capability is re-read with the target before dispatch. Never move focus,
// create a selection or fall back to assigning AXValue.
func eventInsertAllowed(_ element: AXUIElement) -> Bool {
    var mutable = DarwinBoolean(false)
    guard AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &mutable) == .success,
          mutable.boolValue else { return false }
    var raw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &raw) == .success,
          let selected = raw, CFGetTypeID(selected) == AXValueGetTypeID() else { return false }
    let range = selected as! AXValue
    var span = CFRange()
    guard AXValueGetType(range) == .cfRange, AXValueGetValue(range, .cfRange, &span),
          span.location == 0, span.length == 0 else { return false }
    var count: CFTypeRef?
    switch AXUIElementCopyAttributeValue(element, kAXNumberOfCharactersAttribute as CFString, &count) {
    case .attributeUnsupported: return true // AXValue must independently be exactly empty.
    case .success:
        guard let n = count as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return false }
        return n.doubleValue == 0
    default: return false
    }
}

func control(_ element: AXUIElement, _ window: AXUIElement, _ nativeRole: String, _ subrole: String?,
             editors: EditorWrites<AXHandle>) throws -> Row? {
    guard let role = controlKind(nativeRole, subrole) else { return nil }
    guard let parent = try attribute(element, kAXWindowAttribute), CFEqual(parent, window) else { throw Failure.stale }
    let multiline = nativeRole == kAXTextAreaRole
    let preferDescription = multiline || role == "popup"
    let first = try string(element, preferDescription ? kAXDescriptionAttribute : kAXTitleAttribute)
    let name = try first?.isEmpty == false ? first : string(element, preferDescription ? kAXTitleAttribute : kAXDescriptionAttribute)
    let label = (name ?? "").isEmpty && multiline ? "Editor" : name ?? ""
    guard !label.isEmpty else { return nil }
    let extended = multiline || role == "popup" || role == "radio" || role == "tab"
    guard plain(label, 256) else {
        if extended { return nil }
        throw Failure.limit
    }
    let flag = try multiline ? nil : attribute(element, kAXEnabledAttribute) as? Bool
    if flag == nil && !extended { throw Failure.unavailable }
    let enabled = multiline || flag == true
    var checked: Bool?, text: String?, selected: Bool?, domain: PopupDomain?, capable: Bool
    if role == "text" || role == "popup" {
        if role == "popup" {
            text = ""
            if let raw = try attribute(element, kAXValueAttribute),
               let current = PopupDomain.option(raw, numeric:raw is NSNumber) {
                text = current
                if let allowed = try attribute(element, kAXAllowedValuesAttribute) as? [Any] {
                    domain = PopupDomain(current:current, numeric:raw is NSNumber, allowed:allowed)
                }
            }
        } else if !multiline {
            guard let value = try string(element, kAXValueAttribute) else { throw Failure.unavailable }
            guard value.utf16.count <= 1024 else { throw Failure.limit }
            text = value
        }
        var writable = DarwinBoolean(false)
        capable = (role != "popup" || domain != nil) &&
            AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &writable) == .success &&
            writable.boolValue
    } else {
        if role == "check" {
            guard let value = try attribute(element, kAXValueAttribute) as? NSNumber,
                  value.doubleValue == 0 || value.doubleValue == 1 else { throw Failure.blocked }
            checked = value.boolValue
        } else if role == "radio" || role == "tab" {
            let raw = try attribute(element, kAXValueAttribute) ?? attribute(element, kAXSelectedAttribute)
            guard let value = raw as? NSNumber, value.doubleValue == 0 || value.doubleValue == 1 else { return nil }
            selected = value.boolValue
        }
        var actions: CFArray?
        capable = AXUIElementCopyActionNames(element, &actions) == .success &&
            (actions as? [String])?.contains(kAXPressAction) == true
    }
    var row = Row(element:AXHandle(element:element), identifier:try string(element, kAXIdentifierAttribute),
                  frame:try frame(element), role:role, subrole:subrole, label:label,
                  enabled:enabled && capable, checked:checked, value:text, multiline:multiline,
                  selected:selected, domain:domain)
    if multiline {
        let approval = editors.approval(for:row)
        try row.readEditor(count:attribute(element, kAXNumberOfCharactersAttribute) as? NSNumber, approval:approval) {
            try attribute(element, kAXValueAttribute) as? String
        }
        var raw: CFTypeRef?, declared: Bool?
        let status = AXUIElementCopyAttributeValue(element, kAXEnabledAttribute as CFString, &raw)
        if status == .noValue {
            var names: CFArray?
            let response = AXUIElementCopyAttributeNames(element, &names)
            guard response == .success else { throw Failure.unavailable }
            declared = (names as? [String])?.contains(kAXEnabledAttribute)
        }
        row.enabled = try editorEnabled(status, raw, declared:declared, writable:row.enabled,
                                        empty:!row.occupied && row.value == "")
    }
    if role == "text" && !multiline && row.enabled && row.value == "" {
        row.canInsert = eventInsertAllowed(element)
    }
    return row
}

// Optional read-only projection of the *same* traversal used for controls.
// References from AXRows/AXSelectedChildren are only matched against visited
// children. Never follow them to another tree or read a protected descendant.
final class EvidenceNode {
    let element: AXUIElement
    let role: String
    let subrole: String?
    let hasChildrenAttribute: Bool
    var children = [EvidenceNode]()
    var excluded = false

    init(_ element: AXUIElement, _ role: String, _ subrole: String?, _ hasChildrenAttribute: Bool) {
        self.element = element
        self.role = role
        self.subrole = subrole
        self.hasChildrenAttribute = hasChildrenAttribute
    }

    static func hidden(_ element: AXUIElement) throws -> Bool {
        guard let flag = try attribute(element, kAXHiddenAttribute) else { return false }
        return (flag as? Bool) != false
    }

    func viewport(in window: AXUIElement, bounds: CGRect) throws -> CGRect {
        // The tree may have changed since traversal. Check identity and
        // protection again before asking for any deferred labels or values.
        guard try string(element, kAXRoleAttribute) == role,
              try string(element, kAXSubroleAttribute) == subrole,
              try !protectedContent(element, subrole), try !Self.hidden(element),
              let parent = try attribute(element, kAXWindowAttribute), CFEqual(parent, window)
            else { throw Failure.unavailable }
        let visible = try bounds.intersection(frame(element))
        guard !visible.isEmpty else { throw Failure.unavailable }
        return visible
    }

    func label() throws -> String {
        if let title = try string(element, kAXTitleAttribute), !title.isEmpty { return title }
        return try string(element, kAXDescriptionAttribute) ?? ""
    }

    func text(in window: AXUIElement, bounds: CGRect, until deadline: TimeInterval, depth: Int = 0) throws -> String {
        guard !excluded, depth < 8, ProcessInfo.processInfo.systemUptime < deadline else { throw Failure.limit }
        let visible = try viewport(in:window, bounds:bounds)
        let text: String
        switch role {
        case kAXStaticTextRole:
            text = try string(element, kAXValueAttribute) ?? label()
        case kAXRowRole, kAXCellRole, kAXGroupRole, "AXListItem":
            // A labelled AccessKit item can be a leaf. For native tables
            // combine the static cells in row order, omitting header metadata.
            if children.isEmpty {
                let name = try label()
                if role == kAXCellRole && name.isEmpty {
                    var writable = DarwinBoolean(true)
                    guard AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &writable) == .success,
                          !writable.boolValue, let value = try string(element, kAXValueAttribute)
                        else { throw Failure.unavailable }
                    text = value
                } else { text = name }
            } else {
                text = try children.map { try $0.text(in:window, bounds:visible, until:deadline, depth:depth+1) }
                    .joined(separator:" ")
            }
        default: throw Failure.unavailable
        }
        guard plain(text, 512) else { throw Failure.limit }
        return text
    }

    func collectionRows(_ table: Bool) throws -> [EvidenceNode] {
        // Missing children are not proof of an empty collection. A partial
        // viewport or stale indices cannot establish the final result either.
        let rows: [EvidenceNode]
        if table, let declared = try elements(element, kAXRowsAttribute, 128) {
            guard children.filter({ $0.role == kAXRowRole || $0.role == kAXGroupRole }).allSatisfy({ row in
                declared.contains(where:{ CFEqual(row.element, $0) })
            }) else { throw Failure.unavailable }
            rows = try declared.map { item in
                guard let child = children.first(where:{ CFEqual($0.element, item) }) else { throw Failure.unavailable }
                return child
            }
        } else {
            guard hasChildrenAttribute, children.count <= 128 else { throw Failure.unavailable }
            rows = children
        }
        for (i,row) in rows.enumerated() where rows[..<i].contains(where:{ CFEqual($0.element, row.element) }) {
            throw Failure.ambiguous
        }
        if let count = try attribute(element, kAXRowCountAttribute) {
            guard CFGetTypeID(count) != CFBooleanGetTypeID(),
                  (count as? NSNumber)?.doubleValue == Double(rows.count) else { throw Failure.unavailable }
        }
        if let visible = try elements(element, table ? kAXVisibleRowsAttribute : kAXVisibleChildrenAttribute, 128) {
            guard visible.count == rows.count, rows.allSatisfy({ row in
                visible.contains(where:{ CFEqual($0, row.element) })
            }) else { throw Failure.unavailable }
        }
        return rows
    }

    func selected(_ rows: [EvidenceNode], _ table: Bool, until deadline: TimeInterval) throws -> [Int]? {
        let selected = try elements(element, table ? kAXSelectedRowsAttribute : kAXSelectedChildrenAttribute, 128)
        guard !rows.isEmpty || selected != nil else { return nil }
        var indices = [Int]()
        for (i,row) in rows.enumerated() {
            guard ProcessInfo.processInfo.systemUptime < deadline else { throw Failure.limit }
            let flag = try attribute(row.element, kAXSelectedAttribute) as? Bool
            let listed = selected?.contains(where:{ CFEqual($0, row.element) })
            if let flag, let listed, flag != listed { return nil }
            guard let isSelected = listed ?? flag else { return nil }
            if isSelected { indices.append(i) }
        }
        if let selected, selected.count != indices.count { return nil }
        return indices
    }

    func region(in window: AXUIElement, bounds: CGRect, until deadline: TimeInterval) -> Region<AXHandle> {
        let kind = role == kAXListRole ? "list" : role == kAXTableRole ? "table" : "text"
        var result = Region(element:AXHandle(element:element), identifier:nil, role:kind, subrole:subrole)
        do {
            let area = try viewport(in:window, bounds:bounds)
            result = Region(element:result.element, identifier:try string(element, kAXIdentifierAttribute),
                            role:kind, subrole:subrole)
            let name = try label()
            if kind == "text" {
                guard !excluded else { throw Failure.unavailable }
                let item = try string(element, kAXValueAttribute) ?? name
                guard plain(item, 512) else { throw Failure.limit }
                result.items = [item]
                result.label = nameKey(item) == nameKey(name) ? "" : name
            } else {
                result.label = name
                guard !excluded else { throw Failure.unavailable }
                let rows = try collectionRows(kind == "table")
                result.items = try rows.map { try $0.text(in:window, bounds:area, until:deadline) }
                result.selection = try selected(rows, kind == "table", until:deadline)
            }
            guard result.label.isEmpty || plain(result.label, 256) else {
                result.label = ""
                throw Failure.limit
            }
            result.complete = true
        } catch {
            result.invalidate()
        }
        return result
    }
}

func boundedRegions<Element>(_ source: [Region<Element>]) -> [Region<Element>] {
    var result = Array(source.prefix(64))
    var remaining = 65_536
    for (i, item) in result.enumerated() {
        if !item.label.isEmpty && !plain(item.label, 256) { result[i].label = ""; result[i].invalidate() }
        remaining -= result[i].label.utf16.count
    }
    for i in result.indices {
        let amount = result[i].items.reduce(0) { $0 + $1.utf16.count }
        if source.count > 64 || amount > remaining || result[i].items.count > 128 {
            result[i].invalidate()
        } else { remaining -= amount }
    }
    return result
}

// AppKit can keep the very same AX handle at a menu slot after a new
// NSMenuItem replaced the old one. Observe layout invalidations before
// resolving the first path. The command pipe is synchronous, so drain
// notifications on its own run-loop thread at each read and just before
// dispatch. Losing the source or failing to catch up invalidates the lease.
private final class LayoutWatch {
    private let observer: AXObserver
    private let source: CFRunLoopSource
    private let loop: CFRunLoop
    private let app: AXUIElement
    private var generation: UInt64 = 0
    private var subscriptions = [String]()

    init(_ pid: pid_t, canvas: Bool = false) throws {
        let target = AXUIElementCreateApplication(pid)
        try owner(target, pid)
        var result: AXObserver?
        guard AXObserverCreate(pid, { _, _, _, context in
            guard let context else { return }
            Unmanaged<LayoutWatch>.fromOpaque(context).takeUnretainedValue().generation &+= 1
        }, &result) == .success, let result else { throw Failure.unavailable }
        observer = result
        source = AXObserverGetRunLoopSource(result)
        loop = CFRunLoopGetCurrent()
        app = target
        CFRunLoopAddSource(loop, source, .defaultMode)
        var events = [kAXLayoutChangedNotification]
        if canvas {
            events += [kAXMovedNotification, kAXResizedNotification, kAXWindowCreatedNotification,
                       kAXUIElementDestroyedNotification, kAXFocusedWindowChangedNotification,
                       kAXApplicationActivatedNotification, kAXApplicationDeactivatedNotification]
        }
        for event in events {
            guard AXObserverAddNotification(observer, app, event as CFString,
                Unmanaged.passUnretained(self).toOpaque()) == .success else { throw Failure.unavailable }
            subscriptions.append(event)
        }
    }

    deinit {
        CFRunLoopRemoveSource(loop, source, .defaultMode)
        for event in subscriptions {
            AXObserverRemoveNotification(observer, app, event as CFString)
        }
    }

    func poll() throws -> UInt64 {
        for _ in 0..<32 {
            guard CFRunLoopSourceIsValid(source), CFRunLoopContainsSource(loop, source, .defaultMode)
                else { throw Failure.stale }
            switch CFRunLoopRunInMode(.defaultMode, 0.001, true) {
            case .handledSource: continue
            case .timedOut:
                guard CFRunLoopSourceIsValid(source) else { throw Failure.stale }
                return generation
            default: throw Failure.stale
            }
        }
        throw Failure.stale
    }
}

// Closed menus are a separate, opt-in channel. Never expand them, activate an
// application, read a system-wide menu bar or walk another window's menu tree.
private struct MenuSearch {
    let pid: pid_t
    let window: AXUIElement
    let bounds: CGRect
    let deadline: TimeInterval

    static func inFront(_ pid: pid_t, _ window: AXUIElement) throws -> Bool {
        let app = AXUIElementCreateApplication(pid)
        try owner(app, pid)
        guard let front = try attribute(app, kAXFrontmostAttribute),
              CFGetTypeID(front) == CFBooleanGetTypeID(), front as? Bool == true,
              let focus = try attribute(app, kAXFocusedWindowAttribute), CFEqual(focus, window),
              let main = try attribute(app, kAXMainWindowAttribute), CFEqual(main, window)
            else { return false }
        return true
    }

    // Reject duplicate spellings, including case/spacing variants, but
    // accept only an exact match. Do not infer path segments from positions.
    private func named(_ title: String, among children: [AXUIElement], parent: AXUIElement?,
                       role: String?) throws -> AXUIElement? {
        var match: AXUIElement?
        let key = nameKey(title)
        for child in children {
            guard ProcessInfo.processInfo.systemUptime < deadline else { throw Failure.limit }
            try owner(child, pid)
            if let role, try string(child, kAXRoleAttribute) != role { return nil }
            let sub = try string(child, kAXSubroleAttribute)
            guard sub == nil || sub == kAXUnknownSubrole,
                  try !protectedContent(child, sub), try !EvidenceNode.hidden(child) else { return nil }
            if let parent {
                guard let actual = try attribute(child, kAXParentAttribute), CFEqual(actual, parent) else { return nil }
            }
            if let actual = try attribute(child, kAXWindowAttribute), !CFEqual(actual, window) { return nil }
            var label = try string(child, kAXTitleAttribute) ?? ""
            if role == nil && label.isEmpty { label = try string(child, kAXDescriptionAttribute) ?? "" }
            if nameKey(label) == key {
                guard match == nil, label.utf8.elementsEqual(title.utf8) else { return nil }
                match = child
            }
        }
        return match
    }

    func target(_ query: MenuQuery, roots: [AXUIElement]) throws -> MenuEntry<AXHandle>? {
        var trail = [AXUIElement]()
        var current: AXUIElement
        if query.scope == "bar" {
            guard try Self.inFront(pid, window),
                  let raw = try attribute(AXUIElementCreateApplication(pid), kAXMenuBarAttribute),
                  CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
            let bar = raw as! AXUIElement
            try owner(bar, pid)
            guard try string(bar, kAXRoleAttribute) == kAXMenuBarRole,
                  try !protectedContent(bar, nil),
                  let items = try elements(bar, kAXChildrenAttribute, 64),
                  // Exclude the system Apple menu, even inside an app-owned bar.
                  let root = try named(query.path[0], among:Array(items.dropFirst()),
                                       parent:bar, role:kAXMenuBarItemRole) else { return nil }
            trail.append(bar)
            current = root
        } else {
            guard let root = try named(query.path[0], among:roots, parent:nil, role:nil),
                  let expanded = try attribute(root, kAXExpandedAttribute),
                  CFGetTypeID(expanded) == CFBooleanGetTypeID(), expanded as? Bool == false,
                  let declared = try attribute(root, kAXWindowAttribute), CFEqual(declared, window),
                  try bounds.intersects(frame(root)) else { return nil }
            current = root
        }
        var enabled = true
        for index in query.path.indices {
            guard let flag = try attribute(current, kAXEnabledAttribute),
                  CFGetTypeID(flag) == CFBooleanGetTypeID(),
                  try attribute(current, kAXModalAttribute) as? Bool != true else { return nil }
            enabled = enabled && flag as? Bool == true
            trail.append(current)
            let children = try elements(current, kAXChildrenAttribute, 128) ?? []
            if index == query.path.count - 1 {
                guard children.isEmpty else { return nil }
                break
            }
            guard children.count == 1, let menu = children.first else { return nil }
            try owner(menu, pid)
            guard try string(menu, kAXRoleAttribute) == kAXMenuRole,
                  let parent = try attribute(menu, kAXParentAttribute), CFEqual(parent, current),
                  try !protectedContent(menu, string(menu, kAXSubroleAttribute)),
                  try attribute(menu, kAXModalAttribute) as? Bool != true else { return nil }
            if let actual = try attribute(menu, kAXWindowAttribute), !CFEqual(actual, window) { return nil }
            guard let items = try elements(menu, kAXChildrenAttribute, 128),
                  let item = try named(query.path[index + 1], among:items,
                                       parent:menu, role:kAXMenuItemRole) else { return nil }
            trail.append(menu)
            current = item
        }
        var actions: CFArray?
        enabled = enabled && AXUIElementCopyActionNames(current, &actions) == .success &&
            (actions as? [String])?.contains(kAXPressAction) == true
        return MenuEntry(query:query, ancestors:trail.map { AXHandle(element:$0) },
                         ids:try trail.map { try string($0, kAXIdentifierAttribute) }, enabled:enabled)
    }
}

// The passive zoom branch can add four serial AX calls. Overlap the
// first group's attributes and actions with the other root children.
// The button must already pass its complete parent policy. Neither an
// alias of a sibling nor a handle retained by a previous scan is a job.
private struct ZoomScope<Handle: Equatable> {
    let application, root: Handle
    let peers: [Handle]
    let bounds: CGRect
    let pid: pid_t

    func child(_ children: [Handle]?, parent: Handle?, window: Handle?, top: Handle?,
               hidden: Bool?, protected: Bool?, modal: Bool?, role: String?, subrole: String?,
               rect: CGRect) -> Handle? {
        guard let children, children.count == 1, let node = children.first, peers.count <= 126,
              node != application, node != root, !peers.contains(node),
              parent == root, window == root, hidden != true, protected != true, modal != true,
              let role, ZoomBranch.anchor(rootChild:true, role:role, subrole:subrole,
                  rect:rect, bounds:bounds, children:1, top:top.map { $0 == root }) != nil
        else { return nil }
        return node
    }

    // This only authorizes one read on the same handle. The ordinary DFS
    // still validates the group, its actual action list and any descendant.
    func canReadActions(button: Handle, buttonRect: CGRect, parent: Handle?, window: Handle?,
                        top: Handle?, hidden: Bool?, protected: Bool?, modal: Bool?,
                        role: String?, subrole: String?, rect: CGRect, children: Int?) -> Bool {
        guard parent == button, hidden != true, protected != true, modal != true,
              let role, let children, (0...1).contains(children),
              peers.count + 2 + children <= 128 else { return false }
        return ZoomBranch(button:buttonRect,group:nil)
            .acceptsShape(role:role,subrole:subrole,rect:rect,children:children,
                          window:window.map { $0 == root },top:top.map { $0 == root })
    }
}

// Only the current, fully admitted root may fan out sibling queries.
// Never store a selector for a folded leaf.
private func canvasSiblings<Handle: Equatable, Reply>(
    _ children: [Handle], parent: Handle, root: Handle,
    hidden: Bool?, protected: Bool?, modal: Bool?,
    read: ([Handle]) throws -> [Reply]) throws -> [Reply]? {
    guard hidden != true, protected != true, modal != true else { throw Failure.blocked }
    guard parent == root else { return nil }
    for (i,node) in children.enumerated() {
        guard node != root, !children.prefix(i).contains(node) else { throw Failure.blocked }
    }
    let replies = try read(children)
    guard replies.count == children.count else { throw Failure.unavailable }
    return replies
}

private struct CanvasDeadline: Sendable {
    let started: UInt64
    let lease: UInt64?

    func validate(_ now: UInt64, disconnected: Bool) throws {
        guard !disconnected else { throw Failure.stale }
        if let lease {
            guard now >= lease, now - lease <= 120_000_000 else { throw Failure.stale }
        }
        guard now >= started, now - started < 1_500_000_000 else { throw Failure.limit }
    }

    func check() throws {
        // Observe a closed host pipe without consuming the next message.
        var descriptor = pollfd(fd:STDIN_FILENO,events:0,revents:0)
        let disconnected = poll(&descriptor,1,0) != 0
        try validate(DispatchTime.now().uptimeNanoseconds,disconnected:disconnected)
    }
}

#if FREEDIVE_WINDOW_TIMING
// Diagnostic builds only. Cumulative offsets from this scan, never raw
// clocks, window identifiers, titles, geometry or an action receipt.
private struct CanvasTiming {
    let limit: CanvasDeadline
    var phase = "setup"
    var milestones: JSON = [:]

    private func offset(_ now: UInt64) -> UInt64 { (max(now,limit.started)-limit.started)/1_000 }

    mutating func enter(_ next: String, at now: UInt64 = DispatchTime.now().uptimeNanoseconds) {
        milestones[phase+"Us"] = offset(now)
        phase = next
    }

    func report(at now: UInt64 = DispatchTime.now().uptimeNanoseconds) -> JSON {
        var row = milestones
        row["driver"] = true
        row["op"] = limit.lease == nil ? "readCanvas" : "validateCanvas"
        row["phase"] = phase
        row["ok"] = phase == "complete"
        row["elapsedUs"] = offset(now)
        if let lease = limit.lease, lease <= limit.started {
            row["leaseAgeUs"] = (limit.started-lease)/1_000
        }
        return row
    }

    func emit() {
        if var line = try? JSONSerialization.data(withJSONObject:report()) {
            line.append(10)
            try? FileHandle.standardError.write(contentsOf:line)
        }
    }
}
#endif

// Schedule long chains first. In paired mode the independent window
// helper competes for the same AX service. Limit the measured five-child
// workload to two lanes per process, without sharing results or handles.
private struct CanvasSchedule {
    let order: [Int]
    let lanes: Int

    init(_ trips: [Int], boundZoom: Bool, paired: Bool = false) {
        order = trips.indices.sorted { trips[$0] > trips[$1] }
        guard boundZoom, trips.count > 3, trips.count <= 5,
              let first = order.first, trips[first] == 3 else {
            lanes = min(4,trips.count)
            return
        }
        if paired && order.map({ trips[$0] }) == [3,2,2,1,1] {
            lanes = 2
            return
        }
        var loads = [0,0,0]
        for i in order {
            let lane = loads.indices.min { loads[$0] < loads[$1] }!
            loads[lane] += trips[i]
        }
        lanes = loads.allSatisfy { $0 <= trips[first] } ? 3 : 4
    }
}

// The read schedule is immutable. A slot is claimed once, and only its
// worker touches that AX handle until the synchronous join. The observer,
// grant and traversal stay on the driver's original thread. The worker
// sets the timeout only for its own newly admitted zoom child.
private final class CanvasBatch<Input, Output>: @unchecked Sendable {
    private let jobs: [Input]
    private let schedule: CanvasSchedule
    private let lock = NSLock()
    private var next = 0
    private var failure: Error?
    private var results: [Output?]

    private init(_ jobs: [Input], trips: (Input) -> Int, boundZoom: Bool, paired: Bool) {
        self.jobs = jobs
        schedule = CanvasSchedule(jobs.map(trips),boundZoom:boundZoom,paired:paired)
        results = Array(repeating:nil,count:jobs.count)
    }

    private func claim() -> Int? {
        lock.withLock {
            guard failure == nil, next < jobs.count else { return nil }
            defer { next += 1 }
            return schedule.order[next]
        }
    }

    static func run(_ jobs: [Input], boundZoom: Bool = false, paired: Bool = false,
                    trips: (Input) -> Int, check: @escaping @Sendable () throws -> Void,
                    read: @Sendable (Input, @Sendable () throws -> Void) throws -> Output) throws -> [Output] {
        try check()
        let batch = CanvasBatch(jobs,trips:trips,boundZoom:boundZoom,paired:paired)
        @Sendable func active() throws {
            if let error = batch.lock.withLock({ batch.failure }) { throw error }
            try check()
        }
        DispatchQueue.concurrentPerform(iterations:batch.schedule.lanes) { _ in
            while let index = batch.claim() {
                do {
                    try active()
                    let result = try read(batch.jobs[index],active)
                    try active()
                    batch.lock.withLock { batch.results[index] = result }
                } catch {
                    batch.lock.withLock { if batch.failure == nil { batch.failure = error } }
                    return
                }
            }
        }
        // No worker outlives a failed scan. Neither partial replies nor
        // completion order can influence the subsequent DFS.
        if let failure = batch.failure { throw failure }
        try check()
        return try batch.results.map { value in
            guard let value else { throw Failure.unavailable }
            return value
        }
    }
}

private func canvasActionNames(_ element: AXUIElement) throws -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(element,&names) == .success, let entries = names as? [String]
    else { throw Failure.unavailable }
    return entries
}

// One measurement per sibling batch, including workers that had to join
// after a deadline. Never add concurrent durations to estimate wall time.
private struct CanvasIO: Sendable {
    #if FREEDIVE_WINDOW_TIMING
    private final class Counters: @unchecked Sendable {
        let lock = NSLock()
        var reads = 0, actions = 0, active = 0, peak = 0
        var maxRead: UInt64 = 0, maxAction: UInt64 = 0
        let start = DispatchTime.now().uptimeNanoseconds
        var lastStart: UInt64 = 0, lastEnd: UInt64 = 0
        var busyStart: UInt64 = 0, busy: UInt64 = 0, work: UInt64 = 0
        var zoomStart: UInt64 = 0, zoomEnd: UInt64 = 0
    }
    private let counters: Counters?
    #endif

    init(siblings: Bool = false) {
        #if FREEDIVE_WINDOW_TIMING
        counters = siblings ? Counters() : nil
        #endif
    }

    @inline(__always)
    func measure<T>(action: Bool = false, direct: Bool = true, zoom: Bool = false,
                    _ body: () throws -> T) rethrows -> T {
        #if FREEDIVE_WINDOW_TIMING
        guard let c = counters else { return try body() }
        let start = c.lock.withLock {
            let t = DispatchTime.now().uptimeNanoseconds
            if action { c.actions += 1 } else { c.reads += 1 }
            if direct && !action { c.lastStart = t }
            if zoom && c.zoomStart == 0 { c.zoomStart = t }
            if c.active == 0 { c.busyStart = t }
            c.active += 1
            c.peak = max(c.peak,c.active)
            return t
        }
        defer {
            c.lock.withLock {
                let end = DispatchTime.now().uptimeNanoseconds
                let elapsed = end-start
                c.active -= 1
                if c.active == 0 { c.busy += end-c.busyStart }
                c.work += elapsed
                c.lastEnd = end
                if zoom { c.zoomEnd = end }
                if action { c.maxAction = max(c.maxAction,elapsed) }
                else { c.maxRead = max(c.maxRead,elapsed) }
            }
        }
        #endif
        return try body()
    }

    #if FREEDIVE_WINDOW_TIMING
    func report(count: Int, into row: inout JSON) {
        guard let c = counters else { return }
        c.lock.withLock {
            row["siblingCount"] = count
            row["siblingReads"] = c.reads
            row["siblingActionReads"] = c.actions
            row["siblingPeak"] = c.peak
            row["siblingReadMaxUs"] = c.maxRead/1_000
            row["siblingActionMaxUs"] = c.maxAction/1_000
            // Busy is the union of measured intervals. Work counts all
            // lanes, including overlap. Neither isolates target CPU time.
            let end = DispatchTime.now().uptimeNanoseconds
            row["siblingElapsedUs"] = (end-c.start)/1_000
            if c.lastStart != 0 && c.lastEnd != 0 {
                row["siblingLastStartUs"] = (c.lastStart-c.start)/1_000
                row["siblingBusyUs"] = c.busy/1_000
                row["siblingWorkUs"] = c.work/1_000
                row["siblingJoinUs"] = (end-c.lastEnd)/1_000
                row["siblingZoomUs"] = (c.zoomEnd-c.zoomStart)/1_000
            }
        }
    }
    #endif
}

// Messaging timeouts belong to an individual CF object. Equivalent handles
// can have different timeouts, even within the same attribute batch.
private func reuseCanvasTimeout(_ configured: AnyObject, _ current: AnyObject, succeeded: Bool) -> Bool {
    succeeded && configured === current
}

private struct CanvasRead {
    let node: AXHandle
    let keys: CanvasKeys
    let actions: Bool
    var zoom: ZoomScope<AXHandle>? = nil

    struct Reply {
        let fields: CanvasAttributes
        let actions: [String]?
        var preview: (node:AXHandle, fields:CanvasAttributes, actions:[String]?, configured:Bool)? = nil
        var reconfigure = false
    }

    static func read(_ jobs: [CanvasRead], _ limit: CanvasDeadline, _ io: CanvasIO = CanvasIO(),
                     boundZoom: Bool = false, paired: Bool = false) throws -> [Reply] {
        try CanvasBatch.run(jobs,boundZoom:boundZoom,paired:paired,trips:{ $0.zoom != nil ? 3 : $0.actions ? 2 : 1 },
                            check:{ try limit.check() }) { query, active in
            let fields = try io.measure(zoom:query.zoom != nil) { try CanvasAttributes(query.node.element,query.keys) }
            try active()
            if let zoom = query.zoom, let child = try zoom.child(fields.list(kAXChildrenAttribute,127),
                parent:fields.handle(kAXParentAttribute), window:fields.handle(kAXWindowAttribute),
                top:fields.handle(kAXTopLevelUIElementAttribute), hidden:fields.flag(kAXHiddenAttribute),
                protected:fields.flag("AXContainsProtectedContent"), modal:fields.flag(kAXModalAttribute),
                role:fields.text(kAXRoleAttribute), subrole:fields.text(kAXSubroleAttribute), rect:fields.rect()) {
                _ = try fields.text(kAXIdentifierAttribute)
                let configured = try owner(child.element,zoom.pid)
                try active()
                let group = try io.measure(direct:false,zoom:true) { try CanvasAttributes(child.element,query.keys) }
                try active()
                var names: [String]?
                if try zoom.canReadActions(button:query.node,buttonRect:fields.rect(),
                        parent:group.handle(kAXParentAttribute),window:group.handle(kAXWindowAttribute),
                        top:group.handle(kAXTopLevelUIElementAttribute),hidden:group.flag(kAXHiddenAttribute),
                        protected:group.flag("AXContainsProtectedContent"),modal:group.flag(kAXModalAttribute),
                        role:group.text(kAXRoleAttribute),subrole:group.text(kAXSubroleAttribute),
                        rect:group.rect(),children:group.list(kAXChildrenAttribute,127)?.count) {
                    try owner(child.element,zoom.pid,configure:false)
                    try active()
                    names = try io.measure(action:true,direct:false,zoom:true) { try canvasActionNames(child.element) }
                }
                return Reply(fields:fields,actions:nil,preview:(child,group,names,configured))
            }
            guard query.actions, try fields.flag(kAXModalAttribute) != true,
                  try fields.flag(kAXHiddenAttribute) != true, try fields.flag("AXContainsProtectedContent") != true,
                  try fields.text(kAXSubroleAttribute) != kAXSecureTextFieldSubrole,
                  let role = try fields.text(kAXRoleAttribute),
                  role == kAXGroupRole || role == kAXImageRole || role == kAXStaticTextRole
            else { return Reply(fields:fields,actions:nil) }
            return try Reply(fields:fields,actions:io.measure(action:true) { try canvasActionNames(query.node.element) })
        }
    }
}


final class Driver {
    private var stamp: ProcessStamp?
    private var windows = [Window]()
    private var bound: Window?
    private var nextWindow = Int.random(in:1_000_000_000...1_000_000_000_000)
    private var snapshot = Snapshot<AXHandle>()
    private var editors = EditorWrites<AXHandle>()
    private var menuWatch: LayoutWatch?
    private var canvasWatch: LayoutWatch?
    private var usesCanvas = false
    private var retired = false

    private func catalog(_ pid: pid_t) throws -> (panel: Bool, count: Int) {
        try DesktopState.requireActive()
        guard AXIsProcessTrusted() else { throw Failure.permission }
        let current = try ProcessStamp(pid)
        guard stamp == nil || stamp == current else { throw Failure.stale }
        stamp = current
        let app = AXUIElementCreateApplication(pid)
        try owner(app, pid)
        guard try attribute(app, kAXHiddenAttribute) as? Bool != true else { throw Failure.blocked }
        let all = try elements(app, kAXWindowsAttribute, 64) ?? []
        var listed = [Window](), hasPanel = false
        for item in all {
            try owner(item, pid)
            // A broken AX enumeration may echo the application itself as
            // its only window. This is missing evidence, not an empty catalog.
            guard !CFEqual(app, item) else { throw Failure.unavailable }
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
        try DesktopState.requireActive()
        windows = listed
        guard try ProcessStamp(pid) == current else { throw Failure.stale }
        return (hasPanel, all.count)
    }

    private func scan(_ window: Window, _ pid: pid_t, collect: Bool, menu query: MenuQuery? = nil) throws ->
        (rows: [Row], panel: Bool, regions: [Region<AXHandle>]?, bounds: CGRect, menu: MenuEntry<AXHandle>?) {
        let start = ProcessInfo.processInfo.systemUptime
        let panel = try catalog(pid).panel
        guard windows.contains(where:{ $0.token == window.token && $0.handle == window.handle }) else {
            throw Failure.stale
        }
        if panel { return ([], true, collect ? [] : nil, .zero, nil) }
        let root = window.handle.element
        let bounds = try frame(root)
        let chrome = try windowButtons(root)
        if query != nil, menuWatch == nil { menuWatch = try LayoutWatch(pid) }
        let generation = query != nil ? try menuWatch?.poll() : nil
        var menuRoots = [AXUIElement]()
        var stack: [(AXUIElement, EvidenceNode?, Bool, Bool)] = [(root, nil, collect, false)]
        var rows = [Row](), roots = [EvidenceNode](), budget = 1024, optionUnits = 65_536
        while let (element, parent, collecting, inDocument) = stack.popLast() {
            guard budget > 0, ProcessInfo.processInfo.systemUptime - start < 1.5 else { throw Failure.limit }
            budget -= 1
            try owner(element, pid)
            guard let role = try string(element, kAXRoleAttribute) else { throw Failure.unavailable }
            let subrole = try string(element, kAXSubroleAttribute)
            if try isPanel(element, role, subrole) { return ([], true, collect ? [] : nil, .zero, nil) }
            if role == kAXWindowRole && !CFEqual(element, root) { throw Failure.ambiguous }
            // Never request a protected node's value, label or descendants.
            if try protectedContent(element, subrole) || EvidenceNode.hidden(element) ||
                chrome.contains(where: { CFEqual($0, element) }) {
                parent?.excluded = true
                continue
            }
            // Keep checking descendants for overlays. Document contents
            // must never become actionable controls or read-only evidence.
            if !inDocument, var row = try control(element, root, role, subrole, editors:editors) {
                guard bounds.intersects(row.frame), !rows.contains(where:{ $0.element == row.element }) else {
                    throw Failure.ambiguous
                }
                if let domain = row.domain {
                    let size = domain.options.reduce(0) { $0 + $1.utf16.count }
                    if size > optionUnits { row.enabled = false; row.domain = nil }
                    else { optionUnits -= size }
                }
                rows.append(row)
                guard rows.count <= 128 else { throw Failure.limit }
            }
            let nested = try elements(element, kAXChildrenAttribute, budget - stack.count)
            // A closed embedded menu is not an onscreen panel. Only omit
            // that specific direct subtree. Any active or unknown menu still
            // trips the usual overlay guard above.
            if role == kAXMenuButtonRole || role == kAXPopUpButtonRole {
                // Count every possible namesake, even one missing its children.
                if !inDocument, query?.scope == "window" { menuRoots.append(element) }
                if let nested, nested.count == 1, let child = nested.first {
                    try owner(child, pid)
                    if try string(child, kAXRoleAttribute) == kAXMenuRole,
                       let expanded = try attribute(element, kAXExpandedAttribute),
                       CFGetTypeID(expanded) == CFBooleanGetTypeID(), expanded as? Bool == false {
                        parent?.excluded = true
                        continue
                    }
                }
            }
            var branch: EvidenceNode?
            var include = collecting
            if collecting {
                let input = [kAXTextAreaRole, kAXTextFieldRole, kAXComboBoxRole, kAXButtonRole, kAXCheckBoxRole,
                             kAXRadioButtonRole, kAXPopUpButtonRole]
                if input.contains(role) {
                    parent?.excluded = true
                    include = false
                } else if parent != nil || [kAXListRole, kAXTableRole, kAXStaticTextRole].contains(role) {
                    let node = EvidenceNode(element, role, subrole, nested != nil)
                    if let parent { parent.children.append(node) } else { roots.append(node) }
                    branch = node
                }
            }
            for child in (nested ?? []).reversed() {
                stack.append((child, branch, include, inDocument || role == kAXTextAreaRole))
            }
        }
        var evidence = [Region<AXHandle>]()
        for node in roots.prefix(65) {
            guard ProcessInfo.processInfo.systemUptime - start < 1.5 else { throw Failure.limit }
            guard !evidence.contains(where:{ CFEqual($0.element.element, node.element) }) else { throw Failure.ambiguous }
            evidence.append(node.region(in:root, bounds:bounds, until:start+1.5))
        }
        var entry = try query.flatMap {
            try MenuSearch(pid:pid, window:root, bounds:bounds, deadline:start + 1.5).target($0, roots:menuRoots)
        }
        if query != nil {
            guard let generation, try menuWatch?.poll() == generation else { throw Failure.stale }
            entry?.generation = generation
        }
        guard ProcessInfo.processInfo.systemUptime - start < 1.5,
              try ProcessStamp(pid) == stamp else { throw Failure.stale }
        try DesktopState.requireActive()
        return (rows, false, collect ? boundedRegions(evidence) : nil, bounds, entry)
    }

    // Use a positive allowlist, independently of the ordinary control
    // projection. An excluded, protected or unrecognized subtree is never
    // evidence of a blank canvas. Do not read any widget values here.
    private func scanCanvas(_ window: Window, _ pid: pid_t, validating check: CanvasCheck<AXHandle>? = nil) throws ->
        (scan: CanvasScan<AXHandle>?, panel: Bool) {
        let limit = CanvasDeadline(started:DispatchTime.now().uptimeNanoseconds,lease:check?.at)
        #if FREEDIVE_WINDOW_TIMING
        var timing = CanvasTiming(limit:limit)
        if check?.nextCanvas == true { timing.milestones["nextCanvas"] = true }
        defer { timing.emit() }
        #endif
        try limit.check()
        try DesktopState.requireActive()
        guard AXIsProcessTrusted() else { throw Failure.permission }
        guard try ProcessStamp(pid) == stamp else { throw Failure.stale }
        if canvasWatch == nil { canvasWatch = try LayoutWatch(pid, canvas:true) }
        guard let watch = canvasWatch else { throw Failure.unavailable }
        let generation = try watch.poll()
        let root = window.handle.element
        let app = AXUIElementCreateApplication(pid)
        try owner(app,pid)
        // Recheck the one-window catalog in both application batches.
        // The original list operation established the handle, token and title.
        func appState(_ fields: CanvasAttributes) throws -> [Bool?]? {
            guard let list = try fields.list(kAXWindowsAttribute,64) else { throw Failure.unavailable }
            guard list.count == 1 else { return nil }
            guard list[0] == window.handle, !CFEqual(app,root) else { throw Failure.stale }
            let hidden = try fields.flag(kAXHiddenAttribute)
            guard hidden != true else { throw Failure.blocked }
            let focused = try fields.handle(kAXFocusedWindowAttribute)
            let main = try fields.handle(kAXMainWindowAttribute)
            return [hidden,try fields.flag(kAXFrontmostAttribute),
                    focused.map { $0 == window.handle },main.map { $0 == window.handle }]
        }
        let chromeKeys = CanvasKeys.chrome
        let childKeys = CanvasKeys.child
        try owner(root,pid)
        guard !CFEqual(app,root) else { throw Failure.stale }
        let boundary = [
            CanvasRead(node:AXHandle(element:app),keys:.app,actions:false),
            CanvasRead(node:window.handle,keys:.window,actions:false)
        ]
        #if FREEDIVE_WINDOW_TIMING
        timing.enter("opening")
        #endif
        let opening = try CanvasRead.read(boundary,limit)
        guard let appFlags = try appState(opening[0].fields) else { return (nil,try catalog(pid).panel) }
        let foreground = appFlags.dropFirst().allSatisfy { $0 == true }
        let first = opening[1].fields
        let bounds = try first.rect()
        let chrome = try chromeKeys.map { try first.handle($0) }
        let zoom = chrome[0], title = chrome[5]
        guard bounds.width > 16, bounds.height > 52 else { return (nil,false) }
        let initialChildren = try first.list(kAXChildrenAttribute,127)
        var parts = [CanvasPart<AXHandle>](), seen = [AXHandle]()
        var stack: [(AXUIElement, AXUIElement?, ZoomBranch?, CanvasRead.Reply?)] = [(root,nil,nil,nil)]
        var pendingIcon: DocumentIcon?
        while let (element, parent, branch, reply) = stack.popLast() {
            try limit.check()
            guard seen.count < 128 else { throw Failure.limit }
            // Every visit checks the PID, including prefetched groups.
            try owner(element,pid,configure:parent != nil && (reply?.reconfigure ?? true))
            let handle = AXHandle(element:element)
            let fields = try parent == nil ? first : (reply?.fields ?? CanvasAttributes(element,childKeys))
            func actions() throws -> [String] {
                try limit.check()
                return try reply?.actions ?? canvasActionNames(element)
            }
            guard !seen.contains(handle), let role = try fields.text(kAXRoleAttribute) else { return (nil,false) }
            seen.append(handle)
            let sub = try fields.text(kAXSubroleAttribute)
            let modal = try fields.flag(kAXModalAttribute)
            if overlays.contains(role) || overlays.contains(sub ?? "") || modal == true { return (nil,true) }
            let protected = try fields.flag("AXContainsProtectedContent")
            let hidden = try fields.flag(kAXHiddenAttribute)
            guard sub != kAXSecureTextFieldSubrole, protected != true, hidden != true else { return (nil,false) }
            // The first visit is the root. Its opening batch already decoded
            // these fields with the full 127-child budget. Closing reads anew.
            let rect = try parent == nil ? bounds : fields.rect()
            let children = try parent == nil ? initialChildren : fields.list(kAXChildrenAttribute,128 - seen.count - stack.count)
            var flags: [Bool?] = [modal,protected,hidden,children != nil]
            var next: ZoomBranch?
            if let parent {
                let direct = CFEqual(parent,root)
                guard try fields.handle(kAXParentAttribute) == AXHandle(element:parent) else { return (nil,false) }
                let sameWindow = try fields.handle(kAXWindowAttribute).map { $0 == window.handle }
                let top = try fields.handle(kAXTopLevelUIElementAttribute).map { $0 == window.handle }
                guard top != false else { return (nil,false) }
                flags += [sameWindow,top]
                if branch == nil && chrome.contains(handle) {
                    guard sameWindow == true, role == kAXButtonRole || role == kAXStaticTextRole,
                          rect.maxY <= bounds.minY + 44 else { return (nil,false) }
                    if let icon = pendingIcon {
                        guard handle == title, direct, role == kAXStaticTextRole, sub == nil, top == true,
                              children?.isEmpty == true, try actions().isEmpty,
                              icon.accepts(title:rect,bounds:bounds)
                        else { return (nil,false) }
                        pendingIcon = nil
                    }
                    if zoom == handle, let children, !children.isEmpty {
                        guard let anchor = ZoomBranch.anchor(rootChild:direct, role:role, subrole:sub,
                              rect:rect, bounds:bounds, children:children.count, top:top) else { return (nil,false) }
                        next = anchor
                    }
                } else if role == kAXImageRole {
                    guard branch == nil, pendingIcon == nil, let title,
                          let sibling = stack.last, let container = sibling.1, CFEqual(container,root)
                    else { return (nil,false) }
                    pendingIcon = DocumentIcon(icon:rect,actions:try actions(),children:children?.count,
                        subrole:sub,direct:direct,nextIsTitle:AXHandle(element:sibling.0) == title,
                        window:sameWindow,top:top)
                } else {
                    guard role == kAXGroupRole, sub == nil || sub == kAXUnknownSubrole,
                          bounds.contains(rect), children != nil else { return (nil,false) }
                    let names = try actions()
                    guard names.isEmpty else { return (nil,false) }
                    if let branch {
                        guard branch.accepts(role:role, subrole:sub, rect:rect, actions:names,
                              children:children?.count, window:sameWindow, top:top) else { return (nil,false) }
                        if branch.group != nil { continue } // Fully checked, childless decoration only.
                        next = ZoomBranch(button:branch.button, group:rect)
                    } else if sameWindow != true { return (nil,false) }
                }
            } else {
                let minimized = try fields.flag(kAXMinimizedAttribute)
                guard role == kAXWindowRole, sub == nil || sub == kAXStandardWindowSubrole,
                      rect == bounds, children != nil, minimized != true,
                      try fields.text(kAXTitleAttribute) == window.title else { return (nil,false) }
                flags.append(minimized)
                if let check, let children {
                    guard check.canvas.generation == generation, check.canvas.bounds == bounds,
                          check.canvas.appFlags == appFlags else { throw Failure.stale }
                    try check.requireRootOrder(children)
                }
            }
            parts.append(CanvasPart(element:handle, parent:parent.map(AXHandle.init),
                role:role, subrole:sub, id:try fields.text(kAXIdentifierAttribute), rect:rect,
                flags:flags,chrome:parent == nil ? chrome : []))
            #if FREEDIVE_WINDOW_TIMING
            if parent == nil { timing.enter("siblings") }
            #endif
            guard let children, !children.isEmpty else { continue }
            let rows = try canvasSiblings(children,parent:handle,root:window.handle,
                                          hidden:hidden,protected:protected,modal:modal) { siblings in
                let queries = try siblings.enumerated().map { i,child in
                    try owner(child.element,pid)
                    guard !CFEqual(app,child.element) else { throw Failure.blocked }
                    let titleAfterImage = child == title && i > 0 && !chrome.contains(siblings[i-1])
                    let scope = child == zoom && child != title && (i == 0 || chrome.contains(siblings[i-1])) ?
                        ZoomScope(application:AXHandle(element:app),root:handle,peers:siblings,bounds:bounds,pid:pid) : nil
                    return CanvasRead(node:child,keys:childKeys,actions:!chrome.contains(child) || titleAfterImage,
                                      zoom:scope)
                }
                let io = CanvasIO(siblings:true)
                #if FREEDIVE_WINDOW_TIMING
                defer { io.report(count:queries.count,into:&timing.milestones) }
                #endif
                let boundZoom = zoom.map { button in
                    check?.canvas.parts.contains { $0.parent == button && $0.role == kAXGroupRole } == true
                } ?? false
                let paired = check.map { $0.nextCanvas || snapshot.pairedCanvas } ?? false
                return try CanvasRead.read(queries,limit,io,boundZoom:boundZoom,paired:paired)
            }
            #if FREEDIVE_WINDOW_TIMING
            if let rows {
                timing.enter("tree")
                timing.milestones["zoomPrefetch"] = rows.contains { $0.preview != nil }
            }
            #endif
            for i in children.indices.reversed() {
                var row = rows?[i]
                if let preview = reply?.preview {
                    // Rebind to this parent's only child, never to an index in
                    // another scan. The ordinary DFS still checks every field,
                    // action, ancestor, generation and lease.
                    guard next != nil, children.count == 1, children[i] == preview.node, row == nil
                    else { throw Failure.stale }
                    let reuse = reuseCanvasTimeout(preview.node.element,children[i].element,succeeded:preview.configured)
                    row = CanvasRead.Reply(fields:preview.fields,actions:preview.actions,reconfigure:!reuse)
                }
                stack.append((children[i].element,element,next,row))
            }
        }
        // Close only after all node and action queries have joined. The
        // diagnostic duration includes late workers even on lease expiry.
        let closing: [CanvasRead.Reply]
        do {
            #if FREEDIVE_WINDOW_TIMING
            let start = DispatchTime.now().uptimeNanoseconds
            timing.enter("closing",at:start)
            defer { timing.milestones["closingBatchUs"] = (DispatchTime.now().uptimeNanoseconds-start)/1_000 }
            #endif
            closing = try CanvasRead.read(boundary,limit)
        }
        let last = closing[1].fields
        guard pendingIcon == nil, try last.rect() == bounds,
              try last.list(kAXChildrenAttribute,127) == initialChildren,
              try chromeKeys.map({ try last.handle($0) }) == chrome,
              try appState(closing[0].fields) == appFlags, try ProcessStamp(pid) == stamp,
              try watch.poll() == generation else { throw Failure.stale }
        for key in [kAXTitleAttribute,kAXRoleAttribute,kAXSubroleAttribute,kAXIdentifierAttribute] {
            guard try first.text(key) == last.text(key) else { throw Failure.stale }
        }
        for key in [kAXModalAttribute,kAXMinimizedAttribute,"AXContainsProtectedContent",kAXHiddenAttribute] {
            guard try first.flag(key) == last.flag(key) else { throw Failure.stale }
        }
        try DesktopState.requireActive()
        try limit.check()
        #if FREEDIVE_WINDOW_TIMING
        timing.enter("complete")
        #endif
        let surface = Canvas(root:window.handle, bounds:bounds, parts:parts, generation:generation,
                             foreground:foreground,appFlags:appFlags)
        return (CanvasScan(surface:surface),false)
    }

    private func run(_ request: JSON) throws -> JSON {
        guard let op = request["op"] as? String, ["list","read","write","validateCanvas"].contains(op),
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
        case "validateCanvas":
            let check = try snapshot.takeCanvas(request)
            let state = try scanCanvas(window,pid,validating:check)
            return try snapshot.finishCanvas(check,scan:state.scan,panel:state.panel)
        case "read":
            if let canvas = request["observeCanvas"] {
                guard let value = canvas as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID(), value.boolValue,
                      Set(request.keys) == ["id","pid","op","window","observeCanvas"] else { throw Failure.invalid }
                bound = window
                menuWatch = nil
                let state = try scanCanvas(window,pid)
                editors = EditorWrites()
                return try snapshot.observe([], panel:state.panel, observeCanvas:true, scan:state.scan)
            }
            canvasWatch = nil
            let collect = request["observeRegions"] != nil
            let geometry = request["observeGeometry"] != nil
            for key in ["observeRegions","observeGeometry"] where request[key] != nil {
                guard let value = request[key] as? NSNumber,
                      CFGetTypeID(value) == CFBooleanGetTypeID(), value.boolValue else { throw Failure.invalid }
            }
            let query = request["menuPath"] == nil ? nil : try MenuQuery(request)
            let allowed = ["id","op","pid","window","observeRegions","observeGeometry","menuPath","menuScope"]
            guard request.keys.allSatisfy(allowed.contains), query == nil || !geometry,
                  request["menuScope"] == nil || query != nil else { throw Failure.invalid }
            bound = window
            if query == nil { menuWatch = nil }
            let state = try scan(window, pid, collect:collect, menu:query)
            editors.reconcile(state.rows)
            return try snapshot.observe(state.rows, panel:state.panel, regions:state.regions,
                                        requestedMenu:query != nil, entry:state.menu, geometry:geometry ? state.bounds : nil)
        case "write":
            let required = request["regionRefs"] as? [String]
            if request["action"] as? String == "menu" {
                let target = try snapshot.consumeMenu(request)
                let state = try scan(window, pid, collect:required != nil, menu:target.query)
                try snapshot.validate(state.rows, panel:state.panel, regions:state.regions, required:required)
                let root = window.handle.element
                guard state.menu == target, let item = target.ancestors.last?.element,
                      try string(root, kAXTitleAttribute) == window.title,
                      try string(item, kAXRoleAttribute) == kAXMenuItemRole,
                      try attribute(item, kAXEnabledAttribute) as? Bool == true,
                      try ProcessStamp(pid) == stamp else { throw Failure.stale }
                try owner(item, pid)
                try DesktopState.requireActive()
                if target.query.scope == "bar" {
                    guard try MenuSearch.inFront(pid, root) else { throw Failure.stale }
                }
                guard try menuWatch?.poll() == target.generation else { throw Failure.stale }
                AXUIElementSetMessagingTimeout(item, 0.4)
                defer { AXUIElementSetMessagingTimeout(item, 0.15) }
                guard AXUIElementPerformAction(item, kAXPressAction as CFString) == .success else { throw Failure.unknown }
                return ["delivered":true]
            }
            let target = try snapshot.consume(request)
            let state = try scan(window, pid, collect:required != nil)
            try snapshot.validate(state.rows, panel:state.panel, regions:state.regions, required:required)
            if request["action"] as? String == "visualPress" {
                guard snapshot.bounds == state.bounds, try frame(window.handle.element) == state.bounds else { throw Failure.stale }
            }
            let element = target.element.element
            try owner(element, pid)
            let subrole = try string(element, kAXSubroleAttribute)
            guard try (string(window.handle.element, kAXTitleAttribute) ?? "") == window.title,
                  subrole == target.subrole, let role = try string(element, kAXRoleAttribute),
                  controlKind(role, subrole) == target.role,
                  try !isPanel(element, role, subrole), try !protectedContent(element, subrole),
                  try !EvidenceNode.hidden(element),
                  try !windowButtons(window.handle.element).contains(where: { CFEqual($0, element) }),
                  try control(element, window.handle.element, role, subrole, editors:editors) == target,
                  try ProcessStamp(pid) == stamp else { throw Failure.stale }
            try DesktopState.requireActive()
            AXUIElementSetMessagingTimeout(element, 0.4)
            defer { AXUIElementSetMessagingTimeout(element, 0.15) }
            let result: AXError
            switch target.role {
            case "text":
                guard let value = request["value"] as? String else { throw Failure.invalid }
                let field = request["action"] as? String == "insert" ? kAXSelectedTextAttribute : kAXValueAttribute
                result = AXUIElementSetAttributeValue(element, field as CFString, value as CFString)
                if target.multiline && result == .success { editors.delivered(target, value) }
            case "popup":
                guard let value = request["value"] as? String,
                      let option = target.domain?.assignment(value) else { throw Failure.invalid }
                result = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, option)
            case "radio", "tab", "button", "check":
                if request["action"] as? String == "visualPress" { try snapshot.requireFreshGeometry() }
                result = AXUIElementPerformAction(element, kAXPressAction as CFString)
            default: throw Failure.invalid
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
            guard !retired else { throw Failure.stale }
            if request["observeCanvas"] != nil || request["op"] as? String == "validateCanvas" { usesCanvas = true }
            var result = try run(request)
            result["id"] = id
            result["ok"] = true
            return result
        } catch {
            editors = EditorWrites()
            snapshot.discard()
            menuWatch = nil
            canvasWatch = nil
            let failure = error as? Failure ?? .invalid
            // A failed canvas preflight ends this helper session. Reacquiring
            // the same title, bounds or PID must never revive its admission.
            if usesCanvas { retired = true }
            if retired || failure == .inactive {
                // A later unlock must not revive the previous window lease.
                windows.removeAll()
                bound = nil
            }
            return ["id":id, "ok":false, "error":failure.rawValue]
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
    typealias State = DesktopState
    try verify(State.classify(console:true,loggedIn:true,owner:true,locked:nil) == .available)
    try verify(State.classify(console:true,loggedIn:true,owner:true,locked:false) == .available)
    try verify(State.classify(console:true,loggedIn:true,owner:true,locked:true) == .locked)
    try verify(State.classify(console:false,loggedIn:true,owner:true,locked:nil) == .switched)
    try verify(State.classify(console:true,loggedIn:false,owner:true,locked:nil) == .switched)
    try verify(State.classify(console:true,loggedIn:true,owner:false,locked:nil) == .switched)
    try verify(State.classify(console:nil,loggedIn:nil,owner:nil,locked:nil) == .missing)
    for (role, subrole, kind) in [(kAXButtonRole, kAXUnknownSubrole, "button"),
                                  (kAXTextFieldRole, kAXUnknownSubrole, "text"),
                                  (kAXTextAreaRole, kAXUnknownSubrole, "text"),
                                  (kAXRadioButtonRole, kAXUnknownSubrole, "radio"),
                                  (kAXPopUpButtonRole, kAXUnknownSubrole, "popup"),
                                  (kAXCheckBoxRole, kAXToggleSubrole, "check")] {
        try verify(controlKind(role, nil) == kind && controlKind(role, subrole) == kind)
        for rejected in [kAXSecureTextFieldSubrole, kAXCloseButtonSubrole, kAXMinimizeButtonSubrole,
                         kAXZoomButtonSubrole, kAXFullScreenButtonSubrole, kAXToolbarButtonSubrole,
                         kAXDialogSubrole, kAXSystemDialogSubrole, "AXNewSubrole", ""] {
            try verify(controlKind(role, rejected) == nil)
        }
    }
    try verify(controlKind(kAXButtonRole, kAXToggleSubrole) == nil)
    try verify(controlKind(kAXTextFieldRole, kAXToggleSubrole) == nil)
    try verify(controlKind(kAXCheckBoxRole, kAXUnknownSubrole) == nil)
    try verify(controlKind(kAXUnknownRole, kAXUnknownSubrole) == nil)
    try verify(controlKind(kAXRadioButtonRole, "AXTabButton") == "tab")
    try verify(controlKind(kAXButtonRole, "AXTabButton") == nil)
    try verify(controlKind(kAXMenuItemRole, nil) == nil)
    for status in [AXError.failure, .notImplemented, .attributeUnsupported, .noValue] {
        try verify(try attributeResult(kAXAllowedValuesAttribute, status, nil) == nil)
    }
    try denies(.unavailable) { _ = try attributeResult(kAXValueAttribute, .failure, nil) }
    try denies(.stale) { _ = try attributeResult(kAXAllowedValuesAttribute, .invalidUIElement, nil) }
    try denies(.permission) { _ = try attributeResult(kAXAllowedValuesAttribute, .apiDisabled, nil) }
    try denies(.unavailable) { _ = try attributeResult(kAXAllowedValuesAttribute, .cannotComplete, nil) }
    try verify(try editorEnabled(.attributeUnsupported, nil, declared:nil, writable:true, empty:true))
    try verify(try editorEnabled(.noValue, nil, declared:false, writable:true, empty:true))
    try verify(try !editorEnabled(.noValue, nil, declared:true, writable:true, empty:true))
    try verify(try !editorEnabled(.noValue, nil, declared:nil, writable:true, empty:true))
    try verify(try !editorEnabled(.attributeUnsupported, nil, declared:nil, writable:true, empty:false))
    try verify(try !editorEnabled(.attributeUnsupported, nil, declared:nil, writable:false, empty:true))
    try verify(try !editorEnabled(.attributeUnsupported, kCFBooleanFalse, declared:nil, writable:true, empty:true))
    try verify(try !editorEnabled(.success, nil, declared:nil, writable:true, empty:true))
    try verify(try !editorEnabled(.success, NSNumber(value:1), declared:nil, writable:true, empty:true))
    try verify(try !editorEnabled(.success, kCFBooleanFalse, declared:nil, writable:true, empty:true))
    try verify(try editorEnabled(.success, kCFBooleanTrue, declared:nil, writable:true, empty:true))
    try denies(.unavailable) { _ = try editorEnabled(.cannotComplete, nil, declared:nil, writable:true, empty:true) }
    func box(_ id: Int, checked: Bool = false, enabled: Bool = true, subrole: String? = nil) -> Control<Int> {
        Control(element:id, identifier:nil, frame:.zero, role:"check", subrole:subrole, label:"Grid",
                enabled:enabled, checked:checked, value:nil)
    }
    let button = Control(element:2, identifier:nil, frame:.zero, role:"button", subrole:nil, label:"Preview",
                         enabled:true, checked:nil, value:nil)
    let text = Control(element:3, identifier:nil, frame:.zero, role:"text", subrole:nil, label:"Title",
                       enabled:true, checked:nil, value:"")
    var state = Snapshot<Int>()
    let rows = [box(1), button, text]
    let view = try state.observe(rows, panel:false)
    try verify(JSONSerialization.isValidJSONObject(view) && view["regions"] == nil)
    let initial = state.refs
    let toggle = box(1, subrole:kAXToggleSubrole)
    try denies(.stale) { try state.validate([toggle, button, text], panel:false) }
    var changed = state
    _ = try changed.observe([toggle, button, text], panel:false)
    try verify(changed.refs[0] != initial[0] && changed.refs[1...] == initial[1...])
    try verify(toggle.project("test")["subrole"] == nil)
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
    // An evidence-bound write requires the last region set. Reordering or an
    // unrelated value change is harmless, a result or selection change is not.
    let list = Region(element:5, identifier:"items", role:"list", subrole:nil, label:"Results",
                      items:["East","West"], selection:[1], complete:true)
    let status = Region(element:6, identifier:nil, role:"text", subrole:nil,
                        label:"Status", items:["Ready"], complete:true)
    var other = status
    other.items = ["Busy"]
    let observed = try state.observe(rows, panel:false, regions:[list, status])
    guard let projected = observed["regions"] as? [JSON] else { throw Failure.unknown }
    try verify(JSONSerialization.isValidJSONObject(observed) && projected.count == 2)
    try verify(projected[0]["selected"] as? [Int] == [1] && projected[0]["selectionKnown"] as? Bool == true)
    try verify(projected[1]["selected"] as? [Int] == [] && projected[1]["selectionKnown"] as? Bool == false)
    let witness = state.regionRefs[0]
    var bound: JSON = ["id":2, "pid":1, "window":"1", "op":"write", "revision":state.revision,
                       "action":"press", "ref":state.refs[1], "regionRefs":[witness]]
    try verify(try state.consume(bound) == button)
    try denies(.stale) { _ = try state.consume(bound) }
    try state.validate(rows, panel:false, regions:[other, list], required:[witness])
    var updated = list
    updated.selection = [0]
    try denies(.stale) { try state.validate(rows, panel:false, regions:[updated, other], required:[witness]) }
    updated.items = ["East"]
    try denies(.stale) { try state.validate(rows, panel:false, regions:[updated, status], required:[witness]) }
    try denies(.stale) { try state.validate(rows, panel:false, regions:[status], required:[witness]) }
    try state.validate(rows, panel:false)
    _ = try state.observe(rows, panel:false, regions:[status, updated])
    try verify(state.regionRefs[1] == witness)
    bound["revision"] = state.revision
    bound["ref"] = witness
    try denies(.stale) { _ = try state.consume(bound) }
    updated.invalidate()
    _ = try state.observe(rows, panel:false, regions:[updated])
    bound["ref"] = state.refs[1]
    bound["revision"] = state.revision
    try denies(.stale) { _ = try state.consume(bound) }
    _ = try state.observe(rows, panel:false)
    try verify(state.regionRefs.isEmpty)
    _ = try state.observe(rows, panel:false, regions:[list])
    try verify(state.regionRefs[0] != witness)
    bound["revision"] = state.revision
    try denies(.stale) { _ = try state.consume(bound) }
    _ = try state.observe(rows, panel:true, regions:[list])
    try verify(state.regions.isEmpty && !state.admitted)
    var big = list
    big.items = Array(repeating:String(repeating:"x", count:512), count:128)
    let capped = boundedRegions([big, status])
    try verify(!capped[0].complete && capped[0].items.isEmpty && capped[0].selection == nil && capped[1].complete)
    let overflow = boundedRegions(Array(repeating:list, count:65))
    try verify(overflow.count == 64 && !overflow.contains(where:{ $0.complete }))
    // Empty regionRefs requires a complete prior scan, even when that
    // scan contained zero regions. An appearance before dispatch is stale.
    func appearance(_ regions: [Region<Int>]?) throws -> JSON {
        _ = try state.observe([button], panel:false, regions:regions)
        return ["id":3, "pid":1, "window":"1", "op":"write", "revision":state.revision,
                "action":"press", "ref":state.refs[0], "regionRefs":[String]()]
    }
    for evidence in [nil, [updated]] {
        let attempt = try appearance(evidence)
        try denies(.stale) { _ = try state.consume(attempt) }
    }
    let absent = try appearance([])
    try verify(try state.consume(absent) == button)
    try state.validate([button], panel:false, regions:[], required:[])
    try denies(.stale) { try state.validate([button], panel:false, regions:[status], required:[]) }
    try denies(.stale) { try state.validate([button], panel:false, required:[]) }
    let known = try appearance([status])
    try verify(try state.consume(known) == button)
    try state.validate([button], panel:false, regions:[status], required:[])
    try denies(.stale) { try state.validate([button], panel:false, regions:[other], required:[]) }

    func action(_ targets: [Control<Int>], _ action: String, value: String? = nil) throws -> JSON {
        _ = try state.observe(targets, panel:false)
        var command: JSON = ["id":4, "pid":1, "window":"1", "op":"write", "revision":state.revision,
                             "action":action, "ref":state.refs[0]]
        command["value"] = value
        return command
    }
    // The wire's empty string for a private document never permits an
    // overwrite. A matching length alone cannot authorize a plaintext echo.
    let editor = Control(element:7, identifier:nil, frame:.zero, role:"text", subrole:nil, label:"Editor",
                         enabled:true, checked:nil, value:"", multiline:true)
    var document = editor, reads = 0
    let payload = "one\ntwo"
    let proof = EditorWrite(target:editor, value:payload)
    document.readEditor(count:8_000_000, approval:nil) { reads += 1; return "large" }
    let hidden = document.project("doc")
    try verify(reads == 0 && hidden["occupied"] as? Bool == true && hidden["value"] as? String == "" &&
               hidden["multiline"] as? Bool == true)
    let overwrite = try action([document], "fill", value:payload)
    try denies(.blocked) { _ = try state.consume(overwrite) }
    document.readEditor(count:7, approval:nil) { reads += 1; return payload }
    try verify(document.occupied && reads == 0)
    document.readEditor(count:7, approval:proof) { reads += 1; return "private" }
    try verify(reads == 1 && document.occupied && document.value == "" && !proof.confirmed(by:[document]))
    document.readEditor(count:7, approval:proof) { payload }
    try verify(proof.confirmed(by:[document]) && document.value == payload && !document.occupied)
    try verify(!proof.confirmed(by:[]))
    document.readEditor(count:0, approval:proof) { "" }
    try verify(document == editor && !proof.confirmed(by:[document]))
    let write = try action([editor], "fill", value:payload)
    try verify(try state.consume(write) == editor)
    try denies(.stale) { _ = try state.consume(write) }
    var invalidAppearance = try action([editor], "fill", value:payload)
    invalidAppearance["regionRefs"] = [String]()
    try denies(.invalid) { _ = try state.consume(invalidAppearance) }
    document.readEditor(count:0, approval:nil) { "raced" }
    try verify(!document.enabled && document.occupied && document.value == "")
    try denies(.stale) { try state.validate([document], panel:false) }
    document = editor
    document.readEditor(count:nil, approval:nil) { reads += 1; return "" }
    try verify(!document.enabled && document.occupied && reads == 1)
    var second = Control(element:8, identifier:nil, frame:.zero, role:"text", subrole:nil, label:"Editor",
                         enabled:true, checked:nil, value:"", multiline:true)
    let duplicate = try action([editor, second], "fill", value:payload)
    try denies(.ambiguous) { _ = try state.consume(duplicate) }
    second.readEditor(count:7, approval:proof) { reads += 1; return payload }
    try verify(second.occupied && second.value == "" && reads == 1)
    for invalid in ["\n", "text\r\n", "x\ty", "x\u{202e}", String(repeating:"🌊", count:513)] {
        let attempt = try action([editor], "fill", value:invalid)
        try denies(.blocked) { _ = try state.consume(attempt) }
    }
    let full = try action([editor], "fill", value:String(repeating:"🌊", count:512))
    try verify(try state.consume(full) == editor)
    var editors = EditorWrites<Int>(), panes = [Control<Int>]()
    for i in 1...10 {
        var pane = Control(element:i, identifier:nil, frame:.zero, role:"text", subrole:nil, label:"Editor \(i)",
                           enabled:true, checked:nil, value:"", multiline:true)
        editors.delivered(pane, payload)
        let echo = editors.approval(for:pane)
        pane.readEditor(count:7, approval:echo) { payload }
        panes.append(pane)
        editors.reconcile(panes)
        if i <= 9 { try verify(panes.allSatisfy { editors.approval(for:$0) != nil }) }
    }
    try verify(editors.approval(for:panes[0]) == nil)
    panes[1].value = ""
    editors.reconcile(Array(panes.dropLast()))
    try verify(editors.approval(for:panes[1]) == nil && editors.approval(for:panes[9]) == nil)
    try verify(panes[2...8].allSatisfy { editors.approval(for:$0) != nil })
    editors.reconcile([])
    try verify(panes.allSatisfy { editors.approval(for:$0) == nil })

    for role in ["radio", "tab"] {
        var choice = Control(element:9, identifier:nil, frame:.zero, role:role, subrole:nil, label:"Blue",
                             enabled:true, checked:nil, value:nil, selected:false)
        let select = try action([choice], "select")
        try verify(try state.consume(select) == choice)
        try verify(choice.project("r")["selected"] as? Bool == false)
        try denies(.stale) { _ = try state.consume(select) }
        let press = try action([choice], "press")
        try denies(.invalid) { _ = try state.consume(press) }
        let extra = try action([choice], "select", value:"Blue")
        try denies(.invalid) { _ = try state.consume(extra) }
        choice.selected = true
        try denies(.stale) { try state.validate([choice], panel:false) }
        let noop = try action([choice], "select")
        try denies(.blocked) { _ = try state.consume(noop) }
    }
    let domain = PopupDomain(current:"100", numeric:true, allowed:[100,150,200])
    try verify(domain?.assignment("150") as? NSNumber == 150 && domain?.assignment("0150") == nil)
    try verify(PopupDomain(current:"100", numeric:true, allowed:[100,100]) == nil)
    try verify(PopupDomain(current:"100", numeric:true, allowed:[100,true]) == nil)
    try verify(PopupDomain(current:"100", numeric:true, allowed:[100,1.5]) == nil)
    try verify(PopupDomain(current:"0", numeric:true, allowed:Array(0...64)) == nil)
    try verify(PopupDomain(current:"100", numeric:true, allowed:[100,"150"]) == nil)
    try verify(PopupDomain(current:"Red", numeric:false, allowed:["Red","ＲＥＤ"]) == nil)
    try verify(PopupDomain(current:"Red 1", numeric:false, allowed:["Red 1","Red  1"]) == nil)
    try verify(PopupDomain(current:"Red", numeric:false, allowed:["Blue","Green"]) == nil)
    try verify(PopupDomain(current:"Red", numeric:false, allowed:["Red","Blue"])?.assignment("Blue") as? String == "Blue")
    var size = Control(element:10, identifier:nil, frame:.zero, role:"popup", subrole:nil, label:"Size",
                       enabled:true, checked:nil, value:"100", domain:domain)
    let choose = try action([size], "select", value:"150")
    try verify(try state.consume(choose) == size)
    try verify(size.project("p")["options"] as? [String] == ["100","150","200"])
    for invalid in [nil,"100","250"," 150"] {
        let attempt = try action([size], "select", value:invalid)
        try denies(.blocked) { _ = try state.consume(attempt) }
    }
    let ref = state.refs[0]
    size.domain = PopupDomain(current:"100", numeric:false, allowed:["100","150","200"])
    try denies(.stale) { try state.validate([size], panel:false) }
    _ = try state.observe([size], panel:false)
    try verify(state.refs[0] != ref)
    size.domain = nil
    let unknown = try action([size], "select", value:"150")
    try denies(.blocked) { _ = try state.consume(unknown) }

    // Menu admissions bind a complete path and the original ancestor objects.
    for invalid in [["View"], ["View",""], ["View"," Grid"], ["View","A","B","C","D","E"]] {
        try denies(.invalid) { _ = try MenuQuery(["menuPath":invalid]) }
    }
    let query = try MenuQuery(["menuPath":["View","Guides","Grid"], "menuScope":"window"])
    let entry = MenuEntry(query:query, ancestors:[1,2,3,4,5], ids:Array(repeating:nil,count:5), enabled:true)
    let reading = try state.observe(rows, panel:false, requestedMenu:true, entry:entry)
    guard let menu = reading["menu"] as? JSON, let item = menu["ref"] as? String else { throw Failure.unknown }
    try verify(!state.refs.contains(item) && menu["path"] as? [String] == query.path)
    var execute: JSON = ["id":5,"pid":1,"window":"1","op":"write","revision":state.revision,"ref":item,"action":"menu"]
    try verify(try state.consumeMenu(execute) == entry)
    try denies(.stale) { _ = try state.consumeMenu(execute) }
    _ = try state.observe(rows, panel:false, requestedMenu:true, entry:entry)
    try verify(state.menuRef == item)
    execute["revision"] = state.revision
    var ordinary = execute
    ordinary["action"] = "press"
    try denies(.stale) { _ = try state.consume(ordinary) }
    _ = try state.observe(rows, panel:false, requestedMenu:true, entry:entry)
    var wrongItem = execute
    wrongItem["revision"] = state.revision
    wrongItem["ref"] = state.refs[1]
    try denies(.stale) { _ = try state.consumeMenu(wrongItem) }
    let swapped = MenuEntry(query:query, ancestors:[1,2,3,4,6], ids:entry.ids, enabled:true)
    _ = try state.observe(rows, panel:false, requestedMenu:true, entry:swapped)
    execute["revision"] = state.revision
    try denies(.stale) { _ = try state.consumeMenu(execute) }
    // A recycled native slot still loses its reference if its application
    // reported a new layout while approval was pending.
    var recycled = swapped
    recycled.generation = 1
    execute["ref"] = state.menuRef
    _ = try state.observe(rows, panel:false, requestedMenu:true, entry:recycled)
    execute["revision"] = state.revision
    try denies(.stale) { _ = try state.consumeMenu(execute) }
    let disabled = MenuEntry(query:query, ancestors:entry.ancestors, ids:entry.ids, enabled:false)
    _ = try state.observe(rows, panel:false, requestedMenu:true, entry:disabled)
    execute["revision"] = state.revision
    execute["ref"] = state.menuRef
    try denies(.blocked) { _ = try state.consumeMenu(execute) }
    let covered = try state.observe(rows, panel:true, requestedMenu:true, entry:entry)
    try verify(covered["menu"] is NSNull && state.menuRef == nil && !state.admitted)

    // Empty single-line edits need an independently observed result region.
    var editable = text
    editable.canInsert = true
    let noWitness = try action([editable], "insert", value:"abc")
    try denies(.blocked) { _ = try state.consume(noWitness) }
    _ = try state.observe([editable], panel:false, regions:[list])
    var insert = noWitness
    insert["revision"] = state.revision
    insert["regionRefs"] = state.regionRefs
    try verify(try state.consume(insert) == editable)
    try denies(.stale) { try state.validate([text], panel:false) }
    let editorRef = state.refs[0]
    _ = try state.observe([text], panel:false, regions:[list])
    try verify(state.refs[0] == editorRef)
    insert["revision"] = state.revision
    try denies(.blocked) { _ = try state.consume(insert) }

    // No coordinate-only dispatch. Geometry is opt-in and window-relative.
    let noGeometry = try action([button], "visualPress")
    try denies(.stale) { _ = try state.consume(noGeometry) }
    let limits = CGRect(x:-120,y:-30,width:430,height:285)
    let picture = try state.observe([button], panel:false, geometry:limits)
    guard let geometry = picture["geometry"] as? JSON, let rects = geometry["rects"] as? [JSON],
          let rect = rects.first else { throw Failure.unknown }
    try verify(JSONSerialization.isValidJSONObject(picture) && rect["x"] as? CGFloat == 120 &&
               rect["y"] as? CGFloat == 30 && rect["ref"] as? String == state.refs[0])
    var visual = noGeometry
    visual["revision"] = state.revision
    try verify(try state.consume(visual) == button)
    guard let captured = state.geometryAt else { throw Failure.unknown }
    try state.requireFreshGeometry(captured + 120_000_000)
    try denies(.stale) { try state.requireFreshGeometry(captured + 120_000_001) }
    try denies(.stale) { try state.requireFreshGeometry(captured - 1) }
    _ = try state.observe([button], panel:false, geometry:limits)
    visual["revision"] = state.revision
    visual["action"] = "press"
    try denies(.stale) { _ = try state.consume(visual) }
    _ = try state.observe(rows, panel:false)
    try verify(state.bounds == nil && state.menu == nil)
    try denies(.stale) { try state.requireFreshGeometry(captured) }
    // The zoom decoration may appear on a later read. The owning button
    // and its first group still need a valid, bounded chain to the window.
    do {
        let original = NSMutableString(string:"same")
        let equivalent = NSMutableString(string:"same")
        try verify(original == equivalent && original !== equivalent)
        try verify(reuseCanvasTimeout(original,original,succeeded:true) &&
                   !reuseCanvasTimeout(original,equivalent,succeeded:true) &&
                   !reuseCanvasTimeout(original,original,succeeded:false))
        let bounds = CGRect(x:-170, y:30, width:240, height:120)
        let buttonBox = CGRect(x:-120, y:42, width:14, height:14)
        let groupBox = buttonBox.insetBy(dx:1, dy:1)
        let leafBox = groupBox.insetBy(dx:1, dy:1)
        func anchor(root: Bool = true, role: String = kAXButtonRole, sub: String? = kAXZoomButtonSubrole,
                    rect: CGRect = buttonBox, children: Int = 1, top: Bool? = true) -> ZoomBranch? {
            ZoomBranch.anchor(rootChild:root, role:role, subrole:sub, rect:rect,
                              bounds:bounds, children:children, top:top)
        }
        guard let zoom = anchor() else { throw Failure.unknown }
        try verify(anchor(sub:kAXFullScreenButtonSubrole, top:nil) != nil)
        try verify(anchor(root:false) == nil && anchor(role:kAXGroupRole) == nil &&
                   anchor(sub:kAXCloseButtonSubrole) == nil && anchor(sub:nil) == nil &&
                   anchor(children:2) == nil && anchor(top:false) == nil)
        try verify(anchor(rect:buttonBox.offsetBy(dx:0, dy:19)) == nil &&
                   anchor(rect:buttonBox.offsetBy(dx:-51, dy:0)) == nil)
        func group(window: Bool? = true, top: Bool? = true, children: Int? = 1) -> Bool {
            zoom.accepts(role:kAXGroupRole, subrole:nil, rect:groupBox, actions:[],
                         children:children, window:window, top:top)
        }
        try verify(group() && group(top:nil, children:0) && !group(window:nil) &&
                   !group(window:false) && !group(top:false) && !group(children:2) && !group(children:nil))
        let nested = ZoomBranch(button:zoom.button, group:groupBox)
        func leaf(role: String = kAXGroupRole, sub: String? = nil, rect: CGRect = leafBox,
                  actions: [String] = [], children: Int? = 0, window: Bool? = nil, top: Bool? = nil) -> Bool {
            nested.accepts(role:role, subrole:sub, rect:rect, actions:actions,
                           children:children, window:window, top:top)
        }
        try verify(leaf() && leaf(sub:kAXUnknownSubrole))
        try verify(!leaf(role:kAXButtonRole) && !leaf(sub:kAXZoomButtonSubrole) &&
                   !leaf(rect:buttonBox) && !leaf(actions:[kAXPressAction]) &&
                   !leaf(children:1) && !leaf(children:nil))
        try verify(!leaf(window:true) && !leaf(window:false) && !leaf(top:true) && !leaf(top:false))
        // One current, unambiguous child of a fully checked zoom button.
        // No duplicate or foreign handle may reach a worker.
        func candidate(_ children: [Int]? = [5], parent: Int? = 1, window: Int? = 1, top: Int? = 1,
                       hidden: Bool? = false, protected: Bool? = false, modal: Bool? = false,
                       subrole: String? = kAXZoomButtonSubrole, count: Int = 3) -> Int? {
            let scope = ZoomScope(application:0, root:1, peers:Array(2..<(2+count)), bounds:bounds, pid:10)
            return scope.child(children, parent:parent, window:window, top:top, hidden:hidden,
                               protected:protected, modal:modal, role:kAXButtonRole, subrole:subrole, rect:buttonBox)
        }
        try verify(candidate() == 5 && candidate([6],top:nil) == 6 && candidate([201],count:126) == 201)
        try verify(candidate(nil) == nil && candidate([]) == nil && candidate([5,6]) == nil &&
                   candidate([201],count:127) == nil && candidate(subrole:kAXCloseButtonSubrole) == nil)
        for id in 0...4 { try verify(candidate([id]) == nil) }
        try verify(candidate(parent:nil) == nil && candidate(parent:3) == nil && candidate(window:nil) == nil &&
                   candidate(window:0) == nil && candidate(top:9) == nil && candidate(hidden:true) == nil &&
                   candidate(protected:true) == nil && candidate(modal:true) == nil)
        func mayRead(parent: Int? = 2, window: Int? = 1, top: Int? = 1, hidden: Bool? = false,
                     protected: Bool? = false, modal: Bool? = false, role: String? = kAXGroupRole,
                     sub: String? = nil, rect: CGRect = groupBox, children: Int? = 1, peers: Int = 3) -> Bool {
            ZoomScope(application:0,root:1,peers:Array(2..<(2+peers)),bounds:bounds,pid:10)
                .canReadActions(button:2,buttonRect:buttonBox,parent:parent,window:window,top:top,
                    hidden:hidden,protected:protected,modal:modal,role:role,subrole:sub,rect:rect,children:children)
        }
        try verify(mayRead() && mayRead(top:nil,sub:kAXUnknownSubrole,children:0,peers:126))
        try verify(!mayRead(parent:nil) && !mayRead(parent:1) && !mayRead(window:nil) &&
                   !mayRead(window:2) && !mayRead(top:2) && !mayRead(hidden:true) &&
                   !mayRead(protected:true) && !mayRead(modal:true) && !mayRead(role:kAXButtonRole) &&
                   !mayRead(sub:kAXSecureTextFieldSubrole) && !mayRead(rect:bounds) &&
                   !mayRead(children:nil) && !mayRead(children:2) && !mayRead(peers:126))
        try verify(!zoom.accepts(role:kAXGroupRole,subrole:nil,rect:groupBox,
                   actions:[kAXPressAction],children:1,window:true,top:true))
    }
    // The document icon must be a passive, direct sibling immediately
    // before the true title. Matching geometry alone cannot admit it.
    do {
        let bounds = CGRect(x:-940,y:32,width:920,height:652)
        let title = CGRect(x:-840,y:40,width:220,height:16)
        let icon = CGRect(x:-859,y:38,width:18,height:18)
        func accepts(_ box: CGRect = icon, label: CGRect = title,
                     actions: [String] = [], children: Int? = nil, subrole: String? = nil,
                     direct: Bool = true, next: Bool = true, window: Bool? = true, top: Bool? = true) -> Bool {
            DocumentIcon(icon:box,actions:actions,children:children,subrole:subrole,
                         direct:direct,nextIsTitle:next,window:window,top:top)
                .accepts(title:label,bounds:bounds)
        }
        try verify(accepts() && accepts(children:0))
        try verify(!accepts(actions:[kAXPressAction]) && !accepts(children:1) &&
                   !accepts(subrole:kAXUnknownSubrole) && !accepts(direct:false) && !accepts(next:false))
        try verify(!accepts(window:nil) && !accepts(window:false) && !accepts(top:nil) && !accepts(top:false))
        try verify(!accepts(icon.offsetBy(dx:-2,dy:0)) && !accepts(icon.offsetBy(dx:2,dy:0)) &&
                   !accepts(icon.offsetBy(dx:0,dy:-1)) && !accepts(icon.insetBy(dx:1,dy:1)) &&
                   !accepts(icon.offsetBy(dx:0,dy:40),label:title.offsetBy(dx:0,dy:40)))
    }
    // Errors must be interpreted per field, even on a successful batch.
    do {
        func error(_ code: AXError) throws -> AXValue {
            var status = code
            guard let value = AXValueCreate(.axError,&status) else { throw Failure.unknown }
            return value
        }
        let values = try CanvasAttributes(CanvasKeys(["role","hidden","children","top","id"]),
            [kAXImageRole as NSString,NSNumber(value:false),NSNull(),
             try error(.attributeUnsupported),try error(.noValue)])
        try verify(try values.text("role") == kAXImageRole && values.flag("hidden") == false &&
                       values.list("children",0) == nil && values.handle("top") == nil && values.text("id") == nil)
        try denies(.unavailable) { _ = try CanvasAttributes(CanvasKeys(["a","b"]),[NSNull()]) }
        try denies(.unavailable) { _ = try CanvasAttributes(CanvasKeys(["a","a"]),[NSNull(),NSNull()]) }
        let single = CanvasKeys(["a"])
        try denies(.unavailable) { _ = try CanvasAttributes(single,[try error(.cannotComplete)]) }
        try denies(.unavailable) { _ = try CanvasAttributes(single,[try error(.success)]) }
        try denies(.permission) { _ = try CanvasAttributes(single,[try error(.apiDisabled)]) }
        try denies(.stale) { _ = try CanvasAttributes(single,[try error(.invalidUIElement)]) }
        try denies(.unavailable) { _ = try CanvasAttributes(single,[NSNumber(value:0)]).flag("a") }
        try denies(.unavailable) { _ = try values.handle("role") }
        try denies(.unavailable) { _ = try values.flag("missing") }
        try denies(.unavailable) { _ = try values.rect() }
        // The descriptors may be shared, but changing or missing evidence
        // from the closing call must never resolve to the opening value.
        for plan in [CanvasKeys.app,.window,.child] {
            guard let flags = plan.raw as? [String], let hidden = plan.indices[kAXHiddenAttribute] else { throw Failure.unknown }
            try verify(flags == plan.names && plan.indices.count == flags.count)
            var fields = [AnyObject](repeating:NSNull(),count:flags.count)
            fields[hidden] = NSNumber(value:false)
            let opened = try CanvasAttributes(plan,fields)
            fields[hidden] = NSNumber(value:true)
            let closed = try CanvasAttributes(plan,fields)
            fields[hidden] = try error(.noValue)
            let absent = try CanvasAttributes(plan,fields)
            try verify(try opened.flag(kAXHiddenAttribute) == false && closed.flag(kAXHiddenAttribute) == true &&
                       absent.flag(kAXHiddenAttribute) == nil)
            fields[hidden] = try error(.invalidUIElement)
            try denies(.stale) { _ = try CanvasAttributes(plan,fields) }
        }
    }
    // A blocked parent cannot cause descendant queries. Renewed leaf
    // identities do not participate in sibling scheduling or admission.
    do {
        var visits = [[Int]]()
        func read(_ nodes: [Int]) -> [Int] { visits.append(nodes); return nodes }
        func batch(_ children: [Int], _ parent: Int, hidden: Bool? = nil,
                   protected: Bool? = nil, modal: Bool? = nil) throws -> [Int]? {
            try canvasSiblings(children,parent:parent,root:1,hidden:hidden,
                               protected:protected,modal:modal,read:read)
        }
        try verify(try batch([2,4],1) == [2,4])
        try verify(try batch([3],2) == nil && batch([5],3) == nil && batch([9],3) == nil)
        try denies(.blocked) { _ = try batch([9],3,hidden:true) }
        try denies(.blocked) { _ = try batch([9],3,protected:true) }
        try denies(.blocked) { _ = try batch([2],1,modal:true) }
        try denies(.blocked) { _ = try batch([2,2],1) }
        try denies(.blocked) { _ = try batch([1],1) }
        try verify(visits == [[2,4]])
        try verify(try batch([4,2],1) == [4,2] && visits == [[2,4],[4,2]])
        let limit = CanvasDeadline(started:10,lease:5)
        try limit.validate(120_000_005,disconnected:false)
        try denies(.stale) { try limit.validate(120_000_006,disconnected:false) }
        try denies(.stale) { try limit.validate(12,disconnected:true) }
        try denies(.limit) { try CanvasDeadline(started:10,lease:nil).validate(1_500_000_010,disconnected:false) }
        #if FREEDIVE_WINDOW_TIMING
        var timing = CanvasTiming(limit:CanvasDeadline(started:10_000_000,lease:3_500_000))
        timing.enter("opening",at:12_000_000)
        let partial = timing.report(at:23_000_000)
        try verify(JSONSerialization.isValidJSONObject(partial) && partial.count == 7 &&
                   partial["op"] as? String == "validateCanvas" && partial["phase"] as? String == "opening" &&
                   partial["ok"] as? Bool == false && partial["leaseAgeUs"] as? UInt64 == 6_500 &&
                   partial["setupUs"] as? UInt64 == 2_000 && partial["elapsedUs"] as? UInt64 == 13_000)
        timing.enter("complete",at:24_000_000)
        try verify(timing.report(at:24_000_000)["ok"] as? Bool == true)
        #endif
    }
    do {
        final class Counter: @unchecked Sendable {
            private let lock = NSLock()
            private var live = 0, peak = 0, count = 0
            func start() { lock.withLock { count += 1; live += 1; peak = max(peak,live) } }
            func end() { lock.withLock { live -= 1 } }
            var state: (live:Int,peak:Int,count:Int) { lock.withLock { (live,peak,count) } }
        }
        typealias Reads = CanvasBatch<Int,Int>
        let weights = [1,2,3,2,1]
        let plan = CanvasSchedule(weights,boundZoom:true)
        let shared = CanvasSchedule(weights,boundZoom:true,paired:true)
        try verify(shared.lanes == 2 && shared.order == plan.order &&
                   CanvasSchedule(weights,boundZoom:false,paired:true).lanes == 4 &&
                   CanvasSchedule([3,2,1,1],boundZoom:true,paired:true).lanes == 3 &&
                   CanvasSchedule([3,1,2,1,1],boundZoom:true,paired:true).lanes == 3)
        try verify(plan.lanes == 3 && plan.order == [2,1,3,0,4] &&
                   CanvasSchedule(weights,boundZoom:false).lanes == 4 &&
                   CanvasSchedule([3,2,2,2,1],boundZoom:true).lanes == 4 &&
                   CanvasSchedule([2,2,1,1,1],boundZoom:true).lanes == 4 &&
                   CanvasSchedule([3,1,1,1,1,1],boundZoom:true).lanes == 4 &&
                   CanvasSchedule([1,1],boundZoom:true).lanes == 2)
        for paired in [false,true] {
            let small = Counter()
            let mixed = try Reads.run(Array(weights.indices),boundZoom:true,paired:paired,trips:{ weights[$0] },check:{}) { i, active in
                small.start()
                defer { small.end() }
                for _ in 0..<weights[i] { try active(); usleep(20) }
                return i
            }
            try verify(mixed == Array(weights.indices) && small.state.count == 5 &&
                       small.state.live == 0 && (1...(paired ? 2 : 3)).contains(small.state.peak))
            for bad in weights.indices {
                let stopped = Counter()
                try denies(.stale) {
                    _ = try Reads.run(Array(weights.indices),boundZoom:true,paired:paired,trips:{ weights[$0] },check:{}) { i, active in
                        stopped.start()
                        defer { stopped.end() }
                        if bad == i { throw Failure.stale }
                        try active()
                        return i
                    }
                }
                try verify(stopped.state.live == 0 && stopped.state.peak <= (paired ? 2 : 3))
            }
        }
        let order = Array(0..<15)
        let tracker = Counter()
        for pass in 1...2 {
            let replies = try Reads.run(order,trips:{ $0 % 3 + 1 },check:{}) { input, active in
                tracker.start()
                defer { tracker.end() }
                try active()
                if input % 3 == 0 { usleep(200) }
                return pass*100 + input
            }
            try verify(replies == order.map { pass*100 + $0 } && tracker.state.live == 0 &&
                       tracker.state.count == pass*order.count && tracker.state.peak <= 4)
        }
        try denies(.unavailable) {
            _ = try Reads.run(order,trips:{ $0 == 1 ? 2 : 1 },check:{}) { index, _ in
                if index == 1 { throw Failure.unavailable }
                return index
            }
        }
        let cancelled = Counter()
        try denies(.stale) {
            _ = try Reads.run(order,trips:{ _ in 1 },check:{
                if cancelled.state.count > 0 { throw Failure.stale }
            }) { index, active in
                cancelled.start()
                defer { cancelled.end() }
                try active()
                return index
            }
        }
        try verify(cancelled.state.live == 0 && (1...4).contains(cancelled.state.count))
        try verify(try Reads.run([],trips:{ _ in 1 },check:{},read:{ index, _ in index }).isEmpty)
        #if FREEDIVE_WINDOW_TIMING
        let io = CanvasIO(siblings:true)
        _ = try Reads.run(order,trips:{ $0 % 3 + 1 },check:{}) { index, active in
            _ = io.measure { usleep(20) }
            try active()
            if index % 2 == 0 { _ = io.measure(action:true) { usleep(10) } }
            return index
        }
        try denies(.stale) { try io.measure(action:true) { throw Failure.stale } }
        var summary = JSON()
        io.report(count:order.count,into:&summary)
        guard let peak = summary["siblingPeak"] as? Int, let duration = summary["siblingElapsedUs"] as? UInt64,
              let read = summary["siblingReadMaxUs"] as? UInt64, let action = summary["siblingActionMaxUs"] as? UInt64
        else { throw Failure.unknown }
        guard let busy = summary["siblingBusyUs"] as? UInt64, let work = summary["siblingWorkUs"] as? UInt64,
              let lastStart = summary["siblingLastStartUs"] as? UInt64, let join = summary["siblingJoinUs"] as? UInt64
        else { throw Failure.unknown }
        try verify(JSONSerialization.isValidJSONObject(summary) && summary.count == 12 &&
                   summary["siblingCount"] as? Int == order.count && summary["siblingReads"] as? Int == order.count &&
                   summary["siblingActionReads"] as? Int == 9 && (1...4).contains(peak) &&
                   read <= busy && action <= busy && busy <= work && work <= (busy+1)*UInt64(peak) &&
                   lastStart+join <= duration && busy+join <= duration && summary["siblingZoomUs"] as? UInt64 == 0)
        let zoomIO = CanvasIO(siblings:true)
        _ = zoomIO.measure(zoom:true) { usleep(100) }
        _ = zoomIO.measure(direct:false,zoom:true) { usleep(100) }
        _ = zoomIO.measure(action:true,direct:false,zoom:true) { usleep(100) }
        var z = JSON()
        zoomIO.report(count:1,into:&z)
        guard let zs = z["siblingZoomUs"] as? UInt64, let zBusy = z["siblingBusyUs"] as? UInt64,
              let zStart = z["siblingLastStartUs"] as? UInt64, let zTotal = z["siblingElapsedUs"] as? UInt64,
              let zJoin = z["siblingJoinUs"] as? UInt64 else { throw Failure.unknown }
        try verify(zs >= zBusy && zStart+zs+zJoin <= zTotal && zTotal <= zStart+zs+zJoin+2 &&
                   z["siblingReads"] as? Int == 2 && z["siblingActionReads"] as? Int == 1)
        var other = JSON()
        CanvasIO().report(count:2,into:&other)
        try verify(other.isEmpty)
        #endif
    }
    // The canvas channel is read-only and single-use, independent of the
    // control, menu and geometry admissions. All identities here are synthetic.
    do {
        func surface(_ root: Int = 5, x: Int = -170, width: Int = 240, part: Int = 7, parent: Int = 5,
                     generation: UInt64 = 1, front: Bool = false, flags: [Bool?] = [],
                     chrome: [Int?] = [], app: [Bool?] = []) -> Canvas<Int> {
            let bounds = CGRect(x:x, y:30, width:width, height:120)
            let piece = CanvasPart(element:part, parent:parent, role:kAXGroupRole, subrole:nil, id:nil,
                                   rect:bounds,flags:flags,chrome:chrome)
            return Canvas(root:root, bounds:bounds, parts:[piece], generation:generation, foreground:front,appFlags:app)
        }
        var sample = Snapshot<Int>()
        let initial = surface()
        let before = CanvasScan(surface:initial)
        let picture = try sample.observe([], panel:false, observeCanvas:true, scan:before)
        guard let canvas = picture["canvas"] as? JSON, let first = sample.canvasRef else { throw Failure.unknown }
        try verify(JSONSerialization.isValidJSONObject(picture) && canvas.count == 4 &&
                   canvas["ref"] as? String == first && canvas["foreground"] as? Bool == false &&
                   canvas["width"] as? CGFloat == 240 && canvas["height"] as? CGFloat == 120 &&
                   !sample.admitted && sample.refs.isEmpty && sample.bounds == nil && sample.menu == nil)
        func box(_ x: Int, _ y: Int = 120) -> JSON { ["x":x, "y":y, "width":16, "height":16] }
        var request: JSON = ["id":3, "pid":10, "window":"w", "op":"validateCanvas", "revision":sample.revision,
                             "ref":first, "frameWidth":480, "frameHeight":240, "box":box(48), "resultBox":box(320)]
        var bridge = sample
        var paired = request
        paired["nextCanvas"] = true
        let previous = try bridge.takeCanvas(paired)
        try previous.requireRootOrder([7])
        let nested = Canvas(root:initial.root,bounds:initial.bounds,
            parts:[initial.parts[0],surface(part:8,parent:7).parts[0],surface(part:9).parts[0]],
            generation:initial.generation,foreground:false)
        let ordering = CanvasCheck(canvas:nested,at:previous.at,revision:previous.revision,nextCanvas:false)
        try ordering.requireRootOrder([7,9])
        for invalid in [[],[7],[9,7],[7,8,9],[7,9,10],[7,7],[7,10]] {
            try denies(.stale) { try ordering.requireRootOrder(invalid) }
        }
        let shared = CanvasScan(surface:initial)
        let validation = try bridge.finishCanvas(previous,scan:shared,panel:false)
        try verify(bridge.pairedCanvas && !sample.pairedCanvas)
        var moved = bridge
        _ = try moved.observe([],panel:false,observeCanvas:true,scan:CanvasScan(surface:initial))
        try verify(moved.pairedCanvas)
        _ = try moved.observe([],panel:false,observeCanvas:true,scan:CanvasScan(surface:surface(generation:2)))
        try verify(!moved.pairedCanvas)
        var cleared = bridge
        cleared.discard()
        try verify(!cleared.pairedCanvas)
        guard let next = validation["next"] as? JSON, let nextSurface = next["canvas"] as? JSON,
              let nextControls = next["controls"] as? [JSON] else { throw Failure.unknown }
        try verify(JSONSerialization.isValidJSONObject(validation) && validation.count == 2 &&
                   validation["valid"] as? Bool == true && next.count == 4 &&
                   next["revision"] as? Int == previous.revision + 1 && nextControls.isEmpty &&
                   next["panel"] as? Bool == false && nextSurface["ref"] as? String == first &&
                   bridge.revision == previous.revision + 1 && !bridge.admitted)
        try denies(.stale) { _ = try bridge.finishCanvas(previous,scan:shared,panel:false) }
        var replay = bridge
        try denies(.stale) { _ = try replay.takeCanvas(paired) }
        var later = request
        later["revision"] = bridge.revision
        try denies(.stale) { _ = try replay.takeCanvas(later) }
        let continuation = try bridge.takeCanvas(later)
        try verify(continuation.at == shared.at && continuation.at > previous.at)
        let last = try bridge.finishCanvas(continuation,scan:CanvasScan(surface:initial),panel:false)
        try verify(last.count == 1 && last["valid"] as? Bool == true && bridge.revision == previous.revision + 1)
        try denies(.stale) { _ = try bridge.takeCanvas(later) }
        for value: Any in [false, 1, "true", NSNull()] {
            var test = sample
            var malformed = paired
            malformed["nextCanvas"] = value
            try denies(.invalid) { _ = try test.takeCanvas(malformed) }
            try denies(.stale) { _ = try test.takeCanvas(paired) }
        }
        var extra = paired
        extra["at"] = shared.at
        var invalid = sample
        try denies(.invalid) { _ = try invalid.takeCanvas(extra) }
        for (scan,panel) in [(shared,true), (nil,false), (before,false), (CanvasScan(surface:surface(generation:2)),false)] {
            var test = sample
            let consumed = try test.takeCanvas(paired)
            try denies(.stale) { _ = try test.finishCanvas(consumed,scan:scan,panel:panel) }
            try verify(test.revision == sample.revision && !test.admitted)
            try denies(.stale) { _ = try test.takeCanvas(paired) }
        }
        let check = try sample.takeCanvas(request)
        try check.confirm(initial, now:check.at + 120_000_000)
        try denies(.stale) { try check.confirm(initial, now:check.at - 1) }
        try denies(.stale) { try check.confirm(initial, now:check.at + 120_000_001) }
        try denies(.stale) { try check.confirm(nil, now:check.at) }
        try denies(.stale) { _ = try sample.takeCanvas(request) }
        try denies(.stale) { _ = try sample.consume(request) }
        try denies(.stale) { _ = try sample.consumeMenu(request) }
        _ = try sample.observe([], panel:false, observeCanvas:true, scan:CanvasScan(surface:initial))
        try verify(sample.canvasRef == first)
        try denies(.stale) { _ = try sample.takeCanvas(request) } // old revision
        request["revision"] = sample.revision
        try denies(.stale) { _ = try sample.takeCanvas(request) } // consumed even on error
        for different in [surface(6), surface(x:-169), surface(width:241), surface(part:8),
                          surface(parent:6), surface(generation:2), surface(front:true),
                          surface(flags:[false,nil]), surface(chrome:[7]), surface(app:[nil,false])] {
            try denies(.stale) { try check.confirm(different, now:check.at) }
            _ = try sample.observe([], panel:false, observeCanvas:true, scan:CanvasScan(surface:different))
            try verify(sample.canvasRef != nil && sample.canvasRef != first)
        }
        let covered = try sample.observe([], panel:true, observeCanvas:true, scan:CanvasScan(surface:initial))
        try verify(covered["canvas"] is NSNull && sample.canvasRef == nil)
        let unknown = try sample.observe([], panel:false, observeCanvas:true)
        try verify(unknown["canvas"] is NSNull && !sample.admitted)
        try denies(.invalid) { _ = try sample.observe([button], panel:false, observeCanvas:true) }
        try denies(.invalid) { _ = try sample.observe([], panel:false, requestedMenu:true, observeCanvas:true) }
        try denies(.invalid) { _ = try sample.observe([], panel:false, regions:[], observeCanvas:true) }
        try denies(.invalid) { _ = try sample.observe([], panel:false, geometry:limits, observeCanvas:true) }
        _ = try sample.observe([], panel:false, observeCanvas:true, scan:CanvasScan(surface:initial))
        guard let fresh = sample.canvasRef, fresh != first else { throw Failure.unknown }
        request["ref"] = fresh
        request["revision"] = sample.revision
        let incomplete = request.filter { $0.key != "resultBox" }
        try denies(.invalid) { _ = try sample.takeCanvas(incomplete) }
        try denies(.stale) { _ = try sample.takeCanvas(request) }
        _ = try sample.observe([], panel:false, observeCanvas:true, scan:CanvasScan(surface:initial))
        request["revision"] = sample.revision
        _ = try sample.observe([button], panel:false)
        try verify(sample.canvasRef == nil)
        try denies(.stale) { _ = try sample.takeCanvas(request) }
        for rejected in [box(48), box(64), box(32), box(48,87), box(48,209), box(15), box(449)] {
            var input = request
            input["resultBox"] = rejected
            try denies(.blocked) { try initial.checkBoxes(input) }
        }
        for rejected in [box(-1), box(468), ["x":true, "y":100, "width":16, "height":16] as JSON,
                         ["x":42.25, "y":100, "width":16, "height":16], ["x":42, "y":100, "width":5, "height":16]] {
            var input = request
            input["box"] = rejected
            try denies(.invalid) { try initial.checkBoxes(input) }
        }
        for wrong in [0, 239, 4790, 4810, 16385, 477] {
            var input = request
            input["frameWidth"] = wrong
            try denies(.invalid) { try initial.checkBoxes(input) }
        }
        request["frameWidth"] = 300
        request["frameHeight"] = 150
        request["resultBox"] = box(65)
        try initial.checkBoxes(request) // 1.25x, one pixel of separation
    }
    let driver = Driver()
    try verify(driver.reply(#"{"id":true,"op":"list","pid":1}"#)["error"] as? String == "invalid")
    try verify(driver.reply(#"{"id":1,"op":"read","pid":1,"window":"1"}"#)["error"] as? String == "stale")
    try verify(driver.reply(#"{"id":2,"op":"validateCanvas","pid":1,"window":"1"}"#)["error"] as? String == "stale")
    try verify(driver.reply(#"{"id":3,"op":"bogus","pid":1}"#)["error"] as? String == "stale")
}

if CommandLine.arguments.dropFirst() == ["--check-access"] {
    // This never requests permission or enumerates any application.
    send(["trusted": AXIsProcessTrusted()])
} else if CommandLine.arguments.dropFirst() == ["--check-session"] {
    // Display sleep is diagnostic only. It does not prove a session is locked.
    send(["state":DesktopState.current().rawValue, "trusted":AXIsProcessTrusted(),
          "displayAsleep":CGDisplayIsAsleep(CGMainDisplayID()) != 0])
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
