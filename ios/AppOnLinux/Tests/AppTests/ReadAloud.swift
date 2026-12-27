import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class ReadAloud: AppCase {
    private func stays(off v: Computer) async {
        await until("told") { v.kinds.contains("audio") }
        await settle()
        XCTAssertFalse(model.state.audio)
        XCTAssertFalse(v.audio)
    }

    func testOffSurvivesARestartOfTheVoice() async {
        pair(); await listening()
        model.send(.audio(on: false))
        await until("voice") { !voice.audio }
        await settle()
        start(Computer("voice-2"))
        room.labDrops(LiveKitError(.network))
        await until("rejoin") { model.state.connection == .connected && Lab.shared.rooms.count == 2 }
        await stays(off: voice)
    }

    func testOffChosenWhileAway() async {
        pair(); await listening()
        room.labDrops(LiveKitError(.network))
        await until("away") { model.state.connection == .reconnecting }
        model.send(.audio(on: false))
        await until("rejoin") { model.state.connection == .connected }
        voice.got = []
        await stays(off: voice)
    }

    func testOffSurvivesANewVoiceInTheSameRoomAlsoWhenItSpeaksFirst() async {
        for speaksFirst in [false, true] {
            try? await setUp(); pair(); await listening()
            model.send(.audio(on: false))
            await until("voice") { !voice.audio }
            await settle()
            voice.here = false
            room.labLeaves("voice-1")
            await settle()
            start(Computer("voice-2"))
            if speaksFirst { room.labFillList(); voice.phoneJoined(room); await settle() }
            room.labComes("voice-2")
            if !speaksFirst { voice.phoneJoined(room) }
            await stays(off: voice)
            model.leave()
        }
    }

    func testOffSurvivesAnEmptyRoomInBetween() async {
        pair(); await listening()
        model.send(.audio(on: false))
        await until("voice") { !voice.audio }
        await settle()
        // the computer restarts: first its voice goes, then LiveKit, and LiveKit is back first
        voice.here = false
        room.labLeaves("voice-1")
        await settle()
        nobody()
        room.labDrops(LiveKitError(.network))
        await until("rejoin") { Lab.shared.rooms.count == 2 && sent.contains("audio") }
        await settle()
        start(Computer("voice-2"))
        room.labFillList(); voice.phoneJoined(room); await settle()
        XCTAssertFalse(model.state.audio)
        room.labComes("voice-2")
        await stays(off: voice)
    }

    func testAnAppThatWasStartedAnewTakesWhatTheVoiceHas() async {
        voice.audio = false
        pair()
        await until("adopted") { model.state.settings != nil && voice.kinds.contains("audio") }
        await settle()
        XCTAssertFalse(model.state.audio); XCTAssertFalse(voice.audio)
    }

    func testAChangeByVoiceStillShows() async {
        pair(); await listening()
        for on in [false, true, false] {
            voice.audio = on
            voice.status(room)
            await until("\(on)") { model.state.audio == on }
        }
        room.labDrops(LiveKitError(.network))
        await until("rejoin") { Lab.shared.rooms.count == 2 && model.state.connection == .connected }
        voice.got = []
        await stays(off: voice)
        voice.audio = true
        voice.status(room)
        await until("on by voice") { model.state.audio }
    }
}
