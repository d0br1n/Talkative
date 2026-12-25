import XCTest
@testable import TalkativeCore

final class StatusLineTests: XCTestCase {
    private func state(_ c: Connection, agent: AgentHealth = .ready, thinking: Bool = false, jobs: Int = 0,
                       audio: Bool = true, mic: Bool = true, approval: Bool = false) -> ConversationState {
        var s = ConversationState(connection: c)
        s.agent = agent; s.thinking = thinking; s.jobs = jobs; s.audio = audio; s.mic = mic
        s.settings = ServerSettings(verbosity: .normal, model: "opus", effort: .high)
        if approval { s.approvals = [Approval(id: "a", tool: "t", summary: "s", detail: "d", expiresAt: Date())] }
        return s
    }

    private func check(_ s: ConversationState, speaking: Bool = false, _ title: String, _ detail: String? = nil,
                       _ tone: StatusLine.Tone = .normal, line: UInt = #line) {
        let l = StatusLine(s, speaking: speaking)
        XCTAssertEqual(l.title, title, line: line)
        XCTAssertEqual(l.detail, detail, line: line)
        XCTAssertEqual(l.tone, tone, line: line)
    }

    func testConnection() {
        check(state(.connecting), "Connecting")
        check(state(.reconnecting), speaking: true, "Reconnecting")
        check(state(.idle), "Not connected", nil, .problem)
        check(state(.left), "Not connected", nil, .problem)
        check(state(.expired), "Pairing expired", nil, .problem)
    }

    func testAgent() {
        check(state(.connected, agent: .down, approval: true), "Agent not connected", nil, .problem)
        check(state(.connected, agent: .restarting), "Agent restarting")
        check(ConversationState(connection: .connected), "Connecting", nil, .normal)
    }

    func testWhatIsGoingOn() {
        check(state(.connected, thinking: true, approval: true), speaking: true, "Waiting for you", nil, .needsOwner)
        check(state(.connected, thinking: true), speaking: true, "Speaking")
        check(state(.connected, thinking: true), "Working")
        check(state(.connected), "Listening")
    }

    func testAFocusedSessionThatWorksOnItsOwnIsWorking() {
        var s = state(.connected)
        s.sessions = [SessionInfo(id: "a", title: "A", project: "p", harness: "h", state: .working, followed: true),
                      SessionInfo(id: "b", title: "B", project: "p", harness: "h", state: .idle, followed: true)]
        s.focus = "a"
        check(s, "Working")
        // only a background job is left, and stop does not end those
        s.jobs = 1
        check(s, "Listening", "1 job running")
        XCTAssertFalse(s.busy)
        s.jobs = 0
        s.focus = "b"
        check(s, "Listening")
    }

    func testAQuestionIsTheOwnersTurn() {
        for st in [SessionState.needsAnswer, .needsApproval] {
            var s = state(.connected)
            s.sessions = [SessionInfo(id: "a", title: "A", project: "p", harness: "h", state: st, followed: true)]
            XCTAssertFalse(s.waitsForOwner, "another session's question is in the list, not here")
            s.focus = "a"
            check(s, "Waiting for you", nil, .needsOwner)
        }
    }

    func testAtRestOnlyWhenNothingGoesOn() {
        XCTAssertTrue(state(.connected).isAtRest)
        for s in [state(.connected, jobs: 1), state(.connected, thinking: true), state(.connected, agent: .down),
                  state(.connected, agent: .restarting), state(.reconnecting)] { XCTAssertFalse(s.isAtRest) }
    }

    func testTheModelCanBeChosenForClaudeOnly() {
        var s = state(.connected)
        XCTAssertNil(s.modelNote, "the single Claude")
        for (id, harness, note) in [("a", "Claude Code", nil), ("a", "Claude", nil),
                                    ("a", "Codex", "This session's model can only be changed in T3 Code."),
                                    ("live-codex-a", "Codex", "This session's model is changed in its terminal."),
                                    ("live-claude-a", "Claude Code", "This session's model is changed in its terminal.")] as [(String, String, String?)] {
            s.sessions = [SessionInfo(id: id, title: "A", project: "p", harness: harness, state: .idle, followed: true)]
            s.focus = id
            XCTAssertEqual(s.modelNote, note, "\(harness) \(id)")
        }
        s.focus = nil
        XCTAssertEqual(s.modelNote, "Pick a session first.")
    }

    func testJobsOnlyWhenConnected() {
        check(state(.connected, jobs: 1), "Listening", "1 job running")
        check(state(.connected, jobs: 3), "Listening", "3 jobs running")
        check(state(.reconnecting, jobs: 3), "Reconnecting")
    }

    func testMutedIsSaidOnce() {
        check(state(.connected, mic: false), "Muted")
        check(state(.connected, thinking: true, mic: false), "Working", "Muted")
        check(state(.reconnecting, mic: false), "Reconnecting", "Muted")
        check(state(.connected, jobs: 2, audio: false, mic: false), "Muted", "2 jobs running, Replies not read aloud")
        check(state(.connected, jobs: 2, audio: false, mic: false, approval: true), "Waiting for you",
              "2 jobs running, Muted, Replies not read aloud", .needsOwner)
    }

    func testThereIsSomethingToStop() {
        XCTAssertFalse(state(.connected).busy)
        XCTAssertTrue(state(.connected, thinking: true).busy)
        XCTAssertFalse(state(.reconnecting, thinking: true).busy)
        XCTAssertFalse(state(.connected, agent: .down, thinking: true).busy)
        XCTAssertFalse(state(.connected, jobs: 2).busy, "stop does not end background jobs")
        XCTAssertTrue(state(.connected, approval: true).busy)
        var s = state(.connected)
        s.approvals = [Approval(id: "a", tool: "t", summary: "s", detail: "d", expiresAt: nil, session: "Another")]
        XCTAssertFalse(s.busy, "another session's approval is not what stop ends")
        for (st, busy) in [(SessionState.working, true), (.needsApproval, true), (.needsAnswer, true), (.idle, false), (.failed, false), (.other("x"), false)] {
            s.sessions = [SessionInfo(id: "a", title: "A", project: "p", harness: "h", state: st, followed: true)]
            s.focus = "a"
            XCTAssertEqual(s.busy, busy, "\(st)")
        }
    }
}
