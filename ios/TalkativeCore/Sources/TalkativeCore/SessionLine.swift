import Foundation

public enum SessionLine {
    /// The focused session's title and harness; nil when there are no sessions to choose from.
    public static func text(_ s: ConversationState) -> String? {
        if s.sessions.isEmpty { return nil }
        if let f = s.focusedSession { return "\(f.title) · \(f.harness)" }
        return s.focus == nil ? "no session chosen" : "a session not in the list"
    }
}
