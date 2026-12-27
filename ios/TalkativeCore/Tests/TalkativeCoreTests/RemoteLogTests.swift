import XCTest
@testable import TalkativeCore

final class RemoteLogTests: XCTestCase {
    func testDropsOldestAndReportsCount() {
        let log = RemoteLog(capacity: 3)
        for i in 1...5 { log.add(.info, "line \(i)") }
        let out = log.drain()
        XCTAssertEqual(out.count, 4)
        XCTAssertEqual(out[0], .log(level: .info, text: "… 2 earlier lines dropped"))
        XCTAssertEqual(out[1], .log(level: .info, text: "line 3"))
        XCTAssertEqual(out[3], .log(level: .info, text: "line 5"))
    }

    func testLongLineIsCutOnCharacterBoundary() {
        let log = RemoteLog()
        log.add(.error, String(repeating: "x", count: 5000))
        log.add(.error, String(repeating: "é", count: 5000))
        for case .log(_, let t) in log.drain() {
            XCTAssertLessThanOrEqual(t.utf8.count, 2048)
            XCTAssertFalse(t.isEmpty)
        }
    }

    func testDrainEmpties() {
        let log = RemoteLog()
        log.add(.info, "a")
        XCTAssertEqual(log.drain().count, 1)
        XCTAssertTrue(log.drain().isEmpty)
    }

    func testALineThatHadToWaitSaysHowLong() {
        var now = Date(timeIntervalSince1970: 0)
        let log = RemoteLog(now: { now })
        log.add(.error, "lost")
        now += 70
        log.add(.info, "back")
        now += 4
        XCTAssertEqual(log.drain(), [.log(level: .error, text: "74 s ago: lost"), .log(level: .info, text: "back")])
    }

    func testDrainsInPiecesInOrder() {
        let log = RemoteLog(capacity: 5)
        for i in 1...6 { log.add(.info, "line \(i)") }
        func texts(_ n: Int) -> [String] { log.drain(atMost: n).map { if case .log(_, let t) = $0 { return t } else { return "" } } }
        XCTAssertEqual(texts(3), ["… 1 earlier lines dropped", "line 2", "line 3"], "that line counts too")
        log.add(.info, "line 7")
        XCTAssertEqual(texts(3), ["line 4", "line 5", "line 6"])
        XCTAssertEqual(texts(3), ["line 7"])
        XCTAssertEqual(texts(3), [])
    }
}
