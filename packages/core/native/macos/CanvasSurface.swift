import AppKit

/// Compile inside a cooperating app. Bind one custom view to one instruction.
/// Its renderer must provide the entire window in tightly packed top-left
/// BGRA8, exactly one pixel per point, including the noninteractive title band.
/// Use only views whose mouse handlers finish synchronously without tracking
/// the system pointer or ordering a window. Invalidate on grant or epoch loss.
@MainActor final class FreediveCanvasSurface: NSObject {
    struct Frame {
        let seq: Int
        let at: UInt64
        let pixels: Data
    }

    struct Press: Decodable {
        let id: String
        let pid: Int32
        let number: Int
        let window, epoch: String
        let seq: Int
        let at: String
        let width, height: Int
        let x, y: Double
    }

    enum Verdict { case sent, expired, refused }

    private weak var owner: NSWindow?
    private weak var content: NSView?
    private weak var surface: NSView?
    private let token, epoch, title: String
    private let number, width, height: Int
    private let frame, bounds, placement: NSRect
    private let key: Bool
    private var latest: Frame?
    private var sequence = 0
    private var busy = false
    private var spent = false
    private var revoked = false

    init?(view: NSView, token: String, epoch: String) {
        guard let window = view.window, let root = window.contentView,
              !token.isEmpty, !epoch.isEmpty, !window.title.isEmpty,
              let w = Int(exactly:window.frame.width), let h = Int(exactly:window.frame.height),
              (17...16384).contains(w), (53...16384).contains(h), w*h <= 4096*2160
        else { return nil }
        self.token = token
        self.epoch = epoch
        owner = window
        surface = view
        content = root
        title = window.title
        number = window.windowNumber
        width = w
        height = h
        frame = window.frame
        bounds = view.bounds
        placement = view.convert(view.bounds, to:nil)
        key = window.isKeyWindow
        super.init()
        guard current() else { return nil }
        for name in [NSWindow.willCloseNotification, NSWindow.didMoveNotification,
                     NSWindow.didResizeNotification, NSWindow.willBeginSheetNotification,
                     NSWindow.willMiniaturizeNotification, NSWindow.didChangeScreenNotification,
                     NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            NotificationCenter.default.addObserver(self, selector:#selector(changed(_:)), name:name, object:window)
        }
    }

    @objc private func changed(_ notification: Notification) { invalidate() }

    func invalidate() {
        revoked = true
        latest = nil
        NotificationCenter.default.removeObserver(self)
    }

    private func current() -> Bool {
        guard !revoked, let window = owner, let root = content, let view = surface,
              number > 0, window.windowNumber == number, window.contentView === root,
              view.window === window, view === root || view.isDescendant(of:root),
              !view.isHiddenOrHasHiddenAncestor, view.bounds == bounds,
              view.convert(bounds, to:nil) == placement, window.frame == frame, window.title == title,
              window.isVisible, !window.isMiniaturized, !window.inLiveResize,
              NSApp.modalWindow == nil, window.attachedSheet == nil, window.sheetParent == nil,
              window.childWindows?.isEmpty != false, window.isKeyWindow == key,
              key ? NSApp.isActive : (!window.canBecomeKey && !window.canBecomeMain)
        else { return false }
        return !revoked
    }

    func capture(render: () -> Data?) -> Frame? {
        guard !busy, !revoked else { invalidate(); return nil }
        busy = true
        defer { busy = false }
        latest = nil
        guard current(), sequence < Int.max else { invalidate(); return nil }
        let at = DispatchTime.now().uptimeNanoseconds
        guard let bytes = render(), bytes.count == width*height*4, current()
        else { invalidate(); return nil }
        sequence += 1
        // Renderers may reuse mutable backing stores for the next frame.
        let result = Frame(seq:sequence, at:at, pixels:bytes.withUnsafeBytes { Data($0) })
        if !spent { latest = result }
        return result
    }

    private func hits(_ point: NSPoint) -> Bool {
        guard let root = content, let view = surface,
              view.visibleRect.contains(view.convert(point, from:nil)) else { return false }
        let inParent = root.superview?.convert(point, from:nil) ?? point
        return root.hitTest(inParent) === view
    }

    /// The host must synchronously match the exact approved request (including
    /// ID and location) and check the live grant each time authorized is called.
    /// Only the SDK's private transport may supply requests. A sent pair alone
    /// cannot prove a mouse callback or effect. Use fresh frames for readback.
    func press(_ request: Press, authorized: () -> Bool, render: () -> Data?) -> Verdict {
        guard !busy else { invalidate(); return .refused }
        guard !spent else { return .refused }
        spent = true
        busy = true
        defer { busy = false }
        let saved = latest
        latest = nil
        guard let window = owner, let saved, current(), !request.id.isEmpty,
              request.pid == getpid(), request.number == number, request.window == token,
              request.epoch == epoch, request.seq == saved.seq, request.at == String(saved.at),
              request.width == width, request.height == height,
              request.x.isFinite, request.y.isFinite,
              request.x >= 8, request.x < Double(width-8),
              request.y >= 44, request.y < Double(height-8) else { return .refused }
        let point = NSPoint(x:request.x, y:Double(height)-request.y)
        func fresh() -> Bool {
            let now = DispatchTime.now().uptimeNanoseconds
            return now >= saved.at && now - saved.at <= 120_000_000
        }
        func event(_ type: NSEvent.EventType) -> NSEvent? {
            NSEvent.mouseEvent(with:type, location:point, modifierFlags:[],
                timestamp:ProcessInfo.processInfo.systemUptime, windowNumber:number,
                context:nil, eventNumber:type == .leftMouseDown ? 1 : 2, clickCount:1,
                pressure:type == .leftMouseDown ? 1 : 0)
        }
        guard fresh() else { return .expired }
        guard authorized(), current(), hits(point), !revoked,
              let down = event(.leftMouseDown), let up = event(.leftMouseUp),
              down.window === window, up.window === window,
              render() == saved.pixels, authorized(), current(), hits(point), !revoked
        else { return .refused }
        guard fresh() else { return .expired }
        window.sendEvent(down)
        // The down handler can synchronously replace the view or close the window.
        guard current(), hits(point), !revoked, up.window === window else { return .refused }
        window.sendEvent(up)
        return .sent
    }
}
