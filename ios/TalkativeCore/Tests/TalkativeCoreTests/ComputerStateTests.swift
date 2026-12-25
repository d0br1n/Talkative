import XCTest
@testable import TalkativeCore

final class ComputerStateTests: XCTestCase {
    private func setup(voice: String = "piper", speech: String = "moonshine", terminals: Bool? = true, codex: Bool = true, notes: [SetupNote] = []) -> ComputerSetup {
        ComputerSetup(voice: voice, voices: [Engine(id: "piper", name: "Piper"), Engine(id: "kokoro", name: "Kokoro")], speech: speech, speeches: [],
                      terminals: terminals, harnesses: [codexNow(codex)], connection: "tailscale", version: "0.5.0", notes: notes)
    }
    private func codexNow(_ on: Bool) -> HarnessInfo { HarnessInfo(id: "codex", name: "Codex", on: on, sessions: 0) }

    private func state(_ actions: StoreAction...) -> ConversationState {
        var s = ConversationState()
        ([.connection(.connected), .received(.setup(setup()))] + actions).forEach { reduce(&s, $0) }
        return s
    }
    private func change(_ id: String, _ c: SetupChange) -> StoreAction { .sent(.setup(id: id, c)) }

    func testAnOlderComputerSaysNothing() {
        var s = ConversationState()
        reduce(&s, .connection(.connected))
        XCTAssertNil(s.computer.inForce)
        XCTAssertNil(s.computer.voice)
    }

    func testAChangeShowsAsSavingUntilTheComputerAnswers() {
        var s = state(change("1", SetupChange(voice: "kokoro")))
        XCTAssertEqual(s.computer.voice, "kokoro")
        XCTAssertTrue(s.computer.isSaving(.voice))
        XCTAssertFalse(s.computer.isSaving(.speech))
        // something else changed meanwhile: no answer yet
        reduce(&s, .received(.setup(setup(codex: false))))
        XCTAssertTrue(s.computer.isSaving(.voice))
        XCTAssertFalse(s.computer.isOn(codexNow(false)))
        reduce(&s, .received(.setup(setup(voice: "kokoro"), id: "1")))
        XCTAssertFalse(s.computer.isSaving(.voice))
        XCTAssertEqual(s.computer.voice, "kokoro")
        XCTAssertNil(s.computer.refusal)
    }

    func testARefusedChangeGoesBackAndSaysWhy() {
        var s = state(change("1", SetupChange(voice: "kokoro")), .received(.setup(setup(), id: "1", error: "Kokoro didn't start.")))
        XCTAssertEqual(s.computer.voice, "piper")
        XCTAssertFalse(s.computer.isSaving(.voice))
        XCTAssertEqual(s.computer.refusal(.voice), "Kokoro didn't start.")
        XCTAssertNil(s.computer.refusal(.speech))
        reduce(&s, change("2", SetupChange(speech: "parakeet")))
        XCTAssertNil(s.computer.refusal, "the next try starts afresh")
    }

    /// An error can come with a part of the change done.
    func testTheValuesOfARefusalAreTheOnesShown() {
        let s = state(change("1", SetupChange(voice: "kokoro", speech: "parakeet")), .received(.setup(setup(voice: "kokoro"), id: "1", error: "Parakeet didn't start.")))
        XCTAssertEqual(s.computer.voice, "kokoro")
        XCTAssertEqual(s.computer.speech, "moonshine")
    }

    func testQuickChangesShowTheLastOneAllTheTime() {
        var s = state(change("1", SetupChange(voice: "kokoro")), change("2", SetupChange(voice: "piper")), change("3", SetupChange(harnesses: [HarnessSwitch(id: "codex", on: false)])))
        XCTAssertEqual(s.computer.voice, "piper")
        reduce(&s, .received(.setup(setup(voice: "kokoro"), id: "1")))
        XCTAssertEqual(s.computer.voice, "piper", "the owner's last choice, not the one before it")
        XCTAssertTrue(s.computer.isSaving(.voice))
        reduce(&s, .received(.setup(setup(), id: "2")))
        XCTAssertFalse(s.computer.isSaving(.voice))
        XCTAssertTrue(s.computer.isSaving(.harness("codex")))
        XCTAssertFalse(s.computer.isOn(codexNow(true)))
        reduce(&s, .received(.setup(setup(codex: false), id: "3")))
        XCTAssertFalse(s.computer.isSaving(.harness("codex")))
    }

    func testAnAnswerEndsTheOnesBeforeIt() {
        let s = state(change("1", SetupChange(voice: "kokoro")), change("2", SetupChange(terminals: false)), .received(.setup(setup(terminals: false), id: "2")))
        XCTAssertFalse(s.computer.isSaving(.voice))
        XCTAssertEqual(s.computer.voice, "piper")
    }

    func testAfterALostConnectionTheNextSettingsCount() {
        for back in [StoreAction.connection(.connected), .voiceJoined] {
            var s = state(change("1", SetupChange(voice: "kokoro")), .connection(.reconnecting), back)
            XCTAssertTrue(s.computer.isSaving(.voice))
            reduce(&s, .received(.setup(setup())))
            XCTAssertFalse(s.computer.isSaving(.voice))
            XCTAssertEqual(s.computer.voice, "piper")
            XCTAssertNotNil(s.computer.refusal(.voice))
            // the computer was still at it
            reduce(&s, .received(.setup(setup(voice: "kokoro"), id: "1")))
            XCTAssertEqual(s.computer.voice, "kokoro")
            XCTAssertNil(s.computer.refusal)
        }
    }

    func testNoComplaintWhenItWasDoneAllTheSame() {
        let s = state(change("1", SetupChange(voice: "kokoro", harnesses: [HarnessSwitch(id: "codex", on: false)])), .connection(.reconnecting), .connection(.connected),
                      .received(.setup(setup(voice: "kokoro", codex: false))))
        XCTAssertFalse(s.computer.isSaving(.voice))
        XCTAssertNil(s.computer.refusal)
    }

    func testAChangeThatNeverLeftThePhone() {
        let c = SetupChange(terminals: false)
        let s = state(change("1", c), .unsent(.setup(id: "1", c)))
        XCTAssertEqual(s.computer.terminals, true)
        XCTAssertEqual(s.computer.refusal(.terminals), ComputerState.notSent)
        XCTAssertTrue(s.entries.isEmpty, "it is said where it was changed, not in the conversation")
    }

    func testAComputerThatNeverAnswers() {
        var s = state(change("1", SetupChange(voice: "kokoro")), change("2", SetupChange(voice: "piper")), .setupOver(id: "1"))
        XCTAssertTrue(s.computer.isSaving(.voice), "the later change has a time of its own")
        reduce(&s, .setupOver(id: "2"))
        XCTAssertFalse(s.computer.isSaving(.voice))
        XCTAssertEqual(s.computer.refusal(.voice), ComputerState.silent)
        reduce(&s, .setupOver(id: "2"))
        XCTAssertEqual(s.computer.refusal(.voice), ComputerState.silent)
    }

    func testAskingHowThingsAreIsNoChange() {
        let s = state(change("1", SetupChange()))
        XCTAssertFalse(s.computer.isSaving(id: "1"))
    }

    func testTheSecretOfARelayIsNotKept() throws {
        let relay = try XCTUnwrap(RelayAccess(address: "wss://a.livekit.cloud", key: "k", secret: "very secret"))
        let s = state(change("1", SetupChange(connection: .relay, relay: relay)))
        XCTAssertTrue(s.computer.isSaving(.connection))
        var all = ""
        dump(s, to: &all)
        XCTAssertFalse(all.contains("very secret"))
    }

    func testNotes() {
        let s = setup(terminals: nil, notes: [SetupNote(what: "terminals", text: "The agent side isn't connected.", locked: true), SetupNote(what: "voice", text: "x", locked: false)])
        XCTAssertTrue(s.isLocked(.terminals))
        XCTAssertFalse(s.isLocked(.voice))
        XCTAssertFalse(s.isLocked(.speech))
        XCTAssertEqual(s.note(.terminals)?.text, "The agent side isn't connected.")
    }
}
