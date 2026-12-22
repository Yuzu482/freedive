#if FREEDIVE_AX_FLOW
import Foundation
import ApplicationServices

struct FlowRelease: Decodable { let releaseFlow: UUID }
struct FlowCheck: Decodable {
    enum Kind: String, Decodable { case button, draft, open, close }
    enum Phase: String, Decodable { case before, confirm, sample, apply, after }
    struct Step: Decodable, Equatable {
        let kind: Kind
        let label: String
        let marker: String?
        let checked: Bool?
        let sheet: String?
        let text: String?
    }
    struct Frame: Decodable {
        let label: String
        let x: Double
        let y: Double
        let w: Double
        let h: Double
    }
    let index: Int
    let flowKey: UUID
    let steps: [Step]
    let completed: Int
    let phase: Phase
    let frames: [Frame]?
    let ref: UUID?

    var valid: Bool {
        guard (2...3).contains(steps.count), (0...steps.count).contains(completed),
              (ref != nil) == (phase == .apply),
              (frames == nil) == (phase == .apply || phase == .sample),
              steps.filter({ $0.kind == .draft }).count <= 1 else { return false }
        let keys = steps.map(\.label) + steps.compactMap(\.marker)
        guard Set(keys).count == keys.count, keys.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 256 }) else { return false }
        for (i, step) in steps.enumerated() {
            let flag = step.kind == .button || step.kind == .close
            let layer = step.kind == .open || step.kind == .close
            guard flag == (step.marker != nil), flag == (step.checked != nil),
                  layer == (step.sheet != nil), step.sheet?.isEmpty != true,
                  (step.kind == .draft) == (step.text != nil) else { return false }
            switch step.kind {
            case .draft:
                guard let text = step.text, !text.isEmpty, text.utf16.count <= 256,
                      text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil else { return false }
            case .open:
                guard i == steps.count - 2, steps[i+1].kind == .close,
                      steps[i+1].sheet == step.sheet else { return false }
            case .close:
                guard i == steps.count - 1, steps[i-1].kind == .open else { return false }
            case .button: break
            }
        }
        return true
    }
}

// One sealed, short-lived plan on the same serial AX queue as the observer.
// Identities never leave the process. No keyboard, activation or coordinate path.
final class FlowTracking {
    private struct Pin {
        let element: AXUIElement
        let identifier: String?
        let rect: CGRect
        func matches(_ other: Pin) -> Bool {
            CFEqual(element, other.element) && identifier == other.identifier && rect == other.rect
        }
    }
    private struct State {
        let key: UUID
        let index: Int
        let generation: UInt64
        let window: AXUIElement
        let steps: [FlowCheck.Step]
        var pins: [String: Pin] = [:]
        var sheet: Pin?
        var verified = 0
        var confirmations = 0
        var issued = 0
        var sampled = 0
        var used = Set<UUID>()
        var failed = false
    }
    private var state: State?
    func forget(_ key: UUID) {
        if state?.key == key { state = nil }
    }

    private func read(_ element: AXUIElement, _ attr: String) -> CFTypeRef? {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attr as CFString, &raw) == .success else { return nil }
        return raw
    }
    private func label(_ element: AXUIElement) -> String? {
        let title = read(element, kAXTitleAttribute) as? String
        return title?.isEmpty == false ? title : read(element, kAXDescriptionAttribute) as? String
    }
    private func pin(_ element: AXUIElement, _ frame: FlowCheck.Frame?) -> Pin? {
        var point = CGPoint.zero, size = CGSize.zero
        guard let pos = read(element, kAXPositionAttribute), CFGetTypeID(pos) == AXValueGetTypeID(),
              let dim = read(element, kAXSizeAttribute), CFGetTypeID(dim) == AXValueGetTypeID(),
              AXValueGetValue(pos as! AXValue, .cgPoint, &point), AXValueGetValue(dim as! AXValue, .cgSize, &size),
              point.x.isFinite, point.y.isFinite, size.width.isFinite, size.height.isFinite,
              size.width > 0, size.height > 0 else { return nil }
        if let f = frame {
            guard abs(point.x - f.x) <= 1, abs(point.y - f.y) <= 1,
                  abs(size.width - f.w) <= 1, abs(size.height - f.h) <= 1 else { return nil }
        }
        return Pin(element: element, identifier: read(element, kAXIdentifierAttribute) as? String,
                   rect: CGRect(origin: point, size: size))
    }

    private func matches(_ element: AXUIElement, _ step: FlowCheck.Step, done: Bool, marker: Bool) -> Bool {
        guard read(element, kAXEnabledAttribute) as? Bool == true,
              let role = read(element, kAXRoleAttribute) as? String else { return false }
        if marker {
            guard role == kAXCheckBoxRole, let flag = step.checked,
                  let value = read(element, kAXValueAttribute) as? NSNumber else { return false }
            return value.doubleValue == (done == flag ? 1 : 0)
        }
        if step.kind == .draft {
            var settable = DarwinBoolean(false)
            var subrole: CFTypeRef?
            let status = AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subrole)
            guard role == kAXTextFieldRole, let literal = step.text,
                  status == .attributeUnsupported || status == .noValue,
                  let value = read(element, kAXValueAttribute) as? String,
                  value.utf8.elementsEqual((done ? literal : "").utf8),
                  AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success
                else { return false }
            return settable.boolValue
        }
        var actions: CFArray?
        return role == kAXButtonRole && AXUIElementCopyActionNames(element, &actions) == .success &&
            (actions as? [String])?.contains(kAXPressAction) == true
    }

    private typealias Spec = (step: FlowCheck.Step, done: Bool, marker: Bool)
    private func verify(_ q: FlowCheck, _ s: inout State) -> Bool {
        let start = ProcessInfo.processInfo.systemUptime
        let opening = q.completed > 0 && s.steps[q.completed-1].kind == .open
        let close = s.steps.last.flatMap { $0.kind == .close ? $0 : nil }
        var targets = [String: Spec]()
        for (i, step) in s.steps.enumerated() {
            if step.kind != .close || opening { targets[step.label] = (step, i < q.completed, false) }
            if let flag = step.marker { targets[flag] = (step, i < q.completed, true) }
        }
        if let frames = q.frames {
            guard frames.count == targets.count, Set(frames.map(\.label)) == Set(targets.keys) else { return false }
        }
        func prove(_ element: AXUIElement, _ key: String, _ spec: Spec, _ previous: State) -> Pin? {
            guard let owner = read(element, kAXWindowAttribute), CFEqual(owner, previous.window),
                  label(element) == key, matches(element, spec.step, done: spec.done, marker: spec.marker),
                  let current = pin(element, q.frames?.first { $0.label == key }) else { return nil }
            if let old = previous.pins[key] {
                guard old.matches(current) else { return nil }
            } else if !previous.pins.isEmpty && key != close?.label { return nil }
            return current
        }
        // A notification can lead to a small read of just the pinned controls.
        // Entering/leaving a sheet, each approval, each write and every
        // NEXT readback additionally require an independent topology check.
        if q.phase == .sample && !opening && s.sheet == nil && targets.count == s.pins.count {
            for (key, spec) in targets {
                guard let old = s.pins[key], prove(old.element, key, spec, s) != nil else { return false }
            }
            return ProcessInfo.processInfo.systemUptime - start < 0.35
        }

        var stack = [(s.window, false)]
        var found = [String: Pin]()
        var sheet: Pin?
        var budget = 160
        while let (element, inside) = stack.popLast() {
            budget -= 1
            guard budget >= 0, ProcessInfo.processInfo.systemUptime - start < 0.35 else { return false }
            AXUIElementSetMessagingTimeout(element, 0.05)
            guard let role = read(element, kAXRoleAttribute) as? String,
                  !["AXMenu","AXMenuBar","AXPopover","AXDrawer","AXDialog","AXWebArea"].contains(role),
                  !(role == kAXWindowRole && !CFEqual(element, s.window)) else { return false }
            let isSheet = role == kAXSheetRole
            if isSheet {
                guard opening, !inside, sheet == nil, let close, label(element) == close.sheet,
                      let layer = pin(element, nil), s.sheet?.matches(layer) != false else { return false }
                sheet = layer
            } else if read(element, kAXModalAttribute) as? Bool == true { return false }
            if [kAXButtonRole, kAXCheckBoxRole, kAXTextFieldRole].contains(role), let key = label(element) {
                if key == close?.label && !opening { return false }
                if let spec = targets[key] {
                    guard inside == (key == close?.label), found[key] == nil,
                          let current = prove(element, key, spec, s) else { return false }
                    found[key] = current
                }
            }
            var raw: CFTypeRef?
            switch AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &raw) {
            case .success:
                guard let children = raw as? [AXUIElement], children.count + stack.count <= budget else { return false }
                stack += children.map { ($0, inside || isSheet) }
            case .attributeUnsupported, .noValue: break
            default: return false
            }
        }
        guard opening == (sheet != nil), found.count == targets.count,
              ProcessInfo.processInfo.systemUptime - start < 0.4 else { return false }
        s.pins = found
        s.sheet = sheet
        return true
    }

    func check(_ q: FlowCheck, window: AXUIElement, generation: UInt64, authorize: () -> Bool) -> Bool {
        guard q.valid else { return false }
        let n = q.completed
        if state == nil {
            guard q.phase == .before && n == 0 else { return false }
            state = State(key: q.flowKey, index: q.index, generation: generation, window: window, steps: q.steps)
        }
        guard var s = state, !s.failed, s.key == q.flowKey, s.index == q.index, s.generation == generation,
              CFEqual(s.window, window), s.steps == q.steps else { return false }
        switch q.phase {
        case .before:
            guard n == s.verified, s.issued == n, n < s.steps.count, s.confirmations == 0,
                  verify(q, &s) else { return false }
            s.issued += 1
        case .confirm:
            guard s.issued == n+1, s.verified == n, s.confirmations < 2, verify(q, &s) else { return false }
            s.confirmations += 1
        case .sample, .after:
            guard n == s.issued, n > s.verified, s.confirmations == 2, verify(q, &s) else { return false }
            if q.phase == .after {
                s.verified = n
                s.confirmations = 0
            } else { s.sampled = n }
        case .apply:
            guard s.confirmations == 2, n == s.issued, n > s.verified, n < s.steps.count,
                  s.sampled == n, let ref = q.ref, s.used.insert(ref).inserted else { return false }
            // Even a timeout with an uncertain outcome permanently consumes
            // this admission. Never issue a second mutation on that path.
            state?.failed = true
            let step = s.steps[n]
            guard verify(q, &s), let target = s.pins[step.label]?.element,
                  matches(target, step, done: false, marker: false), authorize() else { return false }
            s.issued += 1
            AXUIElementSetMessagingTimeout(target, 0.4)
            defer { AXUIElementSetMessagingTimeout(target, 0.05) }
            let outcome: AXError
            if step.kind == .draft, let text = step.text {
                outcome = AXUIElementSetAttributeValue(target, kAXValueAttribute as CFString, text as CFString)
            } else {
                outcome = AXUIElementPerformAction(target, kAXPressAction as CFString)
            }
            guard outcome == .success else { return false }
        }
        state = s
        return true
    }
}
#endif
