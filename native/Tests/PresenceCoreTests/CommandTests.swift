import XCTest
import PresenceCore

final class CommandTests: XCTestCase {
    func testSplitAndJoinedLines() throws {
        var reader = CommandReader()
        XCTAssertEqual(try "lis".utf8.compactMap { try reader.accept($0) }, [])
        XCTAssertEqual(try "ten 1\nobserve 1\n".utf8.compactMap { try reader.accept($0) },
                       ["listen 1", "observe 1"])
    }

    func testLineLimitAndPrintableASCII() throws {
        let limit = String(repeating: "x", count: 48)
        var reader = CommandReader()
        for byte in limit.utf8 { XCTAssertNil(try reader.accept(byte)) }
        XCTAssertEqual(try reader.accept(10), limit)
        XCTAssertThrowsError(try reader.accept(13))
        XCTAssertThrowsError(try reader.accept(128))
        for byte in limit.utf8 { XCTAssertNil(try reader.accept(byte)) }
        XCTAssertThrowsError(try reader.accept(32))
    }

    func testOnlyExactNextCommandMatches() {
        XCTAssertEqual(Phase.idle.next(for: "listen 2", session: 2), .listen)
        XCTAssertEqual(Phase.listen.next(for: "observe 2", session: 2), .observe)
        XCTAssertEqual(Phase.observe.next(for: "collaborate 2", session: 2), .collaborate)
        XCTAssertNil(Phase.collaborate.next(for: "listen 2", session: 2))
        for line in ["listen 2", "observe 1", "observe 02", "collaborate 2"] {
            XCTAssertNil(Phase.listen.next(for: line, session: 2))
        }
    }
}
