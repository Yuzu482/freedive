import AppKit
import ScreenCaptureKit
import CoreMedia

// Single-window, local-only transport. Frames are tightly packed BGRA, no cursor or audio.
struct Tile: Encodable {
    let x, y, w, h: Int
    let data: Data
}
struct Packet: Encodable {
    let seq, width, height: Int
    let tiles: [Tile]
}

final class Output: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "freedive.frames")
    private var previous = Data()
    private var pending: Data?
    private var sent = 0
    private var waiting = false
    let width, height: Int

    init(_ w: Int, _ h: Int) { width = w; height = h }

    func stream(_ stream: SCStream, didStopWithError error: Error) { exit(3) }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]])?.first,
              let status = info[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let buffer = sample.imageBuffer else { return }
        guard CVPixelBufferGetWidth(buffer) == width, CVPixelBufferGetHeight(buffer) == height,
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { exit(4) }
        var frame = Data(count: width * height * 4)
        let strideBytes = CVPixelBufferGetBytesPerRow(buffer)
        let base = CVPixelBufferGetBaseAddress(buffer)!
        frame.withUnsafeMutableBytes { dest in
            for y in 0..<height {
                memcpy(dest.baseAddress! + y * width * 4, base + y * strideBytes, width * 4)
            }
        }
        CVPixelBufferUnlockBaseAddress(buffer, .readOnly)
        if waiting { pending = frame } else { send(frame) }
    }

    func acknowledge() {
        guard waiting else { return }
        waiting = false
        if let frame = pending {
            pending = nil
            send(frame)
        }
    }

    // Always compare to the last delivered frame, including after coalescing.
    private func send(_ frame: Data) {
        var tiles: [Tile] = []
        frame.withUnsafeBytes { src in
            previous.withUnsafeBytes { old in
                for y in stride(from: 0, to: height, by: 64) {
                    for x in stride(from: 0, to: width, by: 64) {
                        let w = min(width - x, 64), h = min(height - y, 64)
                        let start = (y * width + x) * 4
                        let changed = old.isEmpty || (0..<h).contains { row in
                            let offset = start + row * width * 4
                            return memcmp(src.baseAddress! + offset, old.baseAddress! + offset, w * 4) != 0
                        }
                        if !changed { continue }
                        var data = Data(count: w * h * 4)
                        data.withUnsafeMutableBytes { dst in
                            for row in 0..<h {
                                memcpy(dst.baseAddress! + row * w * 4,
                                       src.baseAddress! + start + row * width * 4, w * 4)
                            }
                        }
                        tiles.append(Tile(x: x, y: y, w: w, h: h, data: data))
                    }
                }
            }
        }
        guard !tiles.isEmpty else { return }
        previous = frame
        waiting = true
        sent += 1
        do {
            let encoder = JSONEncoder()
            encoder.outputFormatting = .withoutEscapingSlashes
            var bytes = try encoder.encode(Packet(seq: sent, width: width, height: height, tiles: tiles))
            bytes.append(10)
            try FileHandle.standardOutput.write(contentsOf: bytes)
        } catch { exit(5) }
    }
}

let args = CommandLine.arguments
guard args.count == 4, let pid = Int32(args[1]), pid > 0,
      let id = UInt32(args[2]), id > 0, let fps = Int32(args[3]), (1...30).contains(fps) else { exit(1) }
signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
guard CGPreflightScreenCaptureAccess() else { exit(2) }
var capture: SCStream?
Task {
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: { $0.windowID == id && $0.owningApplication?.processID == pid }),
              window.frame.width > 0, window.frame.height > 0 else { exit(2) }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        let scale = min(1, 1280 / window.frame.width, 960 / window.frame.height)
        config.width = max(2, Int(window.frame.width * scale) / 2 * 2)
        config.height = max(2, Int(window.frame.height * scale) / 2 * 2)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = CMTime(value: 1, timescale: fps)
        config.showsCursor = false
        config.capturesAudio = false
        config.queueDepth = 3
        if #available(macOS 14, *) { config.ignoreShadowsSingleWindow = true }
        let output = Output(config.width, config.height)
        let stream = SCStream(filter: filter, configuration: config, delegate: output)
        capture = stream
        try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: output.queue)
        try await stream.startCapture()
        DispatchQueue.global().async {
            while let line = readLine(), line == "ack" {
                output.queue.async { output.acknowledge() }
            }
            exit(0)
        }
    } catch { exit(3) }
}
app.run()
