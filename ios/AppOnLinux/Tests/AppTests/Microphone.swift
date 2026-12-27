import AVFoundation
import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class Microphone: AppCase {
    private static let denied = Entry.error("Talkative may not use the microphone. Allow it in the Settings app, under Talkative.")

    func testADropWhileTheMicrophoneIsPublishedDoesNotMute() async {
        for type in [LiveKitErrorType.network, .cancelled, .invalidState, .serverPingTimedOut] {
            try? await setUp()
            // the second try comes at once, while the connection is still away
            Lab.shared.micErrors = [LiveKitError(type), LiveKitError(.invalidState)]
            pair()
            await until("both failed") { Lab.shared.micErrors.isEmpty }
            await settle()
            XCTAssertTrue(model.state.mic, "\(type)")
            XCTAssertFalse(room.labIsPublished)
            room.labQuickReconnect()
            await until("published") { room.labIsPublished }
            await settle()
            XCTAssertEqual(status, "Listening")
            room.labDrops(LiveKitError(.network))
            await until("rejoined") { Lab.shared.rooms.count == 2 && room.labIsPublished }
            XCTAssertTrue(model.state.mic)
            model.leave()
        }
    }

    func testAnUnmuteDuringADropIsNotLost() async {
        pair(); await listening()
        model.send(.mic(on: false))
        await until("off") { !room.labIsPublished }
        Lab.shared.micErrors = [LiveKitError(.network)]
        model.send(.mic(on: true))
        await until("failed") { Lab.shared.micErrors.isEmpty }
        await settle()
        XCTAssertTrue(model.state.mic)
        room.labQuickReconnect()
        await until("published") { room.labIsPublished }
    }

    func testAMicrophoneThatCannotBeHadIsOff() async {
        for type in [LiveKitErrorType.deviceNotFound, .audioEngine, .audioSession, .insufficientPermissions, .timedOut] {
            try? await setUp()
            Lab.shared.micErrors = [LiveKitError(type)]
            pair()
            await until("muted \(type)") { !model.state.mic }
            await settle()
            XCTAssertEqual(status, "Muted")
            XCTAssertEqual(model.state.entries, [], "\(type)")
            model.leave()
        }
    }

    func testAMicrophoneThatIsNotAllowedSaysSo() async {
        Lab.shared.micErrors = [LiveKitError(.deviceAccessDenied)]
        pair()
        await until("muted") { !model.state.mic }
        await settle()
        XCTAssertEqual(model.state.entries, [Microphone.denied])
        Lab.shared.micErrors = [LiveKitError(.deviceAccessDenied)]
        model.send(.mic(on: true))
        await until("again") { !model.state.mic }
        await settle()
        XCTAssertEqual(model.state.entries, [Microphone.denied, Microphone.denied], "once per try")
        room.labQuickReconnect()
        await settle()
        XCTAssertEqual(model.state.entries.count, 2)
        model.send(.mic(on: true))
        await until("allowed now") { room.labIsPublished }
        XCTAssertTrue(model.state.mic)
    }

    // MARK: - A call

    private func call() async {
        pair(); await listening()
        session.labInterruption(.began)
        await until("off") { !model.state.mic }
        await settle()
        voice.got = []
        session.labTries = 0
    }

    func testAnInterruptionThatEndsBringsTheMicrophoneBack() async {
        await call()
        session.labInterruption(.ended)
        await until("on") { model.state.mic }
        await settle()
        XCTAssertTrue(session.labIsActive)
        XCTAssertEqual(voice.all("mic", "on") as? [Bool], [true])
    }

    func testARefusedEndKeepsWaitingAndOpeningTheAppTriesAgain() async {
        await call()
        session.labRefusals = 1
        session.labInterruption(.ended)
        await settle()
        XCTAssertFalse(session.labIsActive)
        XCTAssertFalse(model.state.mic, "it is not back")
        XCTAssertEqual(status, "Muted")
        XCTAssertEqual(voice.kinds.filter { $0 == "mic" }, [])
        model.setActive(false)
        model.setActive(true)
        await until("on") { model.state.mic }
        await settle()
        XCTAssertTrue(session.labIsActive)
        XCTAssertEqual(session.labTries, 2)
        XCTAssertEqual(voice.all("mic", "on") as? [Bool], [true])
    }

    func testUnmuteTriesAgainToo() async {
        await call()
        session.labRefusals = 1
        session.labInterruption(.ended)
        await settle()
        model.send(.mic(on: true))
        await settle()
        XCTAssertTrue(session.labIsActive)
        XCTAssertTrue(model.state.mic); XCTAssertTrue(room.labIsPublished)
        XCTAssertEqual(voice.all("mic", "on") as? [Bool], [true], "said once")
        XCTAssertEqual(session.labTries, 2)
        // it is over: the next mute and unmute are ordinary ones
        model.send(.mic(on: false)); model.send(.mic(on: true))
        await settle()
        XCTAssertEqual(session.labTries, 2)
        XCTAssertTrue(model.state.mic)
    }

    func testUnmuteDuringACallIsKeptForItsEnd() async {
        await call()
        session.labRefusals = 1
        model.send(.mic(on: true))
        await settle()
        XCTAssertFalse(session.labIsActive)
        session.labInterruption(.ended)
        await settle()
        XCTAssertTrue(session.labIsActive); XCTAssertTrue(model.state.mic)
        XCTAssertEqual(session.labTries, 2)
    }

    func testMuteDuringACallIsKeptForItsEnd() async {
        await call()
        model.send(.mic(on: true)); model.send(.mic(on: false))
        session.labInterruption(.ended)
        await settle()
        XCTAssertFalse(model.state.mic)
    }
}
