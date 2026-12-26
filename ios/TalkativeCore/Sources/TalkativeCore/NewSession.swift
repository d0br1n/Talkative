import Foundation

/// A new session while the owner chooses where it works and which agent does it. What it shows is what is sent.
public struct NewSession: Equatable {
    /// What there is to choose from, never empty.
    public let projects: [String]
    public let harnesses: [String]
    /// What is chosen; nil when the owner has to.
    public let project: String?
    public let harness: String

    /// With what the owner picked so far. What they left alone is as in the session they are talking to.
    /// Nil when there is nothing to choose: the computer is then asked for a new session without a name, and says what is missing.
    public init?(_ s: ConversationState, project: String? = nil, harness: String? = nil) {
        guard !s.projects.isEmpty, let first = s.harnesses.first else { return nil }
        projects = s.projects
        harnesses = s.harnesses
        let here = s.focusedSession
        self.project = [project, here?.project].compactMap { $0 }.first(where: s.projects.contains)
            ?? (s.projects.count == 1 ? s.projects[0] : nil)
        self.harness = [harness, here?.harness].compactMap { $0 }.first(where: s.harnesses.contains)
            // in a terminal it has its full name: "Claude Code" there is "Claude" here
            ?? s.harnesses.first { here?.harness.hasPrefix($0 + " ") == true }
            ?? first
    }

    /// Nil while something is missing.
    public var message: FromPhone? { project.map { .newSession(project: $0, harness: harness) } }
}
