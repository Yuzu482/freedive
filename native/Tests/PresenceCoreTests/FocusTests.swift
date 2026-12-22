import XCTest
import PresenceCore

final class FocusTests: XCTestCase {
    func testSamplesAreScopedBoundedAndNeverAcceptMixedValues() {
        var b = CheckboxSampleBudget(id: "A", index: 1, generation: 2, before: false, start: 10)
        XCTAssertFalse(b.take(id: "B", index: 1, generation: 2, now: 10.1))
        XCTAssertFalse(b.take(id: "A", index: 0, generation: 2, now: 10.1))
        XCTAssertFalse(b.take(id: "A", index: 1, generation: 3, now: 10.1))
        XCTAssertFalse(b.take(id: "A", index: 1, generation: 2, now: 9.9))
        for t in [10.06, 10.15, 10.32] {
            XCTAssertTrue(b.take(id: "A", index: 1, generation: 2, now: t))
        }
        XCTAssertFalse(b.take(id: "A", index: 1, generation: 2, now: 10.4))
        XCTAssertTrue(b.matches(1))
        for value in [0.0, 1.1, 2.0, -1.0, Double.nan] { XCTAssertFalse(b.matches(value)) }
        var off = CheckboxSampleBudget(id: "Off", index: 0, generation: 2, before: true, start: 0)
        XCTAssertTrue(off.matches(0))
        XCTAssertFalse(off.matches(1))
        XCTAssertFalse(off.take(id: "Off", index: 0, generation: 2, now: 0.9))
    }

    func testLateReadAndReturnToSameWindow() {
        var state = FocusState()
        XCTAssertFalse(state.publish(0, for: 0))
        let a = state.invalidate()
        XCTAssertTrue(state.publish(0, for: a))
        let b = state.invalidate()
        XCTAssertNil(state.current)
        let again = state.invalidate()
        XCTAssertFalse(state.publish(1, for: b))
        XCTAssertFalse(state.publish(0, for: a))
        XCTAssertTrue(state.publish(0, for: again))
        XCTAssertFalse(state.publish(1, for: again))
        XCTAssertEqual(state.current, 0)
    }
}
