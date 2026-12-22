import XCTest
import PresenceCore

final class AssistantTests: XCTestCase {
    private let ready = #"{"kind":"view","phase":"ready","message":"已就绪","scope":"S"}"#
    private let ask = #"{"kind":"view","phase":"approval","message":"核对","scope":"S","task":"T","question":"Q","detail":"确认勾选"}"#
    func testFramingAndSubmission() throws {
        var reader = DeskReader()
        let items = try (ready+"\n"+ask+"\n").utf8.compactMap { try reader.accept($0) }
        XCTAssertEqual(items.map(\.message), ["已就绪","核对"])
        let form = items[0]
        XCTAssertNil(form.decision(true))
        XCTAssertEqual(form.submission(" 勾选 Format ", readOnly: false)?["goal"] as? String, "勾选 Format")
        XCTAssertEqual(form.submission("状态", readOnly: true)?["mode"] as? String, "read")
        for invalid in ["", " ", "a\nb", "/freedive stop", "status", "Stop now", "replace a", "a\u{2028}b", "a\u{200D}b", String(repeating: "a", count: 801)] {
            XCTAssertNil(form.submission(invalid, readOnly: false))
        }
        let prompt = items[1]
        for allow in [true, false] {
            let answer = try XCTUnwrap(prompt.decision(allow))
            XCTAssertEqual(answer["task"] as? String, "T")
            XCTAssertEqual(answer["question"] as? String, "Q")
            XCTAssertEqual(answer["scope"] as? String, "S")
            XCTAssertEqual(answer["allow"] as? Bool, allow)
        }
        XCTAssertEqual(prompt.submission("新指令", readOnly: true)?["op"] as? String, "replace")
    }
    func testMalformedOrIncompleteApprovalFailsClosed() throws {
        var reader = DeskReader()
        let missing = ask.replacingOccurrences(of: #""question":"Q","#, with: "")+"\n"
        let record = try XCTUnwrap(try missing.utf8.compactMap { try reader.accept($0) }.first)
        XCTAssertFalse(record.canAnswer)
        XCTAssertThrowsError(try "{}\n".utf8.forEach { _ = try reader.accept($0) })
        XCTAssertThrowsError(try (0...32768).forEach { _ in _ = try reader.accept(65) })
    }
}
