import XCTest
@testable import TalkativeCore

final class RelayLinkTests: XCTestCase {
    private struct Samples: Decodable {
        struct Good: Decodable { let link, address, apiKey, room, token: String; let expires: Int; let secret, signature: Data }
        struct Bad: Decodable { let why, link: String }
        struct Relay: Decodable { let good: [Good]; let bad: [Bad] }
        let relay: Relay
    }

    private func samples() throws -> Samples.Relay {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "pair-links", withExtension: "json", subdirectory: "Fixtures"))
        return try JSONDecoder().decode(Samples.self, from: Data(contentsOf: url)).relay
    }

    func testReadsWhatTheComputerShows() throws {
        let good = try samples().good
        XCTAssertFalse(good.isEmpty)
        for s in good {
            let o = try XCTUnwrap(RelayOffer(s.link), s.link)
            XCTAssertEqual([o.address, o.apiKey, o.room, o.token], [s.address, s.apiKey, s.room, s.token])
            XCTAssertEqual(o.expires, s.expires)
            XCTAssertEqual(o.secret, s.secret)
            XCTAssertEqual(o.signature, s.signature)
            XCTAssertTrue(RelayAddress.isValid(o.address), o.address)
            XCTAssertEqual(PairingCode(s.link), .relay(o))
        }
    }

    func testRefusesEverythingElse() throws {
        let bad = try samples().bad
        XCTAssertGreaterThan(bad.count, 20)
        for s in bad {
            XCTAssertNil(RelayOffer(s.link), s.why)
            // the words of version 1 are not read as another version either
            XCTAssertNil(PairingCode(s.link), s.why)
        }
    }

    func testALinkOfVersion1IsStillOne() throws {
        let code = try XCTUnwrap(PairingCode("talkative://pair?v=1&a=100.64.0.1&c=amber-wire-lantern"))
        guard case .direct(let link) = code else { return XCTFail() }
        XCTAssertEqual(link.address, "100.64.0.1")
        XCTAssertNil(RelayOffer("talkative://pair?v=1&a=100.64.0.1&c=amber-wire-lantern"))
    }

    /// Without a camera the link is copied from a terminal, which breaks it into lines.
    func testLineBreaksDoNotMatter() throws {
        let link = try XCTUnwrap(samples().good.first).link
        XCTAssertEqual(RelayOffer("\(link.prefix(80))\n\(link.dropFirst(80).prefix(80))\r\n  \(link.dropFirst(160))\n"), RelayOffer(link))
    }

    func testDigitsOfOtherScriptsAreNone() throws {
        let link = try XCTUnwrap(samples().good.first).link
        XCTAssertNil(RelayOffer(link.dropLast() + "\u{0663}"))
    }

    func testLapses() throws {
        let o = try XCTUnwrap(RelayOffer(try XCTUnwrap(samples().good.first).link))
        XCTAssertFalse(o.hasLapsed(now: Date(timeIntervalSince1970: Double(o.expires) * 60 - 1)))
        XCTAssertTrue(o.hasLapsed(now: Date(timeIntervalSince1970: Double(o.expires) * 60)))
        XCTAssertEqual(o.host, "talkative-ab12cd34.livekit.cloud")
    }

    func testWhatTheOwnerTypes() {
        for t in ["wss://my-app.livekit.cloud", " https://My-App.livekit.cloud/ ", "my-app.livekit.cloud"] {
            XCTAssertEqual(RelayAddress.typed(t), "wss://my-app.livekit.cloud", t)
        }
        XCTAssertEqual(RelayAddress.typed("relay.example.org:7443"), "wss://relay.example.org:7443")
        for t in ["", "my-app", "ws://relay.example.org", "http://relay.example.org", "relay.example.org/x", "a@relay.example.org", "relay.example.org:0",
                  "ws://127.0.0.1:7880", "127.0.0.1:7880", "wss://"] {
            XCTAssertNil(RelayAddress.typed(t), t)
        }
    }

    func testOnlyAddressesOfARelay() {
        for a in ["wss://a.livekit.cloud", "wss://relay.example.org", "wss://relay.example.org:7443", "ws://127.0.0.1:7880"] { XCTAssertTrue(RelayAddress.isValid(a), a) }
        for a in ["ws://relay.example.org", "https://a.livekit.cloud", "wss://a", "wss://a.livekit.cloud/x", "wss://", "", "wss://A.livekit.cloud", "ws://127.0.0.1"] {
            XCTAssertFalse(RelayAddress.isValid(a), a)
        }
    }
}
