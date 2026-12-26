import Foundation

/// A new session while the owner chooses where it works and which agent does it. What it shows is what is sent.
public struct NewSession: Equatable {
    /// What there is to choose from, never empty.
    public let projects: [String]
    public let harnesses: [String]
    /// What is chosen; nil when the owner has to.
    public let project: String?
    public let harness: String?

    /// With what is picked so far. One that has left the list since is not replaced by another: then nothing is chosen.
    /// What was never picked is as in the session the owner is talking to.
    /// Nil when there is nothing to choose: the computer is then asked for a new session without a name, and says what is missing.
    public init?(_ s: ConversationState, project: String? = nil, harness: String? = nil) {
        guard !s.projects.isEmpty, !s.harnesses.isEmpty else { return nil }
        projects = s.projects
        harnesses = s.harnesses
        let here = s.focusedSession
        self.project = NewSession.held(project, in: s.projects) { all in
            if let name = here?.project, all.contains(name) { return name }
            return all.count == 1 ? all[0] : nil
        }
        self.harness = NewSession.held(harness, in: s.harnesses) { all in
            guard let name = here?.harness else { return all[0] }
            // in a terminal it has its full name: "Claude Code" there is "Claude" here
            return all.first { $0 == name } ?? all.first { name.hasPrefix($0 + " ") } ?? all[0]
        }
    }

    private static func held(_ pick: String?, in all: [String], otherwise: ([String]) -> String?) -> String? {
        guard let pick else { return otherwise(all) }
        return all.contains(pick) ? pick : nil
    }

    /// What the owner has to do before it can start.
    public var missing: String? {
        if project == nil { return "Choose a project" }
        return harness == nil ? "Choose an agent" : nil
    }

    /// Nil while something is missing.
    public var message: FromPhone? {
        guard let project, let harness else { return nil }
        return .newSession(project: project, harness: harness)
    }
}
