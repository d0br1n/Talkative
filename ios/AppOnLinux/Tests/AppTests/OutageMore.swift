import AVFoundation
import UIKit
import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class OutageMore: AppCase {
    override func setUp() async throws { try await super.setUp(); UIApplication.shared.labTasks = [:]; UIApplication.shared.applicationState = .active }
    private func ms(_ n: UInt64) async { try? await Task.sleep(nanoseconds: n * 1_000_000) }
    private func refused(_ e: LiveKitErrorType, times: Int) async {
        Lab.shared.micErrors = Array(repeating: LiveKitError(e), count: times)
        room.labDrops(LiveKitError(.network))
        await until("muted") { !model.state.mic && Lab.shared.rooms.count == 2 }
    }

    func testAMicrophoneRefusedWithTheAppOpenIsOffUntilTheOwnerUnmutes() async {
        pair(); await listening()
        await refused(.audioEngine, times: 1)
        await ms(500)
        XCTAssertFalse(model.state.mic); XCTAssertEqual(status, "Muted")
    }
    func testUnmuteDuringACallThatFailsWhileLockedDoesNotStartTheTries() async {
        pair(); await listening()
        session.labInterruption(.began); await settle()
        session.labRefusals = 1
        Lab.shared.micErrors = [LiveKitError(.audioEngine)]
        Lab.shared.onMicError = { _ in }
        room.labRollback()
        model.send(.mic(on: true)); model.setActive(false)
        await until("failed") { !model.state.mic }
        let tries = session.labTries
        await ms(500)
        XCTAssertEqual(session.labTries, tries, "nobody takes the sound from a call")
        session.labInterruption(.ended)
        await until("back after it") { model.state.mic && room.labIsPublished }
    }
    func testTheTriesWaitForAConnectionThatIsAwayAgain() async {
        pair(); await listening()
        model.setActive(false)
        await refused(.audioEngine, times: 1)
        room.labDrops(LiveKitError(.network)) // the rejoin comes after 1 s, the first try after 0.1
        await until("connected again") { Lab.shared.rooms.count == 3 && model.state.connection == .connected }
        await until("back by itself") { model.state.mic && room.labIsPublished }
    }
    func testNobodyTakesTheSoundOnceTheRoomIsLeft() async {
        pair(); await listening()
        model.setActive(false)
        await refused(.audioEngine, times: 9)
        room.labDrops(LiveKitError(.duplicateIdentity))
        await until("left") { model.state.connection == .left }
        await settle()
        let tries = session.labTries
        await ms(500)
        XCTAssertEqual(session.labTries, tries); XCTAssertFalse(session.labIsActive)
    }
    func testOpeningTheAppGivesTheTriesBack() async {
        pair(); await listening()
        model.setActive(false)
        await refused(.audioEngine, times: 4)
        await ms(700)
        XCTAssertFalse(model.state.mic)
        model.setActive(true)
        await until("back") { model.state.mic && room.labIsPublished }
        model.setActive(false)
        Lab.shared.micErrors = [LiveKitError(.audioEngine)]
        room.labDrops(LiveKitError(.network))
        await until("muted") { !model.state.mic && Lab.shared.rooms.count == 3 }
        await until("back by itself") { model.state.mic && room.labIsPublished }
    }
    func testASoundEngineThatStoppedLongAfterTheJoinIsNoticedWhenTheAppIsOpened() async {
        pair(); await listening()
        await ms(200) // the check after the join is over
        model.setActive(false)
        Lab.shared.engineRuns = false
        await ms(250)
        XCTAssertEqual(Lab.shared.rooms.count, 1)
        model.setActive(true)
        await until("joined anew") { Lab.shared.rooms.count == 2 && room.labIsPublished }
    }
    func testOpeningTheAppDoesNotHurryLiveKitsOwnPublish() async {
        pair(); await listening()
        model.setActive(false)
        let before = room.labMic.count
        await room.labFullReconnect(emptiedFirst: false) {}
        await ms(10)
        model.setActive(true)
        await ms(90)
        room.labRepublishes()
        await ms(200)
        XCTAssertEqual(room.labMic.count, before)
    }
    func testTheEngineIsOnlyTakenAwayWhenItFailed() async {
        pair(); await listening()
        await refused(.timedOut, times: 1)
        await settle()
        XCTAssertEqual(Lab.shared.engineCalls, ["stop recording"])
    }
    // R14, R15
    func testTheMicrophoneWaitsForTheRepairedEngine() async {
        for leaves in [false, true] {
            try? await setUp(); pair(); await listening()
            await refused(.audioEngine, times: 1)
            await settle()
            Lab.shared.engineCalls = []; Lab.shared.engineTime = 0.05
            Lab.shared.micErrors = [LiveKitError(.audioEngine)]
            model.send(.mic(on: true))
            await until("failed") { !model.state.mic }
            if leaves { model.leave(); model.join() }
            model.send(.mic(on: true))
            await until("published") { model.state.mic && room.labIsPublished }
            XCTAssertEqual(Lab.shared.engineCalls, ["stop recording", "not available", "available"], "\(leaves)")
            model.leave()
        }
    }
    func testAPublishThatTakesLongIsNotAskedForAgain() async {
        pair(); await listening()
        model.send(.mic(on: false)); await settle()
        await ms(200)
        Lab.shared.publishTime = 200_000_000
        let before = room.labMic.count
        model.send(.mic(on: true))
        model.setActive(false); model.setActive(true)
        await ms(500)
        XCTAssertEqual(room.labMic.count, before + 1)
    }
    func testOpeningTheAppDoesNotEndLiveKitsTries() async {
        pair(); await listening()
        await ms(200)
        model.setActive(false)
        room.labStartsReconnect(); await settle()
        Lab.shared.engineRuns = false
        model.setActive(true)
        await ms(200)
        XCTAssertEqual(Lab.shared.rooms.count, 1)
    }
    func testLeavingGivesTheTimeBack() async {
        pair(); await listening()
        Lab.shared.joinErrors = [LiveKitError(.network)]
        room.labDrops(LiveKitError(.network))
        await until("asked") { UIApplication.shared.labTasks.count == 1 }
        model.leave()
        XCTAssertEqual(UIApplication.shared.labTasks.count, 0)
    }
    func testAMicrophoneThatIsNotThereIsNotTriedAgain() async {
        for e in [LiveKitErrorType.deviceNotFound, .insufficientPermissions] {
            try? await setUp(); pair(); await listening()
            model.setActive(false)
            await refused(e, times: 5)
            await ms(500)
            XCTAssertEqual(Lab.shared.micErrors.count, 4, "\(e)")
            model.leave()
        }
    }
    func testTheLogHasALineForEachStep() async {
        pair(); await listening()
        model.setActive(false); UIApplication.shared.applicationState = .background
        room.labStartsReconnect(); await settle()
        await room.labFullReconnect(emptiedFirst: false) { await self.settle() }
        await settle()
        Lab.shared.micErrors = [LiveKitError(.audioEngine)]
        room.labDrops(LiveKitError(.network))
        for what in ["connection lost", "joining anew", "LiveKit gave up", "microphone failed", "microphone published"] {
            await until(what, for: 9) { voice.all("log", "text").contains { ($0 as! String).contains("\(what): the app is") } }
        }
    }
    // R1b
    func testLiveKitGoesOnTryingForLongByARelayToo() {
        XCTAssertGreaterThanOrEqual(RelayRoom(key: Data(0..<32), delegate: RoomEvents())!.room.labAttempts, 400)
    }
    // the trial room
    func testAWayThatIsGivenUpGivesTheTimeBack() async {
        pair(); await listening()
        room.labSays("voice-1", setupJSON("tailscale"))
        await until("setup") { model.state.computer.inForce != nil }
        let old = room
        let id = model.set(SetupChange(connection: .relay))
        old.labSays("voice-1", #"{"t":"move","id":"\#(id)","to":"relay","address":"wss://x.livekit.cloud","room":"r","token":"t2","key":"\#(Data(0..<32).base64EncodedString())"}"#)
        await until("tried") { Lab.shared.rooms.count == 2 && room.connectionState == .connected }
        await settle()
        room.labDrops(LiveKitError(.network))
        await until("asked") { UIApplication.shared.labTasks.count == 1 }
        old.labSays("voice-1", setupJSON("tailscale", #","id":"\#(id)","error":"no""#))
        await until("given back") { UIApplication.shared.labTasks.isEmpty }
        XCTAssertEqual(model.state.connection, .connected)
        await ms(1300)
        XCTAssertEqual(Lab.shared.rooms.count, 2); XCTAssertTrue(UIApplication.shared.labTasks.isEmpty)
    }
    func testTheTimeIsAskedForOnce() async {
        pair(); await listening()
        await room.labFullReconnect(emptiedFirst: false) {
            await self.settle()
            Lab.shared.joinErrors = [LiveKitError(.network)]
            self.room.labDrops(LiveKitError(.network))
            await self.settle()
            XCTAssertEqual(UIApplication.shared.labTasks.count, 1)
        }
        model.leave()
        XCTAssertEqual(UIApplication.shared.labTasks.count, 0)
    }
    func testWithoutEarbudsTheLoudspeaker() async {
        pair(); await listening()
        XCTAssertTrue(session.labOptions.contains(.defaultToSpeaker))
    }
    func testAFirstPublishThatTakesLongIsNotAskedForAgain() async {
        Lab.shared.publishTime = 200_000_000
        pair()
        await until("asked") { room.labMic == [true] }
        model.setActive(false); model.setActive(true)
        await until("published") { room.labIsPublished }
        await ms(300)
        XCTAssertEqual(room.labMic, [true])
    }
}
