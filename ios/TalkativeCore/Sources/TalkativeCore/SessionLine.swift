import Foundation

public enum SessionLine {
    /// The focused session's title and harness, and that it acts without asking; nil when there are no sessions to choose from.
    public static func text(_ s: ConversationState) -> String? {
        if s.sessions.isEmpty { return nil }
        if let f = s.focusedSession { return "\(f.title) · \(f.harness)\(unasked(s.settings?.mode))" }
        return s.focus == nil ? "no session chosen" : "a session not in the list"
    }

    private static func unasked(_ mode: AgentMode?) -> String {
        switch mode {
        case .auto: return " · auto"
        case .full: return " · full access"
        default: return ""
        }
    }
}
