import Foundation

// These counters describe complete samples seen by this process, not every refresh
// of the display. A packet can represent a gap even if its final pixels are unchanged.
struct FrameSource: Encodable {
    let epoch: String
    let sample: Int
    let displayUs: Int64?
    let coalesced, unchanged, breaks: Int
}

struct Tile: Encodable {
    let x, y, w, h: Int
    let data: Data
}

struct Packet: Encodable {
    let seq, width, height: Int
    let source: FrameSource
    let tiles: [Tile]
}

// Called on the capture queue. The offline fixture drives exactly the same queue
// policy and encoder without starting ScreenCaptureKit or asking for permission.
final class FrameSender {
    let width, height: Int
    private let epoch: String
    private var previous = Data()
    private var pending: (Data, Int64?)?
    private var waiting = false
    private var sent = 0, samples = 0, unchanged = 0
    private var coalesced = 0, lastCoalesced = 0, breaks = 0

    init(_ width: Int, _ height: Int, epoch: String = UUID().uuidString) {
        self.width = width
        self.height = height
        self.epoch = epoch
    }

    func interrupt() {
        // A pre-suspension sample is not evidence about the resumed window.
        if pending != nil { coalesced += 1; pending = nil }
        previous = Data()
        breaks += 1
    }

    func offer(_ frame: Data, displayUs: Int64?) -> Packet? {
        precondition(frame.count == width * height * 4)
        samples += 1
        if waiting {
            if pending != nil { coalesced += 1 }
            pending = (frame, displayUs)
            return nil
        }
        return encode(frame, displayUs)
    }

    func acknowledge() -> Packet? {
        guard waiting else { return nil }
        waiting = false
        guard let next = pending else { return nil }
        pending = nil
        return encode(next.0, next.1)
    }

    private func encode(_ frame: Data, _ displayUs: Int64?) -> Packet? {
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
        // A -> B -> A while awaiting ACK must not swallow all evidence of a gap.
        guard !tiles.isEmpty || coalesced != lastCoalesced else {
            unchanged += 1
            return nil
        }
        previous = frame
        waiting = true
        sent += 1
        lastCoalesced = coalesced
        let source = FrameSource(epoch: epoch, sample: samples, displayUs: displayUs,
                                 coalesced: coalesced, unchanged: unchanged, breaks: breaks)
        return Packet(seq: sent, width: width, height: height, source: source, tiles: tiles)
    }
}
