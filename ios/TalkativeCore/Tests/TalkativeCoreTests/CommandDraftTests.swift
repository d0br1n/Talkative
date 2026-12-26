import XCTest
@testable import TalkativeCore

final class CommandDraftTests: XCTestCase {
    private let ship = Phrase(id: "p1", phrase: "Ship it", heard: ["chip it"], does: .say, text: "Push.")

    private func state(projects: [String] = ["Website", "Notes"], harnesses: [String] = ["Claude", "Codex"], sessions: [String] = ["s1", "s2"]) -> ConversationState {
        var s = ConversationState(connection: .connected)
        reduce(&s, .received(.sessions(sessions.map { SessionInfo(id: $0, title: "Title \($0)", project: "Website", harness: "Claude", state: .idle, followed: false) },
                                       focus: nil, projects: projects, harnesses: harnesses)))
        return s
    }
    private func sent(_ d: CommandDraft, _ s: ConversationState? = nil) -> Phrase? {
        guard case .savePhrase("r", let p)? = d.message(s ?? state(), request: "r") else { return nil }
        return p
    }
    private func take(_ d: inout CommandDraft, _ text: String, fits: Bool = false, problem: String? = nil) -> Tried? {
        d.take(Listened(phrase: d.words, text: text, fits: fits, problem: problem))
        return d.tried
    }

    func testANewOneSaysWhatIsMissingFromTopToBottom() {
        var d = CommandDraft(id: "n")
        XCTAssertEqual(d.missing(ConversationState()), "Not connected")
        XCTAssertEqual(d.missing(state()), "Type what you'll say")
        d.phrase = " ?! "
        XCTAssertEqual(d.missing(state()), "Type what you'll say", "no words in it")
        d.phrase = " Ship  it "
        XCTAssertEqual(d.missing(state()), "Type what the agent should get")
        d.text = " \n"
        XCTAssertNil(sent(d))
        d.text = "Run the tests.\nThen push.\n"
        XCTAssertNil(d.missing(state()))
        XCTAssertEqual(sent(d), Phrase(id: "n", phrase: "Ship it", does: .say, text: "Run the tests.\nThen push."))
        d.does = .switch
        XCTAssertEqual(d.missing(state()), "Choose a session")
        d.does = .new
        XCTAssertNil(d.missing(state()), "it can be like the current one")
    }

    func testANewOneHasItsIdFromTheStart() {
        let d = CommandDraft()
        XCTAssertNotNil(UUID(uuidString: d.id))
        XCTAssertNotEqual(d.id, CommandDraft().id)
        XCTAssertEqual(CommandDraft(ship).id, "p1")
    }

    func testOnlyWhatBelongsToItIsSent() {
        var d = CommandDraft(ship)
        XCTAssertEqual(sent(d), ship)
        d.does = .new
        d.choose(project: "Notes")
        XCTAssertEqual(sent(d), Phrase(id: "p1", phrase: "Ship it", heard: ["chip it"], does: .new, project: "Notes"))
        d.choose(project: CommandDraft.same)
        d.choose(harness: "Codex")
        XCTAssertEqual(sent(d), Phrase(id: "p1", phrase: "Ship it", heard: ["chip it"], does: .new, harness: "Codex"))
        d.does = .switch
        d.choose(session: d.sessions(state())[1])
        XCTAssertEqual(sent(d), Phrase(id: "p1", phrase: "Ship it", heard: ["chip it"], does: .switch, session: "s2", title: "Title s2"))
        d.does = .say
        XCTAssertEqual(sent(d), ship, "and what was typed before is still there")
    }

    func testOnlyWhatCanBeChosenNow() {
        XCTAssertEqual(CommandDraft().kinds(state()), [.say, .new, .switch])
        XCTAssertEqual(CommandDraft().kinds(state(projects: [])), [.say, .switch])
        XCTAssertEqual(CommandDraft().kinds(state(harnesses: [], sessions: [])), [.say])
        var d = CommandDraft(Phrase(id: "a", phrase: "x", does: .switch, session: "s1", title: "T"))
        XCTAssertEqual(d.kinds(ConversationState()), [.say, .switch], "the one being edited")
        d.does = .say
        XCTAssertEqual(d.kinds(ConversationState()), [.say, .switch])
        d.does = .new
        XCTAssertEqual(d.kinds(ConversationState()), [.say, .new, .switch], "it was there when it was chosen")
    }

    func testAProjectOrAgentThatIsNotListedStaysAndIsNotReplaced() {
        var d = CommandDraft(Phrase(id: "a", phrase: "Work mode", does: .new, project: "Shop", harness: "Pi"))
        XCTAssertEqual(d.projects(state()).map(\.id), [CommandDraft.same, "Website", "Notes", "Shop"])
        XCTAssertEqual(d.projects(state()).last?.name, "Shop (not in the list now)")
        d.phrase = "Work time"
        XCTAssertEqual(sent(d), Phrase(id: "a", phrase: "Work time", does: .new, project: "Shop", harness: "Pi"), "it may only be away for now")
        d.phrase = "Work mode"
        d.choose(project: "Notes")
        XCTAssertEqual(d.projects(state()).last?.id, "Shop", "the way back")
        XCTAssertEqual(d.missing(state(projects: ["Website"])), "Choose a project", "chosen here, and gone since")
        d.choose(harness: "Codex")
        XCTAssertEqual(d.missing(state(harnesses: ["Claude"])), "Choose an agent")
        XCTAssertNil(sent(d, state(harnesses: ["Claude"])))
        d.choose(harness: CommandDraft.same)
        XCTAssertEqual(sent(d), Phrase(id: "a", phrase: "Work mode", does: .new, project: "Notes"))
        XCTAssertEqual(d.projects(state(projects: [])).count, 3, "there is always another to choose")
    }

    func testASessionThatIsNotListedStaysAndIsNotReplaced() {
        var d = CommandDraft(Phrase(id: "a", phrase: "Back", does: .switch, session: "s9", title: "Fix the ear"))
        XCTAssertEqual(d.sessions(state()).map(\.title), ["Fix the ear", "Title s1", "Title s2"])
        XCTAssertEqual(d.sessions(state()).first?.detail, "Not in the list now")
        d.phrase = "Go back"
        XCTAssertEqual(sent(d), Phrase(id: "a", phrase: "Go back", does: .switch, session: "s9", title: "Fix the ear"), "it may only be snoozed")
        d.choose(session: d.sessions(state())[1])
        XCTAssertEqual(d.sessions(state()).map(\.id), ["s9", "s1", "s2"], "nothing moves under the finger")
        XCTAssertEqual(sent(d)?.session, "s1")
        XCTAssertEqual(d.missing(state(sessions: ["s2"])), "Choose a session")
        XCTAssertEqual(d.sessions(state(sessions: ["s2"])).map(\.title), ["Fix the ear", "Title s1", "Title s2"])
        XCTAssertEqual(d.sessions(state(sessions: ["s2"])).map(\.canChoose), [true, false, true])
    }

    func testOneThisAppDoesNotKnowCannotBeSaved() {
        let d = CommandDraft(Phrase(id: "a", phrase: "Sing", does: .other("sing")))
        XCTAssertNotNil(d.missing(state()))
        XCTAssertNil(sent(d))
        XCTAssertFalse(d.isChanged)
    }

    func testATextThatIsTooLong() {
        var d = CommandDraft(ship)
        XCTAssertNil(d.lengthNote)
        d.text = String(repeating: "x", count: CommandDraft.maxText)
        XCTAssertNil(d.missing(state()))
        XCTAssertEqual(d.lengthNote, "2000 of 2000 characters")
        d.text += "x"
        XCTAssertEqual(d.missing(state()), "The text is too long")
        // the computer counts what an emoji is made of
        d.text = String(repeating: "\u{1F680}", count: CommandDraft.maxText)
        XCTAssertNil(d.missing(state()))
        d.text = String(repeating: "\u{1F44D}\u{1F3FD}", count: 1001)
        XCTAssertEqual(d.missing(state()), "The text is too long")
    }

    func testChanged() {
        var d = CommandDraft(ship)
        XCTAssertFalse(d.isChanged)
        d.phrase = "Ship"
        XCTAssertTrue(d.isChanged)
        d.phrase = "Ship it"
        XCTAssertFalse(d.isChanged)
        d.forget("chip it")
        XCTAssertTrue(d.isChanged)
        var n = CommandDraft()
        XCTAssertFalse(n.isChanged)
        n.choose(harness: "Codex")
        XCTAssertTrue(n.isChanged)
    }

    // MARK: - What was heard

    func testWhatWasHeardBelongsToTheWordsOfThePhrase() {
        var d = CommandDraft(ship)
        for same in ["ship it", "Ship  it!", "SHIPIT", "“Ship it”"] {
            d.phrase = same
            XCTAssertEqual(d.heard, ["chip it"], same)
        }
        d.phrase = "Ship it now"
        XCTAssertEqual(d.heard, [])
        XCTAssertEqual(sent(d)?.heard, [])
        d.phrase = "Ship it"
        XCTAssertEqual(d.heard, ["chip it"], "a slip of the finger loses nothing")
        d.phrase = "Skip it"
        XCTAssertEqual(take(&d, "Skipped."), .learnt("Skipped"))
        XCTAssertEqual(d.heard, ["Skipped"])
        d.phrase = "Ship it"
        XCTAssertEqual(d.heard, [])
    }

    func testBareIsHowTheComputerComparesWords() {
        XCTAssertEqual(bare("Café, déjà-vu!"), "cafedejavu")
        XCTAssertEqual(bare("Don’t stop"), bare("dont STOP"))
        XCTAssertEqual(bare("日本語 2"), "日本語2")
        XCTAssertEqual(bare(" …? "), "")
    }

    func testSayingItOnce() {
        var d = CommandDraft(id: "n")
        d.phrase = "Ship it"
        XCTAssertEqual(take(&d, "Ship it.", fits: true), .fits("Ship it"))
        XCTAssertEqual(take(&d, "Stop.", problem: "“Stop” is built in."), .problem("Stop", "“Stop” is built in."))
        XCTAssertEqual(take(&d, ""), .nothing)
        XCTAssertEqual(take(&d, " . "), .nothing)
        XCTAssertEqual(d.heard, [])
        XCTAssertEqual(take(&d, "Chip it."), .learnt("Chip it"))
        XCTAssertEqual(take(&d, "chip it"), .learnt("chip it"), "it is not saved yet, so the computer doesn't know")
        XCTAssertEqual(d.heard, ["chip it"])
        XCTAssertEqual(Tried.learnt("Chip it").line, "Heard “Chip it”. That will work too once it's saved.")
    }

    func testTheLineUnderThePhrase() {
        var d = CommandDraft(ship), s = state()
        func line(_ t: TryOut? = nil) -> String { d.note(s, t).text }
        let idle = line()
        var t = TryOut(number: 1, phrase: "Ship it")
        XCTAssertEqual(line(t), "Say “Ship it” now. No agent gets it.")
        t.phase = .heard(Listened(phrase: "Ship it", text: "Skip it", fits: false))
        XCTAssertEqual(take(&d, "Skip it"), .learnt("Skip it"))
        XCTAssertEqual(line(t), "Heard “Skip it”. That will work too once it's saved.")
        XCTAssertFalse(d.note(s, t).isProblem)
        t.phase = .timeOver
        XCTAssertEqual(line(t), "No words were heard. Try again.", "the newest counts")
        XCTAssertEqual(take(&d, "Stop", problem: "“Stop” is built in."), .problem("Stop", "“Stop” is built in."))
        XCTAssertEqual(line(), "Heard “Stop”. “Stop” is built in.")
        XCTAssertEqual(Tried.problem(String(repeating: "a", count: 90), "Too long.").line, "Heard “\(String(repeating: "a", count: 60))…”. Too long.")
        XCTAssertTrue(d.note(s, nil).isProblem)
        d.phrase = "Ship it all"
        XCTAssertEqual(line(), idle, "what was said was said for other words")
        reduce(&s, .sent(.mic(on: false)))
        XCTAssertTrue(line().contains("muted"), line())
        XCTAssertNil(s.cannotTry, "it goes on for that")
    }

    func testTheOldestOfFiveGoes() {
        var d = CommandDraft(id: "n")
        d.phrase = "Ship it"
        for w in ["a", "b", "c", "d", "e", "a", "f"] { _ = take(&d, w) }
        XCTAssertEqual(d.heard, ["c", "d", "e", "a", "f"])
    }

    func testWhatWasRemovedIsLearntAgain() {
        var d = CommandDraft(ship)
        XCTAssertEqual(take(&d, "Chip it.", fits: true), .fits("Chip it"))
        d.forget("chip it")
        XCTAssertEqual(d.heard, [])
        XCTAssertNil(d.tried, "it does not work any more")
        // the computer goes by what is saved
        XCTAssertEqual(take(&d, "Chip it.", fits: true), .learnt("Chip it"))
        XCTAssertEqual(sent(d)?.heard, ["Chip it"])
    }
}
