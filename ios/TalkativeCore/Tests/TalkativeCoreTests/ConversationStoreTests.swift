import XCTest
@testable import TalkativeCore

final class ConversationStoreTests: XCTestCase {
    private func run(_ actions: [StoreAction], from s: ConversationState = ConversationState()) -> ConversationState {
        var st = s
        for a in actions { reduce(&st, a) }
        return st
    }
    private func rx(_ m: ToPhone) -> StoreAction { .received(m) }
    private func reply(_ s: ConversationState, _ i: Int = 0) -> Reply {
        guard case .agent(let r) = s.entries[i] else { XCTFail("not agent"); return Reply(turnId: "") }
        return r
    }
    private func approval(_ id: String = "a1") -> ToPhone {
        .approval(id: id, tool: "Bash", summary: "run ls", detail: "ls -la", expiresAt: 90_000)
    }
    private func status(_ agent: AgentHealth) -> StoreAction { rx(.status(agent: agent, thinking: false, jobs: 0, audio: true)) }
    private let settings = StoreAction.received(.settings(verbosity: .brief, model: "opus", effort: .high))
    /// What the voice sends when the phone joins, and again when it says hello.
    private func replay(_ approvals: [ToPhone] = [], agent: AgentHealth = .ready, _ sessions: StoreAction? = nil) -> [StoreAction] {
        approvals.map(rx) + [status(agent)] + (sessions.map { [$0] } ?? []) + [settings]
    }

    func testDefaults() {
        let s = ConversationState()
        XCTAssertEqual(s.connection, .idle); XCTAssertEqual(s.agent, .down)
        XCTAssertTrue(s.audio); XCTAssertTrue(s.mic); XCTAssertEqual(s.newApprovals, 0)
    }

    func testHeardAppendsYou() {
        XCTAssertEqual(run([rx(.heard(text: "hi"))]).entries, [.you("hi")])
    }

    func testWhatWordsStandForIsWithTheWords() {
        let s = run([rx(.heard(text: "go on")), rx(.heard(text: "ship it")), rx(.narration(text: "a")), rx(.meant(text: "Run the tests."))])
        XCTAssertEqual(s.entries, [.you("go on"), .you("ship it", meant: "Run the tests."), .narration("a")])
        // a typed phrase is taken in as it was typed: that closes the type bar
        XCTAssertEqual(s.lastHeard, "ship it")
        XCTAssertEqual(s.heard, 2)
    }

    func testWhatWordsStandForIsNotGivenToOlderWords() {
        let said = [rx(.heard(text: "go on"))]
        for away in [[StoreAction.connection(.reconnecting), .connection(.connected)], [.voiceJoined]] {
            XCTAssertEqual(run(said + away + replay() + [rx(.meant(text: "Run."))]).entries, [.you("go on")])
            let after = run(said + away + replay() + [rx(.heard(text: "ship it")), rx(.meant(text: "Run."))])
            XCTAssertEqual(after.entries, [.you("go on"), .you("ship it", meant: "Run.")])
            XCTAssertEqual(run(away + replay(), from: after).entries, after.entries)
        }
        XCTAssertEqual(run(said + [rx(.meant(text: "a")), rx(.meant(text: "b"))]).entries, [.you("go on", meant: "a")], "one explains one")
        XCTAssertEqual(run([rx(.meant(text: "a"))]).entries, [])
    }

    func testNarrationAppendsThenReplacesLast() {
        let s = run([rx(.heard(text: "hi")), rx(.narration(text: "a")), rx(.narration(text: "b"))])
        XCTAssertEqual(s.entries, [.you("hi"), .narration("b")])
    }

    func testErrorAppendsAndClearsSending() {
        let s = run([rx(approval()), .sent(.decide(id: "a1", allow: true)), rx(.error(text: "boom"))])
        XCTAssertEqual(s.entries, [.error("boom")])
        XCTAssertNil(s.approvals[0].answer)
    }

    func testDeltaWithoutBlockStartCreatesReply() {
        let s = run([rx(.delta(turnId: "t", block: 0, text: "Hel")), rx(.delta(turnId: "t", block: 0, text: "lo"))])
        XCTAssertEqual(s.entries.count, 1)
        XCTAssertEqual(reply(s).blocks, [ReplyBlock(block: 0, text: "Hello")])
    }

    func testBlockStartAndTwoBlocks() {
        let s = run([rx(.blockStart(turnId: "t", block: 0)), rx(.blockStart(turnId: "t", block: 1)),
                     rx(.delta(turnId: "t", block: 1, text: "x"))])
        XCTAssertEqual(reply(s).blocks, [ReplyBlock(block: 0, text: ""), ReplyBlock(block: 1, text: "x")])
    }

    func testSentenceAndSpeakingGrowOnly() {
        let s = run([rx(.sentence(turnId: "t", index: 0, text: "A.")), rx(.speaking(turnId: "t", index: 2)),
                     rx(.speaking(turnId: "t", index: 1))])
        XCTAssertEqual(reply(s).sentences, [0: "A."])
        XCTAssertEqual(reply(s).spokenIndex, 2)
    }

    func testSpeakingUnknownTurnCreatesEmptyReply() {
        let s = run([rx(.speaking(turnId: "zz", index: 0))])
        XCTAssertEqual(reply(s), Reply(turnId: "zz", blocks: [], sentences: [:], spokenIndex: 0))
    }

    func testSpeakingVoiceChangesNothing() {
        let s = run([rx(.speaking(turnId: "voice", index: 0))])
        XCTAssertEqual(s.entries, [])
    }

    func testLastAgentEntryWithTurnIdIsUsed() {
        let s = run([rx(.delta(turnId: "t", block: 0, text: "a")), rx(.heard(text: "x")),
                     rx(.delta(turnId: "t", block: 0, text: "b"))])
        XCTAssertEqual(s.entries.count, 2)
        XCTAssertEqual(reply(s).blocks[0].text, "ab")
    }

    func testStatusAndSettings() {
        let s = run([rx(.status(agent: .ready, thinking: true, jobs: 2, audio: false)),
                     rx(.settings(verbosity: .brief, model: "opus", effort: .high))])
        XCTAssertEqual(s.agent, .ready); XCTAssertTrue(s.thinking); XCTAssertEqual(s.jobs, 2); XCTAssertFalse(s.audio)
        XCTAssertEqual(s.settings, ServerSettings(verbosity: .brief, model: "opus", effort: .high))
    }

    func testApprovalAppendsAndCounts() {
        let s = run([rx(approval())])
        XCTAssertEqual(s.approvals.count, 1); XCTAssertEqual(s.newApprovals, 1)
        XCTAssertEqual(s.approvals[0].expiresAt, Date(timeIntervalSince1970: 90))
    }

    func testApprovalResentAfterReconnectKeepsOneCardNoHaptic() {
        let s = run([rx(approval()), .sent(.decide(id: "a1", allow: true)), .connection(.reconnecting),
                     .connection(.connected), rx(approval())])
        XCTAssertEqual(s.approvals.count, 1); XCTAssertEqual(s.newApprovals, 1)
        // A decide may have been lost in the reconnect: the card can be answered again.
        XCTAssertNil(s.approvals[0].answer)
        XCTAssertEqual(s.connection, .connected)
    }

    func testReconnectingAndConnectingClearEverySending() {
        for c in [Connection.reconnecting, .connecting] {
            let s = run([rx(approval("a")), rx(approval("b")), .sent(.decide(id: "a", allow: true)),
                         .sent(.decide(id: "b", allow: false)), .connection(c)])
            XCTAssertEqual(s.approvals.map(\.answer), [nil, nil], "\(c)")
        }
    }

    func testAnAnswerIsWaitedForOnlyWhileConnected() {
        for c in [Connection.left, .idle, .expired, .connecting, .reconnecting] {
            let s = run([rx(approval()), .sent(.decide(id: "a1", allow: true)), .connection(c)])
            XCTAssertNil(s.approvals[0].answer, "\(c)")
        }
        XCTAssertNotNil(run([rx(approval()), .sent(.decide(id: "a1", allow: true)), .connection(.connected)]).approvals[0].answer)
    }

    func testAnAnswerThatNobodyConfirmsCanBeGivenAgain() {
        // the voice sends a card again when T3 Code did not take the answer
        let s = run([rx(approval("a")), rx(approval("b")), .sent(.decide(id: "a", allow: true)), .sent(.decide(id: "b", allow: false)), rx(approval("a"))])
        XCTAssertEqual(s.approvals.map(\.answer), [true, false])
        XCTAssertEqual(run([.answerOver(id: "a")], from: s).approvals.map(\.answer), [nil, false])
        XCTAssertEqual(run([.answerOver(id: "gone")], from: s).approvals.map(\.answer), [true, false])
    }

    func testExpireRemovesDueApprovalsAndRecordsTimeouts() {
        let late = ToPhone.approval(id: "a2", tool: "Bash", summary: "rm tmp", detail: "", expiresAt: 200_000)
        let due = ToPhone.approval(id: "a3", tool: "Bash", summary: "git push", detail: "", expiresAt: 60_000)
        let s = run([rx(approval()), rx(late), rx(due), .expire(now: Date(timeIntervalSince1970: 95))])
        XCTAssertEqual(s.approvals.map(\.id), ["a2"])
        XCTAssertEqual(s.entries, [.decision(summary: "run ls", allow: false, by: .timeout),
                                   .decision(summary: "git push", allow: false, by: .timeout)])
    }

    func testExpireWaitsForTheVoicesOwnTimeoutAndIgnoresItsLateEcho() {
        let early = run([rx(approval()), .expire(now: Date(timeIntervalSince1970: 92))])
        XCTAssertEqual(early.approvals.map(\.id), ["a1"], "within the grace the voice ends the card")
        XCTAssertEqual(early.entries, [])
        let s = run([.expire(now: Date(timeIntervalSince1970: 95)),
                     rx(.approvalDone(id: "a1", allow: false, by: .timeout))], from: early)
        XCTAssertEqual(s.entries, [.decision(summary: "run ls", allow: false, by: .timeout)])
        let other = run([rx(.approvalDone(id: "zz", allow: false, by: .timeout))], from: s)
        XCTAssertEqual(other.entries.count, 2, "an unrelated unknown timeout still shows")
    }

    func testExpiredIdsAreCapped() {
        var s = ConversationState(connection: .connected)
        for i in 0..<60 {
            reduce(&s, .received(.approval(id: "i\(i)", tool: "t", summary: "s", detail: "", expiresAt: 1_000)))
        }
        reduce(&s, .expire(now: Date(timeIntervalSince1970: 10)))
        XCTAssertEqual(s.expiredIds.count, 50)
        XCTAssertEqual(s.expiredIds.last, "i59")
    }

    func testExpireBeforeAnyDeadlineChangesNothing() {
        let before = run([rx(approval()), .sent(.decide(id: "a1", allow: true))])
        let after = run([.expire(now: Date(timeIntervalSince1970: 94.999))], from: before)
        XCTAssertEqual(after, before)
    }

    func testUnsentDecideSaysSoAndClearsSending() {
        let s = run([rx(approval()), .sent(.decide(id: "a1", allow: true)), .unsent(.decide(id: "a1", allow: true))])
        XCTAssertEqual(s.entries, [.error(ConversationState.decisionNotSent)])
        XCTAssertEqual(ConversationState.decisionNotSent,
                       "Not connected, so that decision wasn't sent. Try again once connected.")
        XCTAssertNil(s.approvals[0].answer)
    }

    func testUnsentTapsSaySoOnce() {
        let taps: [FromPhone] = [.command(.stop), .settings(verbosity: .brief, model: nil, effort: nil),
                                 .said(text: "hi"), .focus(id: "a")]
        for m in taps {
            let s = run([.unsent(m)])
            XCTAssertEqual(s.entries, [.error("Not connected; that wasn't sent.")], "\(m)")
            XCTAssertEqual(s.unsent, 1, "\(m)")
        }
        XCTAssertEqual(ConversationState.notSent, "Not connected; that wasn't sent.")
    }

    func testUnsentHelloAndLogSayNothing() {
        // the microphone and the audio go out with the greeting of the next connect
        let s = run([.unsent(.hello(protocol: 1)), .unsent(.log(level: .info, text: "x")), .unsent(.mic(on: false)), .unsent(.audio(on: true))])
        XCTAssertEqual(s.entries, [])
    }

    func testApprovalDoneRemovesAndRecordsDecision() {
        let s = run([rx(approval()), rx(.approvalDone(id: "a1", allow: false, by: .timeout))])
        XCTAssertTrue(s.approvals.isEmpty)
        XCTAssertEqual(s.entries, [.decision(summary: "run ls", allow: false, by: .timeout)])
    }

    func testApprovalDoneUnknownId() {
        let s = run([rx(.approvalDone(id: "?", allow: true, by: .owner))])
        XCTAssertEqual(s.entries, [.decision(summary: "an approval", allow: true, by: .owner)])
    }

    func testSentDecideSetsSending() {
        let s = run([rx(approval("a")), rx(approval("b")), .sent(.decide(id: "b", allow: true))])
        XCTAssertNil(s.approvals[0].answer); XCTAssertEqual(s.approvals[1].answer, true)
    }

    func testSentMicAndAudio() {
        let s = run([.sent(.mic(on: false)), .sent(.audio(on: false))])
        XCTAssertFalse(s.mic); XCTAssertFalse(s.audio)
    }

    // MARK: - Reading aloud

    /// A voice that restarted begins with it on, and says so before it has heard from the phone.
    private func reading(_ on: Bool) -> StoreAction { rx(.status(agent: .ready, thinking: false, jobs: 0, audio: on)) }

    func testReadingAloudStaysOffWhenTheVoiceRestarted() {
        let off = run([.connection(.connected), reading(true), settings, .sent(.audio(on: false)), reading(false)])
        for away in [[.connection(.reconnecting), .connection(.connected)], [.voiceJoined]] as [[StoreAction]] {
            var s = run(away + [reading(true), settings], from: off)
            XCTAssertFalse(s.audio, "the voice has not heard the greeting yet")
            s = run([reading(true), settings], from: s)
            XCTAssertFalse(s.audio, "its answer to the hello, just before it hears of the choice")
            s = run([reading(false)], from: s)
            XCTAssertFalse(s.audio)
            XCTAssertTrue(run([reading(true)], from: s).audio, "from here on the owner can turn it on by voice")
        }
    }

    func testAudioOffSaidWhileThePhoneReconnectsCounts() {
        let on = run([.connection(.connected), reading(true), settings])
        for away in [[.connection(.reconnecting), reading(false), .connection(.connected)], [.connection(.reconnecting), .connection(.connected), reading(false)]] as [[StoreAction]] {
            XCTAssertFalse(run(away, from: on).audio)
        }
    }

    func testReadingAloudCanBeChosenWhileAway() {
        let on = run([.connection(.connected), reading(true), settings, .connection(.reconnecting)])
        XCTAssertFalse(run([.sent(.audio(on: false)), .unsent(.audio(on: false)), .connection(.connected), reading(true)], from: on).audio)
        XCTAssertFalse(run([.sent(.audio(on: false)), .connection(.connecting), .connection(.connected), reading(true)]).audio, "before the first join")
    }

    func testReadingAloudStaysOffWhenANewVoiceSpeaksBeforeItIsAnnounced() {
        let off = run([.connection(.connected), reading(true), settings, .sent(.audio(on: false)), reading(false)])
        let left: [[StoreAction]] = [[.voiceLeft], [.voiceLeft, .connection(.reconnecting), .connection(.connected), .voiceLeft]]
        for away in left {
            XCTAssertFalse(run(away + [reading(true), .voiceJoined, reading(true)], from: off).audio)
        }
    }

    func testAnAppThatWasStartedAnewTakesWhatTheVoiceHas() {
        XCTAssertFalse(run([.connection(.connecting), .connection(.connected), reading(false)]).audio)
    }

    func testKeepsNewest500() {
        let s = run((0..<600).map { rx(.heard(text: "\($0)")) })
        XCTAssertEqual(s.entries.count, 500)
        XCTAssertEqual(s.entries.first, .you("100")); XCTAssertEqual(s.entries.last, .you("599"))
    }

    // MARK: - Sessions

    private func info(_ id: String, _ title: String, harness: String = "Claude", state: SessionState = .idle) -> SessionInfo {
        SessionInfo(id: id, title: title, project: "talkative", harness: harness, state: state, followed: true)
    }
    private func list(_ focus: String?, _ sessions: [SessionInfo]? = nil) -> StoreAction {
        rx(.sessions(sessions ?? [info("a", "Fix the ear"), info("b", "Port the mouth", harness: "Codex")], focus: focus))
    }

    func testSessionsAreKeptWithTheFocus() {
        let s = run([list("b")])
        XCTAssertEqual(s.sessions.map(\.id), ["a", "b"])
        XCTAssertEqual(s.focus, "b")
        XCTAssertEqual(s.focusedSession?.title, "Port the mouth")
        XCTAssertEqual(run([list(nil, [])], from: s).sessions, [])
    }

    func testAFocusChangeAddsOneHeading() {
        let s = run([list("a"), list("a"), rx(.heard(text: "hi")), list("a"), list("b"), list("b")])
        XCTAssertEqual(s.entries, [.session(id: "a", title: "Fix the ear", harness: "Claude"), .you("hi"),
                                   .session(id: "b", title: "Port the mouth", harness: "Codex")])
    }

    func testNoFocusAddsNoHeadingAndFocusingAgainDoes() {
        let s = run([list(nil), list("a"), list(nil), list("a")])
        XCTAssertEqual(s.entries, Array(repeating: .session(id: "a", title: "Fix the ear", harness: "Claude"), count: 2))
        XCTAssertNil(run([list(nil)], from: s).focusedSession)
    }

    func testARenamedSessionAndAReconnectAddNoHeading() {
        let s = run([list("a"), .connection(.reconnecting), .connection(.connected),
                     list("a", [info("a", "Fix the ear and the mouth", state: .working)])])
        XCTAssertEqual(s.entries.count, 1)
        XCTAssertEqual(s.focusedSession?.title, "Fix the ear and the mouth")
    }

    func testANewTitleReplacesTheOneInEveryHeadingOfThatSession() {
        let new = info("n", "New session"), other = info("m", "New session", harness: "Codex")
        let before = run([list("n", [new]), rx(.heard(text: "fix the login bug")), list("m", [other, new]), list("n", [other, new])])
        let s = run([list("n", [other, info("n", "Fix the login bug")])], from: before)
        let named = Entry.session(id: "n", title: "Fix the login bug", harness: "Claude")
        XCTAssertEqual(s.entries, [named, .you("fix the login bug"), .session(id: "m", title: "New session", harness: "Codex"), named])
        XCTAssertEqual(run([list("m", [other])], from: s).entries.first, named, "a session that left the list keeps its heading")
    }

    func testAFocusedSessionNotListedYetGetsItsHeadingOnceItIs() {
        let before = run([list("new")])
        XCTAssertEqual(before.entries, [])
        XCTAssertNil(before.focusedSession)
        let s = run([list("new", [info("new", "Add a test")]), list("new"), list("new", [info("new", "Add a test")])], from: before)
        XCTAssertEqual(s.entries, [.session(id: "new", title: "Add a test", harness: "Claude")])
    }

    func testTappingASessionWaitsForTheVoiceToSwitch() {
        let s = run([list("a"), .sent(.focus(id: "b"))])
        XCTAssertEqual(s.focus, "a")
        XCTAssertEqual(s.entries.count, 1)
    }

    // MARK: - Approvals without a deadline

    private func waiting(_ id: String = "w1") -> ToPhone {
        .approval(id: id, tool: "Bash", summary: "git push", detail: "", session: "Fix the ear")
    }

    func testAnApprovalWithoutADeadlineNeverExpires() {
        let s = run([rx(waiting()), rx(approval()), .expire(now: Date(timeIntervalSince1970: 4_000_000_000))])
        XCTAssertEqual(s.approvals.map(\.id), ["w1"])
        XCTAssertEqual(s.approvals[0].session, "Fix the ear")
        XCTAssertNil(s.approvals[0].expiresAt)
        XCTAssertNil(s.approvals[0].countdown(now: Date()))
        XCTAssertFalse(s.approvals[0].isOverdue(now: .distantFuture))
    }

    func testIsOverdueOnceTheGraceHasPassed() {
        let a = run([rx(approval())]).approvals[0]
        XCTAssertFalse(a.isOverdue(now: Date(timeIntervalSince1970: 94.999)))
        XCTAssertTrue(a.isOverdue(now: Date(timeIntervalSince1970: 95)))
    }

    func testAReSendCanTakeTheDeadlineAway() {
        let s = run([rx(approval("w1")), rx(waiting())])
        XCTAssertEqual(s.approvals.count, 1); XCTAssertEqual(s.newApprovals, 1)
        XCTAssertNil(s.approvals[0].expiresAt)
    }

    func testAWaitingApprovalNotReSentAfterAReconnectIsGone() {
        let away = run([rx(waiting("w1")), rx(waiting("w2")), rx(approval()), status(.ready), settings, .connection(.reconnecting)])
        XCTAssertEqual(away.approvals.count, 3, "settings alone, without a reconnect, end nothing")
        let once = run([.connection(.connected)] + replay([waiting("w2")]), from: away)
        XCTAssertEqual(once.approvals.count, 3, "kept until a second replay says the same")
        XCTAssertEqual(once.replaysWanted, 1)
        let s = run(replay([waiting("w2")]), from: once)
        XCTAssertEqual(s.approvals.map(\.id), ["w2", "a1"], "a card with a deadline ends by its deadline")
        XCTAssertEqual(s.entries, [.gone(summary: "git push")])
        XCTAssertEqual(run(replay(), from: s), s, "the check is over")
    }

    func testAWaitingApprovalNotReSentByANewVoiceIsGone() {
        let s = run([rx(waiting("w1")), rx(waiting("w2")), .voiceJoined] + replay([waiting("w2")]) + replay([waiting("w2")]))
        XCTAssertEqual(s.approvals.map(\.id), ["w2"])
        XCTAssertEqual(s.entries, [.gone(summary: "git push")])
        XCTAssertEqual(s.newApprovals, 2)
        XCTAssertEqual(s.replaysWanted, 1)
    }

    func testAJoinThatTakesNothingAwayWantsNoSecondReplay() {
        let first = run([.connection(.connecting), .connection(.connected)] + replay([waiting()], list("a")))
        let s = run([.connection(.reconnecting), .connection(.connected)] + replay([waiting()], list("a")) + [.voiceJoined]
                    + replay([waiting()], list("a")), from: first)
        XCTAssertEqual(s.replaysWanted, 0)
        XCTAssertEqual(s.entries, first.entries); XCTAssertEqual(s.approvals, first.approvals); XCTAssertEqual(s.newApprovals, 1)
        XCTAssertEqual(run([.connection(.connected), status(.down), settings, status(.ready)]).replaysWanted, 0)
    }

    func testAReplayOnlyPartlyHeardEndsNothing() {
        let joins: [[StoreAction]] = [[.voiceJoined], [.connection(.reconnecting), .connection(.connected)]]
        // what came before the phone knew who sent it is lost; an older `settings` can come first
        let parts: [[StoreAction]] = [[settings], [status(.ready), settings], [settings, status(.ready)]]
        for join in joins {
            for part in parts {
                let s = run([rx(waiting()), status(.ready)] + join + part + replay([waiting()]) + replay([waiting()]))
                XCTAssertEqual(s.approvals.map(\.id), ["w1"])
                XCTAssertEqual(s.newApprovals, 1); XCTAssertEqual(s.entries, [])
            }
        }
    }

    func testANewVoiceTakesNothingAwayBeforeItsAgentIsBack() {
        let before = run([list("a"), rx(waiting("w1")), rx(waiting("w2")), status(.ready)])
        let alone = run([.voiceJoined] + replay(agent: .down) + replay(agent: .down) + [status(.restarting)], from: before)
        XCTAssertEqual(alone.approvals, before.approvals); XCTAssertEqual(alone.sessions, before.sessions)
        XCTAssertEqual(alone.entries, before.entries); XCTAssertEqual(alone.replaysWanted, 0)
        let back = run([status(.ready), list("a"), rx(waiting("w2"))], from: alone)
        XCTAssertEqual(back.replaysWanted, 1)
        let s = run(replay([waiting("w2")], list("a")), from: back)
        XCTAssertEqual(s.approvals.map(\.id), ["w2"])
        XCTAssertEqual(s.entries, before.entries + [.gone(summary: "git push")])
        XCTAssertEqual(s.newApprovals, 2); XCTAssertEqual(s.replaysWanted, 1)
    }

    func testTheSettingsANewVoiceTakesFromItsAgentAreNotAReplay() {
        // its config names another model than the agent runs: it says so just before the agent is ready
        let back = run([list("a"), rx(waiting()), status(.ready), .voiceJoined] + replay(agent: .down) + replay(agent: .down)
                       + [status(.restarting), settings, status(.ready), list("a")])
        XCTAssertEqual(back.approvals.map(\.id), ["w1"]); XCTAssertEqual(back.replaysWanted, 1)
        let kept = run([rx(waiting())] + replay([waiting()], list("a")), from: back)
        XCTAssertEqual(kept.approvals.map(\.id), ["w1"])
        XCTAssertEqual(kept.newApprovals, 1); XCTAssertEqual(kept.entries, back.entries)
        let gone = run(replay([], list("a")), from: back)
        XCTAssertEqual(gone.approvals, []); XCTAssertEqual(gone.entries, back.entries + [.gone(summary: "git push")])
    }

    func testANewVoiceThatHasNotHeardHelloKeepsTheSessions() {
        // it takes the phone for an old app: a far deadline, and no sessions
        let old = ToPhone.approval(id: "w1", tool: "Bash", summary: "git push", detail: "", expiresAt: 90_000_000, session: "Fix the ear")
        let before = run([list("a"), rx(waiting()), status(.ready)])
        let first = run([.voiceJoined] + replay([old]), from: before)
        XCTAssertEqual(first.sessions, before.sessions); XCTAssertEqual(first.focus, "a")
        let s = run(replay([waiting()], list("a")) + replay([waiting()], list("a")), from: first)
        XCTAssertEqual(s.approvals, before.approvals); XCTAssertEqual(s.newApprovals, 1)
        XCTAssertEqual(s.sessions, before.sessions); XCTAssertEqual(s.entries, before.entries)
    }

    func testTheSessionsGoOnceTheVoiceHasNone() {
        for join in [[.voiceJoined], [.connection(.reconnecting), .connection(.connected)]] as [[StoreAction]] {
            let s = run([list("a")] + join + replay() + replay())
            XCTAssertEqual(s.sessions, []); XCTAssertNil(s.focus); XCTAssertNil(SessionHeader(s))
            XCTAssertEqual(run([list("a")], from: s).entries.count, 2, "back with a session, the transcript says so")
        }
    }

    func testANewVoiceMayNotHaveTheDecision() {
        let s = run([rx(waiting()), rx(approval()), .sent(.decide(id: "w1", allow: true)), .voiceJoined])
        XCTAssertEqual(s.approvals.map(\.answer), [nil, nil])
    }

    func testAVoiceThatLeftIsWaitedForAndItsAnswerIsEnough() {
        let there = run([.connection(.connected), rx(waiting()), rx(.status(agent: .ready, thinking: true, jobs: 2, audio: true)), list("a"), settings,
                         .sent(.decide(id: "w1", allow: true)), .sent(.settings(verbosity: .full, model: nil, effort: nil))])
        XCTAssertEqual(StatusLine(there, speaking: false).title, "Waiting for you")
        let s = run([.voiceLeft], from: there)
        XCTAssertEqual(s.connection, .connected)
        let line = StatusLine(s, speaking: false)
        XCTAssertEqual(line.title, "Connecting"); XCTAssertNil(line.detail)
        XCTAssertFalse(s.busy); XCTAssertTrue(s.wish.isEmpty)
        XCTAssertEqual(s.approvals.map(\.answer), [nil], "it may have taken the answer with it")
        XCTAssertEqual(s.sessions, there.sessions); XCTAssertEqual(s.entries, there.entries)
        // it was there all along, and nobody announces it: LiveKit was only late to say so
        let back = run(replay([waiting()], list("a")), from: s)
        XCTAssertEqual(StatusLine(back, speaking: false).title, "Waiting for you")
        XCTAssertEqual(back.settings, there.settings); XCTAssertEqual(back.approvals.count, 1)
    }

    func testAWaitingApprovalNeverTimesOut() {
        let s = run([rx(waiting()), rx(.approvalDone(id: "w1", allow: false, by: .timeout))])
        XCTAssertTrue(s.approvals.isEmpty)
        XCTAssertEqual(s.entries, [.gone(summary: "git push")])
        let answered = run([rx(waiting()), rx(.approvalDone(id: "w1", allow: true, by: .owner))])
        XCTAssertEqual(answered.entries, [.decision(summary: "git push", allow: true, by: .owner)])
    }

    func testLaterNarrationKeepsTheLineOfAnApprovalThatIsGone() {
        let s = run([rx(waiting()), rx(.narration(text: "a")), rx(.approvalDone(id: "w1", allow: false, by: .timeout)),
                     rx(.narration(text: "b")), rx(.narration(text: "c"))])
        XCTAssertEqual(s.entries, [.narration("a"), .gone(summary: "git push"), .narration("c")])
    }

    func testCountdown() {
        let a = Approval(id: "a", tool: "t", summary: "s", detail: "d", expiresAt: Date(timeIntervalSince1970: 200))
        XCTAssertEqual(a.countdown(now: Date(timeIntervalSince1970: 100.4)), "01:39")
        XCTAssertEqual(a.countdown(now: Date(timeIntervalSince1970: 200)), "00:00")
        XCTAssertEqual(a.countdown(now: Date(timeIntervalSince1970: 500)), "00:00")
    }

    // MARK: - Settings on their way

    private func settings(_ v: Verbosity = .normal, _ m: String = "opus", _ e: Effort = .high) -> StoreAction {
        .received(.settings(verbosity: v, model: m, effort: e))
    }

    func testAChosenSettingIsSavedOnceTheVoiceConfirmsIt() {
        var s = ConversationState(connection: .connected)
        reduce(&s, settings())
        reduce(&s, .sent(.settings(verbosity: nil, model: .sonnet, effort: nil)))
        reduce(&s, .sent(.settings(verbosity: nil, model: nil, effort: .low)))
        XCTAssertEqual(s.wish, SettingsWish(model: .sonnet, effort: .low))
        reduce(&s, settings())
        XCTAssertEqual(s.wish, SettingsWish(model: .sonnet, effort: .low), "the voice's first answer may still have the old ones")
        reduce(&s, settings(.normal, "sonnet"))
        XCTAssertEqual(s.wish, SettingsWish(effort: .low))
        reduce(&s, settings(.normal, "sonnet", .low))
        XCTAssertTrue(s.wish.isEmpty)
    }

    func testASettingThatGotLostIsNotWaitedFor() {
        let ends: [StoreAction] = [
            .unsent(.settings(verbosity: .brief, model: nil, effort: nil)), .received(.error(text: "no")), .connection(.reconnecting),
            .voiceJoined, .received(.sessions([], focus: "other")),
        ]
        for end in ends {
            var s = ConversationState(connection: .connected)
            reduce(&s, .sent(.settings(verbosity: .brief, model: nil, effort: nil)))
            XCTAssertFalse(s.wish.isEmpty)
            reduce(&s, end)
            XCTAssertTrue(s.wish.isEmpty, "\(end)")
        }
    }

    func testAnOldTimeoutDoesNotEndANewerChoice() {
        var s = ConversationState(connection: .connected)
        reduce(&s, .sent(.settings(verbosity: .brief, model: nil, effort: nil)))
        let first = s.wishes
        reduce(&s, .sent(.settings(verbosity: .full, model: nil, effort: nil)))
        reduce(&s, .wishOver(wishes: first))
        XCTAssertEqual(s.wish.verbosity, .full)
        reduce(&s, .wishOver(wishes: s.wishes))
        XCTAssertTrue(s.wish.isEmpty)
    }

    func testTheCardKnowsWhichAnswerIsOnItsWay() {
        for allow in [true, false] {
            var s = ConversationState(connection: .connected)
            reduce(&s, .received(.approval(id: "a", tool: "t", summary: "s", detail: "")))
            reduce(&s, .sent(.decide(id: "a", allow: allow)))
            XCTAssertEqual(s.approvals[0].answer, allow)
        }
    }

    func testAnApprovalAsAQuestion() {
        func card(_ tool: String, _ summary: String, _ detail: String = "") -> Approval {
            Approval(id: "a", tool: tool, summary: summary, detail: detail, expiresAt: nil)
        }
        XCTAssertEqual(card("Run", "Run: git push").question, "Approve this command?")
        XCTAssertEqual(card("Edit", "Edit: a.ts").question, "Approve this change?")
        XCTAssertEqual(card("Tool", "Tool: see T3 Code").question, "Approve this?")
        XCTAssertEqual(card("Run", "Run: git commit -m 'fix: it'").subject, "git commit -m 'fix: it'")
        XCTAssertEqual(card("Bash", "Bash").subject, "Bash")
        XCTAssertEqual(card("mcp__github__delete_branch", "mcp__github__delete_branch: main").subject, "mcp__github__delete_branch: main",
                       "the question does not say what this is")
        XCTAssertEqual(card("x", "Say this: hello").subject, "Say this: hello", "that is no tool's name")
        XCTAssertNil(card("Run", "Run: git push", "git push\n").more)
        XCTAssertNil(card("Run", "Run: git push").more)
        XCTAssertEqual(card("Run", "Run: git push", "git push\n\nIt needs the network").more, "git push\n\nIt needs the network")
    }

    func testATypedMessageIsSentOnceItIsHeardAndNotWhenItFailed() {
        var s = ConversationState(connection: .connected)
        reduce(&s, .sent(.said(text: "hi")))
        XCTAssertEqual([s.heard, s.failures], [0, 0])
        reduce(&s, .received(.heard(text: "hi")))
        XCTAssertEqual([s.heard, s.failures], [1, 0])
        XCTAssertEqual(s.lastHeard, "hi")
        reduce(&s, .unsent(.said(text: "hi")))
        reduce(&s, .received(.error(text: "no")))
        XCTAssertEqual([s.heard, s.failures, s.unsent], [1, 2, 1], "only the first of them never left the phone")
    }
}
