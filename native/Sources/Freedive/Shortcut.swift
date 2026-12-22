import Carbon
import Dispatch

@MainActor
final class Shortcut {
    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var onPress: (() -> Void)?

    func register(_ name: String, onPress: @escaping () -> Void) -> Bool {
        let keys = ["Option+Space": optionKey,
                    "Control+Option+Space": controlKey | optionKey,
                    "Option+Shift+Space": optionKey | shiftKey]
        guard let modifiers = keys[name] else { return false }
        self.onPress = onPress
        var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard),
                                  eventKind: UInt32(kEventHotKeyPressed))
        let target = GetApplicationEventTarget()
        guard InstallEventHandler(target, { _, _, context in
            guard let context else { return OSStatus(eventNotHandledErr) }
            let shortcut = Unmanaged<Shortcut>.fromOpaque(context).takeUnretainedValue()
            DispatchQueue.main.async { shortcut.onPress?() }
            return noErr
        }, 1, &event, Unmanaged.passUnretained(self).toOpaque(), &handler) == noErr else { return false }
        return RegisterEventHotKey(UInt32(kVK_Space), UInt32(modifiers),
                                   EventHotKeyID(signature: 0x46524456, id: 1),
                                   target, 0, &hotKey) == noErr
    }

    func unregister() {
        if let hotKey { UnregisterEventHotKey(hotKey) }
        if let handler { RemoveEventHandler(handler) }
        hotKey = nil
        handler = nil
        onPress = nil
    }
}
