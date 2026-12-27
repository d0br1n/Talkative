import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class Rejoin: AppCase {
    func testOpeningTheAppRejoinsAtOnce() async {
        Lab.shared.joinErrors = [LiveKitError(.network), LiveKitError(.network)]
        pair()
        await until("two failed") { Lab.shared.joinErrors.isEmpty && Lab.shared.rooms.count == 2 }
        await settle()
        model.setActive(false)
        let opened = Date()
        model.setActive(true)
        await until("connected") { model.state.connection == .connected }
        XCTAssertLessThan(Date().timeIntervalSince(opened), 0.3)
        await until("published") { room.labIsPublished }
        try? await Task.sleep(nanoseconds: 2_200_000_000)
        XCTAssertEqual(Lab.shared.rooms.count, 3, "the wait that was cut short does not join a second time")
        XCTAssertEqual(model.state.connection, .connected)
    }

    func testOpeningTheAppAlsoWaitsLessAfterAFailure() async {
        Lab.shared.joinErrors = Array(repeating: LiveKitError(.network), count: 3)
        pair()
        await until("two failed") { Lab.shared.rooms.count == 2 && Lab.shared.joinErrors.count == 1 }
        await settle()
        model.setActive(false); model.setActive(true)
        await until("the third failed") { Lab.shared.joinErrors.isEmpty }
        await until("connected", for: 2.5) { model.state.connection == .connected }
    }

    func testOpeningTheAppJoinsNothingElse() async {
        pair(); await listening()
        model.setActive(false); model.setActive(true)
        await settle()
        XCTAssertEqual(Lab.shared.rooms.count, 1)
        model.leave()
        model.setActive(false); model.setActive(true)
        await settle()
        XCTAssertEqual(Lab.shared.rooms.count, 1)
        XCTAssertEqual(model.state.connection, .left)
    }

    /// The computer keeps 20 lines in each second of its clock.
    func testALongLogArrivesInPiecesAndInOrder() async {
        for i in 0..<30 { model.log.add(.info, "line \(i)") }
        pair(); await listening()
        let first = voice.all("log", "text").count
        XCTAssertGreaterThan(first, 0)
        XCTAssertLessThanOrEqual(first, 10)
        await until("the rest", for: 9) { voice.all("log", "text").contains { $0 as! String == "line 29" } }
        let lines = voice.all("log", "text").map { $0 as! String }.filter { $0.hasPrefix("line ") }
        XCTAssertEqual(lines, (0..<30).map { "line \($0)" })
    }
}
