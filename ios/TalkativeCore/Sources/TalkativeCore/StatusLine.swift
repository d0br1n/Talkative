import Foundation

/// What is going on, under the voice bars: one or two words, and what else is worth knowing.
public struct StatusLine: Equatable {
    public enum Tone { case normal, needsOwner, problem }

    public let title: String
    /// Nil when there is nothing to add.
    public let detail: String?
    public let tone: Tone

    /// `speaking`: the agent's voice is to be heard right now.
    public init(_ s: ConversationState, speaking: Bool) {
        var details: [String] = []
        var muted = !s.mic
        (title, tone) = {
            switch s.connection {
            case .connecting: return ("Connecting", .normal)
            case .reconnecting: return ("Reconnecting", .normal)
            case .idle, .left: return ("Not connected", .problem)
            case .expired: return ("Pairing expired", .problem)
            case .connected:
                // the settings end what the voice sends on a join: until then nothing is known
                if s.agent == .down { return s.settings == nil ? ("Connecting", .normal) : ("Agent not connected", .problem) }
                if s.agent == .restarting { return ("Agent restarting", .normal) }
                if s.waitsForOwner { return ("Waiting for you", .needsOwner) }
                if speaking { return ("Speaking", .normal) }
                if s.busy { return ("Working", .normal) }
                if muted {
                    muted = false
                    return ("Muted", .normal)
                }
                return ("Listening", .normal)
            }
        }()
        if s.jobs > 0, s.connection == .connected { details.append(s.jobs == 1 ? "1 job running" : "\(s.jobs) jobs running") }
        if muted { details.append("Muted") }
        if !s.audio { details.append("Replies not read aloud") }
        detail = details.isEmpty ? nil : details.joined(separator: ", ")
    }
}

extension ConversationState {
    /// The agent has something to stop: a turn of the owner's, or the focused session's run.
    public var busy: Bool {
        guard connection == .connected, agent != .down else { return false }
        if thinking || approvals.contains(where: { $0.session == nil }) { return true }
        switch focusedSession?.state {
        case .needsApproval, .needsAnswer: return true
        // a session with only background jobs left is working too, and stop does not end those
        case .working: return jobs == 0
        default: return false
        }
    }

    /// It is the owner's turn: an approval, wherever it is from, or a question from the focused session.
    public var waitsForOwner: Bool { !approvals.isEmpty || focusedSession?.state.needsOwner == true }

    /// Stop can be confirmed at once: the agent is there and nothing of its work goes on.
    public var isAtRest: Bool { connection == .connected && agent == .ready && !busy && jobs == 0 }

    /// Why the focused session's model and effort can't be changed from here. Nil: they can. T3 Code changes them only
    /// for Claude.
    public var modelNote: String? {
        if sessions.isEmpty { return nil }
        guard let s = focusedSession else { return "Pick a session first." }
        if s.isInTerminal { return "This session's model is changed in its terminal." }
        return s.harness.hasPrefix("Claude") ? nil : "This session's model can only be changed in T3 Code."
    }
}
