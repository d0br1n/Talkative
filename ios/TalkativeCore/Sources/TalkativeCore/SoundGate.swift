import Foundation

/// Whether the microphone may be heard outside the phone when a relay carries it. LiveKit sends the first sound of a
/// new track before its encryption is in place, and never encrypts one that the relay calls unencrypted. So nothing
/// but silence goes out until the encryption has reported that this very track is encrypted, and the computer is there.
public struct SoundGate: Equatable {
    private var encrypted: String?
    /// The computer has shown that it has the pair key.
    public var isComputerThere = false

    public init() {}

    public var isOpen: Bool { encrypted != nil && isComputerThere }

    /// The encryption works for the phone's own track of this id.
    public mutating func works(for track: String) { encrypted = track }
    /// That track is gone. A late word about an older one changes nothing.
    public mutating func ended(_ track: String) { if encrypted == track { encrypted = nil } }
    /// The connection is made anew, and every track with it.
    public mutating func reset() { encrypted = nil }
}
