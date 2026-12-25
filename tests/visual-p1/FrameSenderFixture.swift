import Foundation

// No display, AX session or model. Emit real packets for the TS transport tests.
@main
struct FrameSenderFixture {
    // Generate packets with real pending-slot overwrites. The independent JS
    // reader will skip deliveries in addition to the sender-side losses.
    static func gaps(_ run: Int, emit: (Packet?) throws -> Void) throws {
        let sender = FrameSender(8, 8, epoch: "offline-\(run)")
        let count = run % 4 + 1
        var time: Int64 = 1_000_000_000_000 - 33_333
        func offer(_ delta: Int) -> Packet? {
            time += 33_333
            var data = Data(repeating: UInt8(50 + run + delta), count: 8 * 8 * 4)
            for k in stride(from: 3, to: data.count, by: 4) { data[k] = 255 }
            return sender.offer(data, displayUs: time)
        }
        func ack() { precondition(sender.acknowledge() == nil) }
        func queue(_ value: Int) { precondition(offer(value) == nil) }
        try emit(offer(0))
        ack()
        try emit(offer(1))
        ack()
        for _ in 0..<count { queue(1) } // suppressed identical samples
        try emit(offer(2))
        for n in 0..<count { queue(100 + n) }
        queue(3)
        try emit(sender.acknowledge())
        queue(120)
        queue(3) // a fully hidden flash
        try emit(sender.acknowledge())
        for k in 0..<count {
            ack()
            try emit(offer(4 + k))
        }
        ack()
        try emit(offer(8))
        for delta in [9, 10] {
            queue(130)
            queue(delta)
            try emit(sender.acknowledge())
        }
        ack()
        try emit(offer(11))
        ack()
        time += 170_000
        try emit(offer(12))
        ack()
        time += 800_000
        try emit(offer(13))
        ack()
        sender.interrupt()
        try emit(offer(14))
        ack()
        try emit(offer(15))
    }

    static func main() throws {
        let sender = FrameSender(65, 3, epoch: "fixture")
        let a = Data(repeating: 0, count: 65 * 3 * 4)
        var b = a
        b[64 * 4] = 99
        var c = b
        c[0] = 22
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        func emit(_ value: Packet?) throws {
            guard let packet = value else { fatalError("missing packet") }
            var data = try encoder.encode(packet)
            data.append(10)
            FileHandle.standardOutput.write(data)
        }
        if CommandLine.arguments.dropFirst().first == "gaps" {
            for run in 0..<32 { try gaps(run, emit: emit) }
            return
        }
        try emit(sender.offer(a, displayUs: 10))
        precondition(sender.offer(b, displayUs: 20) == nil)
        precondition(sender.offer(a, displayUs: 30) == nil)
        try emit(sender.acknowledge()) // the unseen B is a gap, even when no pixels differ
        precondition(sender.acknowledge() == nil)
        precondition(sender.offer(a, displayUs: 40) == nil) // genuine identical sample
        try emit(sender.offer(b, displayUs: 50)) // only the edge tile
        precondition(sender.offer(a, displayUs: 60) == nil)
        precondition(sender.offer(c, displayUs: 70) == nil)
        try emit(sender.acknowledge()) // compare C against B, never the unseen A
        precondition(sender.offer(b, displayUs: 80) == nil)
        sender.interrupt()
        precondition(sender.acknowledge() == nil)
        try emit(sender.offer(c, displayUs: nil)) // resumed, must send both tiles
        precondition(sender.acknowledge() == nil)
        try emit(sender.offer(a, displayUs: 100))
    }
}
