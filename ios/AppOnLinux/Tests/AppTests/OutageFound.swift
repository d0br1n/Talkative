import AVFoundation
import UIKit
import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class OutageFound: AppCase {
    override func setUp() async throws { try await super.setUp(); UIApplication.shared.labTasks = [:] }
    private func ms(_ n: UInt64) async { try? await Task.sleep(nanoseconds: n * 1_000_000) }
    private func mutedAndRejoined() async {
        pair(); await listening()
        model.send(.mic(on: false)); await settle()
        room.labDrops(LiveKitError(.network))
        await until("rejoined") { Lab.shared.rooms.count == 2 && model.state.connection == .connected }
        await settle()
        Lab.shared.engineTime = 0.15
        Lab.shared.micErrors = [LiveKitError(.audioEngine)]
    }
    func testTheLastTapCountsWhileTheEngineIsPutRight() async {
        await mutedAndRejoined()
        model.send(.mic(on: true))
        await until("failed") { !model.state.mic }
        let before = room.labMic.count
        model.send(.mic(on: true)); await ms(5); model.send(.mic(on: false))
        await ms(700)
        XCTAssertFalse(room.labMic.dropFirst(before).contains(true), "nothing is heard of who has muted: \(room.labMic.dropFirst(before))")
    }
    func testUnmuteRightAfterATryOutThatFailed() async {
        await mutedAndRejoined()
        _ = model.tryOut("ship it", id: nil)
        await until("failed") { !model.state.mic }
        model.send(.mic(on: true))
        await ms(700)
        XCTAssertTrue(model.state.mic); XCTAssertTrue(room.labIsPublished, "shown as listening")
    }
    func testTheTimeIsKeptUntilTheAppHasPublishedItself() async {
        pair(); await listening()
        model.setActive(false)
        Lab.shared.publishTime = 80_000_000
        let before = room.labMic.count
        await room.labFullReconnect(emptiedFirst: false) {}
        await until("the app does it") { room.labMic.count > before }
        XCTAssertEqual(UIApplication.shared.labTasks.count, 1)
        await until("published") { room.labIsPublished }
        await until("given back") { UIApplication.shared.labTasks.isEmpty }
    }
    func testALookAtThePhoneDuringANewJoinKeepsTheTime() async {
        pair(); await listening()
        model.setActive(false)
        await room.labFullReconnect(emptiedFirst: false) {
            await self.settle()
            self.model.setActive(true); await self.ms(20); self.model.setActive(false)
            await self.ms(120)
            XCTAssertEqual(UIApplication.shared.labTasks.count, 1)
        }
        await until("given back") { UIApplication.shared.labTasks.isEmpty }
    }
    func testOpeningAnAppThatHasLeftTakesNoSound() async {
        pair(); await listening()
        model.setActive(false)
        Lab.shared.micErrors = Array(repeating: LiveKitError(.audioEngine), count: 50)
        room.labDrops(LiveKitError(.network))
        await until("muted") { !model.state.mic && Lab.shared.rooms.count == 2 }
        room.labDrops(LiveKitError(.duplicateIdentity))
        await until("left") { model.state.connection == .left }
        await settle()
        model.setActive(true); await settle()
        XCTAssertFalse(session.labIsActive)
        Lab.shared.micErrors = []
        model.join()
        await until("on again") { model.state.mic && room.labIsPublished }
    }
}
