import Foundation

public enum SessionState: Equatable {
    case needsApproval, needsAnswer, working, failed, idle
    /// A state this app does not know, from a newer voice side: the session stays in the list and can be focused.
    case other(String)

    public init(rawValue: String) {
        self = SessionState.known.first { $0.rawValue == rawValue } ?? .other(rawValue)
    }

    public var rawValue: String {
        switch self {
        case .needsApproval: return "needsApproval"
        case .needsAnswer: return "needsAnswer"
        case .working: return "working"
        case .failed: return "failed"
        case .idle: return "idle"
        case .other(let s): return s
        }
    }

    private static let known: [SessionState] = [.needsApproval, .needsAnswer, .working, .failed, .idle]

    public var words: String {
        switch self {
        case .needsApproval: return "Needs approval"
        case .needsAnswer: return "Needs an answer"
        case .working: return "Working"
        case .failed: return "Failed"
        case .idle: return "Idle"
        case .other: return "State unknown"
        }
    }

    public var needsOwner: Bool { self == .needsApproval || self == .needsAnswer }
}

/// One agent session the owner can talk to.
public struct SessionInfo: Equatable {
    public let id: String
    public let title: String
    public let project: String
    public let harness: String
    public let state: SessionState
    /// The owner has talked to it: its finishing is announced.
    public let followed: Bool
    /// The owner started it in a terminal, not in T3 Code. The computer gives such an id: see `src/live/protocol.ts`.
    public var isInTerminal: Bool { id.hasPrefix("live-") }

    public init(id: String, title: String, project: String, harness: String, state: SessionState, followed: Bool) {
        self.id = id; self.title = title; self.project = project
        self.harness = harness; self.state = state; self.followed = followed
    }
}
