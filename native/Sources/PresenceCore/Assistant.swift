import Foundation

package struct DeskView: Codable {
    package enum Phase: String, Codable {
        case hidden, opening, ready, working, approval, stopping, result, error
    }

    package let kind: String
    package let phase: Phase
    package let message: String
    package let scope: String?
    package let app: String?
    package let title: String?
    package let task: String?
    package let question: String?
    package let detail: String?
    package let practice: Bool?

    package var canRun: Bool {
        scope != nil && task == nil && [.ready, .result, .error].contains(phase)
    }
    package var canReplace: Bool {
        scope != nil && task != nil && [.working, .approval].contains(phase)
    }
    package var canAnswer: Bool {
        canReplace && phase == .approval && question != nil && detail?.isEmpty == false
    }
    package func command(_ op: String) -> [String: Any] {
        var item: [String: Any] = ["op": op]
        item["scope"] = scope
        item["task"] = task
        return item
    }
    package func submission(_ text: String, readOnly: Bool) -> [String: Any]? {
        let clean = text.trimmingCharacters(in: .whitespaces)
        let word = clean.split(whereSeparator: { $0.isWhitespace }).first?.lowercased() ?? ""
        guard canRun || canReplace, !clean.isEmpty, clean.utf16.count <= 800, !clean.hasPrefix("/"),
              !["stop", "replace", "status"].contains(word),
              !clean.unicodeScalars.contains(where: {
                  [.control, .format, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory)
              }) else { return nil }
        var item = command(canRun ? "run" : "replace")
        item["goal"] = clean
        item["mode"] = readOnly ? "read" : "act"
        return item
    }
    package func decision(_ allow: Bool) -> [String: Any]? {
        guard canAnswer else { return nil }
        var item = command("answer")
        item["question"] = question
        item["allow"] = allow
        return item
    }
}

package struct DeskReader {
    private var data = Data()
    package init() {}
    package mutating func accept(_ byte: UInt8) throws -> DeskView? {
        if byte == 10 {
            defer { data.removeAll(keepingCapacity: true) }
            let value = try JSONDecoder().decode(DeskView.self, from: data)
            guard value.kind == "view" else { throw CommandReader.Failure.invalidLine }
            return value
        }
        guard data.count < 32768 else { throw CommandReader.Failure.invalidLine }
        data.append(byte)
        return nil
    }
}
