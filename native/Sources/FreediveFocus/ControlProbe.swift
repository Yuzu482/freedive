import AppKit
import ApplicationServices
import PresenceCore

struct Probe: Decodable, Equatable {
    let id: String
    let index: Int
    let role: String
    let label: String
    let checked: Bool?
    let verify: Bool
    let watch: Bool?
    let button: ButtonPlan?
    let layer: String?
}

#if FREEDIVE_BUTTON_STEP
struct ButtonStepRequest: Decodable {
    enum Phase: String, Decodable { case prepare, press, confirm }
    let buttonStep: Phase
    let id: String
    let ref: String
    let label: String
    let checked: Bool
    let effect: String
}
#endif

struct CheckSample: Decodable {
    let sample: String
    let index: Int
    let forget: Bool
    let button: Int?
}

// Confined to the serial AX queue. No text values or handles cross the pipe.
final class ControlProbe {
    private let requireNativeAction: Bool
    init(requireNativeAction: Bool = false) { self.requireNativeAction = requireNativeAction }

    // The panel has no fallback to blind typing or coordinate clicks.
    private func nativeAction(_ control: AXUIElement, role: String) -> Bool {
        if role == kAXTextFieldRole {
            var settable = DarwinBoolean(false)
            var subrole: CFTypeRef?
            let status = AXUIElementCopyAttributeValue(control, kAXSubroleAttribute as CFString, &subrole)
            guard status == .attributeUnsupported || status == .noValue,
                  AXUIElementIsAttributeSettable(control, kAXValueAttribute as CFString, &settable) == .success
                else { return false }
            return settable.boolValue
        }
        var actions: CFArray?
        return [kAXButtonRole,kAXCheckBoxRole,"AXMenuItem","AXMenuButton","AXPopUpButton"].contains(role) &&
            AXUIElementCopyActionNames(control, &actions) == .success &&
            (actions as? [String])?.contains(kAXPressAction) == true
    }

    private var pin: (Probe, AXUIElement, AXUIElement)?
    private func inScrollArea(_ element: AXUIElement, window: AXUIElement) -> Bool {
        var parent = element
        for _ in 0..<32 {
            guard let ref = attribute(parent, kAXParentAttribute), CFGetTypeID(ref) == AXUIElementGetTypeID() else { return false }
            parent = ref as! AXUIElement
            if CFEqual(parent,window) { return false }
            if attribute(parent,kAXRoleAttribute) as? String == "AXScrollArea" {
                func rect(_ row: AXUIElement) -> CGRect? {
                    var pos = CGPoint.zero, size = CGSize.zero
                    guard let a = attribute(row,kAXPositionAttribute), CFGetTypeID(a) == AXValueGetTypeID(),
                          let b = attribute(row,kAXSizeAttribute), CFGetTypeID(b) == AXValueGetTypeID(),
                          AXValueGetValue(a as! AXValue,.cgPoint,&pos), AXValueGetValue(b as! AXValue,.cgSize,&size)
                          else { return nil }
                    return CGRect(origin:pos,size:size)
                }
                guard let outer = rect(parent), let inner = rect(element) else {return false}
                return !inner.isEmpty && outer.contains(inner)
            }
        }
        return false
    }
    private var button: ButtonProbe?
    private var watched: (budget: CheckboxSampleBudget, label: String, window: AXUIElement, control: AXUIElement)?
    private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
        var result: CFTypeRef?
        AXUIElementSetMessagingTimeout(element, 0.05)
        guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else { return nil }
        return result
    }
    func check(_ query: Probe, target: Target, generation: UInt64) -> Bool {
        let previous = pin, pending = button
        pin = nil
        button = nil
        watched = nil
        let app = AXUIElementCreateApplication(target.pid)
        guard let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement],
              let window = windows.first(where: { windowID($0, pid: target.pid) == target.windowID }),
              target.windowID != nil, attribute(window, kAXTitleAttribute) as? String == target.title else { return false }
        var stack: [(AXUIElement,String?)] = [(window,nil)]
        var layerCount = 0
        var match: AXUIElement?
        var budget = 160
        while let (element, ancestor) = stack.popLast() {
            budget -= 1
            guard budget >= 0 else { return false }
            let role = attribute(element, kAXRoleAttribute) as? String
            var context = ancestor
            if let role, ["AXSheet","AXDialog","AXPopover","AXMenu"].contains(role) {
                layerCount += 1
                context = role == "AXMenu" ? "menu" : "dialog"
            }
            if role == query.role {
                let title = attribute(element, kAXTitleAttribute) as? String
                let label = title?.isEmpty == false ? title : attribute(element, kAXDescriptionAttribute) as? String
                if label == query.label {
                    // AppKit can wrap an AXMenuItem in an inert namesake.
                    // Ignore only a one-child wrapper with no native actions.
                    var actions: CFArray?
                    let wrapper = query.layer == "menu" && role == "AXMenuItem" &&
                        AXUIElementCopyActionNames(element,&actions) == .success &&
                        (actions as? [String])?.isEmpty == true
                    if wrapper {
                        guard let children = attribute(element,kAXChildrenAttribute) as? [AXUIElement],
                              children.count == 1, attribute(children[0],kAXRoleAttribute) as? String == role,
                              attribute(children[0],kAXTitleAttribute) as? String == label else {return false}
                    } else {
                        guard match == nil else {return false}
                        if query.layer == "window" {
                            guard windows.count == 1, ancestor == nil else {return false}
                        } else if query.layer == "scroll" {
                            guard ancestor == nil, inScrollArea(element,window:window) else {return false}
                        } else if let layer = query.layer, layer != ancestor {return false}
                        match = element
                    }
                }
            }
            if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
                guard children.count + stack.count <= budget else { return false }
                stack += children.map { ($0,context) }
            }
        }
        guard query.layer == nil || layerCount == (query.layer == "scroll" || query.layer == "window" ? 0 : 1), let control = match, attribute(control, kAXEnabledAttribute) as? Bool == true else { return false }
        if requireNativeAction && !["AXScrollArea","AXList","AXTable","AXTextArea"].contains(query.role)
            && !nativeAction(control, role: query.role) { return false }
        if let checked = query.checked {
            guard query.role == kAXCheckBoxRole,
                  (attribute(control, kAXValueAttribute) as? NSNumber)?.doubleValue == (checked ? 1 : 0) else { return false }
        } else if query.role == kAXCheckBoxRole { return false }
        if [kAXTextFieldRole, kAXTextAreaRole, "AXSearchField"].contains(query.role) {
            guard attribute(control, kAXSubroleAttribute) as? String != kAXSecureTextFieldSubrole,
                  attribute(control, kAXValueAttribute) as? String == "" else { return false }
        }
        if !query.verify {
            pin = (query, window, control)
            if requireNativeAction && query.button != nil {
                button = ButtonProbe(query, generation: generation, target: target, window: window, control: control)
            }
            return true
        }
        guard let (prior, oldWindow, oldControl) = previous else { return false }
        let same = prior.layer == query.layer && prior.id == query.id && prior.index == query.index && prior.role == query.role &&
            prior.label == query.label && prior.checked == query.checked &&
            CFEqual(window, oldWindow) && CFEqual(control, oldControl)
        if same, pending?.arm(query, generation: generation, target: target) == true { button = pending }
        if same, prior.watch == true, query.watch == true, query.role == kAXCheckBoxRole, let old = query.checked {
            let budget = CheckboxSampleBudget(id: query.id, index: query.index, generation: generation,
                                              before: old, start: ProcessInfo.processInfo.systemUptime)
            watched = (budget, query.label, window, control)
        }
        return same
    }

    func sampleButton(_ request: CheckSample, generation: UInt64, target: Target,
                      revision: UInt64 = 0) -> ButtonChange? {
        let effect = button?.sample(request, target: target, generation: generation)
#if FREEDIVE_BUTTON_STEP
        button?.record(effect, revision: revision)
#endif
        return effect
    }

#if FREEDIVE_BUTTON_STEP
    func step(_ request: ButtonStepRequest, generation: UInt64, revision: UInt64,
              window: AXUIElement, authorize: () -> Bool) -> Bool {
        requireNativeAction && button?.step(request, generation: generation, revision: revision,
                                            in: window, authorize: authorize) == true
    }
#endif

    func forget(_ id: String) {
        if pin?.0.id == id && pin?.0.button != nil { pin = nil }
        if button?.id == id { button = nil }
        if watched?.budget.id == id { watched = nil }
    }

    // A provisional hint only. Reuse the exact pinned element, never walk the tree,
    // focus a control or obtain a new NEXT token while the write is outstanding.
    func changed(_ request: CheckSample, generation: UInt64, target: Target) -> Bool {
        guard watched?.budget.take(id: request.sample, index: request.index, generation: generation,
                                  now: ProcessInfo.processInfo.systemUptime) == true,
              let (budget, originalLabel, window, control) = watched,
              attribute(control, kAXRoleAttribute) as? String == kAXCheckBoxRole,
              let parent = attribute(control, kAXWindowAttribute), CFEqual(parent, window),
              attribute(window, kAXTitleAttribute) as? String == target.title else { return false }
        let title = attribute(control, kAXTitleAttribute) as? String
        let label = title?.isEmpty == false ? title : attribute(control, kAXDescriptionAttribute) as? String
        guard label == originalLabel, let value = attribute(control, kAXValueAttribute) as? NSNumber,
              budget.matches(value.doubleValue) else { return false }
        watched = nil
        return true
    }
}
