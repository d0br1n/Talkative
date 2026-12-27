import Foundation
public struct UIBackgroundTaskIdentifier: Equatable, Sendable { public let rawValue: Int; public static let invalid = UIBackgroundTaskIdentifier(rawValue: 0) }
@MainActor public class UIApplication {
    public enum State: Int { case active, inactive, background }
    public static let shared = UIApplication()
    public var applicationState = State.active
    /// The tasks that have begun and not ended, with what to do when their time is over.
    public var labTasks: [Int: () -> Void] = [:]
    private var last = 0
    public func beginBackgroundTask(withName: String?, expirationHandler: (@MainActor @Sendable () -> Void)? = nil) -> UIBackgroundTaskIdentifier {
        last += 1; labTasks[last] = { expirationHandler?() }
        return UIBackgroundTaskIdentifier(rawValue: last)
    }
    public func endBackgroundTask(_ id: UIBackgroundTaskIdentifier) { labTasks[id.rawValue] = nil }
}
