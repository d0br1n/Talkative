import XCTest
@testable import TalkativeCore

final class SessionTests: XCTestCase {
    func testEveryStateHasWords() {
        let words: [(SessionState, String)] = [
            (.needsApproval, "Needs approval"), (.needsAnswer, "Needs an answer"), (.working, "Working"),
            (.failed, "Failed"), (.idle, "Idle"), (.other("paused"), "State unknown"),
        ]
        for (state, text) in words { XCTAssertEqual(state.words, text) }
    }

    func testOnlyTheStatesThatWaitForTheOwnerNeedThem() {
        XCTAssertTrue(SessionState.needsApproval.needsOwner)
        XCTAssertTrue(SessionState.needsAnswer.needsOwner)
        for s in [SessionState.working, .failed, .idle, .other("paused")] { XCTAssertFalse(s.needsOwner, "\(s)") }
    }

    func testTheSessionHeader() {
        var s = ConversationState()
        XCTAssertNil(SessionHeader(s))
        s.sessions = [SessionInfo(id: "a", title: "Fix the ear", project: "Talkative", harness: "Codex", state: .idle, followed: true)]
        XCTAssertEqual(SessionHeader(s)?.title, "Choose a session")
        XCTAssertNil(SessionHeader(s)?.detail)
        s.focus = "a"
        XCTAssertEqual(SessionHeader(s)?.title, "Fix the ear")
        XCTAssertEqual(SessionHeader(s)?.detail, "Talkative, Codex")
        // what acts without asking says so on the main screen; what is only chosen does not yet
        let badges: [(AgentMode?, ModeChoice?, String?)] = [
            (.ask, nil, nil), (.ask, .auto, nil), (.auto, nil, "Auto"), (.auto, .ask, "Auto"), (.full, nil, "Full access"), (.other("x"), nil, nil),
        ]
        for (mode, next, badge) in badges {
            s.settings = ServerSettings(verbosity: .normal, model: "opus", effort: .high, mode: mode, nextMode: next)
            XCTAssertEqual(SessionHeader(s)?.badge, badge)
        }
        s.focus = "new"
        XCTAssertEqual(SessionHeader(s)?.title, "New session")
        XCTAssertNil(SessionHeader(s)?.badge)
    }

    func testTheModeAsTheOwnerSeesIt() {
        func settings(_ mode: AgentMode?, _ next: ModeChoice? = nil) -> ServerSettings {
            ServerSettings(verbosity: .normal, model: "opus", effort: .high, mode: mode, nextMode: next)
        }
        XCTAssertNil(settings(nil).modeNote)
        XCTAssertNil(settings(nil).modeChoice)
        XCTAssertEqual(settings(.ask).modeChoice, .ask)
        XCTAssertEqual(settings(.auto, .ask).modeChoice, .auto, "the mode in force, not the coming one")
        XCTAssertNil(settings(.full).modeChoice)
        XCTAssertNil(settings(.other("read-only")).modeChoice)
        XCTAssertEqual(settings(.ask, .auto).modeNote, "Changes when the agent finishes what it's doing.")
        XCTAssertTrue(settings(.auto).modeNote!.contains("Mute"))
        XCTAssertTrue(settings(.full).modeNote!.contains("without asking you"))
        XCTAssertTrue(settings(.other("read-only")).modeNote!.contains("read-only"))
        XCTAssertTrue(ModeChoice.auto.explanation.contains("can miss"))
    }

    func testTheModeInForceKeepsItsTickUntilTheChosenOneTakesOver() {
        var s = ConversationState(connection: .connected)
        func mode(_ m: AgentMode, _ next: ModeChoice? = nil) {
            reduce(&s, .received(.settings(verbosity: .normal, model: "opus", effort: .high, mode: m, nextMode: next)))
        }
        func marks() -> [ModeMark] { [s.mark(of: .ask), s.mark(of: .auto)] }
        XCTAssertEqual(marks(), [.none, .none])
        mode(.ask)
        XCTAssertEqual(marks(), [.inForce, .none])
        reduce(&s, .sent(.settings(verbosity: nil, model: nil, effort: nil, mode: .auto)))
        XCTAssertEqual(marks(), [.inForce, .coming])
        mode(.ask)
        XCTAssertEqual(marks(), [.inForce, .coming], "the voice's first answer still has the old mode")
        mode(.ask, .auto)
        XCTAssertEqual(marks(), [.inForce, .coming])
        XCTAssertTrue(s.wish.isEmpty)
        mode(.auto)
        XCTAssertEqual(marks(), [.none, .inForce])
        // back to being asked: until it is certain, auto keeps the tick
        reduce(&s, .sent(.settings(verbosity: nil, model: nil, effort: nil, mode: .ask)))
        XCTAssertEqual(marks(), [.coming, .inForce])
        mode(.auto, .ask)
        XCTAssertEqual(marks(), [.coming, .inForce])
        mode(.ask)
        XCTAssertEqual(marks(), [.inForce, .none])
        reduce(&s, .connection(.left))
        XCTAssertEqual(marks(), [.none, .none], "it can change while the phone is away")
    }

    /// The settings end a replay, so a mode from a newer voice side must not lose them.
    func testSettingsWithAModeThisAppDoesNotKnowStillArrive() throws {
        let json = #"{"t":"settings","verbosity":"normal","model":"opus","effort":"high","mode":"read-only","nextMode":"sometimes"}"#
        XCTAssertEqual(try PhoneCodec.decodeToPhone(Data(json.utf8)),
                       .settings(verbosity: .normal, model: "opus", effort: .high, mode: .other("read-only"), nextMode: nil))
    }

    // MARK: - A new session

    private func choosing(_ projects: [String]?, _ harnesses: [String]?, at project: String = "shop", with harness: String = "Claude", focus: String? = "a") -> ConversationState {
        var s = ConversationState(connection: .connected)
        reduce(&s, .received(.sessions([SessionInfo(id: "a", title: "A", project: project, harness: harness, state: .idle, followed: true)],
                                       focus: focus, projects: projects, harnesses: harnesses)))
        return s
    }

    func testANewSessionStartsOutLikeTheOneTheOwnerIsTalkingTo() {
        let s = choosing(["blog", "shop"], ["Codex", "Claude"])
        XCTAssertEqual(NewSession(s)?.message, .newSession(project: "shop", harness: "Claude"))
        XCTAssertEqual(NewSession(s, project: "blog")?.message, .newSession(project: "blog", harness: "Claude"))
        XCTAssertEqual(NewSession(s, project: "blog", harness: "Codex")?.message, .newSession(project: "blog", harness: "Codex"))
        XCTAssertEqual(NewSession(s)?.projects, ["blog", "shop"])
        XCTAssertEqual(NewSession(s)?.harnesses, ["Codex", "Claude"])
    }

    func testAPickThatIsGoneIsNotReplacedByAnother() {
        let s = choosing(["shop"], ["Claude"])
        let noAgent = NewSession(s, project: "shop", harness: "Codex")
        XCTAssertNil(noAgent?.message)
        XCTAssertNil(noAgent?.harness)
        XCTAssertEqual(noAgent?.missing, "Choose an agent")
        let noProject = NewSession(s, project: "blog", harness: "Claude")
        XCTAssertNil(noProject?.message)
        XCTAssertEqual(noProject?.missing, "Choose a project")
        XCTAssertNil(NewSession(s, project: "shop", harness: "Claude")?.missing)
        // and it is chosen again once it is back
        XCTAssertEqual(NewSession(choosing(["shop"], ["Claude", "Codex"]), project: "shop", harness: "Codex")?.message, .newSession(project: "shop", harness: "Codex"))
    }

    func testWhatIsPickedDoesNotFollowTheFocus() {
        let s = choosing(["blog", "shop"], ["Claude", "Codex"], at: "shop", with: "Codex")
        let open = NewSession(s)
        var after = s
        reduce(&after, .received(.sessions([], focus: nil, projects: ["blog", "shop"], harnesses: ["Claude", "Codex"])))
        XCTAssertEqual(NewSession(after, project: open?.project, harness: open?.harness)?.message, .newSession(project: "shop", harness: "Codex"))
    }

    func testAProjectIsNotGuessedButTheOnlyOneIsTaken() {
        let several = choosing(["blog", "shop"], ["Codex", "Claude"], focus: nil)
        XCTAssertNil(NewSession(several)?.project)
        XCTAssertNil(NewSession(several)?.message)
        XCTAssertEqual(NewSession(several)?.harness, "Codex")
        XCTAssertEqual(NewSession(several, project: "blog")?.message, .newSession(project: "blog", harness: "Codex"))
        XCTAssertEqual(NewSession(choosing(["blog"], ["Codex"], focus: nil))?.message, .newSession(project: "blog", harness: "Codex"))
    }

    func testFromASessionInATerminal() {
        // its folder is no project of T3 Code's, and its harness has its full name
        let s = choosing(["blog", "shop"], ["Codex", "Claude"], at: "scripts", with: "Claude Code")
        XCTAssertNil(NewSession(s)?.project)
        XCTAssertEqual(NewSession(s)?.harness, "Claude")
        XCTAssertEqual(NewSession(choosing(["blog"], ["Codex", "Claude"], at: "blog", with: "Qwen Code"))?.message, .newSession(project: "blog", harness: "Codex"))
        XCTAssertEqual(NewSession(choosing(["blog"], ["Codex", "Pi"], at: "blog", with: "Pilot"))?.harness, "Codex", "only whole words")
    }

    func testNothingToChooseFromAnOlderComputerOrWithoutAgents() {
        XCTAssertNil(NewSession(choosing(nil, nil)))
        XCTAssertNil(NewSession(choosing(["shop"], [])))
        XCTAssertNil(NewSession(choosing([], ["Claude"])))
        XCTAssertNil(NewSession(ConversationState()))
    }

    func testAnOlderVoiceSideThatTakesOverLeavesNothingToChoose() {
        var s = choosing(["shop"], ["Claude"])
        XCTAssertNotNil(NewSession(s))
        reduce(&s, .received(.sessions([], focus: nil)))
        XCTAssertNil(NewSession(s))
    }

    func testAStartThatDidNotLeaveThePhoneSaysSoAndALookDoesNot() {
        var s = choosing(["shop"], ["Claude"])
        let before = s
        reduce(&s, .unsent(.harnesses))
        XCTAssertEqual(s, before)
        reduce(&s, .unsent(.newSession(project: "shop", harness: "Claude")))
        XCTAssertEqual(s.entries.last, .error(ConversationState.notSent))
        XCTAssertEqual(s.unsent, before.unsent + 1)
    }
}
