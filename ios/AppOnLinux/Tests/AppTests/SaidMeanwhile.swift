import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class SaidMeanwhile: AppCase {
    /// "Audio off" is said, and the computer acts on it, while the phone's signal connection is being made anew. LiveKit's
    /// quick reconnect keeps `connected` and goes on delivering data and sound.
    func testSaidDuringAQuickReconnect() async {
        pair(); await listening()
        room.labQuickReconnect { voice.audio = false; voice.status(room) }
        await settle(); await settle()
        XCTAssertFalse(voice.audio); XCTAssertFalse(model.state.audio)
    }
    /// The same, but the phone falls out of the room before the computer's word reaches it, and rejoins.
    func testSaidJustBeforeADrop() async {
        pair(); await listening()
        voice.audio = false // its status is lost
        room.labDrops(LiveKitError(.network))
        await until("rejoin") { Lab.shared.rooms.count == 2 && sent.contains("audio") }
        await settle()
        XCTAssertFalse(voice.audio); XCTAssertFalse(model.state.audio)
    }
    /// Chosen on the phone during a quick reconnect, with another status in between: that choice must survive.
    func testChosenDuringAQuickReconnect() async {
        pair(); await listening()
        room.labQuickReconnect()
        model.send(.audio(on: false))
        room.labSays("voice-1", #"{"t":"status","agent":"ready","thinking":true,"jobs":0,"audio":true}"#)
        await settle(); await settle()
        XCTAssertFalse(model.state.audio); XCTAssertFalse(voice.audio)
    }
}
