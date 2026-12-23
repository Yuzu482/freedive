import Carbon
import Dispatch
import Foundation

// Carbon accepts multiple nonexclusive registrations. Only one Freedive
// panel should wake per shortcut, even across different CLI or NEXT homes.
// Reserve a name in the login session without taking an exclusive system
// hotkey. No run loop source is attached and no messages are exchanged.
final class ShortcutClaim {
    private let port: CFMessagePort

    init?(_ key: String) {
        let name = "io.github.yuzu482.freedive.shortcut.\(key)" as CFString
        var reused: DarwinBoolean = false
        guard let port = CFMessagePortCreateLocal(nil, name, { _, _, _, _ in nil }, nil, &reused),
              !reused.boolValue else { return nil }
        self.port = port
    }

    deinit { CFMessagePortInvalidate(port) }
}

@MainActor
final class Shortcut {
    private var claim: ShortcutClaim?
    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var onPress: (() -> Void)?

    func register(_ name: String, onPress: @escaping () -> Void) -> Bool {
        let keys = ["Option+Space": optionKey,
                    "Control+Option+Space": controlKey | optionKey,
                    "Option+Shift+Space": optionKey | shiftKey]
        guard let modifiers = keys[name], claim == nil,
              let lease = ShortcutClaim(name) else { return false }
        claim = lease
        self.onPress = onPress
        var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard),
                                  eventKind: UInt32(kEventHotKeyPressed))
        let target = GetApplicationEventTarget()
        guard InstallEventHandler(target, { _, _, context in
            guard let context else { return OSStatus(eventNotHandledErr) }
            let shortcut = Unmanaged<Shortcut>.fromOpaque(context).takeUnretainedValue()
            DispatchQueue.main.async { shortcut.onPress?() }
            return noErr
        }, 1, &event, Unmanaged.passUnretained(self).toOpaque(), &handler) == noErr,
        RegisterEventHotKey(UInt32(kVK_Space), UInt32(modifiers),
                            EventHotKeyID(signature: 0x46524456, id: 1),
                            target, 0, &hotKey) == noErr else {
            unregister()
            return false
        }
        return true
    }

    func unregister() {
        if let hotKey { UnregisterEventHotKey(hotKey) }
        if let handler { RemoveEventHandler(handler) }
        hotKey = nil
        handler = nil
        onPress = nil
        claim = nil
    }
}
