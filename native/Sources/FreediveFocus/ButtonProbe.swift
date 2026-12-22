import Foundation
import ApplicationServices

// The semantic precondition comes from the pinned NEXT read. The regular
// build is read-only. Only the separate, explicitly enabled step helper
// contains the one-shot checkbox action, never a coordinate action.
struct ButtonPlan: Decodable, Equatable {
    struct Marker: Decodable, Equatable {
        let label: String
        let checked: Bool
    }
    let titles: [String]
    let direct: Bool?
    let marker: Marker?
    let next: Marker?
    let content: Bool
}

enum ButtonChange: String, Encodable {
    case direct = "button-state"
    case linked = "linked-state"
    case overlay, content, unchanged
}

// All accesses stay on ControlProbe's serial AX queue. Collect at most the
// parent's direct children and one new group's leaves, never restart
// a tree traversal. Unknown layouts stay on the regular NEXT readback.
final class ButtonProbe {
    private enum Miss: Error { case unknown }
    private final class Read {
        let deadline = ProcessInfo.processInfo.systemUptime + 0.060
        func bounded(_ e: AXUIElement) throws {
            let left = deadline - ProcessInfo.processInfo.systemUptime
            guard left > 0.001 else { throw Miss.unknown }
            // Absorb a slow individual IPC without growing the 60 ms
            // total budget or blocking the confirmation queue indefinitely.
            AXUIElementSetMessagingTimeout(e, Float(min(left, 0.035)))
        }
        // One batch per element, scoped to this read only. AX can return
        // CFNull or a per-field AXError inside a successful multi-read.
        private var batch: [AXUIElement: [String: CFTypeRef]] = [:]
        func fetch(_ e: AXUIElement, _ names: [String]) throws {
            try bounded(e)
            var raw: CFArray?
            guard AXUIElementCopyMultipleAttributeValues(e, names as CFArray, [], &raw) == .success,
                  let values = raw as? [CFTypeRef], values.count == names.count else { throw Miss.unknown }
            batch[e] = Dictionary(uniqueKeysWithValues: zip(names, values))
        }
        func attr(_ e: AXUIElement, _ name: String) throws -> CFTypeRef? {
            if let v = batch[e]?[name] {
                if CFGetTypeID(v) == CFNullGetTypeID() { return nil }
                if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError {
                    var error = AXError.failure
                    guard AXValueGetValue(v as! AXValue, .axError, &error),
                          error == .attributeUnsupported || error == .noValue else { throw Miss.unknown }
                    return nil
                }
                return v
            }
            try bounded(e)
            var v: CFTypeRef?
            switch AXUIElementCopyAttributeValue(e, name as CFString, &v) {
            case .success: return v
            case .attributeUnsupported, .noValue: return nil
            default: throw Miss.unknown
            }
        }
        func children(_ e: AXUIElement, limit: Int = 24) throws -> [AXUIElement] {
            try bounded(e)
            var count = 0
            guard AXUIElementGetAttributeValueCount(e, kAXChildrenAttribute as CFString, &count) == .success,
                  (1...limit).contains(count) else { throw Miss.unknown }
            var value: CFArray?
            try bounded(e)
            guard AXUIElementCopyAttributeValues(e, kAXChildrenAttribute as CFString, 0, limit+1, &value) == .success,
                  let rows = value as? [AXUIElement], rows.count == count, Set(rows).count == count
                else { throw Miss.unknown }
            return rows
        }
        // AppKit can recreate the title proxy when a child is inserted.
        // Identify it again via AXTitleUIElement, never via similar text or
        // the previous child index (which may now point to the new sheet).
        func peers(_ parent: AXUIElement, window: AXUIElement, title: String) throws -> ([AXUIElement], Bool) {
            let items = try children(parent)
            guard parent == window, let raw = try attr(window, kAXTitleUIElementAttribute) else { return (items, false) }
            guard CFGetTypeID(raw) == AXUIElementGetTypeID() else { throw Miss.unknown }
            let proxy = raw as! AXUIElement
            guard items.contains(proxy), try owner(proxy, kAXWindowAttribute) == window,
                  try owner(proxy, kAXParentAttribute) == window,
                  try attr(proxy, kAXRoleAttribute) as? String == kAXStaticTextRole,
                  try attr(proxy, kAXValueAttribute) as? String == title else { throw Miss.unknown }
            return (items.filter { $0 != proxy }, true)
        }
        func owner(_ e: AXUIElement, _ key: String) throws -> AXUIElement {
            guard let v = try attr(e, key), CFGetTypeID(v) == AXUIElementGetTypeID() else { throw Miss.unknown }
            return v as! AXUIElement
        }
        func label(_ e: AXUIElement) throws -> String {
            if let title = try attr(e, kAXTitleAttribute) as? String, !title.isEmpty { return title }
            return try attr(e, kAXDescriptionAttribute) as? String ?? ""
        }
        func frame(_ e: AXUIElement) throws -> CGRect {
            var origin = CGPoint.zero, size = CGSize.zero
            guard let pos = try attr(e, kAXPositionAttribute), CFGetTypeID(pos) == AXValueGetTypeID(),
                  let dim = try attr(e, kAXSizeAttribute), CFGetTypeID(dim) == AXValueGetTypeID(),
                  AXValueGetValue(pos as! AXValue, .cgPoint, &origin),
                  AXValueGetValue(dim as! AXValue, .cgSize, &size),
                  origin.x.isFinite, origin.y.isFinite, size.width.isFinite, size.height.isFinite,
                  size.width > 0, size.height > 0 else { throw Miss.unknown }
            return CGRect(origin: origin, size: size)
        }
        func pressable(_ e: AXUIElement) throws -> Bool {
            try bounded(e)
            var actions: CFArray?
            return AXUIElementCopyActionNames(e, &actions) == .success &&
                (actions as? [String])?.contains(kAXPressAction) == true
        }
        func bit(_ e: AXUIElement, _ key: String) throws -> Bool? {
            guard let raw = try attr(e, key) else { return nil }
            guard let n = raw as? NSNumber, n.doubleValue == 0 || n.doubleValue == 1 else { throw Miss.unknown }
            return n.boolValue
        }
    }

    private struct Anchor: Equatable {
        let element: AXUIElement
        let label: String
        let role: String
        let rect: CGRect
        let identifier: String?
        let hasValue: Bool
        let hasSelection: Bool
    }
    private struct Snapshot: Equatable {
        var anchors = [Anchor]()
        var direct: Bool?
        var linked: Bool?
        var box: AXUIElement?
        var checked: Bool?
        var peers = [String]()
    }
    private struct Addition: Equatable {
        let element: AXUIElement
        let children: [AXUIElement]
        let names: [String]
        let effect: ButtonChange
    }
    let id: String
    private let generation: UInt64
    private let index: Int
    private let window: AXUIElement
    private let control: AXUIElement
    private let parent: AXUIElement
    private let plan: ButtonPlan
    private let siblings: [AXUIElement]
    private let hasTitleProxy: Bool
    private let roots: [AXUIElement]?
    private let title: String
    private var initial = Snapshot()
    private var addition: Addition?
    private var armed: TimeInterval?
    private var count = 0

    init?(_ q: Probe, generation: UInt64, target: Target, window: AXUIElement, control: AXUIElement) {
        guard let plan = q.button, q.role == kAXButtonRole, !q.verify, q.index == 0, UUID(uuidString: q.id) != nil,
              plan.titles.first == q.label, (1...2).contains(plan.titles.count),
              plan.titles.allSatisfy({ !$0.isEmpty && $0.utf16.count <= 120 }) else { return nil }
        let read = Read()
        self.plan = plan
        self.control = control
        self.window = window
        self.generation = generation
        title = target.title
        id = q.id
        index = q.index
        do {
            parent = try read.owner(control, kAXParentAttribute)
            if CFEqual(parent, window) {
                roots = nil
            } else {
                guard try read.attr(parent, kAXRoleAttribute) as? String == kAXGroupRole,
                      try read.owner(parent, kAXParentAttribute) == window else { return nil }
                roots = try read.children(window)
                guard roots?.contains(parent) == true else { return nil }
            }
            (siblings, hasTitleProxy) = try read.peers(parent, window: window, title: title)
            guard siblings.contains(control) else { return nil }
            initial = try snapshot(read)
            guard initial.direct == plan.direct, initial.linked == plan.marker?.checked,
                  initial.checked == plan.next.map({ !$0.checked }) else { return nil }
        } catch { return nil }
    }

    private func snapshot(_ read: Read) throws -> Snapshot {
        var s = Snapshot()
        for e in siblings {
            guard let role = try read.attr(e, kAXRoleAttribute) as? String else { throw Miss.unknown }
            // Never ask for the text of an editable field.
            if role == kAXTextFieldRole || role == kAXTextAreaRole {
                s.peers.append(role)
                continue
            }
            guard role == kAXCheckBoxRole || role == kAXButtonRole || role == kAXStaticTextRole
                else { throw Miss.unknown }
            var attrs = [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXEnabledAttribute]
            if e == control || (role == kAXCheckBoxRole && (plan.marker != nil || plan.next != nil)) {
                attrs += [kAXWindowAttribute, kAXParentAttribute, kAXSelectedAttribute, kAXPositionAttribute,
                          kAXSizeAttribute, kAXIdentifierAttribute]
            }
            try read.fetch(e, attrs)
            guard try read.attr(e, kAXRoleAttribute) as? String == role else { throw Miss.unknown }
            let name = try read.label(e)
            let marker = role == kAXCheckBoxRole && name == plan.marker?.label
            let follow = role == kAXCheckBoxRole && name == plan.next?.label
            if CFEqual(e, control) || marker || follow {
                guard try read.owner(e, kAXWindowAttribute) == window,
                      try read.owner(e, kAXParentAttribute) == parent,
                      try read.attr(e, kAXEnabledAttribute) as? Bool == true else { throw Miss.unknown }
                let value = try read.bit(e, kAXValueAttribute)
                let selected = try read.bit(e, kAXSelectedAttribute)
                s.anchors.append(Anchor(element: e, label: name, role: role, rect: try read.frame(e),
                    identifier: try read.attr(e, kAXIdentifierAttribute) as? String,
                    hasValue: value != nil, hasSelection: selected != nil))
                if follow {
                    guard !marker, s.box == nil, let value, selected == nil || selected == value,
                          !name.isEmpty, name.utf16.count <= 100, !plan.titles.contains(name),
                          try read.pressable(e) else { throw Miss.unknown }
                    s.box = e
                    s.checked = value
                } else if marker {
                    guard s.linked == nil, let value else { throw Miss.unknown }
                    s.linked = value
                } else {
                    guard role == kAXButtonRole, name == plan.titles.first, try read.pressable(e),
                          value == nil || selected == nil || value == selected else { throw Miss.unknown }
                    s.direct = value ?? selected
                }
            } else {
                s.peers += [role, name]
                if role == kAXStaticTextRole {
                    s.peers.append(try read.attr(e, kAXValueAttribute) as? String ?? "")
                } else {
                    s.peers.append(String(describing: try read.bit(e, kAXValueAttribute)))
                    s.peers.append(String(describing: try read.bit(e, kAXEnabledAttribute)))
                }
            }
        }
        return s
    }

    // Recheck before the real write, without making a failed optional pin a
    // new condition for ordinary operation.
    func arm(_ q: Probe, generation: UInt64, target: Target) -> Bool {
        let read = Read()
        guard q.verify, q.button == plan, q.id == id, q.index == index, generation == self.generation,
              target.title == title, (try? structure(read)) == [], (try? snapshot(read)) == initial else { return false }
        armed = ProcessInfo.processInfo.systemUptime
        return true
    }

    private func structure(_ read: Read) throws -> [AXUIElement] {
        guard try read.attr(window, kAXTitleAttribute) as? String == title else { throw Miss.unknown }
        if let roots, try read.children(window) != roots { throw Miss.unknown }
        let (items, proxy) = try read.peers(parent, window: window, title: title)
        guard proxy == hasTitleProxy, items.filter({ siblings.contains($0) }) == siblings else { throw Miss.unknown }
        return items.filter { !siblings.contains($0) }
    }

    // Require one new titled container, a matching heading and at least one
    // enabled action. Unknown children (including a second text) veto it.
    private func added(_ e: AXUIElement, _ read: Read) throws -> Addition {
        guard try read.owner(e, kAXWindowAttribute) == window, try read.owner(e, kAXParentAttribute) == parent,
              let role = try read.attr(e, kAXRoleAttribute) as? String,
              [kAXSheetRole, "AXPopover", "AXDialog", kAXGroupRole].contains(role) else { throw Miss.unknown }
        let modal = role != kAXGroupRole
        let heading = try read.label(e)
        guard plan.titles.contains(heading), modal || plan.content else { throw Miss.unknown }
        let children = try read.children(e, limit: 8)
        var names = [String](), leaves = [AXUIElement]()
        var titled = false
        for item in children {
            try read.fetch(item, [kAXWindowAttribute, kAXParentAttribute, kAXRoleAttribute,
                                  kAXTitleAttribute, kAXDescriptionAttribute])
            guard try read.owner(item, kAXWindowAttribute) == window,
                  try read.owner(item, kAXParentAttribute) == e else { throw Miss.unknown }
            var child = item, alias = ""
            // AppKit can expose AXUnknown -> leaf, with the leaf pointing
            // back to the container. Unwrap exactly one single-child proxy.
            if try read.attr(item, kAXRoleAttribute) as? String == "AXUnknown" {
                alias = try read.label(item)
                child = try read.children(item, limit: 1)[0]
                guard try read.owner(child, kAXWindowAttribute) == window,
                      try read.owner(child, kAXParentAttribute) == e,
                      !children.contains(child) else { throw Miss.unknown }
            }
            guard !leaves.contains(child) else { throw Miss.unknown }
            leaves.append(child)
            switch try read.attr(child, kAXRoleAttribute) as? String {
            case kAXStaticTextRole:
                guard !titled, alias.isEmpty || alias == heading, try read.attr(child, kAXValueAttribute) as? String == heading else { throw Miss.unknown }
                titled = true
            case kAXButtonRole:
                try read.fetch(child, [kAXTitleAttribute, kAXDescriptionAttribute, kAXEnabledAttribute,
                                       kAXPositionAttribute, kAXSizeAttribute])
                let name = try read.label(child)
                guard alias.isEmpty || alias == name, !name.isEmpty, name.utf16.count <= 120, !names.contains(name), !plan.titles.contains(name),
                      name.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil,
                      name.range(of: #"失败|出错|错误|无法|未能|警告|需要确认|是否继续|权限不足|拒绝访问|重试|确认操作|\b(failed|error|denied|warning|unable to|retry|are you sure|confirmation required)\b"#,
                                 options: [.regularExpression, .caseInsensitive]) == nil,
                      try read.attr(child, kAXEnabledAttribute) as? Bool == true, try read.pressable(child)
                    else { throw Miss.unknown }
                _ = try read.frame(child)
                if !modal {
                    guard name.hasPrefix(heading),
                          String(name.dropFirst(heading.count)).range(
                            of: #"^( (options|settings|details|properties|tools)| ?(选项|设置|详情|属性|工具))$"#,
                            options: [.regularExpression, .caseInsensitive]) != nil else { throw Miss.unknown }
                }
                names.append(name)
            default: throw Miss.unknown
            }
        }
        guard titled, !names.isEmpty else { throw Miss.unknown }
        return Addition(element: e, children: children + leaves, names: [heading] + names, effect: modal ? .overlay : .content)
    }

#if FREEDIVE_BUTTON_STEP
    private var streak = 0
    private var observed: ButtonChange?
    private var observationRevision: UInt64?
    private var prepared: UUID?
    private var issued = false

    func record(_ effect: ButtonChange?, revision: UInt64) {
        guard !issued, prepared == nil, effect == .linked || effect == .direct else {
            streak = 0
            return
        }
        streak = observed == effect && observationRevision == revision ? streak + 1 : 1
        observed = effect
        observationRevision = revision
    }

    // The client supplies a request nonce, not a control handle. Before a
    // write, compare the entire pinned sibling set, both identities, and
    // exactly one proven first change. A failed attempt consumes the slot.
    func step(_ request: ButtonStepRequest, generation: UInt64, revision: UInt64,
              in current: AXUIElement, authorize: () -> Bool) -> Bool {
        let confirm = request.buttonStep == .confirm
        guard let armed, let box = initial.box, let next = plan.next,
              next.label == request.label, next.checked == request.checked,
              request.id == id, let nonce = UUID(uuidString: request.ref),
              self.generation == generation, current == window, streak >= 2,
              let observed, observed.rawValue == request.effect,
              ProcessInfo.processInfo.systemUptime - armed < (confirm ? 1.4 : 0.85),
              confirm || observationRevision == revision else { return false }
        switch request.buttonStep {
        case .prepare:
            guard prepared == nil, !issued else { return false }
        case .press:
            guard prepared == nonce, !issued else { return false }
            issued = true
        case .confirm:
            guard prepared == nonce, issued else { return false }
            prepared = nil
        }
        let read = Read()
        do {
            guard try structure(read).isEmpty, addition == nil else { return false }
            let s = try snapshot(read)
            guard s.anchors == initial.anchors, s.peers == initial.peers, s.box == box,
                  s.checked == (confirm ? next.checked : !next.checked),
                  (s.direct != initial.direct) == (observed == .direct),
                  (s.linked != initial.linked) == (observed == .linked),
                  try read.pressable(box), authorize(),
                  ProcessInfo.processInfo.systemUptime <= read.deadline else { return false }
            switch request.buttonStep {
            case .prepare: prepared = nonce; return true
            case .confirm: return true
            case .press:
                guard ProcessInfo.processInfo.systemUptime - armed < 0.85 else { return false }
                // AppKit can acknowledge a valid press after its ~100 ms animation.
                // This timeout is for one dispatch only. Never retry an ambiguous write.
                AXUIElementSetMessagingTimeout(box, 0.24)
                return AXUIElementPerformAction(box, kAXPressAction as CFString) == .success
            }
        } catch { return false }
    }
#endif

    func sample(_ request: CheckSample, target: Target, generation: UInt64) -> ButtonChange? {
        guard let armed, generation == self.generation, target.title == title, request.index == index,
              request.sample == id, !request.forget, request.button == count+1, count < 3,
              ProcessInfo.processInfo.systemUptime - armed < 0.85 else { return nil }
        count += 1
        let read = Read()
        do {
            let extras = try structure(read)
            let s = try snapshot(read)
            guard s.anchors == initial.anchors, s.peers == initial.peers, s.box == initial.box,
                  s.checked == initial.checked else { return nil }
            let direct = s.direct != initial.direct, linked = s.linked != initial.linked
            if extras.isEmpty {
                guard addition == nil, ProcessInfo.processInfo.systemUptime <= read.deadline else { return nil }
                if !direct && !linked { return .unchanged }
                guard direct != linked else { return nil }
                return direct ? .direct : .linked
            }
            guard extras.count == 1, !direct, !linked else { return nil }
            let next = try added(extras[0], read)
            guard addition == nil || addition == next, ProcessInfo.processInfo.systemUptime <= read.deadline
                else { return nil }
            addition = next
            return next.effect
        } catch { return nil }
    }
}
