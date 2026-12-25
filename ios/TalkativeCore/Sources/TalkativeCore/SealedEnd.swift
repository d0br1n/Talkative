import Foundation

/// The key the phone and its computer share since they were paired over a relay.
enum PairKey {
    static let bytes = 32
}

/// The keys for LiveKit's encryption of sound, by who speaks. Each is this text itself, not the bytes it stands for.
public struct SoundKeys: Equatable {
    public let phone, computer: String

    /// What they are made from.
    static func root(_ key: Data) -> Data { Sealing.derive(key, "media") }

    fileprivate init(key: Data, salt: Data) {
        func text(_ from: SealedEnd.Side) -> String {
            Sealing.derive(SoundKeys.root(key), "sound from the \(from.rawValue)", salt: salt).map { String(format: "%02x", $0) }.joined()
        }
        phone = text(.phone)
        computer = text(.computer)
    }
}

/// One end of the envelope around every message when a relay carries them. `src/shared/sealed.ts` is the other end,
/// and says how it works and why; both are tested on the same samples.
///
/// One object serves for as long as this end is in the room. Whoever drives it sends `ask()` on joining and every
/// second until it is open, sends every `reply`, and calls `close()` when the other end leaves the room.
public final class SealedEnd {
    public enum Side: String {
        case computer, phone

        var other: Side { self == .phone ? .computer : .phone }
        /// In the authenticated part of a message: who sent it.
        fileprivate var mark: UInt8 { self == .phone ? 1 : 2 }
    }

    /// Nothing in it: the packet was not for this connection, or not from the other end. It is never answered.
    public struct Received: Equatable {
        /// To be sent back at once.
        public var reply: Data?
        /// A new connection with the other end is open. What it was told on an earlier one may be lost: say it again.
        public var opened = false
        public var text: Data?
    }

    private enum Kind { static let ask: UInt8 = 1, answer: UInt8 = 2, proof: UInt8 = 3, agreed: UInt8 = 4, message: UInt8 = 5 }

    private struct Link {
        let mine, theirs, send, hear: Data
        let sound: SoundKeys
        var sent: UInt64 = 0
        var heard: UInt64 = 0
    }

    private static let nonceBytes = 16
    /// A greeting without its mac: the kind and two nonces.
    private static let signedBytes = 1 + nonceBytes * 2
    /// What the envelope adds to a message.
    private static let envelopeBytes = 25

    private let key: Data
    private let side: Side
    private let random: () -> Data
    /// Serves once: the connection that opens uses it up.
    private var offer: Data
    private var link: Link?

    /// Nil for a key of the wrong length. `random` is for the samples: the nonces to use, one after another.
    public init?(key: Data, side: Side, random: (() -> Data)? = nil) {
        guard key.count == PairKey.bytes else { return nil }
        let next = random ?? { Sealing.random(SealedEnd.nonceBytes) }
        self.key = key
        self.side = side
        self.random = next
        offer = next()
    }

    /// The other end has the pair key and is there now. Until then nothing is done for it, and no sound listened to.
    public var isOpen: Bool { link != nil }

    /// Of this connection only: with the same keys the next time, the relay could play once again what the owner said.
    public var sound: SoundKeys? { link?.sound }

    /// What to send while the connection is not open.
    public func ask() -> Data? {
        isOpen ? nil : greeting(Kind.ask, from: offer, to: Data(count: SealedEnd.nonceBytes))
    }

    /// Nil while the connection is not open: there is nobody yet to say it to.
    public func seal(_ text: Data) -> Data? {
        guard var l = link else { return nil }
        l.sent += 1
        link = l
        let head = Data([Kind.message]) + Sealing.bytes(l.sent)
        return Sealing.lock(l.send, counter: l.sent, aad: bound(l, from: side, head), text).map { head + $0 }
    }

    public func receive(_ packet: Data) -> Received {
        let p = Data(packet) // its indices start at 0
        guard let kind = p.first else { return Received() }
        if kind == Kind.message { return message(p) }
        let signed = p.prefix(SealedEnd.signedBytes)
        guard p.count == SealedEnd.signedBytes + 32,
              Sealing.same(p.dropFirst(signed.count), Sealing.mac(greetingKey(side.other), signed)) else { return Received() }
        let from = Data(signed.dropFirst().prefix(SealedEnd.nonceBytes)), to = signed.suffix(SealedEnd.nonceBytes)
        if kind == Kind.ask {
            // it asks again, because our `agreed` has not reached it
            if let l = link, Sealing.same(from, l.theirs) { return Received(reply: greeting(Kind.agreed, from: l.mine, to: from)) }
            return Received(reply: greeting(Kind.answer, from: offer, to: from))
        }
        // only a greeting for the nonce on offer counts: nothing recorded from an earlier connection opens one
        guard Sealing.same(to, offer) else { return Received() }
        switch kind {
        case Kind.answer:
            return Received(reply: greeting(Kind.proof, from: offer, to: from))
        case Kind.proof:
            let mine = connect(from)
            return Received(reply: greeting(Kind.agreed, from: mine, to: from), opened: true)
        case Kind.agreed:
            _ = connect(from)
            return Received(opened: true)
        default:
            return Received()
        }
    }

    /// The other end left the room. A greeting from before that does not open the connection again.
    public func close() {
        link = nil
        offer = random()
    }

    private func connect(_ theirs: Data) -> Data {
        let mine = offer
        let salt = side == .computer ? mine + theirs : theirs + mine
        func key(_ from: Side) -> Data {
            Sealing.derive(Sealing.derive(self.key, "messages from the \(from.rawValue)"), "connection", salt: salt)
        }
        link = Link(mine: mine, theirs: theirs, send: key(side), hear: key(side.other), sound: SoundKeys(key: self.key, salt: salt))
        offer = random()
        return mine
    }

    private func message(_ p: Data) -> Received {
        guard let l = link, p.count >= SealedEnd.envelopeBytes else { return Received() }
        let head = p.prefix(9)
        let counter = head.dropFirst().reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
        guard counter > l.heard,
              let text = Sealing.unlock(l.hear, counter: counter, aad: bound(l, from: side.other, head), Data(p.dropFirst(9))) else { return Received() }
        link?.heard = counter // only now: a forged counter must not shut the real ones out
        return Received(text: text)
    }

    /// What a message is bound to besides its key: the kind and counter, who sent it, and both nonces.
    private func bound(_ l: Link, from: Side, _ head: Data) -> Data {
        head + Data([from.mark]) + (side == .computer ? l.mine + l.theirs : l.theirs + l.mine)
    }

    private func greeting(_ kind: UInt8, from: Data, to: Data) -> Data {
        let signed = Data([kind]) + from + to
        return signed + Sealing.mac(greetingKey(side), signed)
    }

    /// A key for each direction: a greeting sent back to its sender is not one from the other end.
    private func greetingKey(_ from: Side) -> Data {
        Sealing.derive(key, "greetings from the \(from.rawValue)")
    }
}
