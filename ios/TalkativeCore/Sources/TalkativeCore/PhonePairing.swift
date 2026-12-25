import CryptoKit
import Foundation

/// What the computer gives a phone that paired over a relay. It has the pair key in it: never log one.
public struct RelayGrant: Equatable {
    /// The relay's: `wss://...`
    public let address: String
    public let room: String
    /// The phone's token for that room.
    public let token: String
    public let key: Data

    /// Nil for one that no computer sends.
    init?(json: Data) {
        guard let o = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any],
              let address = o["address"] as? String, let room = o["room"] as? String, let token = o["token"] as? String,
              let key = (o["key"] as? String).flatMap({ Data(base64Encoded: $0) }),
              !room.isEmpty, !token.isEmpty, key.count == PairKey.bytes, RelayAddress.isValid(address) else { return nil }
        self.address = address; self.room = room; self.token = token; self.key = key
    }
}

/// The phone's end of pairing over a relay, for one scan of the computer's QR code. `src/shared/pair-exchange.ts` has
/// the computer's end, and says how it works and why; both are tested on the same samples.
///
/// Whoever drives it sends `say()` on joining the pairing room and every second until that is nil, and every `reply`.
public final class PhonePairing {
    public struct Received: Equatable {
        /// To be sent back at once.
        public var reply: Data?
        /// Keep it. If `paired` never comes, the computer may still have saved it: try the real room with it.
        public var grant: RelayGrant?
        /// The computer has saved it too, so the pairing room can be left.
        public var paired = false
        /// Not from the computer that showed the code. This scan is over, and the owner needs a new code.
        public var refused = false
    }

    private enum Kind { static let hello: UInt8 = 17, grant: UInt8 = 18, done: UInt8 = 19, over: UInt8 = 20 }
    private enum State { case waiting, granted(end: Data), paired, refused }

    private static let keyBytes = 32

    private let secret: Data
    private let own: Curve25519.KeyAgreement.PrivateKey
    private var state = State.waiting

    /// `own` is for the samples: the private key to use.
    public init(secret: Data, own: Data? = nil) {
        self.secret = secret
        self.own = own.flatMap { try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: $0) } ?? Curve25519.KeyAgreement.PrivateKey()
    }

    private var publicKey: Data { own.publicKey.rawRepresentation }

    /// Nil when there is nothing more to say.
    public func say() -> Data? {
        switch state {
        case .waiting:
            let signed = Data([Kind.hello]) + publicKey
            return signed + Sealing.mac(Sealing.derive(secret, "pairing hello"), signed)
        case .granted(let end): return PhonePairing.closing(end, Kind.done)
        case .paired, .refused: return nil
        }
    }

    public func receive(_ packet: Data) -> Received {
        let p = Data(packet) // its indices start at 0
        switch state {
        case .waiting where p.first == Kind.grant:
            return open(p)
        case .granted(let end) where Sealing.same(p, PhonePairing.closing(end, Kind.over)):
            state = .paired
            return Received(paired: true)
        default:
            return Received()
        }
    }

    private func open(_ p: Data) -> Received {
        let head = p.prefix(1 + PhonePairing.keyBytes), computer = Data(head.dropFirst())
        guard let made = shared(with: computer) else { return refuse() }
        func key(_ label: String) -> Data { Sealing.derive(made, label, salt: secret, bind: [publicKey, computer]) }
        // the key is for this one message, so its counter can be 0
        guard let text = Sealing.unlock(key("pairing grant"), counter: 0, aad: head + publicKey, Data(p.dropFirst(head.count))),
              let grant = RelayGrant(json: text) else { return refuse() }
        let end = key("pairing end")
        state = .granted(end: end)
        return Received(reply: PhonePairing.closing(end, Kind.done), grant: grant)
    }

    private func refuse() -> Received {
        state = .refused
        return Received(refused: true)
    }

    /// What both keys make together. Nil for a public key that would make the same with every other.
    private func shared(with computer: Data) -> Data? {
        guard let theirs = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: computer),
              let made = try? own.sharedSecretFromKeyAgreement(with: theirs).withUnsafeBytes({ Data($0) }),
              made.contains(where: { $0 != 0 }) else { return nil }
        return made
    }

    private static func closing(_ end: Data, _ kind: UInt8) -> Data {
        Data([kind]) + Sealing.mac(end, Data([kind]))
    }
}
