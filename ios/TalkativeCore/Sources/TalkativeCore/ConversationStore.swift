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
    case you(String)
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
    public var sending: Bool

    public init(id: String, tool: String, summary: String, detail: String, expiresAt: Date?, session: String? = nil,
                sending: Bool = false) {
        self.id = id; self.tool = tool; self.summary = summary; self.detail = detail
        self.expiresAt = expiresAt; self.session = session; self.sending = sending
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

    /// The owner's choice; nil when the mode is none of theirs.
    public var modeChoice: ModeChoice? { nextMode ?? mode.flatMap { ModeChoice(rawValue: $0.rawValue) } }

    /// What the mode means, in a line or two; nil without one.
    public var modeNote: String? {
        guard let mode else { return nil }
        if let nextMode { return "Changes to \(nextMode.rawValue) when the agent finishes what it's doing." }
        switch mode {
        case .ask: return "The agent asks you before it runs commands."
        case .auto:
            return "The agent runs commands without asking you. They are checked automatically, but the check can miss "
                + "something. Mute when you're not talking to it: it acts on what it hears."
        case .full: return "Full access, given in T3 Code: the agent runs everything without asking you."
        case .other(let s): return "This session's mode is \"\(s)\", which this app doesn't know."
        }
    }
}

public struct ConversationState: Equatable {
    public var connection: Connection
    public var agent: AgentHealth = .down
    public var thinking = false
    public var jobs = 0
    public var audio = true
    public var mic = true
    public var entries: [Entry] = []
    public var approvals: [Approval] = []
    public var settings: ServerSettings?
    /// The computer's own settings, and what is being saved of them.
    public internal(set) var computer = ComputerState()
    /// Counts approvals that newly arrived; the view watches it for the haptic.
    public var newApprovals = 0
    /// Counts the times the phone wants to hear once more what the voice has; the app then says hello again.
    public var replaysWanted = 0
    /// Ids of approvals the phone expired itself (newest last, capped): the voice side's own
    /// timeout `approvalDone` arrives a little later and must not add a second line.
    public var expiredIds: [String] = []
    /// Every session, best first; empty in the single-Claude mode.
    public var sessions: [SessionInfo] = []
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
    case sent(FromPhone)
    /// A message the phone could not send (not connected, or the send failed).
    case unsent(FromPhone)
    /// Ends every approval whose deadline passed `expireGrace` ago, as the voice side would have: a card whose
    /// `approvalDone` was lost while the phone was away must not wait forever.
    case expire(now: Date)
    /// The computer did not answer the owner's change of its settings in time.
    case setupOver(id: String)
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
        // A decide in flight may be lost with the connection: let the owner answer again.
        if c == .reconnecting || c == .connecting {
            for i in state.approvals.indices { state.approvals[i].sending = false }
        }
        if c == .connected { joined(&state) }
        state.computer.doubt()
    case .voiceJoined:
        // the voice that left may have taken a decide with it
        for i in state.approvals.indices { state.approvals[i].sending = false }
        joined(&state)
        state.computer.doubt()
    case .sent(let m):
        switch m {
        case .decide(let id, _):
            if let i = state.approvals.firstIndex(where: { $0.id == id }) { state.approvals[i].sending = true }
        case .mic(let on): state.mic = on
        case .audio(let on): state.audio = on
        case .setup(let id, let change): state.computer.sent(id: id, change)
        default: break
        }
    case .unsent(let m):
        switch m {
        case .decide:
            state.entries.append(.error(ConversationState.decisionNotSent))
            for i in state.approvals.indices { state.approvals[i].sending = false }
        case .command, .settings, .said, .mic, .audio, .focus:
            state.entries.append(.error(ConversationState.notSent))
        case .setup(let id, _): state.computer.unsent(id: id)
        case .hello, .log:
            break
        }
    case .setupOver(let id): state.computer.over(id: id)
    case .expire(let now):
        let due = state.approvals.filter { $0.isOverdue(now: now) }
        for a in due {
            state.entries.append(.decision(summary: a.summary, allow: false, by: .timeout))
            state.expiredIds.append(a.id)
        }
        if state.expiredIds.count > maxExpiredIds { state.expiredIds.removeFirst(state.expiredIds.count - maxExpiredIds) }
        state.approvals.removeAll { a in due.contains { $0.id == a.id } }
    case .received(let m):
        receive(&state, m)
    }
    if state.entries.count > maxEntries { state.entries.removeFirst(state.entries.count - maxEntries) }
}

private func receive(_ state: inout ConversationState, _ m: ToPhone) {
    switch m {
    case .heard(let text):
        state.entries.append(.you(text))
    case .narration(let text):
        if case .narration = state.entries.last { state.entries[state.entries.count - 1] = .narration(text) }
        else { state.entries.append(.narration(text)) }
    case .error(let text):
        state.entries.append(.error(text))
        for i in state.approvals.indices { state.approvals[i].sending = false }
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
        state.agent = agent; state.thinking = thinking; state.jobs = jobs; state.audio = audio
        if agent == .ready, state.awaiting == .agentBack { wantReplay(&state) }
    case .settings(let v, let model, let e, let mode, let nextMode):
        state.settings = ServerSettings(verbosity: v, model: model, effort: e, mode: mode, nextMode: nextMode)
        replayed(&state)
    case .sessions(let list, let focus):
        state.sessions = list
        state.listed = true
        renameHeadings(&state)
        if focus != state.focus {
            state.focus = focus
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
                                          expiresAt: date, session: session, sending: state.approvals[i].sending)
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
    case .move, .token:
        break // about the room itself: the app does them
    }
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
