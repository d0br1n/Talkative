import AVFoundation
import UIKit
import XCTest
import LiveKit
import TalkativeCore
@testable import App

/// With the rules of WebRTC's own engine instead of a flag.
@MainActor final class SoundEngine: AppCase {
    var adm: Adm { Lab.shared.adm! }
    override func setUp() async throws { try await super.setUp(); UIApplication.shared.labTasks = [:]; Lab.shared.adm = Adm() }

    /// The owner is muted since before the last join. A call comes; during it they tap the microphone. Then the call ends.
    private func aTapDuringACall() async {
        pair(); await listening()
        model.send(.mic(on: false)); await settle()
        room.labDrops(LiveKitError(.network))
        await until("rejoined, muted") { Lab.shared.rooms.count == 2 && model.state.connection == .connected }
        await settle()
        adm.mayStart = { _ in false }; session.labRefusals = 1000
        adm.interruption(true); session.labInterruption(.began); await settle()
        model.send(.mic(on: true))
        try? await Task.sleep(nanoseconds: 200_000_000)
        adm.mayStart = { _ in true }; session.labRefusals = 0
        adm.interruption(false); session.labInterruption(.ended)
        try? await Task.sleep(nanoseconds: 300_000_000)
    }

    func testTapDuringACall() async {
        await aTapDuringACall()
        XCTAssertTrue(adm.isHeard, "not heard"); XCTAssertTrue(adm.hears, "no voice")
        let before = Lab.shared.rooms.count
        model.setActive(false); model.setActive(true)
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        XCTAssertLessThanOrEqual(Lab.shared.rooms.count - before, 1, "joins again and again")
        XCTAssertTrue(adm.hears)
    }

    /// What the repair is for: iOS refuses input only.
    func testRefusedInputOnlyIsRepaired() async {
        pair(); await listening()
        model.setActive(false)
        adm.mayStart = { !$0 }
        room.labDrops(LiveKitError(.network))
        await until("muted") { !model.state.mic && Lab.shared.rooms.count == 2 }
        await until("voice") { adm.hears }
        try? await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertTrue(adm.hears); XCTAssertTrue(adm.state.available)
        adm.mayStart = { _ in true }
        model.setActive(true)
        await until("heard") { adm.isHeard }
    }

    /// The app is looked at for a moment while LiveKit joins anew, and locked again.
    func testALookDuringANewJoinKeepsTheTime() async {
        Lab.shared.adm = nil
        pair(); await listening()
        model.setActive(false)
        var before = -1, after = -1
        await room.labFullReconnect(emptiedFirst: false) {
            await self.settle(); before = UIApplication.shared.labTasks.count
            self.model.setActive(true); try? await Task.sleep(nanoseconds: 120_000_000); self.model.setActive(false)
            await self.settle(); after = UIApplication.shared.labTasks.count
        }
        XCTAssertEqual(after, before)
    }

    /// A pairing that lapses while LiveKit tries.
    func testALapsedPairingWhileLiveKitTries() async {
        Lab.shared.adm = nil
        let b64 = Data(#"{"exp":\#(Int(Date().timeIntervalSince1970) + 3601)}"#.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
        model.enter(Credentials(pairURL: URL(string: "http://100.64.0.1:7890/pair")!, livekitURL: "ws://100.64.0.1:7880", token: "h.\(b64).s")); await listening()
        room.labStartsReconnect()
        try? await Task.sleep(nanoseconds: 1_300_000_000)
        model.setActive(false); model.setActive(true)
        try? await Task.sleep(nanoseconds: 300_000_000)
        let stuck = model.credentials != nil
        room.labDrops(LiveKitError(.network)); await settle()
        XCTAssertFalse(stuck)
    }

    /// A sentence typed in the first moments of an outage that then lasts, so that LiveKit joins anew and drops what it held.
    func testWordsTypedEarlyInALongOutage() async {
        Lab.shared.adm = nil
        pair(); await listening()
        voice.here = false
        room.labStartsReconnect(); await until("Reconnecting") { model.state.connection == .reconnecting }
        model.say("write the notes"); await settle()
        await room.labFullReconnect(emptiedFirst: false) { await self.settle() }
        voice.here = true
        await until("back") { model.state.connection == .connected }
        try? await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertGreaterThan(model.state.unsent, 0, "nobody says that it was lost")
    }

    /// The engine is taken away for a moment while the voice plays, three times. Nothing waits for anything for good.
    func testRepairsBesideJoinsAndTaps() async {
        for _ in 0..<15 {
            Lab.shared = Lab(); Lab.shared.adm = Adm(); model.leave(); model = AppModel(); start(Computer("voice-1"))
            pair(); await listening()
            adm.mayStart = { i in !i || Int.random(in: 0..<3) == 0 }
            for _ in 0..<12 {
                switch Int.random(in: 0..<4) {
                case 0: model.send(.mic(on: Bool.random()))
                case 1: room.labDrops(LiveKitError(.network)); model.setActive(false); model.setActive(true)
                case 2: model.setActive(false); model.setActive(true)
                default: await room.labFullReconnect(emptiedFirst: Bool.random()) {}
                }
                try? await Task.sleep(nanoseconds: UInt64.random(in: 0..<30_000_000))
            }
            adm.mayStart = { _ in true }
            model.setActive(false); model.setActive(true)
            await until("connected", for: 6) { model.state.connection == .connected }
            model.send(.mic(on: true))
            await until("heard", for: 6) { adm.isHeard && model.state.mic && adm.state.available }
        }
    }
}
