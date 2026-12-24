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
        s.focus = "new"
        XCTAssertEqual(SessionLine.text(s), "a session not in the list")
    }
}
