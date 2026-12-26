import XCTest
@testable import TalkativeCore

final class VoiceCommandsTests: XCTestCase {
    private let ship = Phrase(id: "p1", phrase: "Ship it", heard: ["chip it"], does: .say, text: "Run the tests.\nThen push.")
    private let work = Phrase(id: "p2", phrase: "Work mode", does: .new, project: "Website", harness: "Codex")

    private func run(_ actions: [StoreAction], from s: ConversationState = ConversationState()) -> ConversationState {
        var st = s
        for a in actions { reduce(&st, a) }
        return st
    }
    private func list(_ own: [Phrase], _ request: String? = nil, error: String? = nil) -> StoreAction {
        .received(.phrases(own: own, builtIn: [BuiltInPhrase(phrase: "Stop", does: "Stops the agent.")], request: request, error: error))
    }
    private func save(_ p: Phrase, _ request: String = "r") -> StoreAction { .sent(.savePhrase(request: request, p)) }
    private var there: ConversationState { run([.connection(.connected), list([ship])]) }

    // MARK: - Keeping and deleting

    func testThereIsNothingUntilTheComputerSaysSo() {
        XCTAssertNil(run([.connection(.connected), .received(.settings(verbosity: .brief, model: "opus", effort: .high))]).commands)
        XCTAssertEqual(there.commands?.own, [ship])
        XCTAssertEqual(there.commands?.builtIn.map(\.phrase), ["Stop"])
        XCTAssertNotNil(run([list([])]).commands, "no own ones is not the same as an older computer")
    }

    func testTheyStayToBeReadWhileThePhoneOrTheVoiceIsAway() {
        let s = run([.connection(.reconnecting), .connection(.connected), .voiceJoined, .received(.settings(verbosity: .brief, model: "opus", effort: .high))], from: there)
        XCTAssertEqual(s.commands?.own, [ship])
    }

    func testAChangeWaitsForItsOwnAnswer() {
        var s = run([save(work)], from: there)
        XCTAssertEqual(s.commands?.outcome(of: "r"), .waiting)
        XCTAssertEqual(s.commands?.own, [ship], "it shows once the computer has it")
        s = run([list([ship]), list([ship], "another")], from: s)
        XCTAssertEqual(s.commands?.outcome(of: "r"), .waiting)
        s = run([list([ship, work], "r")], from: s)
        XCTAssertEqual(s.commands?.outcome(of: "r"), .done)
        XCTAssertEqual(s.commands?.own, [ship, work])
        s = run([.sent(.dropPhrase(request: "d", id: "p1")), list([work], "d")], from: s)
        XCTAssertEqual(s.commands?.outcome(of: "d"), .done)
        XCTAssertNil(s.commands?.outcome(of: "r"), "it is long over")
    }

    func testARefusalSaysWhyAndIsNoLineInTheTranscript() {
        let s = run([save(work), list([ship], "r", error: "“Work mode” is built in.")], from: there)
        XCTAssertEqual(s.commands?.outcome(of: "r"), .failed("“Work mode” is built in."))
        XCTAssertEqual(s.entries, there.entries)
    }

    func testAChangeThatWasNotSentOrNotAnswered() {
        var s = run([save(work), .unsent(.savePhrase(request: "r", work))], from: there)
        XCTAssertEqual(s.commands?.outcome(of: "r"), .failed(VoiceCommands.notSent))
        XCTAssertEqual(s.entries, there.entries)
        XCTAssertEqual(s.unsent, there.unsent)
        s = run([.sent(.dropPhrase(request: "d", id: "p1")), .unsent(.dropPhrase(request: "d", id: "p1"))], from: there)
        XCTAssertEqual(s.commands?.outcome(of: "d"), .failed(VoiceCommands.notSent))
        s = run([save(work), .commandOver(request: "r")], from: there)
        XCTAssertEqual(s.commands?.outcome(of: "r"), .failed(VoiceCommands.silent))
        XCTAssertEqual(run([save(work), list([ship, work], "r"), .commandOver(request: "r")], from: there).commands?.outcome(of: "r"), .done)
    }

    func testAnAnswerThatComesAfterAllCounts() {
        let late = run([save(work), .commandOver(request: "r")], from: there)
        XCTAssertEqual(run([list([ship, work], "r")], from: late).commands?.outcome(of: "r"), .done)
        XCTAssertEqual(run([list([ship], "r", error: "No.")], from: late).commands?.outcome(of: "r"), .failed("No."))
        // the connection took its answer, and came back too late for the patience
        XCTAssertEqual(run([.connection(.connected), list([ship, work])], from: late).commands?.outcome(of: "r"), .done)
        XCTAssertEqual(run([.connection(.connected), list([ship])], from: late).commands?.outcome(of: "r"), .failed(VoiceCommands.silent))
    }

    func testTheConnectionDropsInBetween() {
        for away in [[StoreAction.connection(.reconnecting), .connection(.connected)], [.voiceJoined]] {
            let s = run([save(work)] + away, from: there)
            XCTAssertEqual(s.commands?.outcome(of: "r"), .waiting)
            XCTAssertEqual(run([list([ship, work])], from: s).commands?.outcome(of: "r"), .done)
            let lost = run([list([ship])], from: s)
            XCTAssertEqual(lost.commands?.outcome(of: "r"), .failed(VoiceCommands.lost))
            XCTAssertEqual(run([list([ship, work], "r")], from: lost).commands?.outcome(of: "r"), .done, "it was only slow")
        }
        let old = Phrase(id: "p1", phrase: "Ship it", does: .say, text: "Push.")
        let edit = run([save(old), .voiceJoined, list([ship])], from: there)
        XCTAssertEqual(edit.commands?.outcome(of: "r"), .failed(VoiceCommands.lost), "the one of before is still there")
        let drop = run([.sent(.dropPhrase(request: "d", id: "p1")), .voiceJoined], from: there)
        XCTAssertEqual(run([list([])], from: drop).commands?.outcome(of: "d"), .done)
        XCTAssertEqual(run([list([ship])], from: drop).commands?.outcome(of: "d"), .failed(VoiceCommands.lost))
    }

    func testWhatACommandDoesInALine() {
        let sessions = [SessionInfo(id: "s1", title: "Fix the ear", project: "p", harness: "Claude", state: .idle, followed: true)]
        func line(_ does: PhraseKind, project: String? = nil, harness: String? = nil, session: String? = nil, title: String? = nil) -> String {
            Phrase(id: "a", phrase: "x", does: does, project: project, harness: harness, session: session, title: title).summary(sessions)
        }
        XCTAssertEqual(ship.summary(sessions), "Run the tests. Then push.")
        XCTAssertEqual(work.summary(sessions), "New session in Website with Codex")
        XCTAssertEqual(line(.new, project: "Website"), "New session in Website")
        XCTAssertEqual(line(.new, harness: "Codex"), "New session with Codex")
        XCTAssertEqual(line(.new), "New session like the one you're in")
        XCTAssertEqual(line(.switch, session: "s1", title: "Its old title"), "Switches to Fix the ear")
        XCTAssertEqual(line(.switch, session: "s2", title: "The site"), "Switches to The site")
        XCTAssertFalse(line(.other("sing")).isEmpty)
    }

    // MARK: - Trying a phrase out

    private let chip = Listened(phrase: "Ship it", text: "Chip it.", fits: false)

    func testWhatIsHeardIsForTheTryOutThatListens() {
        var s = run([.received(.listened(chip))], from: there)
        XCTAssertNil(s.tryOut, "nobody asked")
        s = run([.sent(.listen(phrase: "Ship it", id: "p1"))], from: s)
        XCTAssertEqual(s.tryOut?.phase, .listening)
        let first = s.tryOut?.number
        s = run([.received(.listened(chip)), .received(.listened(Listened(phrase: "Ship it", text: "Stop.", fits: true)))], from: s)
        XCTAssertEqual(s.tryOut?.phase, .heard(chip))
        XCTAssertEqual(s.entries, [], "it is not in the transcript")
        s = run([.sent(.listen(phrase: "Ship it"))], from: s)
        XCTAssertNotEqual(s.tryOut?.number, first)
        // the one before was cancelled, and its answer comes late
        s = run([.received(.listened(Listened(phrase: "Work mode", text: "Work load", fits: false)))], from: s)
        XCTAssertEqual(s.tryOut?.phase, .listening, "that was for other words")
        // cancelled: what was on its way is for nobody
        s = run([.sent(.listen()), .received(.listened(chip))], from: s)
        XCTAssertNil(s.tryOut)
    }

    func testATryOutEndsWithTheTimeAndTheConnection() throws {
        let s = run([.sent(.listen(phrase: "Ship it"))], from: there), n = try XCTUnwrap(s.tryOut?.number)
        XCTAssertEqual(run([.tryOutOver(number: n - 1)], from: s).tryOut?.phase, .listening, "the time of the one before")
        let over = run([.tryOutOver(number: n), .sent(.listen()), .received(.listened(chip))], from: s)
        XCTAssertEqual(over.tryOut?.phase, .timeOver)
        for away in [StoreAction.connection(.reconnecting), .voiceJoined, .unsent(.listen(phrase: "Ship it"))] {
            let t = run([away, .received(.listened(chip))], from: s)
            XCTAssertEqual(t.tryOut?.phase, .interrupted, "\(away)")
            XCTAssertEqual(t.entries, [])
        }
        let heard = run([.received(.listened(chip)), .tryOutOver(number: n), .voiceJoined], from: s)
        XCTAssertEqual(heard.tryOut?.phase, .heard(chip))
    }

    /// The phone says hello again to hear once more what the computer has, and that ends a try-out there.
    func testATryOutEndsWhenThePhoneSaysHelloAgain() {
        let card = StoreAction.received(.approval(id: "a", tool: "Run", summary: "s", detail: "", expiresAt: nil))
        let s = run([.received(.status(agent: .ready, thinking: false, jobs: 0, audio: true)), card, .voiceJoined, .sent(.listen(phrase: "Ship it"))], from: there)
        XCTAssertEqual(s.tryOut?.phase, .listening)
        let after = run([.received(.settings(verbosity: .brief, model: "opus", effort: .high))], from: s)
        XCTAssertEqual(after.replaysWanted, s.replaysWanted + 1)
        XCTAssertEqual(after.tryOut?.phase, .interrupted)
    }

    /// A call, Siri, or a microphone that fails: the owner is told, also once it is on again.
    func testATryOutEndsWhenTheMicrophoneGoesOff() {
        let s = run([.sent(.listen(phrase: "Ship it")), .sent(.mic(on: false))], from: there)
        XCTAssertEqual(s.tryOut?.phase, .interrupted)
        XCTAssertEqual(CommandDraft().note(s, s.tryOut).text, "That was interrupted. Try again.")
        XCTAssertEqual(run([.received(.listened(chip)), .sent(.mic(on: true))], from: s).tryOut?.phase, .interrupted)
        let over = run([.sent(.listen(phrase: "Ship it")), .received(.listened(chip)), .sent(.mic(on: false))], from: there)
        XCTAssertEqual(over.tryOut?.phase, .heard(chip), "it was muted for the time after")
    }

    func testNothingCanBeTriedOutAlone() {
        XCTAssertNil(there.cannotTry)
        XCTAssertTrue(run([.sent(.mic(on: false)), .connection(.left)], from: there).cannotTry?.contains("Not connected") == true)
    }
}
