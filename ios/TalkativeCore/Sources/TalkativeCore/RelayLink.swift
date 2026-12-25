import Foundation

/// Where a relay is. The app goes nowhere else, whoever sent the address.
public enum RelayAddress {
    private static let cloud = ".livekit.cloud"

    /// The address for a host: `name` alone is a project of LiveKit's own service. Nil for what is no host.
    static func of(host: String) -> String? {
        let parts = host.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count <= 2, let name = parts.first, name.split(separator: ".", omittingEmptySubsequences: false).allSatisfy(isLabel) else { return nil }
        if parts.count == 2 {
            guard (1...5).contains(parts[1].count), parts[1].first != "0", isDigits(parts[1]), let port = Int(parts[1]), port <= 65535 else { return nil }
            // without encryption only to this device itself, for tests
            if name == "127.0.0.1" { return "ws://\(host)" }
        }
        if name.contains(".") { return "wss://\(host)" }
        return parts.count == 2 ? nil : "wss://\(host)\(cloud)"
    }

    /// Written as `wss://name.livekit.cloud`, or `wss://` and the full name of another relay.
    public static func isValid(_ address: String) -> Bool {
        let a = address.hasSuffix("/") ? String(address.dropLast()) : address
        guard let scheme = ["wss://", "ws://"].first(where: a.hasPrefix) else { return false }
        return of(host: String(a.dropFirst(scheme.count))) == a
    }

    /// What the owner typed, as the computer wants it. Nil when it is no address of a relay.
    public static func typed(_ text: String) -> String? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if t.hasSuffix("/") { t.removeLast() }
        for scheme in ["wss://", "https://"] where t.hasPrefix(scheme) { t.removeFirst(scheme.count) }
        // a name alone is no full name: LiveKit shows the whole address, and that is what is asked for
        guard t.contains("."), let address = of(host: t), address.hasPrefix("wss://") else { return nil }
        return address
    }

    private static func isLabel(_ s: Substring) -> Bool {
        !s.isEmpty && s.first != "-" && s.last != "-" && s.utf8.allSatisfy { isLower($0) || isDigit($0) || $0 == UInt8(ascii: "-") }
    }

    static func isDigits<S: StringProtocol>(_ s: S) -> Bool { !s.isEmpty && s.utf8.allSatisfy(isDigit) }
    static func isDigit(_ c: UInt8) -> Bool { (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(c) }
    static func isLower(_ c: UInt8) -> Bool { (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(c) }
}

/// What the QR code for a relay holds (version 2 of the link): what a phone needs to join a pairing room for a few
/// minutes, and to prove there that it saw the code. `src/shared/pair-link.ts` writes it, and says how; both are
/// tested on the same samples.
///
/// As with `PairLink`, anybody can make one. The owner sees the whole address and decides.
public struct RelayOffer: Equatable, Identifiable {
    /// `wss://name.livekit.cloud`, or a relay of the owner's own.
    public let address: String
    let apiKey: String
    /// When the code lapses, in minutes since 1970.
    let expires: Int
    /// Of the pairing token.
    let signature: Data
    /// Seen once, on the computer's screen. Never log it, nor the link.
    let secret: Data

    public var id: String { room }

    private static let start = "talkative://pair?v=2&c="
    private static let longest = 512
    private static let secretBytes = 16, signatureBytes = 32

    /// Nil for everything the computer would not have written. Spaces do not count: a link copied from a terminal has
    /// line breaks in it.
    public init?(_ text: String) {
        let link = text.filter { !$0.isWhitespace }
        guard link.utf8.count <= RelayOffer.longest, link.hasPrefix(RelayOffer.start) else { return nil }
        let digits = link.dropFirst(RelayOffer.start.count)
        let size = RelayOffer.secretBytes + RelayOffer.signatureBytes, bytes = RelayOffer.digits(for: size)
        guard RelayAddress.isDigits(digits), digits.count > bytes + 8, digits.count % 2 == 1,
              let raw = RelayOffer.data(digits.prefix(bytes), count: size),
              let expires = Int(digits.dropFirst(bytes).prefix(8)) else { return nil }
        // two digits to a character: its ASCII code less 32
        let zero = UInt8(ascii: "0")
        let codes: [UInt8] = digits.dropFirst(bytes + 8).utf8.map { $0 - zero }
        let characters = stride(from: 0, to: codes.count, by: 2).map { (at: Int) -> UInt8 in
            let code: UInt8 = codes[at] * 10 + codes[at + 1]
            return code + 32
        }
        let words = String(decoding: characters, as: UTF8.self).split(separator: " ", omittingEmptySubsequences: false)
        guard words.count == 2, RelayOffer.isKey(words[0]), let address = RelayAddress.of(host: String(words[1])) else { return nil }
        self.address = address
        self.expires = expires
        apiKey = String(words[0])
        secret = Data(raw.prefix(RelayOffer.secretBytes))
        signature = Data(raw.dropFirst(RelayOffer.secretBytes))
    }

    /// The address without what is the same for every relay.
    public var host: String { String(address.drop { $0 != "/" }.dropFirst(2)) }

    /// The code is no good any more, by this phone's clock.
    public func hasLapsed(now: Date) -> Bool { now.timeIntervalSince1970 >= Double(expires) * 60 }

    /// The room to pair in. Its name tells nothing about the secret.
    var room: String { "pair-" + Sealing.derive(secret, "pairing room").prefix(16).map { String(format: "%02x", $0) }.joined() }

    /// The token for that room. The computer signed exactly this text, and sent no more than the signature: not a
    /// byte of it may change. It lets the phone send messages there, and no sound.
    public var token: String {
        let claims = #"{"iss":"\#(apiKey)","sub":"phone","exp":\#(expires * 60),"video":{"roomJoin":true,"room":"\#(room)","canPublish":false,"canPublishData":true}}"#
        return [Data(#"{"alg":"HS256"}"#.utf8), Data(claims.utf8), signature].map(RelayOffer.base64URL).joined(separator: ".")
    }

    /// The phone's end of the exchange in that room.
    public func pairing() -> PhonePairing { PhonePairing(secret: secret) }

    /// What a LiveKit key is made of. It goes into the token's text, where a quote could add claims.
    private static func isKey(_ s: Substring) -> Bool {
        !s.isEmpty && s.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    }

    private static func base64URL(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// Seven bytes at a time are 17 digits.
    private static let chunk = 7
    /// How many digits hold every value of this many bytes.
    private static func digits(for bytes: Int) -> Int { bytes / chunk * 17 + [0, 3, 5, 8, 10, 13, 15][bytes % chunk] }

    private static func data(_ digits: Substring, count: Int) -> Data? {
        var out = Data(), rest = digits
        while out.count < count {
            let size = min(chunk, count - out.count), length = RelayOffer.digits(for: size)
            guard let n = UInt64(rest.prefix(length)), n >> (8 * size) == 0 else { return nil } // more than the bytes hold
            out += Sealing.bytes(n).suffix(size)
            rest = rest.dropFirst(length)
        }
        return out
    }
}

/// A pairing code, of either version.
public enum PairingCode: Equatable, Identifiable {
    /// By the computer's own address, over Tailscale or the same network.
    case direct(PairLink)
    case relay(RelayOffer)

    public init?(_ text: String) {
        if let l = PairLink(text) { self = .direct(l) } else if let o = RelayOffer(text) { self = .relay(o) } else { return nil }
    }

    public var id: String {
        switch self {
        case .direct(let l): return l.id
        case .relay(let o): return o.id
        }
    }
}
