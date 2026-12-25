import Foundation
import LiveKit
import TalkativeCore

enum RelayPairingError: Error {
    /// The code is too old.
    case lapsed
    /// The answer was not from the computer that showed the code.
    case refused
    /// The computer did not answer: the code was used, or its voice side has stopped.
    case silent
    case unreachable
}

/// Pairs by a relay, with what a QR code held. The room it joins is only for that, and is left again. `PhonePairing`
/// knows what to say there.
@MainActor
final class RelayPairing {
    private static let wait: TimeInterval = 15

    private let offer: RelayOffer
    private let phone: PhonePairing
    /// LiveKit holds its delegates weakly.
    private let events: PairingEvents
    private let room: Room
    private var grant: RelayGrant?
    private var paired = false
    private var refused = false

    init(_ offer: RelayOffer) {
        let events = PairingEvents()
        self.offer = offer
        self.events = events
        phone = offer.pairing()
        room = Room(delegate: events, connectOptions: ConnectOptions(autoSubscribe: false))
        events.owner = self
    }

    func run() async throws -> RelayGrant {
        defer { Task { [room] in await room.disconnect() } }
        do {
            try await room.connect(url: offer.address, token: offer.token)
        } catch {
            throw offer.hasLapsed(now: Date()) ? RelayPairingError.lapsed : .unreachable
        }
        let until = Date().addingTimeInterval(RelayPairing.wait)
        for tenths in 0... {
            if refused { throw RelayPairingError.refused }
            if paired, let grant { return grant }
            if Date() >= until { break }
            // a packet can get lost, or come before the computer is there
            if tenths % 10 == 0 { send(phone.say()) }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        // the computer may have saved it, and only its last word got lost: the real room will tell
        if let grant { return grant }
        throw offer.hasLapsed(now: Date()) ? RelayPairingError.lapsed : .silent
    }

    fileprivate func received(_ packet: Data) {
        let r = phone.receive(packet)
        if let g = r.grant { grant = g }
        if r.paired { paired = true }
        if r.refused { refused = true }
        send(r.reply)
    }

    private func send(_ packet: Data?) {
        guard let packet else { return }
        Task { [room] in try? await room.localParticipant.publish(data: packet, options: DataPublishOptions(reliable: true)) }
    }
}

/// Hops what LiveKit reports to the main queue, in its order.
private final class PairingEvents: NSObject, RoomDelegate, @unchecked Sendable {
    weak var owner: RelayPairing?

    func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType) {
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated { self?.owner?.received(data) }
        }
    }
}
