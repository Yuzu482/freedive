#if FREEDIVE_SWITCH
import AppKit
import ApplicationServices

private struct SwitchRequest: Decodable {
    struct Source: Decodable {
        let pid: pid_t
        let launched: Double
        let window_id: UInt32
        let bundle: String
        let title: String
    }
    let source: Source
    let bundle: String
    let title: String
}

private func titled(_ window: AXUIElement, _ title: String) -> Bool {
    var raw: CFTypeRef?
    return AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &raw) == .success &&
        raw as? String == title
}

// Never launch, raise a different document, or guess between identical titles.
private func uniqueWindow(_ pid: pid_t, title: String) -> UInt32? {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.12)
    var raw: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &raw) == .success,
          let all = raw as? [AXUIElement], all.count <= 64,
          let window = readFocus(pid), titled(window, title),
          all.filter({ titled($0, title) }).count == 1,
          all.contains(where: { CFEqual($0, window) }) else { return nil }
    return windowID(window, pid: pid)
}

func switchWindow() {
    guard let line = readLine(), let request = try? JSONDecoder().decode(SwitchRequest.self, from: Data(line.utf8)),
          request.source.bundle != request.bundle, AXIsProcessTrusted(), consoleAvailable() else { exit(64) }
    let source = request.source
    let candidates = NSRunningApplication.runningApplications(withBundleIdentifier: request.bundle)
    guard candidates.count == 1, let dest = candidates.first, dest.activationPolicy == .regular,
          dest.bundleIdentifier == request.bundle, !dest.isHidden, let name = dest.localizedName else { exit(66) }
    let pid = dest.processIdentifier, launched = startTime(pid)
    guard launched > 0, let id = uniqueWindow(pid, title: request.title),
          let old = readFocus(source.pid), titled(old, source.title), windowID(old, pid: source.pid) == source.window_id,
          startTime(source.pid) == source.launched, startTime(pid) == launched, !dest.isTerminated,
          consoleAvailable(), let front = workspace.frontmostApplication,
          front.bundleIdentifier == source.bundle, front.processIdentifier == source.pid,
          dest.activate(options: []) else { exit(67) }
    for _ in 0..<40 {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.025))
        guard consoleAvailable(), let app = workspace.frontmostApplication else { exit(68) }
        if app.isEqual(front) { continue }
        guard app.isEqual(dest), startTime(pid) == launched, uniqueWindow(pid, title: request.title) == id,
              workspace.frontmostApplication?.isEqual(dest) == true else { exit(69) }
        let row = CurrentWindow(pid: pid, window_id: id, name: name, bundle: request.bundle,
                                title: request.title, launched: launched)
        FileHandle.standardOutput.write(try! JSONEncoder().encode(row))
        return
    }
    exit(70)
}
#endif
