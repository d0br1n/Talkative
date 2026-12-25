import Foundation

/// What the QR code on the computer holds: `talkative://pair?v=1&a=<address>&c=<word-word-word>`.
/// `src/shared/pair-link.ts` writes it; both are tested on the same samples.
///
/// Anything can open such a link, a web page too, and whoever runs the voice side hears the microphone.
/// So a link is only ever an offer: the owner sees the address and decides.
public struct PairLink: Equatable, Identifiable {
    /// As typed on the pairing screen, `host` or `host:port`, with nothing around it.
    public let address: String
    /// Three words with spaces.
    public let code: String
    /// The address is on a Tailscale network or a local one, where the owner's own computers are. On somebody else's
    /// Wi-Fi so are theirs: it only means that the owner is not warned, never that the link can be trusted.
    public let isPrivate: Bool

    public var id: String { "\(address) \(code)" }

    /// The owner has to read what a link offers. A real one is shorter than half of this.
    private static let longest = 512

    /// Nil when this is no pairing link, or one of a version this app does not know.
    public init?(_ text: String) {
        guard text.utf8.count <= PairLink.longest,
              let c = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              c.scheme?.lowercased() == "talkative", c.host?.lowercased() == "pair", c.path.isEmpty || c.path == "/"
        else { return nil }
        let items = c.queryItems ?? []
        // a name given twice could show one value and use the other
        func only(_ name: String) -> String? {
            let all = items.filter { $0.name == name }
            return all.count == 1 ? all[0].value : nil
        }
        guard only("v") == "1", let address = only("a"), let code = only("c"),
              let url = try? PairAddress.parse(address), let host = url.host?.lowercased() else { return nil }
        let words = code.lowercased().split(separator: "-", omittingEmptySubsequences: false)
        guard words.count == 3, words.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { (UInt8(ascii: "a")...UInt8(ascii: "z")).contains($0) } }) else { return nil }
        if let port = url.port, port != PairAddress.defaultPort { self.address = "\(host):\(port)" } else { self.address = host }
        self.code = words.joined(separator: " ")
        isPrivate = PairLink.isPrivate(host: host)
    }

    static func isPrivate(host: String) -> Bool {
        if isTailscale(host: host) { return true }
        guard let (a, b) = network(of: host) else { return false }
        switch a {
        case 10: return true
        case 172: return (16...31).contains(b)
        case 192: return b == 168
        default: return false
        }
    }

    /// Tailscale encrypts all that goes to these.
    static func isTailscale(host: String) -> Bool {
        if host.hasSuffix(".ts.net") { return true }
        guard let (a, b) = network(of: host) else { return false }
        return a == 100 && (64...127).contains(b)
    }

    /// The first two numbers of an address. Only as an address is written: to the network 010.8.8.8 is 8.8.8.8.
    private static func network(of host: String) -> (UInt8, UInt8)? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false).map { p in UInt8(p).flatMap { String($0) == p ? $0 : nil } }
        guard parts.count == 4, let a = parts[0], let b = parts[1], parts[2] != nil, parts[3] != nil else { return nil }
        return (a, b)
    }
}
