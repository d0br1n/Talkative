import XCTest
@testable import TalkativeCore

final class StopControlTests: XCTestCase {
    private let t = Date(timeIntervalSince1970: 1000)
    private func at(_ s: TimeInterval) -> Date { t.addingTimeInterval(s) }

    func testColouredOnlyWithSomethingToStop() {
        let c = StopControl()
        XCTAssertEqual(c.phase(busy: false), .quiet)
        XCTAssertEqual(c.phase(busy: true), .ready)
        XCTAssertFalse(c.isPending)
    }

    func testStoppingUntilItHasStopped() {
        var c = StopControl()
        c.tapped(busy: true, atRest: false, now: t)
        XCTAssertEqual(c.phase(busy: true), .stopping)
        c.tick(busy: true, now: at(2))
        XCTAssertEqual(c.phase(busy: true), .stopping)
        c.tick(busy: false, now: at(3))
        XCTAssertEqual(c.phase(busy: false), .stopped)
        c.tick(busy: false, now: at(4))
        XCTAssertEqual(c.phase(busy: false), .stopped)
        c.tick(busy: false, now: at(4.2))
        XCTAssertEqual(c.phase(busy: false), .quiet)
        XCTAssertFalse(c.isPending)
    }

    func testItIsOfferedAgainWhenNothingStopped() {
        var c = StopControl()
        c.tapped(busy: true, atRest: false, now: t)
        c.tick(busy: true, now: at(StopControl.patience))
        XCTAssertEqual(c.phase(busy: true), .ready)
        XCTAssertFalse(c.isPending)
    }

    func testASecondTapWaitsAnew() {
        var c = StopControl()
        c.tapped(busy: true, atRest: false, now: t)
        c.tapped(busy: true, atRest: false, now: at(5))
        c.tick(busy: true, now: at(7))
        XCTAssertEqual(c.phase(busy: true), .stopping)
    }

    func testATapWithNothingToStopIsConfirmed() {
        var c = StopControl()
        c.tapped(busy: false, atRest: true, now: t)
        XCTAssertEqual(c.phase(busy: false), .stopped)
        c.tick(busy: true, now: at(0.2))
        XCTAssertEqual(c.phase(busy: true), .ready, "new work can be stopped at once")
    }

    func testAnUnsentStopIsNotWaitedFor() {
        var c = StopControl()
        c.tapped(busy: true, atRest: false, now: t)
        c.failed()
        XCTAssertEqual(c.phase(busy: true), .ready)
        c.tapped(busy: false, atRest: true, now: t)
        c.failed()
        XCTAssertEqual(c.phase(busy: false), .quiet)
    }

    func testItNeverSaysStoppedWithoutBeingSure() {
        var c = StopControl()
        c.tapped(busy: false, atRest: false, now: t)
        XCTAssertEqual(c.phase(busy: false), .quiet, "a background job still runs, or the agent is away")
        c.tapped(busy: true, atRest: false, now: t)
        c.failed()
        c.tick(busy: false, now: at(1))
        XCTAssertEqual(c.phase(busy: false), .quiet, "the link went down first")
    }
}
