import XCTest
@testable import TalkativeCore

final class SessionTests: XCTestCase {
    func testEveryStateHasWords() {
        let words: [(SessionState, String)] = [
            (.needsApproval, "needs approval"), (.needsAnswer, "needs an answer"), (.working, "working"),
            (.failed, "failed"), (.idle, "idle"), (.other("paused"), "state unknown"),
        ]
        for (state, text) in words { XCTAssertEqual(state.words, text) }
    }

    func testOnlyTheStatesThatWaitForTheOwnerNeedThem() {
        XCTAssertTrue(SessionState.needsApproval.needsOwner)
        XCTAssertTrue(SessionState.needsAnswer.needsOwner)
        for s in [SessionState.working, .failed, .idle, .other("paused")] { XCTAssertFalse(s.needsOwner, "\(s)") }
    }

    func testTheSessionLine() {
        var s = ConversationState()
        XCTAssertNil(SessionLine.text(s))
        s.sessions = [SessionInfo(id: "a", title: "Fix the ear", project: "p", harness: "Codex", state: .idle, followed: true)]
        XCTAssertEqual(SessionLine.text(s), "no session chosen")
        s.focus = "a"
        XCTAssertEqual(SessionLine.text(s), "Fix the ear · Codex")
        // what acts without asking says so on the main screen; what is only chosen does not yet
        let lines: [(AgentMode?, ModeChoice?, String)] = [
            (.ask, nil, "Fix the ear · Codex"), (.ask, .auto, "Fix the ear · Codex"), (.auto, nil, "Fix the ear · Codex · auto"),
            (.auto, .ask, "Fix the ear · Codex · auto"), (.full, nil, "Fix the ear · Codex · full access"), (.other("x"), nil, "Fix the ear · Codex"),
        ]
        for (mode, next, line) in lines {
            s.settings = ServerSettings(verbosity: .normal, model: "opus", effort: .high, mode: mode, nextMode: next)
            XCTAssertEqual(SessionLine.text(s), line)
        }
        s.focus = "new"
        XCTAssertEqual(SessionLine.text(s), "a session not in the list")
    }

    func testTheModeAsTheOwnerSeesIt() {
        func settings(_ mode: AgentMode?, _ next: ModeChoice? = nil) -> ServerSettings {
            ServerSettings(verbosity: .normal, model: "opus", effort: .high, mode: mode, nextMode: next)
        }
        XCTAssertNil(settings(nil).modeNote)
        XCTAssertNil(settings(nil).modeChoice)
        XCTAssertEqual(settings(.ask).modeChoice, .ask)
        XCTAssertEqual(settings(.auto).modeChoice, .auto)
        XCTAssertNil(settings(.full).modeChoice)
        XCTAssertNil(settings(.other("read-only")).modeChoice)
        XCTAssertEqual(settings(.ask, .auto).modeChoice, .auto)
        XCTAssertEqual(settings(.ask, .auto).modeNote, "Changes to auto when the agent finishes what it's doing.")
        for m in [AgentMode.auto, .full] { XCTAssertTrue(settings(m).modeNote!.contains("without asking you"), "\(m)") }
        XCTAssertTrue(settings(.other("read-only")).modeNote!.contains("read-only"))
    }

    /// The settings end a replay, so a mode from a newer voice side must not lose them.
    func testSettingsWithAModeThisAppDoesNotKnowStillArrive() throws {
        let json = #"{"t":"settings","verbosity":"normal","model":"opus","effort":"high","mode":"read-only","nextMode":"sometimes"}"#
        XCTAssertEqual(try PhoneCodec.decodeToPhone(Data(json.utf8)),
                       .settings(verbosity: .normal, model: "opus", effort: .high, mode: .other("read-only"), nextMode: nil))
    }
}
