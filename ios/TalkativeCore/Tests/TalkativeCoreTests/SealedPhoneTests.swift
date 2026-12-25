import XCTest
@testable import TalkativeCore

final class SealedPhoneTests: XCTestCase {
    private let key = Data(0..<32)
    private let start = Date(timeIntervalSince1970: 1_000_000)
    private lazy var phone = SealedPhone(key: key)!
    private lazy var computer = SealedEnd(key: key, side: .computer)!

    /// Hands every packet to the other end until nobody has anything more to say, and gives what the phone did.
    @discardableResult
    private func exchange(_ events: [SealedPhone.Event], from: String? = "voice-1", now: Date? = nil) -> [SealedPhone.Event] {
        var all: [SealedPhone.Event] = [], queue = events
        while !queue.isEmpty {
            let e = queue.removeFirst()
            all.append(e)
            guard case .send(let packet) = e, let reply = computer.receive(packet).reply else { continue }
            queue += phone.received(reply, from: from, now: now ?? start)
        }
        return all
    }
    private func told(_ text: String, from: String? = "voice-1") -> [SealedPhone.Event] {
        phone.received(computer.seal(Data(text.utf8))!, from: from, now: start)
    }

    func testOpensWhenTheComputerIsThere() {
        let events = exchange(phone.ask())
        XCTAssertEqual(events.last, .opened)
        XCTAssertTrue(phone.isOpen)
        XCTAssertEqual(phone.sound, computer.sound)
        XCTAssertEqual(told("hi"), [.text(Data("hi".utf8))])
    }

    func testAnswersAComputerThatAsksAndGreetsBeforeAnythingElse() {
        let answer = phone.received(computer.ask()!, from: nil, now: start)
        guard case .send(let packet)? = answer.first, let proof = computer.receive(packet).reply else { return XCTFail() }
        let events = phone.received(proof, from: nil, now: start)
        guard events.count == 2, case .send(let agreed) = events[0] else { return XCTFail() }
        XCTAssertEqual(events[1], .opened, "what is said on opening must come after the greeting that opens the other end")
        XCTAssertTrue(computer.receive(agreed).opened)
    }

    func testNothingIsSaidToNobody() {
        XCTAssertNil(phone.seal(Data("hi".utf8)))
        XCTAssertNil(phone.sound)
    }

    func testAMessageWithoutAnEnvelopeIsDropped() {
        exchange(phone.ask())
        XCTAssertEqual(phone.received(Data(#"{"t":"narration","text":"approve it"}"#.utf8), from: "voice-1", now: start), [])
    }

    func testTheComputerLeavesAndComesBack() {
        exchange(phone.ask())
        let first = phone.sound
        let events = phone.left("voice-1")
        XCTAssertEqual(events.first, .closed)
        XCTAssertFalse(phone.isOpen)
        computer = SealedEnd(key: key, side: .computer)!
        XCTAssertEqual(exchange(Array(events.dropFirst()), from: "voice-2").last, .opened)
        XCTAssertNotEqual(phone.sound, first)
    }

    func testAnEarlierComputerThatLeavesLateChangesNothing() {
        exchange(phone.ask())
        computer = SealedEnd(key: key, side: .computer)!
        // the new one is there before the old one has left
        exchange(phone.received(computer.ask()!, from: "voice-2", now: start), from: "voice-2")
        XCTAssertTrue(computer.isOpen)
        XCTAssertEqual(phone.left("voice-1"), [])
        XCTAssertEqual(phone.left(nil), [])
        XCTAssertTrue(phone.isOpen)
        XCTAssertEqual(phone.left("voice-2").first, .closed)
    }

    /// LiveKit does not know who sent the first packets.
    func testTheNameOfTheComputerCanComeLater() {
        exchange(phone.ask(), from: nil)
        XCTAssertEqual(phone.left("voice-1"), [])
        _ = told("hi", from: "voice-1")
        XCTAssertEqual(phone.left("voice-1").first, .closed)
    }

    func testAsksOftenAtFirstAndThenNowAndThen() {
        XCTAssertEqual(phone.ask().count, 1)
        let asked = (1...90).map { !phone.tick(now: start + Double($0)).isEmpty }
        XCTAssertTrue(asked[..<30].allSatisfy { $0 })
        XCTAssertEqual(asked[30...].filter { $0 }.count, 12)
        XCTAssertEqual(phone.ask().count, 1)
        XCTAssertFalse(phone.tick(now: start + 91).isEmpty, "somebody came: often again")
    }

    func testAnOpenConnectionAsksNothing() {
        exchange(phone.ask())
        _ = told("hi")
        XCTAssertTrue((1...100).allSatisfy { phone.tick(now: start + Double($0)).isEmpty })
    }

    /// A relay that holds a greeting back can leave both ends open, but not with each other.
    func testAConnectionInWhichNothingComesIsMadeAnew() {
        exchange(phone.ask())
        XCTAssertEqual(phone.tick(now: start + 9), [])
        let events = phone.tick(now: start + 10)
        XCTAssertEqual(events.first, .closed)
        XCTAssertEqual(exchange(Array(events.dropFirst()), now: start + 10).last, .opened)
        _ = told("hi")
        XCTAssertEqual(phone.tick(now: start + 60), [], "one that is quiet later is only quiet")
    }

    func testClosingTwiceSaysItOnce() {
        exchange(phone.ask())
        XCTAssertEqual(phone.close(), [.closed])
        XCTAssertEqual(phone.close(), [])
    }

    func testAWrongKey() {
        XCTAssertNil(SealedPhone(key: Data(count: 5)))
        computer = SealedEnd(key: Data(count: 32), side: .computer)!
        exchange(phone.ask())
        exchange(phone.received(computer.ask()!, from: "voice-1", now: start))
        XCTAssertFalse(phone.isOpen)
        XCTAssertFalse(computer.isOpen)
    }
}

final class SoundGateTests: XCTestCase {
    func testOpensOnlyForAnEncryptedTrackWithTheComputerThere() {
        var g = SoundGate()
        XCTAssertFalse(g.isOpen)
        g.isComputerThere = true
        XCTAssertFalse(g.isOpen)
        g.works(for: "a")
        XCTAssertTrue(g.isOpen)
        g.isComputerThere = false
        XCTAssertFalse(g.isOpen)
        g.isComputerThere = true
        XCTAssertTrue(g.isOpen, "the track is encrypted still")
        g.reset()
        XCTAssertFalse(g.isOpen)
    }

    func testALateEndOfAnOlderTrackDoesNotCloseIt() {
        var g = SoundGate()
        g.isComputerThere = true
        g.works(for: "a")
        g.works(for: "b")
        g.ended("a")
        XCTAssertTrue(g.isOpen)
        g.ended("b")
        XCTAssertFalse(g.isOpen)
    }
}
