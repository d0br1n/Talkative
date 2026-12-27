import AVFoundation
import UIKit
import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class Outage: AppCase {
    override func setUp() async throws { try await super.setUp(); UIApplication.shared.labTasks = [:] }

    func testLiveKitGoesOnTryingForLong() async {
        pair(); await listening()
        XCTAssertGreaterThanOrEqual(room.labAttempts, 400)
    }

    // MARK: - The microphone, with the phone locked

    func testAMicrophoneRefusedWhileLockedIsTriedAgainAndComesBack() async {
        pair(); await listening()
        model.setActive(false)
        Lab.shared.micErrors = [LiveKitError(.audioEngine), LiveKitError(.audioEngine)]
        room.labDrops(LiveKitError(.network))
        await until("muted meanwhile") { !model.state.mic && Lab.shared.rooms.count == 2 }
        XCTAssertEqual(status, "Muted")
        await until("back by itself") { model.state.mic && room.labIsPublished }
        XCTAssertEqual(voice.all("mic", "on").last as? Bool, true, "the computer knows it")
        XCTAssertEqual(status, "Listening")
    }

    func testAMicrophoneRefusedForGoodWhileLockedComesBackWhenTheAppIsOpened() async {
        pair(); await listening()
        model.setActive(false)
        Lab.shared.micErrors = Array(repeating: LiveKitError(.audioEngine), count: 20)
        room.labDrops(LiveKitError(.network))
        await until("muted") { !model.state.mic && Lab.shared.rooms.count == 2 }
        try? await Task.sleep(nanoseconds: 900_000_000)
        XCTAssertEqual(Lab.shared.micErrors.count, 16, "the join and three more tries, no more: each may cut the voice off")
        Lab.shared.micErrors = []
        model.setActive(true)
        await until("back") { model.state.mic && room.labIsPublished }
    }

    func testAfterOneThatCameBackTheNextIsTriedAgainToo() async {
        pair(); await listening()
        model.setActive(false)
        for n in 2...3 {
            Lab.shared.micErrors = Array(repeating: LiveKitError(.timedOut), count: 3)
            room.labDrops(LiveKitError(.network))
            await until("muted") { !model.state.mic && Lab.shared.rooms.count == n }
            await until("back, by the last try") { model.state.mic && room.labIsPublished }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
    }

    func testTheVoiceIsHeardAgainAfterARefusedMicrophone() async {
        pair(); await listening()
        model.setActive(false)
        Lab.shared.micErrors = Array(repeating: LiveKitError(.audioEngine), count: 20)
        room.labDrops(LiveKitError(.network))
        await until("muted") { !model.state.mic }
        await until("the sound runs") { Lab.shared.engineRuns }
        XCTAssertEqual(Lab.shared.engineCalls.suffix(3), ["stop recording", "not available", "available"])
    }

    func testWhoMutedThemselvesStaysMuted() async {
        pair(); await listening()
        model.send(.mic(on: false))
        await until("off") { !room.labIsPublished }
        model.setActive(false)
        room.labDrops(LiveKitError(.network))
        await until("rejoined") { Lab.shared.rooms.count == 2 && model.state.connection == .connected }
        try? await Task.sleep(nanoseconds: 500_000_000)
        model.setActive(true)
        await settle()
        XCTAssertFalse(model.state.mic)
        XCTAssertFalse(room.labIsPublished)
    }

    func testAMicrophoneThatIsNotAllowedIsNotTriedAgain() async {
        pair(); await listening()
        model.setActive(false)
        Lab.shared.micErrors = Array(repeating: LiveKitError(.deviceAccessDenied), count: 5)
        room.labDrops(LiveKitError(.network))
        await until("muted") { !model.state.mic && Lab.shared.rooms.count == 2 }
        try? await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(Lab.shared.micErrors.count, 4)
    }

    func testACallEndsTheTries() async {
        pair(); await listening()
        model.setActive(false)
        Lab.shared.micErrors = [LiveKitError(.audioEngine)]
        room.labDrops(LiveKitError(.network))
        await until("muted") { !model.state.mic && Lab.shared.rooms.count == 2 }
        session.labInterruption(.began)
        let tries = session.labTries
        try? await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(session.labTries, tries, "nobody takes the sound from a call")
        session.labInterruption(.ended)
        await until("back after the call") { model.state.mic && room.labIsPublished }
    }

    // MARK: - LiveKit's own reconnect

    func testAMicrophoneLiveKitDidNotPublishAgainIsNoticed() async {
        pair(); await listening()
        await room.labFullReconnect(emptiedFirst: false) {}
        await until("published by the app") { room.labIsPublished }
        XCTAssertEqual(Lab.shared.rooms.count, 1)
        XCTAssertTrue(model.state.mic)
    }

    func testAMicrophoneThatIsThereIsLeftAlone() async {
        pair(); await listening()
        let before = room.labMic.count
        await room.labFullReconnect(emptiedFirst: false) {}
        room.labRepublishes()
        try? await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(room.labMic.count, before)
        XCTAssertEqual(Lab.shared.rooms.count, 1)
    }

    func testASoundEngineThatStoppedIsNoticedWhenTheAppIsOpened() async {
        pair(); await listening()
        model.setActive(false)
        Lab.shared.engineRuns = false
        model.setActive(true)
        await until("joined anew") { Lab.shared.rooms.count == 2 && room.labIsPublished }
        await until("Listening") { status == "Listening" }
    }

    // MARK: - While the connection is away

    func testWordsTypedInALongOutageAreNotTakenForSent() async {
        RoomController.serverMemory = 0.1
        defer { RoomController.serverMemory = 20 }
        pair(); await listening()
        room.labStartsReconnect()
        await until("Reconnecting") { model.state.connection == .reconnecting }
        model.send(.said(text: "at once"))
        await settle()
        XCTAssertEqual(room.labSent.last?["text"] as? String, "at once", "a short drop: LiveKit delivers it")
        try? await Task.sleep(nanoseconds: 150_000_000)
        model.send(.said(text: "much later"))
        await settle()
        XCTAssertEqual(room.labSent.last?["text"] as? String, "at once")
        XCTAssertEqual(model.state.entries.last, .error("Not connected; that wasn't sent."))
    }

    func testIOSIsAskedForTimeWhenTheConnectionIsMadeAnew() async {
        pair(); await listening()
        XCTAssertEqual(UIApplication.shared.labTasks.count, 0)
        room.labStartsReconnect()
        await settle()
        XCTAssertEqual(UIApplication.shared.labTasks.count, 0, "LiveKit's sound still runs")
        var during = 0
        await room.labFullReconnect(emptiedFirst: false) { await self.settle(); during = UIApplication.shared.labTasks.count }
        XCTAssertEqual(during, 1)
        await until("given back") { UIApplication.shared.labTasks.isEmpty }
        Lab.shared.joinErrors = [LiveKitError(.network)]
        room.labDrops(LiveKitError(.network))
        await until("asked again") { UIApplication.shared.labTasks.count == 1 }
        UIApplication.shared.labTasks.values.first?()
        XCTAssertEqual(UIApplication.shared.labTasks.count, 0, "over in time")
        await until("connected", for: 5) { model.state.connection == .connected }
        XCTAssertEqual(UIApplication.shared.labTasks.count, 0)
    }

    func testTheLogSaysWhatCheck14Asks() async {
        pair(); await listening()
        room.labStartsReconnect()
        await room.labFullReconnect(emptiedFirst: false) { await self.settle() }
        await until("told", for: 4) { voice.all("log", "text").contains { ($0 as! String).contains("sound engine") } }
    }
}
