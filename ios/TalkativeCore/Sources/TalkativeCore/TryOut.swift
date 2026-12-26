import Foundation

/// What the computer heard when the owner tried out a phrase.
public struct Listened: Equatable {
    /// The phrase as it was tried out: what was heard for another one is not for this.
    public let phrase: String
    /// Empty when it was no words, or none came in time.
    public let text: String
    /// The command would run by it as it is.
    public let fits: Bool
    /// Why these words cannot be a command.
    public let problem: String?

    public init(phrase: String, text: String, fits: Bool, problem: String? = nil) {
        self.phrase = phrase; self.text = text; self.fits = fits; self.problem = problem
    }
}

/// The owner says a phrase once, to see what the computer makes of it. Until it is over, no agent gets what they say.
public struct TryOut: Equatable {
    public enum Phase: Equatable {
        case listening
        case heard(Listened)
        /// The computer said nothing for a long time.
        case timeOver
        /// The phone or the computer was away.
        case interrupted
    }

    /// Counts them, so that what comes of one is not taken for another's.
    public let number: Int
    public let phrase: String
    public internal(set) var phase = Phase.listening

    public var isListening: Bool { phase == .listening }

    /// How it is going; nil once something was heard, which the draft makes something of.
    public var line: String? {
        switch phase {
        case .listening: return "Say “\(phrase)” now. No agent gets it."
        case .heard: return nil
        case .timeOver: return Tried.nothing.line
        case .interrupted: return "That was interrupted. Try again."
        }
    }
}

extension ConversationState {
    /// Why nothing can be tried out now.
    public var cannotTry: String? {
        if connection != .connected { return "Not connected, so you can't try it out now." }
        return mic ? nil : "Your microphone is muted. Unmute it to try this out."
    }

    mutating func startTrying(_ phrase: String) {
        tryOuts += 1
        tryOut = TryOut(number: tryOuts, phrase: phrase)
    }

    /// Only one that still listens can end some way: what comes later is not for it.
    mutating func endTrying(_ phase: TryOut.Phase?) {
        guard tryOut?.isListening == true else { return }
        if let phase { tryOut?.phase = phase } else { tryOut = nil }
    }
}
