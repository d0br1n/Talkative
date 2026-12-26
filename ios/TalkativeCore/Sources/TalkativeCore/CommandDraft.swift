import Foundation

/// One of the owner's voice commands while they write it. What it shows is what is sent.
public struct CommandDraft: Equatable, Identifiable {
    public static let maxText = 2000
    static let maxHeard = 5

    /// The computer replaces the command of the same id: a save that is sent twice does not make two.
    public let id: String
    /// As the computer has it; nil for a new one.
    public let saved: Phrase?
    public var phrase: String { didSet { if phrase != oldValue { tried = nil } } }
    public var does: PhraseKind
    public var text: String
    /// Exact names. Nil: as in the session the owner is in when they say it.
    public private(set) var project, harness: String?
    public private(set) var session: String?
    private var title: String?
    /// What was heard, and the words it was heard for.
    private var learnt: [String]
    private var learntFor: String
    /// What came of saying the phrase as it is now.
    public private(set) var tried: Tried?

    /// A new one.
    public init(id: String = UUID().uuidString) { self.init(id: id, saved: nil) }
    public init(_ saved: Phrase) { self.init(id: saved.id, saved: saved) }

    private init(id: String, saved: Phrase?) {
        self.id = id
        self.saved = saved
        phrase = saved?.phrase ?? ""
        does = saved?.does ?? .say
        text = saved?.text ?? ""
        project = saved?.project
        harness = saved?.harness
        session = saved?.session
        title = saved?.title
        learnt = saved?.heard ?? []
        learntFor = bare(saved?.phrase ?? "")
    }

    public var isChanged: Bool { all != CommandDraft(id: id, saved: saved).all }

    /// Everything in it, also what does not belong to what it does now.
    private var all: Phrase {
        Phrase(id: id, phrase: phrase, heard: heard, does: does, text: text, project: project, harness: harness, session: session, title: title)
    }

    // MARK: - The words

    /// The phrase has words in it.
    public var hasWords: Bool { !bare(phrase).isEmpty }
    /// The phrase as it is sent and kept.
    public var words: String { phrase.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

    /// What else the computer makes of the phrase. It belongs to the words it was heard for, and to no others.
    public var heard: [String] { bare(phrase) == learntFor ? learnt : [] }

    public mutating func forget(_ words: String) {
        learnt = heard.filter { $0 != words }
        learntFor = bare(phrase)
    }

    /// Learns from what was heard when the owner said the phrase.
    public mutating func take(_ l: Listened) { tried = learn(l) }

    private mutating func learn(_ l: Listened) -> Tried {
        if let problem = l.problem { return .problem(problem) }
        let said = l.text.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)), key = bare(said)
        if key.isEmpty { return .nothing }
        func holds(_ list: [String]) -> Bool { list.contains { bare($0) == key } }
        // the computer goes by what is saved, and the owner may just have removed it here
        if l.fits, holds(heard) || !holds(saved?.heard ?? []) { return .fits(said) }
        learnt = (heard.filter { bare($0) != key } + [said]).suffix(CommandDraft.maxHeard)
        learntFor = bare(phrase)
        return .learnt(said)
    }

    /// The line under the phrase: how saying it once goes, what came of it, or else what it is good for. `tryOut` is
    /// one of this draft.
    public func note(_ s: ConversationState, _ tryOut: TryOut?) -> (text: String, isProblem: Bool) {
        if let why = s.cannotTry { return (why, false) }
        if let line = tryOut?.line(words) { return (line, false) }
        return tried.map { ($0.line, $0.isProblem) } ?? ("Say it once, and your computer learns how it hears you.", false)
    }

    // MARK: - What it does

    /// What can be chosen now, and always what it does already.
    public func kinds(_ s: ConversationState) -> [PhraseKind] {
        PhraseKind.known.filter { kind in
            if kind == does || kind == saved?.does { return true }
            switch kind {
            case .say: return true
            case .new: return !s.projects.isEmpty && !s.harnesses.isEmpty
            case .switch: return !s.sessions.isEmpty
            case .other: return false
            }
        }
    }

    /// The id of the first option in both menus.
    public static let same = ""

    public func projects(_ s: ConversationState) -> [Engine] { CommandDraft.options(s.projects, project) }
    public func harnesses(_ s: ConversationState) -> [Engine] { CommandDraft.options(s.harnesses, harness) }

    private static func options(_ all: [String], _ chosen: String?) -> [Engine] {
        var o = [Engine(id: same, name: "Same as the current session")] + all.map { Engine(id: $0, name: $0) }
        if let chosen, !all.contains(chosen) { o.append(Engine(id: chosen, name: "\(chosen) (not available)")) }
        return o
    }

    public mutating func choose(project id: String) { project = id == CommandDraft.same ? nil : id }
    public mutating func choose(harness id: String) { harness = id == CommandDraft.same ? nil : id }

    /// A session to choose, or one that was chosen and is gone.
    public struct SessionChoice: Equatable, Identifiable {
        public let id, title, detail: String
        public let isGone: Bool
    }

    /// One that is gone comes first, and stays while the owner chooses another.
    public func sessions(_ s: ConversationState) -> [SessionChoice] {
        var all = s.sessions.map { SessionChoice(id: $0.id, title: $0.title, detail: $0.whereabouts, isGone: false) }
        for (id, title) in [(session, title), (saved?.session, saved?.title)] {
            guard let id, !all.contains(where: { $0.id == id }) else { continue }
            all.insert(SessionChoice(id: id, title: title ?? "A session", detail: "Not available any more", isGone: true), at: 0)
        }
        return all
    }

    public mutating func choose(session: SessionChoice) {
        self.session = session.id
        title = session.title
    }

    // MARK: - Saving

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// As the computer counts.
    private var length: Int { trimmed.unicodeScalars.count }

    /// Only near the limit.
    public var lengthNote: String? {
        length > CommandDraft.maxText - 200 ? "\(length) of \(CommandDraft.maxText) characters" : nil
    }

    /// What is in the way of saving it, in the order of the screen.
    public func missing(_ s: ConversationState) -> String? {
        if s.connection != .connected { return "Not connected" }
        if !hasWords { return "Type what you'll say" }
        switch does {
        case .say:
            if trimmed.isEmpty { return "Type what the agent should get" }
            return length > CommandDraft.maxText ? "The text is too long" : nil
        case .new:
            if let project, !s.projects.contains(project) { return "Choose a project" }
            if let harness, !s.harnesses.contains(harness) { return "Choose an agent" }
            return nil
        case .switch: return s.sessions.contains { $0.id == session } ? nil : "Choose a session"
        case .other: return "Update the app to change it"
        }
    }

    /// What to send to keep it; nil while something is missing.
    public func message(_ s: ConversationState, request: String) -> FromPhone? {
        guard missing(s) == nil else { return nil }
        let there = does == .switch ? s.sessions.first { $0.id == session } : nil
        return .savePhrase(request: request, Phrase(
            id: id, phrase: words, heard: heard, does: does, text: does == .say ? trimmed : nil,
            project: does == .new ? project : nil, harness: does == .new ? harness : nil, session: there?.id, title: there?.title))
    }
}

/// What came of saying a phrase once.
public enum Tried: Equatable {
    case fits(String)
    /// Heard as something else, which counts from now on.
    case learnt(String)
    /// Why it cannot be a command, in the computer's words.
    case problem(String)
    /// No words, or nothing was said in time.
    case nothing

    public var line: String {
        switch self {
        case .fits(let said): return "Heard “\(said)”. That works."
        case .learnt(let said): return "Heard “\(said)”. That works now too."
        case .problem(let why): return why
        case .nothing: return "No words were heard. Try again."
        }
    }

    public var isProblem: Bool { if case .problem = self { return true } else { return false } }
}

/// The letters and digits of a text, without case and accents: the computer compares phrases like this too.
func bare(_ text: String) -> String {
    let kept = text.decomposedStringWithCompatibilityMapping.unicodeScalars.filter {
        switch $0.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: return true
        case .decimalNumber, .letterNumber, .otherNumber: return true
        default: return false
        }
    }
    return String(kept).lowercased()
}
