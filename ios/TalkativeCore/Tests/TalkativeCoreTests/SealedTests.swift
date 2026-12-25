import XCTest
@testable import TalkativeCore

/// The envelope and the pairing exchange against the samples that `scripts/sealed-fixtures.ts` wrote with the
/// computer's own code: what each end is given, one step after another, and the exact bytes it must send.
final class SealedTests: XCTestCase {
    private struct Samples: Decodable {
        struct Step: Decodable {
            let at: String, `do`: String
            let nonces: [Data]?
            let packet: Data?, reply: Data?
            let text: String?, opened: Bool?, result: String?, refused: String?
        }
        struct Grant: Decodable { let address, room, token: String; let key: Data }
        struct Run: Decodable { let name: String; let secret: Data; let own: [String: Data]; let grant: Grant; let steps: [Step] }
        let pairKey: Data, mediaKey: String, envelope: [Step], pairing: [Run]
    }

    private func samples() throws -> Samples {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "sealed", withExtension: "json", subdirectory: "Fixtures"))
        return try JSONDecoder().decode(Samples.self, from: Data(contentsOf: url))
    }

    func testTheMediaKeyIsTheOneOfTheComputer() throws {
        let s = try samples()
        XCTAssertEqual(SoundKeys.root(s.pairKey).map { String(format: "%02x", $0) }.joined(), s.mediaKey)
    }

    func testTheEnvelopeMakesTheSameBytesAsTheComputer() throws {
        let s = try samples()
        var ends: [String: SealedEnd] = [:]
        var refused = 0, opened = 0
        for (i, step) in s.envelope.enumerated() {
            let what = "step \(i), \(step.at) \(step.do): \(step.refused ?? "")"
            if step.do == "connect" {
                var nonces = try XCTUnwrap(step.nonces)
                let side = try XCTUnwrap(SealedEnd.Side(rawValue: step.at))
                ends[step.at] = try XCTUnwrap(SealedEnd(key: s.pairKey, side: side) { nonces.removeFirst() })
                continue
            }
            let end = try XCTUnwrap(ends[step.at], what)
            switch step.do {
            case "ask": XCTAssertEqual(end.ask(), step.packet, what)
            case "say": XCTAssertEqual(end.seal(Data(try XCTUnwrap(step.text).utf8)), step.packet, what)
            case "close": end.close()
            case "receive":
                let r = end.receive(try XCTUnwrap(step.packet))
                XCTAssertEqual(r, SealedEnd.Received(reply: step.reply, opened: step.opened ?? false, text: step.text.map { Data($0.utf8) }), what)
                if step.refused != nil { XCTAssertEqual(r, SealedEnd.Received(), what); refused += 1 }
                if r.opened { opened += 1 }
            default: XCTFail(what)
            }
        }
        XCTAssertGreaterThan(refused, 25)
        XCTAssertGreaterThan(opened, 10)
    }

    /// The computer's steps are its own; only what the phone is given and says is checked here.
    func testPairingMakesTheSameBytesAsTheComputer() throws {
        var granted = 0
        for run in try samples().pairing {
            let phone = PhonePairing(secret: run.secret, own: try XCTUnwrap(run.own["phone"]))
            for (i, step) in run.steps.enumerated() where step.at == "phone" {
                let what = "\(run.name), step \(i): \(step.refused ?? "")"
                if step.do == "say" { XCTAssertEqual(phone.say(), step.packet, what); continue }
                let r = phone.receive(try XCTUnwrap(step.packet))
                XCTAssertEqual(r.reply, step.reply, what)
                XCTAssertEqual(r.paired, step.result == "paired", what)
                XCTAssertEqual(r.refused, step.result == "refused", what)
                XCTAssertEqual(r.grant != nil, step.result == "grant", what)
                guard let g = r.grant else { continue }
                granted += 1
                XCTAssertEqual([g.address, g.room, g.token], [run.grant.address, run.grant.room, run.grant.token], what)
                XCTAssertEqual(g.key, run.grant.key, what)
            }
        }
        XCTAssertGreaterThan(granted, 0)
    }

    func testAKeyOfTheWrongLengthIsNoPairKey() {
        XCTAssertNil(SealedEnd(key: Data(count: 31), side: .phone))
        XCTAssertNil(SealedEnd(key: Data(), side: .phone))
    }

    private func pair() throws -> (phone: SealedEnd, computer: SealedEnd) {
        let key = Sealing.random(32)
        return (try XCTUnwrap(SealedEnd(key: key, side: .phone)), try XCTUnwrap(SealedEnd(key: key, side: .computer)))
    }

    private func open(_ phone: SealedEnd, _ computer: SealedEnd) throws {
        let answer = try XCTUnwrap(computer.receive(try XCTUnwrap(phone.ask())).reply)
        let agreed = try XCTUnwrap(computer.receive(try XCTUnwrap(phone.receive(answer).reply)).reply)
        XCTAssertTrue(phone.receive(agreed).opened)
    }

    func testWithItsOwnRandomNoncesItOpensAndCarriesALongMessage() throws {
        let (phone, computer) = try pair()
        try open(phone, computer)
        let long = Data(repeating: 7, count: maxPhoneMessageBytes)
        XCTAssertEqual(computer.receive(try XCTUnwrap(phone.seal(long))).text, long)
        XCTAssertNil(phone.ask())
    }

    /// A packet from LiveKit can be a part of a larger buffer: its first index is not 0 then.
    func testAPartOfALargerBufferIsReadTheSame() throws {
        let (phone, computer) = try pair()
        try open(phone, computer)
        let packet = try XCTUnwrap(phone.seal(Data("hi".utf8)))
        XCTAssertEqual(computer.receive((Data(count: 9) + packet).dropFirst(9)).text, Data("hi".utf8))
    }

    func testTheSameWordsNeverLookTheSameTwice() throws {
        let (phone, computer) = try pair()
        try open(phone, computer)
        let first = phone.seal(Data("yes".utf8))
        XCTAssertNotEqual(first, phone.seal(Data("yes".utf8)))
        phone.close(); computer.close()
        XCTAssertNil(phone.seal(Data("yes".utf8)))
        try open(phone, computer)
        XCTAssertNotEqual(first, phone.seal(Data("yes".utf8)), "a counter that starts again needs a new key")
    }

    /// Made by the computer's own code from this key and these two nonces.
    func testTheSoundKeysAreTheOnesOfTheComputer() throws {
        let key = Data(0..<32)
        let phone = try XCTUnwrap(SealedEnd(key: key, side: .phone) { Data(repeating: 1, count: 16) })
        let computer = try XCTUnwrap(SealedEnd(key: key, side: .computer) { Data(repeating: 2, count: 16) })
        XCTAssertNil(phone.sound)
        try open(phone, computer)
        XCTAssertEqual(phone.sound?.phone, "1aefa714c982fbf5508b6c32c7d67a3214f5438ac72d48d19ba34a07c7e5f2b4")
        XCTAssertEqual(phone.sound?.computer, "e52117d8323ecefdca222f286f8c7b6762b0d8fbb76101f0f48402341f11bb59")
        XCTAssertEqual(phone.sound, computer.sound)
        phone.close()
        XCTAssertNil(phone.sound)
    }

    func testEveryConnectionHasSoundKeysOfItsOwn() throws {
        let (phone, computer) = try pair()
        try open(phone, computer)
        let first = try XCTUnwrap(phone.sound)
        phone.close(); computer.close()
        try open(phone, computer)
        let second = try XCTUnwrap(phone.sound)
        XCTAssertEqual(Set([first.phone, first.computer, second.phone, second.computer]).count, 4)
    }

    func testNothingInAnyPacketMakesItFail() throws {
        let (phone, computer) = try pair()
        try open(phone, computer)
        for kind in 0...21 {
            for count in [0, 1, 8, 9, 24, 25, 33, 64, 65, 66, 200] {
                let junk = (Data([UInt8(kind)]) + Sealing.random(200)).prefix(count)
                XCTAssertEqual(phone.receive(junk), SealedEnd.Received())
                let pairing = PhonePairing(secret: Data(count: 16)).receive(junk)
                XCTAssertNil(pairing.grant)
                XCTAssertEqual(pairing.refused, kind == 18 && count > 0)
            }
        }
        XCTAssertTrue(phone.isOpen)
    }
}
