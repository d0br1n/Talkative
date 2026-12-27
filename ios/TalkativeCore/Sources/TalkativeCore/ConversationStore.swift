import Foundation

public enum Connection: Equatable { case idle, connecting, connected, reconnecting, left, expired }

public struct ReplyBlock: Equatable {
    public let block: Int
    public var text: String
    public init(block: Int, text: String) { self.block = block; self.text = text }
}

public struct Reply: Equatable {
    public let turnId: String
    public var blocks: [ReplyBlock]
    public var sentences: [Int: String]
    public var spokenIndex: Int?
    public init(turnId: String, blocks: [ReplyBlock] = [], sentences: [Int: String] = [:], spokenIndex: Int? = nil) {
        self.turnId = turnId; self.blocks = blocks; self.sentences = sentences; self.spokenIndex = spokenIndex
    }
}

public enum Entry: Equatable {
    /// `meant`: the words are a command of the owner's own, and stand for this.
    case you(String, meant: String? = nil)
    case agent(Reply)
    case narration(String)
    case error(String)
    case decision(summary: String, allow: Bool, by: DecidedBy)
    /// An approval without a deadline that ended unseen: answered in T3 Code, or gone with its run.
    case gone(summary: String)
    /// What follows is with this session.
    case session(id: String, title: String, harness: String)
}

public struct Approval: Equatable {
    public let id: String
    public let tool: String
    public let summary: String
    public let detail: String
    /// Nil: it waits until it is answered, here or in T3 Code.
    public let expiresAt: Date?
    /// Its session's title.
    public let session: String?
    /// The owner's answer, on its way; nil while there is none.
    public var answer: Bool?

    public init(id: String, tool: String, summary: String, detail: String, expiresAt: Date?, session: String? = nil,
                answer: Bool? = nil) {
        self.id = id; self.tool = tool; self.summary = summary; self.detail = detail
        self.expiresAt = expiresAt; self.session = session; self.answer = answer
    }

    /// What it asks for, as a question.
    public var question: String {
        switch tool {
        case "Run", "Bash": return "Approve this command?"
        case "Edit", "Write", "MultiEdit", "NotebookEdit": return "Approve this change?"
        case "Read": return "Approve reading this?"
        default: return "Approve this?"
        }
    }

    /// The summary, without the tool's name in front if `question` says as much.
    public var subject: String { Approval.subject(of: summary) }

    private static let kinds: Set<Substring> = ["Run", "Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "Read", "Tool", "Permission"]

    public static func subject(of summary: String) -> String {
        guard let colon = summary.range(of: ": "), kinds.contains(summary[..<colon.lowerBound]) else { return summary }
        let rest = summary[colon.upperBound...].trimmingCharacters(in: .whitespaces)
        return rest.isEmpty ? summary : rest
    }

    /// The detail, when it says more than the subject.
    public var more: String? {
        let d = detail.trimmingCharacters(in: .whitespacesAndNewlines)
        return d.isEmpty || d == subject ? nil : d
    }

    /// Its deadline passed `expireGrace` ago; never true without one.
    public func isOverdue(now: Date) -> Bool {
        guard let expiresAt else { return false }
        return expiresAt.addingTimeInterval(expireGrace) <= now
    }

    /// `mm:ss` left until expiry, floored, never below `00:00`; nil without a deadline.
    public func countdown(now: Date) -> String? {
        guard let expiresAt else { return nil }
        let left = max(0, Int(expiresAt.timeIntervalSince(now).rounded(.down)))
        return String(format: "%02d:%02d", left / 60, left % 60)
    }
}

public struct ServerSettings: Equatable {
    public let verbosity: Verbosity
    public let model: String
    public let effort: Effort
    /// The focused session's; nil when there is none to choose.
    public let mode: AgentMode?
    /// What the owner chose, while the agent has to finish first.
    public let nextMode: ModeChoice?

    public init(verbosity: Verbosity, model: String, effort: Effort, mode: AgentMode? = nil, nextMode: ModeChoice? = nil) {
        self.verbosity = verbosity; self.model = model; self.effort = effort
        self.mode = mode; self.nextMode = nextMode
    }

    /// The mode in force, if it is one the owner can choose.
    public var modeChoice: ModeChoice? { mode.flatMap { ModeChoice(rawValue: $0.rawValue) } }

    /// What is worth knowing about the mode, in a line or two; nil without one.
    public var modeNote: String? {
        guard let mode else { return nil }
        if nextMode != nil { return "Changes when the agent finishes what it's doing." }
        switch mode {
        case .ask: return "For this session."
        case .auto: return "Mute when you're not talking to it. It acts on what it hears."
        case .full: return "This session has full access. It runs everything without asking you."
        case .other(let s): return "This session's mode is \"\(s)\", which this app doesn't know."
        }
    }
}

extension ModeChoice {
    public var title: String {
        switch self {
        case .ask: return "Ask me first"
        case .auto: return "Run without asking"
        }
    }

    public var explanation: String {
        switch self {
        case .ask: return "It waits for your approval."
        case .auto: return "Commands are checked automatically, but the check can miss something."
        }
    }
}

/// How a mode is shown among the ones to choose from.
public enum ModeMark: Equatable { case none, inForce, coming }

extension ConversationState {
    /// The mode in force keeps its tick until the chosen one takes over.
    public func mark(of choice: ModeChoice) -> ModeMark {
        // T3 Code can change it while the phone is away
        guard connection == .connected else { return .none }
        if (wish.mode ?? settings?.nextMode) == choice { return .coming }
        return settings?.modeChoice == choice ? .inForce : .none
    }
}

/// What the owner chose in the settings and the voice has not confirmed yet.
public struct SettingsWish: Equatable {
    public var verbosity: Verbosity?
    public var model: PhoneModel?
    public var effort: Effort?
    public var mode: ModeChoice?

    public init(verbosity: Verbosity? = nil, model: PhoneModel? = nil, effort: Effort? = nil, mode: ModeChoice? = nil) {
        self.verbosity = verbosity; self.model = model; self.effort = effort; self.mode = mode
    }

    public var isEmpty: Bool { self == SettingsWish() }

    mutating func add(_ w: SettingsWish) {
        verbosity = w.verbosity ?? verbosity
        model = w.model ?? model
        effort = w.effort ?? effort
        mode = w.mode ?? mode
    }

    /// What `s` shows has arrived. A mode has arrived once it is in force or waits for the agent.
    mutating func confirm(_ s: ServerSettings) {
        if verbosity == s.verbosity { verbosity = nil }
        if let model, model.rawValue == s.model { self.model = nil }
        if effort == s.effort { effort = nil }
        if let mode, mode == s.nextMode || (s.nextMode == nil && mode == s.modeChoice) { self.mode = nil }
    }
}

public struct ConversationState: Equatable {
    public var connection: Connection
    public var agent: AgentHealth = .down
    public var thinking = false
    public var jobs = 0
    public var audio = true
    /// The voice may not know the owner's choice of `audio` yet. The choice counts until the voice says the same.
    var keepsAudio = false
    public var mic = true
    public var entries: [Entry] = []
    public var approvals: [Approval] = []
    public var settings: ServerSettings?
    /// The computer's own settings, and what is being saved of them.
    public internal(set) var computer = ComputerState()
    /// Nil: the computer has said nothing of them, and there is no page for them. An older one never does.
    public internal(set) var commands: VoiceCommands?
    /// The phrase the owner is saying to try it out, or what came of the last one.
    public internal(set) var tryOut: TryOut?
    var tryOuts = 0
    /// Shown as chosen, and as being saved, until the voice confirms it.
    public internal(set) var wish = SettingsWish()
    /// Counts the owner's changes to `wish`, so that an old timeout does not end a newer one.
    public private(set) var wishes = 0
    /// Counts approvals that newly arrived; the view watches it for the haptic.
    public var newApprovals = 0
    /// Counts the owner's words that the voice has taken in, typed or spoken: a typed message is sent once this goes up.
    public private(set) var heard = 0
    public private(set) var lastHeard = ""
    /// The last words came since the phone or the voice last joined, and nothing said yet what they stand for: a
    /// `meant` whose words were lost must not explain older ones.
    var unexplained = false
    /// Counts what went wrong: what the owner just did may not have happened.
    public private(set) var failures = 0
    /// Counts the taps that never left the phone.
    public internal(set) var unsent = 0
    /// Counts the times the phone wants to hear once more what the voice has; the app then says hello again.
    public var replaysWanted = 0
    /// Ids of approvals the phone expired itself (newest last, capped): the voice side's own
    /// timeout `approvalDone` arrives a little later and must not add a second line.
    public var expiredIds: [String] = []
    /// Every session, best first; empty in the single-Claude mode.
    public var sessions: [SessionInfo] = []
    /// What a new session can be started in and with; empty when the computer did not say.
    public internal(set) var projects: [String] = []
    public internal(set) var harnesses: [String] = []
    /// The id of the session the owner is talking to.
    public var focus: String?
    /// The transcript has the heading of the session in `focus`.
    var focusHeaded = false
    /// Ids of approvals without a deadline that the voice has not re-sent since it or the phone last joined.
    var unconfirmed: Set<String> = []
    /// The voice has sent its sessions since then.
    var listed = false
    /// What the phone still waits for since then, before it believes that something is gone.
    var awaiting = Replay.none

    /// Nil also while the focused session is not in the list yet.
    public var focusedSession: SessionInfo? { sessions.first { $0.id == focus } }

    public init(connection: Connection = .idle) { self.connection = connection }

    mutating func add(_ e: Entry) {
        if case .you(let text, _) = e {
            heard += 1
            lastHeard = text
            unexplained = true
        }
        if case .error = e { failures += 1 }
        entries.append(e)
    }

    /// The last words of the owner stand for `text`. They are taken in already: nothing is counted again.
    mutating func explain(_ text: String) {
        guard unexplained else { return }
        unexplained = false
        for i in entries.indices.reversed() {
            guard case .you(let said, _) = entries[i] else { continue }
            entries[i] = .you(said, meant: text)
            return
        }
    }

    mutating func wish(for w: SettingsWish) {
        wish.add(w)
        wishes += 1
    }

    /// The transcript line for a decision that never left the phone.
    public static let decisionNotSent = "Not connected, so that decision wasn't sent. Try again once connected."
    /// The transcript line for any other tap that never left the phone.
    public static let notSent = "Not connected; that wasn't sent."
}

/// The voice sends all it has when the phone joins and again when it says hello: see `replayed`.
enum Replay: Equatable { case none, first, second, agentBack }

public enum StoreAction {
    case received(ToPhone)
    case connection(Connection)
    /// A voice side joined the room the phone is in: it may have restarted, and then it sends only what it knows.
    case voiceJoined
    /// No voice side is in the room the phone is in.
    case voiceLeft
    case sent(FromPhone)
    /// A message the phone could not send (not connected, or the send failed).
    case unsent(FromPhone)
    /// Ends every approval whose deadline passed `expireGrace` ago, as the voice side would have: a card whose
    /// `approvalDone` was lost while the phone was away must not wait forever.
    case expire(now: Date)
    /// The computer did not answer the owner's change of its settings in time.
    case setupOver(id: String)
    /// The computer did not answer the owner's change of a voice command in time.
    case commandOver(request: String)
    /// Nothing was heard in time for the try-out of this number.
    case tryOutOver(number: Int)
    /// Nothing came back for the owner's answer: let them answer again. A second one does no harm.
    case answerOver(id: String)
    /// The voice did not confirm the owner's settings in time: show what is in force. `wishes` is the count at the choice.
    case wishOver(wishes: Int)
}

let maxEntries = 500
let maxExpiredIds = 50
/// How long past `expiresAt` the phone waits for the voice side's own `approvalDone` before it
/// ends a card itself.
public let expireGrace: TimeInterval = 5

public func reduce(_ state: inout ConversationState, _ action: StoreAction) {
    switch action {
    case .connection(let c):
        state.connection = c
        if c == .connected {
            joined(&state)
        } else {
            unanswer(&state)
            state.wish = SettingsWish()
        }
        parted(&state)
    case .voiceJoined:
        // the voice that left may have taken a decide with it
        unanswer(&state)
        state.wish = SettingsWish()
        joined(&state)
        parted(&state)
    case .voiceLeft:
        unanswer(&state)
        state.wish = SettingsWish()
        parted(&state)
        state.agent = .down; state.thinking = false; state.jobs = 0
        // as before its first word: the status line then says that it is waited for
        state.settings = nil
    case .sent(let m):
        switch m {
        case .decide(let id, let allow):
            if let i = state.approvals.firstIndex(where: { $0.id == id }) { state.approvals[i].answer = allow }
        case .settings(let v, let model, let e, let mode):
            state.wish(for: SettingsWish(verbosity: v, model: model, effort: e, mode: mode))
        case .mic(let on):
            state.mic = on
            // nobody can say the phrase now
            if !on { state.endTrying(.interrupted) }
        case .audio(let on):
            state.audio = on
            state.keepsAudio = true
        case .setup(let id, let change): state.computer.sent(id: id, change)
        case .savePhrase(let request, let phrase): state.commands?.save(phrase, request: request)
        case .dropPhrase(let request, let id): state.commands?.drop(id: id, request: request)
        case .listen(let phrase, _): if let phrase { state.startTrying(phrase) } else { state.endTrying(nil) }
        default: break
        }
    case .unsent(let m):
        switch m {
        case .decide:
            state.add(.error(ConversationState.decisionNotSent))
            state.unsent += 1
            unanswer(&state)
        case .settings:
            state.add(.error(ConversationState.notSent))
            state.unsent += 1
            state.wish = SettingsWish()
        case .command, .said, .focus, .newSession:
            state.add(.error(ConversationState.notSent))
            state.unsent += 1
        case .setup(let id, _): state.computer.unsent(id: id)
        case .savePhrase(let request, _), .dropPhrase(let request, _): state.commands?.unsent(request: request)
        case .listen(let phrase, _): if phrase != nil { state.endTrying(.interrupted) }
        // the greeting of the next connect carries the microphone and the audio
        case .mic, .audio, .hello, .log:
            break
        // the list stays as it is
        case .harnesses: break
        }
    case .setupOver(let id): state.computer.over(id: id)
    case .commandOver(let request): state.commands?.over(request: request)
    case .tryOutOver(let number): if state.tryOut?.number == number { state.endTrying(.timeOver) }
    case .expire(let now):
        let due = state.approvals.filter { $0.isOverdue(now: now) }
        for a in due {
            state.entries.append(.decision(summary: a.summary, allow: false, by: .timeout))
            state.expiredIds.append(a.id)
        }
        if state.expiredIds.count > maxExpiredIds { state.expiredIds.removeFirst(state.expiredIds.count - maxExpiredIds) }
        state.approvals.removeAll { a in due.contains { $0.id == a.id } }
    case .answerOver(let id):
        if let i = state.approvals.firstIndex(where: { $0.id == id }) { state.approvals[i].answer = nil }
    case .wishOver(let wishes):
        if wishes == state.wishes { state.wish = SettingsWish() }
    case .received(let m):
        receive(&state, m)
    }
    if state.entries.count > maxEntries { state.entries.removeFirst(state.entries.count - maxEntries) }
}

private func receive(_ state: inout ConversationState, _ m: ToPhone) {
    switch m {
    case .heard(let text):
        state.add(.you(text))
    case .meant(let text):
        state.explain(text)
    case .narration(let text):
        if case .narration = state.entries.last { state.entries[state.entries.count - 1] = .narration(text) }
        else { state.entries.append(.narration(text)) }
    case .error(let text):
        state.add(.error(text))
        unanswer(&state)
        state.wish = SettingsWish()
    case .blockStart(let turn, let block):
        withReply(&state, turn) { r in
            if !r.blocks.contains(where: { $0.block == block }) { r.blocks.append(ReplyBlock(block: block, text: "")) }
        }
    case .blockEnd:
        break
    case .delta(let turn, let block, let text):
        withReply(&state, turn) { r in
            if let i = r.blocks.firstIndex(where: { $0.block == block }) { r.blocks[i].text += text }
            else { r.blocks.append(ReplyBlock(block: block, text: text)) }
        }
    case .sentence(let turn, let index, let text):
        withReply(&state, turn) { $0.sentences[index] = text }
    case .speaking(let turn, let index):
        if turn == "voice" { return }
        withReply(&state, turn) { r in
            if r.spokenIndex == nil || index > r.spokenIndex! { r.spokenIndex = index }
        }
    case .status(let agent, let thinking, let jobs, let audio):
        state.agent = agent; state.thinking = thinking; state.jobs = jobs
        if audio == state.audio { state.keepsAudio = false } else if !state.keepsAudio { state.audio = audio }
        if agent == .ready, state.awaiting == .agentBack { wantReplay(&state) }
    case .settings(let v, let model, let e, let mode, let nextMode):
        let settings = ServerSettings(verbosity: v, model: model, effort: e, mode: mode, nextMode: nextMode)
        state.settings = settings
        state.wish.confirm(settings)
        replayed(&state)
    case .sessions(let list, let focus, let projects, let harnesses):
        state.sessions = list
        state.projects = projects ?? []
        state.harnesses = harnesses ?? []
        state.listed = true
        renameHeadings(&state)
        if focus != state.focus {
            state.focus = focus
            // it was for the session before
            state.wish = SettingsWish()
            state.focusHeaded = false
        }
        // a new session can be focused before it is listed: its heading waits for its title
        if !state.focusHeaded, let s = state.focusedSession {
            state.entries.append(.session(id: s.id, title: s.title, harness: s.harness))
            state.focusHeaded = true
        }
    case .approval(let id, let tool, let summary, let detail, let expiresAt, let session):
        let date = expiresAt.map { Date(timeIntervalSince1970: Double($0) / 1000) }
        state.unconfirmed.remove(id)
        if let i = state.approvals.firstIndex(where: { $0.id == id }) {
            state.approvals[i] = Approval(id: id, tool: tool, summary: summary, detail: detail,
                                          expiresAt: date, session: session, answer: state.approvals[i].answer)
        } else {
            state.approvals.append(Approval(id: id, tool: tool, summary: summary, detail: detail,
                                            expiresAt: date, session: session))
            state.newApprovals += 1
        }
    case .approvalDone(let id, let allow, let by):
        var summary = "an approval"
        // the phone already ended this card on its own clock: this is the voice side's late echo
        if by == .timeout, !state.approvals.contains(where: { $0.id == id }), state.expiredIds.contains(id) { return }
        if let i = state.approvals.firstIndex(where: { $0.id == id }) {
            let card = state.approvals.remove(at: i)
            // nothing without a deadline times out: the request itself is gone
            if by == .timeout, card.expiresAt == nil {
                state.entries.append(.gone(summary: card.summary))
                return
            }
            summary = card.summary
        }
        state.entries.append(.decision(summary: summary, allow: allow, by: by))
    case .setup(let setup, let id, let error):
        state.computer.received(setup, id: id, error: error)
    case .phrases(let own, let builtIn, let request, let error):
        var commands = state.commands ?? VoiceCommands()
        commands.received(own: own, builtIn: builtIn, request: request, error: error)
        state.commands = commands
    case .listened(let what):
        if state.tryOut?.phrase == what.phrase { state.endTrying(.heard(what)) }
    case .move, .token:
        break // about the room itself: the app does them
    }
}

/// An answer on its way may be lost: let the owner answer again.
private func unanswer(_ state: inout ConversationState) {
    for i in state.approvals.indices { state.approvals[i].answer = nil }
}

/// The phone or the computer was away: what was asked before may never be answered.
private func parted(_ state: inout ConversationState) {
    state.computer.doubt()
    state.commands?.doubt()
    state.endTrying(.interrupted)
    state.unexplained = false
    // a voice that restarted reads aloud again; an app that did takes what the voice has. The other choice needs no
    // keeping: a voice that has it off was told so by the owner
    if state.settings != nil, !state.audio { state.keepsAudio = true }
}

/// The phone or a voice joined the room: what the phone shows is not confirmed any more.
private func joined(_ state: inout ConversationState) {
    state.unconfirmed = Set(state.approvals.filter { $0.expiresAt == nil }.map(\.id))
    state.listed = false
    state.awaiting = .first
}

private func wantReplay(_ state: inout ConversationState) {
    state.awaiting = .second
    state.replaysWanted += 1
    // the hello that follows ends one on the computer
    state.endTrying(.interrupted)
}

/// The settings end a replay: every pending approval, a status, the sessions if there are any, the settings.
/// A card without a deadline that was not in it ended unseen and has no clock to end it here, and without
/// sessions the voice is back in the single-Claude mode.
///
/// One replay is not enough to say so. The phone drops what a voice sends before the room has introduced it,
/// a voice that restarted sends no sessions until it has heard hello, and it knows nothing before its agent
/// is back. So before anything goes, the phone asks once more.
private func replayed(_ state: inout ConversationState) {
    guard state.awaiting != .none else { return }
    let gone = state.approvals.filter { state.unconfirmed.contains($0.id) }
    let unlisted = !state.listed && !state.sessions.isEmpty
    if !gone.isEmpty || unlisted {
        guard state.agent == .ready else { return state.awaiting = .agentBack }
        if state.awaiting == .first { return wantReplay(&state) }
    }
    state.awaiting = .none
    state.unconfirmed = []
    state.approvals.removeAll { a in gone.contains { $0.id == a.id } }
    state.entries += gone.map { .gone(summary: $0.summary) }
    if unlisted {
        state.sessions = []
        state.projects = []
        state.harnesses = []
        state.focus = nil
        state.focusHeaded = false
    }
}

/// A session started by voice is listed before it has its real title.
private func renameHeadings(_ state: inout ConversationState) {
    for i in state.entries.indices {
        guard case .session(let id, let title, _) = state.entries[i],
              let s = state.sessions.first(where: { $0.id == id }), s.title != title else { continue }
        state.entries[i] = .session(id: id, title: s.title, harness: s.harness)
    }
}

private func withReply(_ state: inout ConversationState, _ turn: String, _ body: (inout Reply) -> Void) {
    for i in state.entries.indices.reversed() {
        if case .agent(var r) = state.entries[i], r.turnId == turn {
            body(&r)
            state.entries[i] = .agent(r)
            return
        }
    }
    var r = Reply(turnId: turn)
    body(&r)
    state.entries.append(.agent(r))
}
