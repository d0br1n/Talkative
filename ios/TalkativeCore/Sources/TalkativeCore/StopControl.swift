import Foundation

/// What the stop button shows. It works at any time: a phone that missed something must not keep the
/// owner from stopping the agent, so `quiet` is only a look.
public struct StopControl: Equatable {
    public enum Phase: Equatable {
        /// Nothing to stop.
        case quiet
        case ready
        case stopping
        case stopped
    }

    /// How long to wait for the agent to stop before offering it again.
    public static let patience: TimeInterval = 6
    /// How long `stopped` is shown.
    public static let confirmation: TimeInterval = 1.1

    private var askedAt: Date?
    private var stoppedAt: Date?

    public init() {}

    /// Something here changes with time: call `tick` until it is false.
    public var isPending: Bool { askedAt != nil || stoppedAt != nil }

    /// The owner tapped stop. `atRest`: there is certainly nothing left to stop.
    public mutating func tapped(busy: Bool, atRest: Bool, now: Date) {
        askedAt = busy ? now : nil
        stoppedAt = atRest && !busy ? now : nil
    }

    /// Nobody can say any more whether it stopped: it never left the phone, a link went down, or
    /// another session is on screen.
    public mutating func failed() {
        askedAt = nil
        stoppedAt = nil
    }

    public mutating func tick(busy: Bool, now: Date) {
        if let asked = askedAt {
            if !busy {
                askedAt = nil
                stoppedAt = now
            } else if now.timeIntervalSince(asked) >= StopControl.patience {
                askedAt = nil
            }
        } else if let stopped = stoppedAt, busy || now.timeIntervalSince(stopped) >= StopControl.confirmation {
            stoppedAt = nil
        }
    }

    public func phase(busy: Bool) -> Phase {
        if askedAt != nil { return .stopping }
        if stoppedAt != nil { return .stopped }
        return busy ? .ready : .quiet
    }
}
