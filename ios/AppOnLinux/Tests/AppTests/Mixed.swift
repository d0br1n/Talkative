import AVFoundation
import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class Mixed: AppCase {
    private func jwt(exp: Date) -> String {
        let b = Data(#"{"exp":\#(Int(exp.timeIntervalSince1970))}"#.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
        return "a.\(b).c"
    }
    func testTryOutWhenTheVoiceLeaves() async {
        pair(); await listening()
        model.send(.mic(on: false)); await settle()
        _ = model.tryOut("ship it", id: nil)
        await settle()
        XCTAssertTrue(model.state.mic)
        XCTAssertEqual(model.state.tryOut?.isListening, true)
        voice.here = false; room.labLeaves("voice-1"); await settle()
        XCTAssertEqual(model.state.tryOut?.phase, .interrupted)
        XCTAssertFalse(model.state.mic); XCTAssertFalse(room.labIsPublished)
        _ = model.tryOut("ship it", id: nil) // into the empty room
        await settle()
        XCTAssertEqual(model.state.tryOut?.phase, .interrupted)
        XCTAssertFalse(model.state.mic); XCTAssertFalse(room.labIsPublished)
    }
    func testTryOutWithADeniedMicrophone() async {
        Lab.shared.micErrors = [LiveKitError(.deviceAccessDenied), LiveKitError(.deviceAccessDenied)]
        pair()
        await until("muted") { !model.state.mic && voice.kinds.contains("audio") }
        await settle()
        _ = model.tryOut("ship it", id: nil)
        await until("denied") { Lab.shared.micErrors.isEmpty && !model.state.mic }
        await settle()
        XCTAssertEqual(model.state.tryOut?.phase, .interrupted)
    }
    func testHurryWithATokenThatExpires() async {
        Lab.shared.joinErrors = Array(repeating: LiveKitError(.network), count: 9)
        model.enter(Credentials(pairURL: URL(string: "http://100.64.0.1:7890/pair")!, livekitURL: "ws://100.64.0.1:7880", token: jwt(exp: Date().addingTimeInterval(3602))))
        await until("two failed") { Lab.shared.rooms.count == 2 }
        try? await Task.sleep(nanoseconds: 1_300_000_000)
        model.setActive(false); model.setActive(true)
        await settle()
        try? await Task.sleep(nanoseconds: 2_500_000_000)
        XCTAssertEqual(model.state.connection, .expired); XCTAssertNil(model.credentials)
        XCTAssertLessThanOrEqual(Lab.shared.rooms.count, 3)
    }
    func testARefusedEndAndARejoin() async {
        pair(); await listening()
        session.labInterruption(.began); await settle()
        session.labRefusals = 1
        session.labInterruption(.ended); await settle()
        room.labDrops(LiveKitError(.network))
        await until("rejoin") { Lab.shared.rooms.count == 2 && sent.contains("audio") }
        await settle()
        XCTAssertFalse(model.state.mic); XCTAssertFalse(room.labIsPublished)
        XCTAssertTrue(session.labIsActive)
        model.setActive(false); model.setActive(true); await settle()
        XCTAssertTrue(model.state.mic); XCTAssertTrue(room.labIsPublished)
    }
    func testADropDuringAnInterruptionAndAPublish() async {
        // the call comes while the microphone is being published, and the connection drops as well
        Lab.shared.micErrors = [LiveKitError(.network)]
        Lab.shared.onMicError = { _ in DispatchQueue.main.async { MainActor.assumeIsolated { self.session.labInterruption(.began) } } }
        pair()
        await until("failed") { Lab.shared.micErrors.isEmpty }
        await settle()
        room.labQuickReconnect(); await settle()
        XCTAssertFalse(model.state.mic); XCTAssertFalse(room.labIsPublished)
        session.labInterruption(.ended); await settle()
        XCTAssertTrue(model.state.mic); XCTAssertTrue(room.labIsPublished)
    }
    func testVoiceRestartsWithTheAgentAway() async {
        pair(); await listening()
        voice.here = false; room.labLeaves("voice-1"); await settle()
        let v = Computer("voice-2"); v.here = false; start(v)
        room.labComes("voice-2")
        room.labSays("voice-2", #"{"t":"status","agent":"down","thinking":false,"jobs":0,"audio":true}"#)
        room.labSays("voice-2", #"{"t":"settings","verbosity":"normal","model":"opus","effort":"high"}"#)
        await settle()
        XCTAssertEqual(status, "Agent not connected")
    }
    func testTheVoiceComesAndGoesQuickly() async {
        pair(); await listening()
        for i in 2..<8 {
            voice.here = false
            let old = voice.name
            start(Computer("voice-\(i)"))
            if i % 2 == 0 { room.labLeaves(old); room.labComes(voice.name) } else { room.labComes(voice.name); room.labLeaves(old) }
        }
        await until("back") { status == "Listening" }
        await settle(); XCTAssertEqual(status, "Listening")
        model.say("hi"); await until("heard") { model.state.lastHeard == "hi" }
    }
}
