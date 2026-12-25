import XCTest
@testable import TalkativeCore

final class VoiceBarsTests: XCTestCase {
    private func mode(connected: Bool = true, agent: AgentHealth = .ready, busy: Bool = false, waiting: Bool = false,
                      out: Double = 0, mic: Double = 0, micOn: Bool = true) -> VoiceBars.Mode {
        VoiceBars.mode(connected: connected, agent: agent, busy: busy, waiting: waiting, outputRMS: out, micRMS: mic, micOn: micOn)
    }

    func testTheMode() {
        XCTAssertEqual(mode(connected: false, out: 0.5), .down)
        XCTAssertEqual(mode(agent: .down, out: 0.5, mic: 0.5), .down)
        XCTAssertEqual(mode(agent: .restarting), .listening)
        XCTAssertEqual(mode(busy: true, waiting: true, out: 0.02, mic: 0.5), .speaking)
        XCTAssertEqual(mode(out: 0.01), .listening, "the limit itself is quiet")
        XCTAssertEqual(mode(busy: true, waiting: true, mic: 0.05), .listening, "the owner's voice beats the agent's work")
        XCTAssertEqual(mode(busy: true, waiting: true), .waiting)
        XCTAssertEqual(mode(busy: true, mic: 0.005), .working)
        XCTAssertEqual(mode(busy: true, mic: 0.5, micOn: false), .working, "a muted microphone is not heard")
        XCTAssertEqual(mode(mic: 0.5, micOn: false), .muted)
        XCTAssertEqual(mode(), .listening)
    }

    func testAFullVoiceDrawsTheIcon() {
        let full = Array(repeating: 1.0, count: 14)
        XCTAssertEqual(VoiceBars.heights(mode: .speaking, t: 3, output: full, mic: []), VoiceBars.shape)
        XCTAssertEqual(VoiceBars.heights(mode: .listening, t: 3, output: [], mic: full), VoiceBars.shape)
    }

    func testEachBandMovesOneBar() {
        for band in 0..<14 {
            var levels = Array(repeating: 0.0, count: 14)
            levels[band] = 1
            let moved = VoiceBars.heights(mode: .speaking, t: 0, output: levels, mic: []).filter { $0 > 0.12 }
            XCTAssertEqual(moved.count, 1, "band \(band)")
        }
        var low = Array(repeating: 0.0, count: 14)
        low[3] = 1
        XCTAssertEqual(VoiceBars.heights(mode: .speaking, t: 0, output: low, mic: [])[2], 1, "a voice moves the middle bar")
    }

    func testHeightsStayInTheMark() {
        let wild = (0..<14).map { Double($0) - 5 }
        for m in [VoiceBars.Mode.speaking, .listening, .working, .waiting, .muted, .down] {
            for t in stride(from: 0.0, to: 20, by: 0.37) {
                let h = VoiceBars.heights(mode: m, t: t, output: wild, mic: wild)
                XCTAssertEqual(h.count, 5)
                XCTAssertTrue(h.allSatisfy { $0 >= 0.1 && $0 <= 1 }, "\(m) at \(t): \(h)")
            }
        }
    }

    func testNoLevelsYet() {
        XCTAssertEqual(VoiceBars.heights(mode: .speaking, t: 0, output: [], mic: []), Array(repeating: 0.12, count: 5))
    }

    func testOnlyTheStillModesAreStill() {
        for m in [VoiceBars.Mode.speaking, .listening, .working, .waiting, .muted, .down] {
            let moves = VoiceBars.heights(mode: m, t: 0, output: [], mic: []) != VoiceBars.heights(mode: m, t: 0.8, output: [], mic: [])
            if VoiceBars.isStill(m) { XCTAssertFalse(moves, "\(m)") }
        }
        XCTAssertNotEqual(VoiceBars.heights(mode: .working, t: 0, output: [], mic: []), VoiceBars.heights(mode: .working, t: 0.8, output: [], mic: []))
        XCTAssertNotEqual(VoiceBars.heights(mode: .listening, t: 0, output: [], mic: []), VoiceBars.heights(mode: .listening, t: 0.8, output: [], mic: []))
        XCTAssertFalse(VoiceBars.isStill(.speaking))
    }

    func testOutlines() {
        let bars = VoiceBars.outlines(VoiceBars.shape, height: 100)
        XCTAssertEqual(bars.count, 5)
        let slant = tan(10 * Double.pi / 180)
        for (b, p) in bars.enumerated() {
            XCTAssertEqual(p.count, 4)
            XCTAssertEqual(p[1].x - p[0].x, 20, accuracy: 1e-9)
            XCTAssertEqual(p[2].y - p[1].y, VoiceBars.shape[b] * 100, accuracy: 1e-9)
            XCTAssertEqual((p[1].x - p[2].x) / (p[2].y - p[1].y), slant, accuracy: 1e-9, "leans like the letters")
        }
        // through the middle, the gaps are half a bar and the mark is centred
        let middle = bars.map { (($0[0].x + $0[3].x) / 2, ($0[1].x + $0[2].x) / 2) }
        for (a, b) in zip(middle, middle.dropFirst()) { XCTAssertEqual(b.0 - a.1, 10, accuracy: 1e-9) }
        XCTAssertEqual(middle.first!.0, -middle.last!.1, accuracy: 1e-9)
        for p in bars.flatMap({ $0 }) { XCTAssertLessThanOrEqual(abs(p.x), VoiceBars.width(height: 100) / 2 + 1e-9) }
    }

    func testAVoiceIsHeldThroughShortSilences() {
        var v = VoiceHold()
        let t = Date(timeIntervalSince1970: 1000)
        XCTAssertFalse(v.isOn(now: t))
        v.heard(rms: 0.01, now: t)
        XCTAssertFalse(v.isOn(now: t), "the limit itself is quiet")
        v.heard(rms: 0.2, now: t)
        v.heard(rms: 0, now: t.addingTimeInterval(0.5))
        XCTAssertTrue(v.isOn(now: t.addingTimeInterval(0.6)))
        XCTAssertFalse(v.isOn(now: t.addingTimeInterval(0.7)))
    }
}
