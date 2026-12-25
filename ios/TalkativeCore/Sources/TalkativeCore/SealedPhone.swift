import Foundation

/// The phone in a relay's room: drives its end of the envelope, without a network. Every packet goes in here, whoever
/// it seems to be from: the envelope decides, not the name the relay gives. What comes out is to be done in its order.
public final class SealedPhone {
    public enum Event: Equatable {
        case send(Data)
        /// The computer is there, or is there anew. What it was told before may be lost: say it again.
        case opened
        /// A message of the computer's.
        case text(Data)
        /// The computer is gone.
        case closed
    }

    /// The computer answers every `hello` with all it has. When nothing comes for this long, a relay may have left the
    /// two ends in different connections. A new one helps.
    static let patience: TimeInterval = 10
    /// A greeting can get lost, or come before the computer is there: ask every second at first, then now and then.
    /// A computer that comes later asks by itself.
    static let eager = 30, calm = 5

    private let end: SealedEnd
    private var computer: String?
    /// Since when the phone waits to hear the first word of this connection.
    private var waiting: Date?
    private var ticks = 0

    /// Nil when that is no pair key.
    public init?(key: Data) {
        guard let end = SealedEnd(key: key, side: .phone) else { return nil }
        self.end = end
    }

    public var isOpen: Bool { end.isOpen }
    public var sound: SoundKeys? { end.sound }
    /// Nil while the computer is not there.
    public func seal(_ text: Data) -> Data? { end.seal(text) }

    /// The phone joined the room, or somebody else did.
    public func ask() -> [Event] {
        ticks = 0
        return end.ask().map { [.send($0)] } ?? []
    }

    /// Once a second.
    public func tick(now: Date) -> [Event] {
        if let since = waiting, now.timeIntervalSince(since) >= SealedPhone.patience { return close() + ask() }
        ticks += 1
        guard ticks <= SealedPhone.eager || ticks % SealedPhone.calm == 0 else { return [] }
        return end.ask().map { [.send($0)] } ?? []
    }

    /// `from`: what the relay calls the sender; nil while LiveKit does not know it yet.
    public func received(_ packet: Data, from: String?, now: Date) -> [Event] {
        let r = end.receive(packet)
        var events: [Event] = []
        if let reply = r.reply { events.append(.send(reply)) }
        if r.opened {
            waiting = now
            events.append(.opened)
        }
        if let text = r.text {
            waiting = nil
            events.append(.text(text))
        }
        if r.opened || r.text != nil { computer = from ?? computer }
        return events
    }

    /// Somebody left the room. One that is not the computer in this connection does not matter: an earlier one can
    /// leave after the new one has come.
    public func left(_ identity: String?) -> [Event] {
        guard let identity, identity == computer else { return [] }
        return close() + ask()
    }

    /// The phone itself lost the room.
    public func close() -> [Event] {
        let was = end.isOpen
        end.close()
        computer = nil
        waiting = nil
        return was ? [.closed] : []
    }
}
