import Foundation

/// What one of the owner's own voice commands does.
public enum PhraseKind: Hashable {
    /// The agent gets a text of the owner's instead of the words.
    case say
    /// A new session.
    case new
    /// Goes to one session.
    case `switch`
    /// One this app does not know, from a newer computer: the command stays in the list, and can only be deleted.
    case other(String)

    public init(rawValue: String) {
        self = PhraseKind.known.first { $0.rawValue == rawValue } ?? .other(rawValue)
    }

    public var rawValue: String {
        switch self {
        case .say: return "say"
        case .new: return "new"
        case .switch: return "switch"
        case .other(let s): return s
        }
    }

    static let known: [PhraseKind] = [.say, .new, .switch]

    /// It follows "Talkative should".
    public var title: String {
        switch self {
        case .say: return "Tell the agent something"
        case .new: return "Start a new session"
        case .switch: return "Switch to a session"
        case .other: return "Something this app doesn't know"
        }
    }
}

/// One of the owner's own voice commands: words that stand for something else when nothing more is said.
public struct Phrase: Equatable, Identifiable {
    public let id: String
    /// As the owner wrote it.
    public let phrase: String
    /// What the computer made of it when the owner said it, where that was something else.
    public let heard: [String]
    public let does: PhraseKind
    /// `say`: what the agent gets.
    public let text: String?
    /// `new`: exact names. What is missing comes from the focused session.
    public let project, harness: String?
    /// `switch`: the session's id, and its title when it was chosen.
    public let session, title: String?

    public init(id: String, phrase: String, heard: [String] = [], does: PhraseKind, text: String? = nil, project: String? = nil,
                harness: String? = nil, session: String? = nil, title: String? = nil) {
        self.id = id; self.phrase = phrase; self.heard = heard; self.does = does; self.text = text
        self.project = project; self.harness = harness; self.session = session; self.title = title
    }

    /// What it does, for a line or two.
    public func summary(_ sessions: [SessionInfo]) -> String {
        switch does {
        case .say: return (text ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        case .new:
            if project == nil, harness == nil { return "New session like the one you're in" }
            return "New session" + (project.map { " in \($0)" } ?? "") + (harness.map { " with \($0)" } ?? "")
        case .switch: return "Switches to \(sessions.first { $0.id == session }?.title ?? title ?? "a session")"
        case .other: return "This app is too old to know what it does."
        }
    }
}

/// What can be said without setting it up, and what that does.
public struct BuiltInPhrase: Equatable {
    public let phrase, does: String
    public init(phrase: String, does: String) { self.phrase = phrase; self.does = does }
}

/// The voice commands as the phone knows them: what the computer has, and what became of the owner's changes. Unlike
/// the computer's settings, a change shows only once the computer has it.
public struct VoiceCommands: Equatable {
    public enum Outcome: Equatable {
        /// The computer has not answered yet.
        case waiting
        case done
        /// Nothing was changed, and why.
        case failed(String)
    }

    private struct Change: Equatable {
        let request, id: String
        /// What is to be kept; nil when the command is to go.
        let phrase: Phrase?
        var outcome = Outcome.waiting
        /// It may be done all the same: the phone or the computer was away since, or the answer took too long.
        var doubted = false
    }

    public private(set) var own: [Phrase] = []
    public private(set) var builtIn: [BuiltInPhrase] = []
    private var changes: [Change] = []

    public init() {}

    static let lost = "The connection was lost in between. Try again."
    static let silent = "The computer didn't answer. Try again."
    static let notSent = "Not connected, so nothing was changed."

    /// Nil: there is no such request, or it is long over.
    public func outcome(of request: String) -> Outcome? { changes.first { $0.request == request }?.outcome }

    mutating func save(_ phrase: Phrase, request: String) { add(Change(request: request, id: phrase.id, phrase: phrase)) }
    mutating func drop(id: String, request: String) { add(Change(request: request, id: id, phrase: nil)) }

    private mutating func add(_ c: Change) {
        changes.removeAll { $0.outcome != .waiting }
        changes.append(c)
    }

    mutating func received(own: [Phrase], builtIn: [BuiltInPhrase], request: String?, error: String?) {
        self.own = own
        self.builtIn = builtIn
        for i in changes.indices {
            if changes[i].request == request {
                changes[i].outcome = error.map(Outcome.failed) ?? .done
                changes[i].doubted = false
            } else if changes[i].doubted {
                // its answer may be lost, but the list tells
                if isDone(changes[i]) { changes[i].outcome = .done }
                else if changes[i].outcome == .waiting { changes[i].outcome = .failed(VoiceCommands.lost) }
            }
        }
    }

    private func isDone(_ c: Change) -> Bool { own.first { $0.id == c.id } == c.phrase }

    /// The phone or the computer came back, or went away.
    mutating func doubt() {
        for i in changes.indices where changes[i].outcome == .waiting { changes[i].doubted = true }
    }

    mutating func unsent(request: String) { fail(request, VoiceCommands.notSent, doubted: false) }
    /// Nothing came for a long time.
    mutating func over(request: String) { fail(request, VoiceCommands.silent, doubted: true) }

    private mutating func fail(_ request: String, _ why: String, doubted: Bool) {
        guard let i = changes.firstIndex(where: { $0.request == request && $0.outcome == .waiting }) else { return }
        changes[i].outcome = .failed(why)
        changes[i].doubted = doubted
    }
}
