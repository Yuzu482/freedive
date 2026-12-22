package enum Phase: String, CaseIterable {
    case idle, listen, observe, collaborate

    package func next(for line: String, session: Int) -> Phase? {
        let phases = Self.allCases
        guard let index = phases.firstIndex(of: self), index + 1 < phases.count else { return nil }
        let next = phases[index + 1]
        return line == "\(next.rawValue) \(session)" ? next : nil
    }
}

package struct CommandReader {
    package enum Failure: Error { case invalidLine }
    private var line = ""

    package init() {}

    package mutating func accept(_ byte: UInt8) throws -> String? {
        if byte == 10 {
            defer { line = "" }
            return line
        }
        guard (32...126).contains(byte), line.utf8.count < 48 else { throw Failure.invalidLine }
        line.unicodeScalars.append(UnicodeScalar(byte))
        return nil
    }
}
