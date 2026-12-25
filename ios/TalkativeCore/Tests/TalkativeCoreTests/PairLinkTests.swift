import XCTest
@testable import TalkativeCore

final class PairLinkTests: XCTestCase {
    private struct Samples: Decodable {
        struct Good: Decodable { let link, address, code: String; let `private`: Bool }
        let good: [Good]
        let bad: [String]
    }

    private func samples() throws -> Samples {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "pair-links", withExtension: "json", subdirectory: "Fixtures"))
        return try JSONDecoder().decode(Samples.self, from: Data(contentsOf: url))
    }

    func testReadsWhatTheComputerShows() throws {
        for s in try samples().good {
            let link = try XCTUnwrap(PairLink(s.link), s.link)
            XCTAssertEqual(link.address, s.address)
            XCTAssertEqual(link.code, s.code)
            XCTAssertEqual(link.isPrivate, s.private, s.link)
            XCTAssertNoThrow(try PairAddress.parse(link.address))
        }
    }

    func testRefusesEverythingElse() throws {
        for s in try samples().bad { XCTAssertNil(PairLink(s), s) }
    }

    func testCaseAndSpacesDoNotMatter() {
        XCTAssertEqual(PairLink(" TALKATIVE://PAIR?v=1&a=100.64.0.1&c=Amber-Wire-Lantern\n")?.code, "amber wire lantern")
    }

    /// The owner has to be able to read what a link offers, whoever made it.
    func testRefusesOnesTooLongToRead() {
        XCTAssertNil(PairLink("talkative://pair?v=1&a=100.64.0.1&c=\(String(repeating: "a", count: 600))-fern-dune"))
        XCTAssertNil(PairLink("talkative://pair?v=1&a=\(String(repeating: "a.", count: 300))ts.net&c=oak-fern-dune"))
    }

    func testOwnNetworks() {
        for h in ["10.1.2.3", "100.64.0.1", "100.127.255.255", "172.16.0.1", "172.31.9.9", "192.168.0.1", "pc.tail1.ts.net"] { XCTAssertTrue(PairLink.isPrivate(host: h), h) }
        for h in ["100.63.0.1", "100.128.0.1", "172.32.0.1", "8.8.8.8", "ts.net", "10.1.2", "10.1.2.300", "evilts.net", "127.0.0.1", "010.8.8.8", "0100.64.0.1", "10.0.0.010"] { XCTAssertFalse(PairLink.isPrivate(host: h), h) }
    }
}
