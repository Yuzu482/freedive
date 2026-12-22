import Foundation
import ApplicationServices

struct CheckboxCheck: Decodable {
    struct Box: Decodable {
        let label: String
        let checked: Bool
        let x: Double
        let y: Double
        let w: Double
        let h: Double
    }
    struct Local: Decodable {
        let completed: Int
        let press: Bool
        let ref: String?
    }
    let local: Local?
    let key: String
    let index: Int
    let start: Bool
    let boxes: [Box]
    let rebind: [String]?
    let coverage: Int?
}

struct CheckboxRelease: Decodable { let releaseCheckboxes: String }

// One short-lived set of identities on the serial AX queue. FreediveFocus
// is read-only. An explicitly built AX writer may also validate local calls.
final class CheckboxTracking {
    private struct Pins {
        let key: String
        let index: Int
        let generation: UInt64
        let window: AXUIElement
        let controls: [String: AXUIElement]
        let identifiers: [String: String]
        let labels: Set<String>?
        let initial: [CheckboxCheck.Box]
        let latest: [CheckboxCheck.Box]
    }
    private var pins: Pins?

    func forget(_ key: String) {
        if pins?.key == key { pins = nil }
    }

    private func read(_ element: AXUIElement, _ attr: String) -> CFTypeRef? {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attr as CFString, &raw) == .success else { return nil }
        return raw
    }

    private func matches(_ element: AXUIElement, _ box: CheckboxCheck.Box) -> Bool {
        var point = CGPoint.zero
        var size = CGSize.zero
        guard read(element, kAXEnabledAttribute) as? Bool == true,
              let value = read(element, kAXValueAttribute) as? NSNumber,
              value.doubleValue == (box.checked ? 1 : 0),
              let pos = read(element, kAXPositionAttribute), CFGetTypeID(pos) == AXValueGetTypeID(),
              let dim = read(element, kAXSizeAttribute), CFGetTypeID(dim) == AXValueGetTypeID(),
              AXValueGetValue(pos as! AXValue, .cgPoint, &point), AXValueGetValue(dim as! AXValue, .cgSize, &size),
              box.w > 0, box.h > 0 else { return false }
        // Compare the two current views, never pin a coordinate across steps.
        return abs(point.x - box.x) <= 1 && abs(point.y - box.y) <= 1 &&
            abs(size.width - box.w) <= 1 && abs(size.height - box.h) <= 1
    }

    func check(_ query: CheckboxCheck, window: AXUIElement, generation: UInt64) -> Bool {
        guard query.local == nil else { return false }
        return scan(query, window: window, generation: generation)
    }

    private func scan(_ query: CheckboxCheck, window: AXUIElement, generation: UInt64) -> Bool {
        let start = ProcessInfo.processInfo.systemUptime
        let old = pins
        guard UUID(uuidString: query.key) != nil, (2...3).contains(query.boxes.count),
              Set(query.boxes.map(\.label)).count == query.boxes.count else { return false }
        if query.start {
            guard old == nil else { return false }
        } else {
            guard let old, old.key == query.key, old.index == query.index,
                  old.generation == generation, CFEqual(window, old.window),
                  old.controls.count == query.boxes.count else { return false }
        }
        var stack = [window]
        var found = [String: AXUIElement]()
        var identifiers = [String: String]()
        var allLabels = Set<String>()
        var checkboxCount = 0
        var rebound = false
        var budget = 160
        while let element = stack.popLast() {
            budget -= 1
            guard budget >= 0 && ProcessInfo.processInfo.systemUptime - start < 0.35 else { return false }
            AXUIElementSetMessagingTimeout(element, 0.05)
            guard let role = read(element, kAXRoleAttribute) as? String else { return false }
            if query.local != nil {
                guard !["AXMenu","AXSheet","AXPopover","AXDrawer","AXDialog"].contains(role),
                      read(element, kAXModalAttribute) as? Bool != true else { return false }
            }
            if role == kAXCheckBoxRole {
                let title = read(element, kAXTitleAttribute) as? String
                let label = title?.isEmpty == false ? title : read(element, kAXDescriptionAttribute) as? String
                checkboxCount += 1
                if let label, !label.isEmpty { allLabels.insert(label) }
                if let box = query.boxes.first(where: { $0.label == label }) {
                    guard found[box.label] == nil, matches(element, box),
                          let owner = read(element, kAXWindowAttribute), CFEqual(owner, window) else { return false }
                    if let id = read(element, kAXIdentifierAttribute) as? String, !id.isEmpty {
                        identifiers[box.label] = id
                    }
                    if let old {
                        guard let prior = old.controls[box.label],
                              old.identifiers[box.label] == identifiers[box.label] else { return false }
                        if !CFEqual(prior, element) {
                            // The host must independently confirm a slot permutation.
                            // A second live namesake or an AX timeout is never sufficient.
                            var raw: CFTypeRef?
                            guard query.rebind?.contains(box.label) == true,
                                  AXUIElementCopyAttributeValue(prior, kAXRoleAttribute as CFString, &raw) == .invalidUIElement
                            else { return false }
                            rebound = true
                        }
                    }
                    found[box.label] = element
                }
            }
            var raw: CFTypeRef?
            switch AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &raw) {
            case .success:
                guard let children = raw as? [AXUIElement],
                      stack.count + children.count <= budget else { return false }
                stack += children
            case .attributeUnsupported, .noValue: break
            default: return false
            }
        }
        guard found.count == query.boxes.count, ProcessInfo.processInfo.systemUptime - start < 0.4 else { return false }
        guard rebound == (query.rebind != nil) else { return false }
        // NEXT can expose only its actionable projection. Never infer a
        // permutation when native AX also sees hidden/unnamed checkboxes.
        let covered = query.coverage == checkboxCount && checkboxCount == allLabels.count
        if query.local != nil { return covered && old?.labels == allLabels }
        if rebound && (!covered || old?.labels != allLabels) { return false }
        pins = Pins(key: query.key, index: query.index, generation: generation, window: window,
                    controls: found, identifiers: identifiers, labels: covered ? allLabels : nil,
                    initial: old?.initial ?? query.boxes, latest: query.boxes)
        return true
    }

#if FREEDIVE_EARLY_AX
    // Only the opt-in writer is compiled with this flag. Never export an
    // AX object, accept a caller-supplied handle or use coordinates to press.
    private var activeKey: String?
    private var lastIssued = 1
    private var used = Set<UUID>()
    func local(_ query: CheckboxCheck, window: AXUIElement, generation: UInt64,
               authorize: () -> Bool) -> Bool {
        guard let local = query.local, let pins, !query.start, query.rebind == nil,
              pins.generation == generation, pins.index == query.index, pins.key == query.key,
              CFEqual(window, pins.window), pins.initial.count == query.boxes.count,
              pins.labels != nil, (1...query.boxes.count).contains(local.completed) else { return false }
        if activeKey != query.key {
            activeKey = query.key
            lastIssued = 1
            used.removeAll()
        }
        // A late plan can miss the first receipt. Only a fresh verified NEXT
        // preflight can establish an additional non-local prefix.
        let previous = zip(pins.initial, pins.latest).prefix { old, last in
            old.label == last.label && old.checked != last.checked
        }.count
        lastIssued = max(lastIssued, previous + 1)
        guard local.completed == lastIssued else { return false }
        func same(_ i: Int) -> Bool {
            let box = query.boxes[i], old = pins.initial[i]
            guard let target = pins.controls[box.label], box.label == old.label,
                  box.checked == (i < local.completed ? !old.checked : old.checked),
                  box.x == old.x, box.y == old.y, box.w == old.w, box.h == old.h,
                  read(target, kAXRoleAttribute) as? String == kAXCheckBoxRole,
                  let owner = read(target, kAXWindowAttribute), CFEqual(owner, window),
                  matches(target, box) else { return false }
            let title = read(target, kAXTitleAttribute) as? String
            let label = title?.isEmpty == false ? title : read(target, kAXDescriptionAttribute) as? String
            let id = read(target, kAXIdentifierAttribute) as? String
            return label == box.label && (id?.isEmpty == false ? id : nil) == pins.identifiers[box.label]
        }
        // Notification fast path reads only the 2–3 pinned controls.
        guard query.boxes.indices.allSatisfy(same) else { return false }
        if !local.press { return local.ref == nil }
        guard let nonce = local.ref.flatMap(UUID.init(uuidString:)), used.insert(nonce).inserted,
              local.completed < query.boxes.count, let target = pins.controls[query.boxes[local.completed].label],
              scan(query, window: window, generation: generation) else { return false }
        var names: CFArray?
        guard AXUIElementCopyActionNames(target, &names) == .success,
              (names as? [String])?.contains(kAXPressAction) == true,
              query.boxes.indices.allSatisfy(same), authorize() else { return false }
        // AppKit can keep AXPress in performClick past the 50 ms attribute
        // timeout even after changing the value. Never retry a timeout.
        AXUIElementSetMessagingTimeout(target, 0.4)
        defer { AXUIElementSetMessagingTimeout(target, 0.05) }
        lastIssued += 1
        return AXUIElementPerformAction(target, kAXPressAction as CFString) == .success
    }
#endif
}
