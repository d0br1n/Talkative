import Foundation
import LiveKit
import TalkativeCore

// What is different in a room when a relay carries it. The relay sees and can change everything, and anybody it lets
// in can call themselves the computer. `SealedPhone` takes care of the messages, and this file of the sound: LiveKit
// encrypts that itself, but not from the first moment, and not always. `ios/RelayInterop` tests it on a Mac against
// the computer's library. Without a relay nothing here is used.

/// Stands between the sound and LiveKit. LiveKit sends and plays a new track before its encryption is in place, and
/// encrypts none that the relay calls unencrypted. So each track is silent, both ways, until LiveKit has reported
/// that its encryption works. LiveKit calls all of this on its own threads, so it answers there, without a hop.
final class RelaySound: NSObject, RoomDelegate, AudioCustomProcessingDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var gate = SoundGate()

    /// The microphone is let through.
    var isOpen: Bool { lock.withLock { gate.isOpen } }

    func computerIsThere(_ there: Bool) { lock.withLock { gate.isComputerThere = there } }

    // MARK: The microphone, on the audio thread, before anything is sent

    func audioProcessingInitialize(sampleRate: Int, channels: Int) {}
    func audioProcessingRelease() {}

    func audioProcessingProcess(audioBuffer: LKAudioBuffer) {
        guard !isOpen else { return }
        for channel in 0..<audioBuffer.channels {
            audioBuffer.rawBuffer(forChannel: channel).update(repeating: 0, count: audioBuffer.frames)
        }
    }

    // MARK: What LiveKit reports, in its order

    func room(_ room: Room, trackPublication: TrackPublication, didUpdateE2EEState state: E2EEState) {
        let works = state == .ok
        if trackPublication is LocalTrackPublication {
            let track = trackPublication.sid.stringValue
            lock.withLock { works ? gate.works(for: track) : gate.ended(track) }
        } else {
            (trackPublication.track as? RemoteAudioTrack)?.volume = works ? 1 : 0
        }
    }

    func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        (publication.track as? RemoteAudioTrack)?.volume = 0
    }

    func room(_ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication) {
        let track = publication.sid.stringValue
        lock.withLock { gate.ended(track) }
    }

    /// LiveKit then makes every track anew, and they start without encryption again.
    func room(_ room: Room, didUpdateReconnectMode reconnectMode: ReconnectMode) {
        if reconnectMode == .full { lock.withLock { gate.reset() } }
    }

    func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState, from oldConnectionState: ConnectionState) {
        if connectionState != .connected { lock.withLock { gate.reset() } }
    }
}

/// One stay in a relay's room: LiveKit's room with its encryption set up, and the phone's end of the envelope.
@MainActor
final class RelayRoom {
    /// LiveKit's own tries to get a lost connection back, without a relay too. Its microphone runs until it gets through,
    /// and that keeps the app awake with the phone locked. When it gives up, only opening the app helps. 400 take from
    /// about 40 minutes to under two hours: a computer that is off for the night must not empty the phone's battery.
    static let reconnectTries = 400
    let room: Room
    let sound = RelaySound()
    /// Sends a packet as it is, after the ones before it.
    var send: @MainActor (Data) -> Void = { _ in }
    /// The computer is there, or is there anew.
    var onOpened: @MainActor () -> Void = {}
    var onClosed: @MainActor () -> Void = {}
    /// A message of the computer's.
    var onMessage: @MainActor (Data) -> Void = { _ in }

    private let phone: SealedPhone
    private let keys: BaseKeyProvider
    private var ticking: Task<Void, Never>?
    /// The marker is the phone's own, since the last join.
    private var marked = false
    /// Which key LiveKit has for whom. Setting one takes it a moment.
    private var given: [String: String] = [:]

    /// Nil when that is no pair key.
    init?(key: Data, delegate: RoomDelegate) {
        guard let phone = SealedPhone(key: key) else { return nil }
        let keys = BaseKeyProvider(options: RelayRoom.keyOptions)
        // Only the sound is encrypted by LiveKit (`e2eeOptions`, not `encryptionOptions`). The messages have their
        // envelope: the keys here do not exist yet when the two ends greet each other. Sound that is sent twice over
        // (`red`) is taken apart by the server for some listeners, which it cannot do when it is encrypted.
        let options = RoomOptions(defaultAudioPublishOptions: AudioPublishOptions(red: false),
                                  e2eeOptions: E2EEOptions(keyProvider: keys, encryptionType: .gcm))
        self.phone = phone
        self.keys = keys
        room = Room(delegate: delegate, connectOptions: ConnectOptions(autoSubscribe: false, reconnectAttempts: RelayRoom.reconnectTries), roomOptions: options)
        room.add(delegate: sound)
    }

    /// All of it, as `src/voice/sound-keys.ts` has it on the computer: some defaults differ between the two libraries.
    /// Each end has a key of its own, so the keys are not shared ones for LiveKit.
    private static var keyOptions: KeyProviderOptions {
        KeyProviderOptions(sharedKey: false, ratchetSalt: Data("LKFrameEncryptionKey".utf8), ratchetWindowSize: 0,
                           uncryptedMagicBytes: random(), failureTolerance: -1, keyRingSize: 16,
                           discardFrameWhenCryptorNotReady: true, keyDerivationAlgorithm: .pbkdf2, keySize: .bits128)
    }

    var isOpen: Bool { phone.isOpen }

    /// Nil while the computer is not there.
    func seal(_ text: Data) -> Data? { phone.seal(text) }

    /// Before the microphone is published: from now on it goes through `sound`. Nil when no relay carries it.
    static func guardMicrophone(with sound: RelaySound?) {
        let now = AudioManager.shared.capturePostProcessingDelegate
        guard now !== sound else { return }
        AudioManager.shared.capturePostProcessingDelegate = sound
    }

    /// The phone is in the room, for the first time or again.
    func joined() {
        marked = false
        if phone.isOpen { listen() }
        run(phone.ask())
        ticking?.cancel()
        ticking = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled, let self else { return }
                self.run(self.phone.tick(now: Date()))
            }
        }
    }

    /// Every packet, whoever it seems to be from.
    func received(_ packet: Data, from identity: String?) {
        run(phone.received(packet, from: identity, now: Date()))
    }

    /// Somebody came into the room.
    func somebodyJoined() {
        if phone.isOpen { listen() }
        run(phone.ask())
    }

    /// A track was published in the room.
    func trackAppeared() {
        if phone.isOpen { listen() }
    }

    func left(_ identity: String?) { run(phone.left(identity)) }

    /// This stay is over; nothing more is told of it.
    func end() {
        ticking?.cancel()
        ticking = nil
        sound.computerIsThere(false)
        _ = phone.close()
        forgetKeys()
        send = { _ in }
        onOpened = {}
        onClosed = {}
        onMessage = { _ in }
    }

    private func run(_ events: [SealedPhone.Event]) {
        for event in events {
            switch event {
            case .send(let packet): send(packet)
            case .opened:
                listen()
                sound.computerIsThere(true)
                onOpened()
            case .text(let text): onMessage(text)
            case .closed:
                sound.computerIsThere(false)
                forgetKeys()
                onClosed()
            }
        }
    }

    /// Sets this connection's keys, and asks for the sound that is encrypted. Whose track it is does not matter: only
    /// the computer can encrypt with the computer's key.
    private func listen() {
        guard let now = phone.sound, let own = room.localParticipant.identity?.stringValue else { return }
        // Sound that ends in this marker is let through unencrypted, and the relay chooses it in its answer to every
        // join. So it is replaced with one that nobody knows, before anything is heard.
        if !marked { keys.setSifTrailer(trailer: RelayRoom.random()) }
        marked = true
        give(now.phone, to: own)
        // the relay chooses the names: one like the phone's own must not change the phone's key
        for (identity, participant) in room.remoteParticipants where identity.stringValue != own {
            give(now.computer, to: identity.stringValue)
            for case let track as RemoteTrackPublication in participant.audioTracks where track.encryptionType == .gcm && !track.isSubscribed {
                Task { try? await track.set(subscribed: true) }
            }
        }
    }

    private func give(_ key: String, to identity: String) {
        guard given[identity] != key else { return }
        given[identity] = key
        keys.setKey(key: key, participantId: identity, index: 0)
    }

    /// Nothing that was recorded in the connection that ended is heard any more.
    private func forgetKeys() {
        for identity in given.keys { keys.setKey(keyData: RelayRoom.random(), participantId: identity, index: 0) }
        given = [:]
    }

    private static func random() -> Data { Data((0..<32).map { _ in UInt8.random(in: .min ... .max) }) }
}
