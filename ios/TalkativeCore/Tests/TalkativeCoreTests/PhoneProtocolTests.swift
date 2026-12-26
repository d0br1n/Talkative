import XCTest
@testable import TalkativeCore

final class PhoneProtocolTests: XCTestCase {
    private struct Fixture {
        var toPhone: [String], fromPhone: [String], bad: [(dir: String, json: String)]
    }

    private func load() throws -> Fixture {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "phone-messages", withExtension: "json", subdirectory: "Fixtures"))
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        func read(_ o: [String: Any]) -> Fixture {
            Fixture(toPhone: o["toPhone"] as! [String], fromPhone: o["fromPhone"] as! [String],
                    bad: (o["bad"] as! [[String: String]]).map { (dir: $0["dir"]!, json: $0["json"]!) })
        }
        // the messages of protocol 3 may stand apart
        var all = read(root)
        if let setup = (root["setup"] as? [String: Any]).map(read) {
            all.toPhone += setup.toPhone
            all.fromPhone += setup.fromPhone
            all.bad += setup.bad
        }
        XCTAssertTrue(all.toPhone.contains { $0.contains(#""t":"setup""#) })
        return all
    }

    /// Canonical text, so true and 1 never compare equal the way NSNumber would.
    private func canon(_ data: Data) throws -> String {
        let o = try JSONSerialization.jsonObject(with: data)
        return String(decoding: try JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]), as: UTF8.self)
    }

    func testToPhoneFixturesRoundTrip() throws {
        let f = try load()
        XCTAssertFalse(f.toPhone.isEmpty)
        for s in f.toPhone {
            let m = try PhoneCodec.decodeToPhone(Data(s.utf8))
            XCTAssertEqual(try canon(PhoneCodec.encode(m)), try canon(Data(s.utf8)), s)
        }
    }

    func testFromPhoneFixturesRoundTrip() throws {
        let f = try load()
        XCTAssertFalse(f.fromPhone.isEmpty)
        for s in f.fromPhone {
            let m = try PhoneCodec.decodeFromPhone(Data(s.utf8))
            XCTAssertEqual(try canon(PhoneCodec.encode(m)), try canon(Data(s.utf8)), s)
        }
    }

    func testBadFixturesThrow() throws {
        let f = try load()
        XCTAssertFalse(f.bad.isEmpty)
        for b in f.bad {
            XCTAssertThrowsError(try b.dir == "toPhone"
                ? { _ = try PhoneCodec.decodeToPhone(Data(b.json.utf8)) }()
                : { _ = try PhoneCodec.decodeFromPhone(Data(b.json.utf8)) }(), b.json) {
                XCTAssertTrue($0 is PhoneProtocolError, b.json)
            }
        }
    }

    func testBooleanIsNotANumberAndViceVersa() {
        XCTAssertThrowsError(try PhoneCodec.decodeFromPhone(Data(#"{"t":"mic","on":1}"#.utf8)))
        XCTAssertThrowsError(try PhoneCodec.decodeFromPhone(Data(#"{"t":"hello","protocol":true}"#.utf8)))
        XCTAssertThrowsError(try PhoneCodec.decodeToPhone(Data(#"{"t":"status","agent":"ready","thinking":false,"jobs":false,"audio":true}"#.utf8)))
        XCTAssertEqual(try PhoneCodec.decodeFromPhone(Data(#"{"t":"hello","protocol":1}"#.utf8)), .hello(protocol: 1))
        XCTAssertEqual(try PhoneCodec.decodeFromPhone(Data(#"{"t":"mic","on":true}"#.utf8)), .mic(on: true))
    }

    func testFractionalNumberForIntegerFieldThrows() {
        XCTAssertThrowsError(try PhoneCodec.decodeToPhone(Data(#"{"t":"speaking","turnId":"a","index":1.5}"#.utf8)))
    }

    func testExtraFieldsIgnoredAndNonObjectThrows() throws {
        XCTAssertEqual(try PhoneCodec.decodeToPhone(Data(#"{"t":"heard","text":"hi","extra":[1]}"#.utf8)), .heard(text: "hi"))
        XCTAssertThrowsError(try PhoneCodec.decodeToPhone(Data("[1]".utf8)))
        XCTAssertThrowsError(try PhoneCodec.decodeToPhone(Data("5".utf8)))
    }

    private func sessions(state: String, focus: String = "null") -> Data {
        Data(#"{"t":"sessions","sessions":[{"id":"a","title":"A","project":"p","harness":"Claude","state":"idle","followed":true},{"id":"b","title":"B","project":"p","harness":"Codex","state":"\#(state)","followed":false}],"focus":\#(focus)}"#.utf8)
    }

    func testAnUnknownSessionStateKeepsTheWholeList() throws {
        let data = sessions(state: "paused", focus: #""b""#)
        let m = try PhoneCodec.decodeToPhone(data)
        XCTAssertEqual(m, .sessions([
            SessionInfo(id: "a", title: "A", project: "p", harness: "Claude", state: .idle, followed: true),
            SessionInfo(id: "b", title: "B", project: "p", harness: "Codex", state: .other("paused"), followed: false),
        ], focus: "b"))
        XCTAssertEqual(try canon(PhoneCodec.encode(m)), try canon(data))
    }

    func testAVoiceCommandThisAppDoesNotKnowKeepsTheWholeList() throws {
        let m = try roundTrip(#"{"t":"phrases","own":[{"id":"a","phrase":"Sing","heard":[],"does":"sing","text":"La."},{"id":"b","phrase":"Go","heard":["Row"],"does":"new"}],"builtIn":[]}"#)
        XCTAssertEqual(m, .phrases(own: [Phrase(id: "a", phrase: "Sing", does: .other("sing"), text: "La."), Phrase(id: "b", phrase: "Go", heard: ["Row"], does: .new)], builtIn: []))
        for k in ["say", "new", "switch"] { XCTAssertNotEqual(PhraseKind(rawValue: k), .other(k)) }
    }

    func testAKnownStateIsNeverOther() {
        for s in ["needsApproval", "needsAnswer", "working", "failed", "idle"] {
            XCTAssertEqual(SessionState(rawValue: s).rawValue, s)
            XCTAssertNotEqual(SessionState(rawValue: s), .other(s))
        }
    }

    func testNoListOfHarnessesIsNotAnEmptyOne() throws {
        func harnesses(_ rest: String) throws -> [String]? {
            guard case .sessions(_, _, _, let h) = try PhoneCodec.decodeToPhone(Data((#"{"t":"sessions","sessions":[],"focus":null"# + rest + "}").utf8)) else { return ["?"] }
            return h
        }
        XCTAssertNil(try harnesses(""))
        XCTAssertEqual(try harnesses(#","harnesses":[]"#), [])
        XCTAssertEqual(try harnesses(#","projects":["shop"],"harnesses":["Claude","Codex"]"#), ["Claude", "Codex"])
    }

    func testFocusMayBeNullButNotMissing() throws {
        guard case .sessions(_, let focus, _, _) = try PhoneCodec.decodeToPhone(sessions(state: "idle")) else { return XCTFail() }
        XCTAssertNil(focus)
        XCTAssertThrowsError(try PhoneCodec.decodeToPhone(Data(#"{"t":"sessions","sessions":[]}"#.utf8)))
    }

    func testAnApprovalMayHaveNoDeadline() throws {
        let m = try PhoneCodec.decodeToPhone(Data(#"{"t":"approval","id":"p","tool":"Bash","summary":"s","detail":"d","session":"Fix it"}"#.utf8))
        XCTAssertEqual(m, .approval(id: "p", tool: "Bash", summary: "s", detail: "d", expiresAt: nil, session: "Fix it"))
    }

    func testThePhoneSaysProtocol3() {
        XCTAssertEqual(phoneProtocolVersion, 3)
    }

    private func roundTrip(_ json: String) throws -> ToPhone {
        let m = try PhoneCodec.decodeToPhone(Data(json.utf8))
        XCTAssertEqual(try canon(PhoneCodec.encode(m)), try canon(Data(json.utf8)))
        return m
    }

    func testUnknownWordsOfTheComputersSettingsKeepTheRest() throws {
        let m = try roundTrip(#"{"t":"setup","voice":"a","voices":[],"speech":"b","speeches":[],"harnesses":[],"connection":"pigeon","ways":[{"id":"owl","ready":true}],"version":"9","notes":[{"what":"weather","text":"Rain.","locked":false}]}"#)
        guard case .setup(let s, nil, nil) = m else { return XCTFail() }
        XCTAssertEqual(Way.name(of: s.connection), "pigeon")
        XCTAssertNil(s.way(.relay))
        XCTAssertNil(s.note(.voice))
    }

    private let key = Data(repeating: 7, count: 32)

    func testAMoveToARelay() throws {
        let json = #"{"t":"move","id":"4","to":"relay","address":"wss://a.livekit.cloud","room":"r","token":"t","key":"\#(key.base64EncodedString())"}"#
        guard case .move(let m) = try roundTrip(json) else { return XCTFail() }
        let c = try XCTUnwrap(Credentials(m))
        XCTAssertEqual(c.livekitURL, "wss://a.livekit.cloud")
        XCTAssertEqual(c.pairKey, key)
        XCTAssertTrue(c.isRelay)
        XCTAssertTrue(c.maySendSecrets)
    }

    func testAMoveToTailscale() throws {
        guard case .move(let m) = try roundTrip(#"{"t":"move","id":"4","to":"tailscale","address":"ws://100.101.102.103:7880","room":"r","token":"t"}"#) else { return XCTFail() }
        let c = try XCTUnwrap(Credentials(m))
        XCTAssertEqual(c.pairURL.absoluteString, "http://100.101.102.103:7890/pair")
        XCTAssertEqual(c.livekitURL, "ws://100.101.102.103:7880")
        XCTAssertFalse(c.isRelay)
    }

    func testTheComputerDecidesWhetherItHasMoved() {
        let m = Move(id: "4", to: .relay, address: "wss://a.livekit.cloud", room: "r", token: "t", key: key)
        func setup(_ connection: String) -> ComputerSetup { ComputerSetup(voice: "a", voices: [], speech: "b", speeches: [], connection: connection, version: "1") }
        XCTAssertEqual(m.verdict(.setup(setup("relay"), id: "4")), .moved)
        XCTAssertEqual(m.verdict(.setup(setup("tailscale"), id: "4", error: "The iPhone didn't come.")), .stays)
        // on the new way, what every phone gets that says hello
        XCTAssertEqual(m.verdict(.setup(setup("relay"))), .moved)
        XCTAssertNil(m.verdict(.setup(setup("tailscale"))))
        XCTAssertNil(m.verdict(.setup(setup("relay"), id: "3")), "the answer to another change")
        XCTAssertNil(m.verdict(.heard(text: "hi")))
    }

    func testAMoveElsewhereIsNotFollowed() throws {
        for (to, address, key) in [("relay", "wss://a.livekit.cloud", nil), ("relay", "ws://a.livekit.cloud", key), ("relay", "wss://a.livekit.cloud", Data(count: 16)),
                                   ("tailscale", "ws://example.org:7880", nil), ("tailscale", "http://100.101.102.103", nil)] as [(String, String, Data?)] {
            XCTAssertNil(Credentials(Move(id: "1", to: try XCTUnwrap(Way(rawValue: to)), address: address, room: "r", token: "t", key: key)), address)
        }
        XCTAssertThrowsError(try PhoneCodec.decodeToPhone(Data(#"{"t":"move","id":"4","to":"moon","address":"a","room":"r","token":"t"}"#.utf8)))
    }

    /// An error is written to the log, which goes to the computer.
    func testAnErrorNeverHoldsAKey() {
        XCTAssertThrowsError(try PhoneCodec.decodeToPhone(Data(#"{"t":"move","id":"4","to":"relay","address":"a","room":"r","token":"t","key":"not base64!"}"#.utf8))) {
            XCTAssertEqual(($0 as? PhoneProtocolError)?.message, "move: bad field key")
        }
    }

    func testARelayTypedInGoesToTheComputer() throws {
        let relay = try XCTUnwrap(RelayAccess(address: " https://my-app.livekit.cloud/ ", key: " APIkey ", secret: "s3cret\n"))
        let data = try PhoneCodec.encode(.setup(id: "1", SetupChange(connection: .relay, relay: relay)))
        XCTAssertEqual(try canon(data), try canon(Data(#"{"t":"setup","id":"1","connection":"relay","relayAddress":"wss://my-app.livekit.cloud","relayKey":"APIkey","relaySecret":"s3cret"}"#.utf8)))
        XCTAssertFalse("\(FromPhone.setup(id: "1", SetupChange(connection: .relay, relay: relay)))".contains("s3cret"))
        XCTAssertNil(RelayAccess(address: "my-app", key: "k", secret: "s"))
        XCTAssertNil(RelayAccess(address: "wss://my-app.livekit.cloud", key: " ", secret: "s"))
    }

    func testOversizeEncodeThrows() {
        XCTAssertThrowsError(try PhoneCodec.encode(FromPhone.said(text: String(repeating: "x", count: 70_000)))) {
            XCTAssertTrue($0 is PhoneProtocolError)
        }
    }
}
