import AppKit

struct Layout {
    static let size = NSSize(width: 300, height: 56)
    let overlay: NSPoint
    let controls: NSPoint

    @MainActor
    init?() {
        let mouse = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) ?? NSScreen.main
        else { return nil }
        let visible = screen.visibleFrame
        let scale = screen.backingScaleFactor
        let x = ((visible.midX - Self.size.width / 2) * scale).rounded() / scale
        let y = visible.minY + 20
        overlay = NSPoint(x: x, y: y)
        controls = NSPoint(x: x + 216, y: y + 12)
    }
}
