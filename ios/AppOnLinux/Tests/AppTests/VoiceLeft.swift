import XCTest
import LiveKit
import TalkativeCore
@testable import App

@MainActor final class VoiceLeft: AppCase {
    func testTheVoiceLeavesAndAnotherComes() async {
        pair(); await listening()
        voice.here = false
        room.labLeaves("voice-1")
        await settle()
        XCTAssertEqual(model.state.connection, .connected)
        XCTAssertEqual(status, "Connecting")
        model.say("rename the file")
        await settle()
        XCTAssertEqual(model.state.unsent, 1)
        XCTAssertEqual(model.state.entries, [.error(ConversationState.notSent)])
        XCTAssertFalse(sent.contains("said"))
        start(Computer("voice-2"))
        room.labComes("voice-2")
        await until("back") { status == "Listening" }
        model.say("rename the file")
        await until("heard") { model.state.lastHeard == "rename the file" }
        XCTAssertEqual(model.state.unsent, 1)
    }

    func testThePhoneIsBackBeforeTheVoice() async {
        pair(); await listening()
        nobody()
        room.labDrops(LiveKitError(.network))
        await until("rejoin") { Lab.shared.rooms.count == 2 && model.state.connection == .connected && sent.contains("audio") }
        await settle()
        XCTAssertEqual(status, "Connecting")
        XCTAssertEqual(sent.filter { $0 != "log" }, ["hello", "mic", "audio"], "said all the same: the list may only be late")
        start(Computer("voice-2"))
        room.labComes("voice-2")
        await until("back") { status == "Listening" && model.state.settings != nil }
    }

    func testAListThatIsLateOnlyShowsConnectingUntilTheAnswer() async {
        Lab.shared.listIsLate = true
        voice.answersHello = false
        pair()
        await until("greeted") { voice.kinds.contains("audio") }
        await settle()
        XCTAssertEqual(status, "Connecting")
        model.say("too early")
        XCTAssertEqual(model.state.unsent, 1)
        room.labFillList()
        XCTAssertEqual(status, "Connecting", "nobody tells the app")
        voice.phoneJoined(room)
        await until("the answer brings it back") { status == "Listening" && model.state.settings != nil }
        model.say("now")
        await until("heard") { model.state.lastHeard == "now" }
    }

    func testAFullReconnect() async {
        for emptiedFirst in [true, false] {
            for late in [false, true] {
                try? await setUp(); pair(); await listening()
                Lab.shared.listIsLate = late
                voice.got = []
                await room.labFullReconnect(emptiedFirst: emptiedFirst) {
                    await settle()
                    XCTAssertEqual(status, "Reconnecting")
                    XCTAssertNotNil(model.state.settings, "it is the phone that is away, not the voice")
                }
                await until("greeted") { voice.kinds.contains("audio") }
                if late {
                    await settle()
                    XCTAssertEqual(status, "Connecting")
                    room.labFillList()
                    voice.phoneJoined(room)
                }
                await until("back \(emptiedFirst) \(late)") { status == "Listening" && model.state.settings != nil }
                await settle()
                XCTAssertEqual(status, "Listening")
                model.say("hi")
                await until("heard") { model.state.lastHeard == "hi" }
                XCTAssertEqual(model.state.unsent, 0)
                model.leave()
            }
        }
    }

    func testTheVoiceLeavesDuringAQuickReconnect() async {
        pair(); await listening()
        voice.here = false
        room.labQuickReconnect { room.labLeaves("voice-1") }
        await settle()
        XCTAssertEqual(model.state.connection, .connected)
        XCTAssertEqual(status, "Connecting")
    }

    func testAQuickReconnectWithTheVoiceStillThere() async {
        pair(); await listening()
        room.labQuickReconnect()
        await settle()
        XCTAssertEqual(status, "Listening")
    }

    func testAnOldVoiceLeavesAfterTheNewOneCame() async {
        pair(); await listening()
        start(Computer("voice-2"))
        room.labComes("voice-2")
        await settle()
        room.labLeaves("voice-1")
        await settle()
        XCTAssertEqual(status, "Listening")
        XCTAssertNotNil(model.state.settings)
    }

    func testTheLogWaitsForSomebodyToGetIt() async {
        nobody()
        pair()
        await until("in the room") { sent.contains("audio") }
        try? await Task.sleep(nanoseconds: 2_100_000_000)
        XCTAssertFalse(sent.contains("log"))
        start(Computer("voice-1"))
        room.labComes("voice-1")
        await until("the log") { voice.kinds.contains("log") }
        XCTAssertTrue(voice.all("log", "text").contains { ($0 as! String).contains("connection: connected") })
    }

    func testAnUnmuteAndAChoiceGoOutAlsoIntoAnEmptyRoom() async {
        nobody()
        pair()
        await until("in the room") { sent.contains("audio") }
        model.send(.mic(on: false))
        model.send(.audio(on: false))
        await settle()
        XCTAssertEqual(model.state.unsent, 0)
        XCTAssertEqual(model.state.entries, [])
        start(Computer("voice-1"))
        room.labComes("voice-1")
        await until("told") { voice.kinds.contains("audio") }
        await settle()
        XCTAssertEqual(voice.all("mic", "on") as? [Bool], [false])
        XCTAssertFalse(voice.audio); XCTAssertFalse(model.state.audio)
    }

    func testStopAndUnpairIntoAnEmptyRoom() async {
        pair(); await listening()
        room.labSays("voice-1", #"{"t":"approval","id":"a","tool":"Bash","summary":"ls","detail":""}"#)
        await until("card") { !model.state.approvals.isEmpty }
        voice.here = false
        room.labLeaves("voice-1")
        await settle()
        model.decide(id: "a", allow: true)
        XCTAssertNil(model.state.approvals.first?.answer)
        XCTAssertEqual(model.state.entries, [.error(ConversationState.decisionNotSent)])
        model.unpair()
        XCTAssertNil(model.credentials)
    }
}
