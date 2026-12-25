import Foundation

/// The session the owner is talking to, as the main screen shows it.
public struct SessionHeader: Equatable {
    public let title: String
    public let detail: String?
    /// Only for a session that acts without asking.
    public let badge: String?

    /// Nil when there are no sessions to choose from.
    public init?(_ s: ConversationState) {
        if s.sessions.isEmpty { return nil }
        guard let f = s.focusedSession else {
            title = s.focus == nil ? "Choose a session" : "New session"
            detail = s.focus == nil ? nil : "Not in the list yet"
            badge = nil
            return
        }
        title = f.title
        detail = f.whereabouts
        switch s.settings?.mode {
        case .auto: badge = "Auto"
        case .full: badge = "Full access"
        default: badge = nil
        }
    }
}

extension SessionInfo {
    /// Its project and harness.
    public var whereabouts: String { "\(project), \(harness)" }
}
