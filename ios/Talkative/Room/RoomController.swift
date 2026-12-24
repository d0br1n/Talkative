import Foundation
import LiveKit
import TalkativeCore

/// The phone's end of the LiveKit room: joins with the paired token, publishes the microphone,
/// plays the voice's audio, carries the phone protocol on the reliable data channel, and
/// rejoins with backoff after an unexpected disconnect.
@MainActor
final class RoomController {
    var onConnection: @MainActor (Connection) -> Void = { _ in }
    var onMessage: @MainActor (ToPhone) -> Void = { _ in }
    /// A message that could not be sent because the room is not connected.
    var onUnsent: @MainActor (FromPhone) -> Void = { _ in }
    /// Publishing the microphone failed (e.g. no permission): the mic is off.
    var onMicFailed: @MainActor () -> Void = {}
    /// A voice side joined the room this phone is in; called before it is greeted.
    var onVoiceJoined: @MainActor () -> Void = {}
    /// The `mic` and `audio` messages that follow `hello` on every connect, the phone's or a voice's.
    var greeting: @MainActor () -> [FromPhone] = { [] }
    var onMicLevels: @MainActor ([Double], Double) -> Void = { _, _ in }
    var onOutputLevels: @MainActor ([Double], Double) -> Void = { _, _ in }

    private(set) var connection: Connection = .idle

    private let log: RemoteLog
    private let audio: AudioSessionController
    /// LiveKit holds delegates weakly; this keeps the adapter alive.
    private let events = RoomEvents()
    private lazy var micTap = LevelTap(label: "mic") { [weak self] bars, rms in
        self?.onMicLevels(bars, rms)
    }
    private lazy var outputTap = LevelTap(label: "output") { [weak self] bars, rms in
        self?.onOutputLevels(bars, rms)
    }

    private var room: Room?
    private var credentials: Credentials?
    private var micOn = true
    /// What LiveKit was last asked for in this room.
    private var micGiven: Bool?
    /// True while the owner wants to be in the room (joined and has not chosen leave).
    private var wanted = false
    private var attempt = 0
    /// The greeting went out since the last connect; until then `joined()` will send it.
    private var greeted = false
    /// Bumped on every connect, leave and expiry, so a late result from an old attempt is ignored.
    private var generation = 0
    private var retryTask: Task<Void, Never>?
    private var sendChain: Task<Void, Never>?
    /// Sends the log's new lines every 2 s while connected.
    private var drainTask: Task<Void, Never>?
    private static let drainInterval: UInt64 = 2_000_000_000
    private var tappedOutput: RemoteAudioTrack?
    private var tappedOutputSid: String?

    init(log: RemoteLog, audio: AudioSessionController) {
        self.log = log
        self.audio = audio
        events.owner = self
    }

    // MARK: - Owner actions

    func join(_ credentials: Credentials, mic: Bool) {
        self.credentials = credentials
        micOn = mic
        wanted = true
        attempt = 0
        retryTask?.cancel()
        retryTask = nil
        connect()
    }

    func leave() {
        stop(.left)
    }

    /// Whether the level taps post to the main actor (off while the scene is not active).
    func setLevelsPosting(_ on: Bool) {
        micTap.setPosting(on)
        outputTap.setPosting(on)
    }

    /// Sends on the reliable channel, in order. `mic` also turns the local microphone on or off.
    func send(_ m: FromPhone) {
        if case .mic(let on) = m { setMicrophone(on) }
        if !transmit(m) {
            log.add(.info, "not sent while \(connection): \(RoomController.kind(m))")
            onUnsent(m)
        }
    }

    // MARK: - Joining

    private func connect() {
        guard wanted, let c = credentials else { return }
        if c.isExpired(now: Date()) {
            expire("the pairing token has expired")
            return
        }
        generation += 1
        let gen = generation
        let old = room
        detachTaps()
        let r = Room(delegate: events)
        room = r
        micGiven = nil
        set(attempt == 0 ? .connecting : .reconnecting)
        do {
            try audio.activate()
        } catch {
            log.add(.error, "audio session: activate failed: \(error.localizedDescription)")
        }
        Task { [weak self] in
            await old?.disconnect()
            do {
                try await r.connect(url: c.livekitURL, token: c.token)
                guard let self, gen == self.generation else {
                    await r.disconnect()
                    return
                }
                // Read now, not before the wait: the owner may have muted or unmuted meanwhile.
                self.micGiven = self.micOn
                if self.micOn {
                    self.audio.noteAppMicChange()
                    do {
                        try await r.localParticipant.setMicrophone(enabled: true)
                    } catch {
                        if gen == self.generation { self.micFailed(error) }
                        else { self.log.add(.error, "microphone: \(RoomController.describe(error))") }
                    }
                }
                // The room may have dropped while the mic was publishing; `disconnected` handles that.
                guard gen == self.generation, r === self.room, r.connectionState == .connected else { return }
                self.joined()
            } catch {
                guard let self, gen == self.generation else { return }
                self.joinFailed(error)
            }
        }
    }

    private func joined() {
        attempt = 0
        set(.connected)
        AudioManager.shared.add(localAudioRenderer: micTap)
        // A tap while the room was not up only changed `micOn`. Only then: while a reconnect publishes the tracks
        // again, LiveKit would publish a second one, which mute does not reach.
        if micOn != micGiven { setMicrophone(micOn) }
        greet()
    }

    private func joinFailed(_ error: Error) {
        guard wanted else { return }
        if RoomController.isRefusal(error) {
            expire(RoomController.describe(error))
            return
        }
        if let reason = RoomController.takeover(error) {
            takenOver(reason)
            return
        }
        log.add(.error, "join failed: \(RoomController.describe(error))")
        scheduleRetry()
    }

    private func scheduleRetry() {
        guard wanted else { return }
        if let c = credentials, c.isExpired(now: Date()) {
            expire("the pairing token has expired")
            return
        }
        let wait = Backoff.delay(attempt: attempt)
        attempt += 1
        set(.reconnecting)
        log.add(.info, "rejoining in \(Int(wait)) s")
        retryTask?.cancel()
        retryTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard let self, !Task.isCancelled, self.wanted else { return }
            self.retryTask = nil
            self.connect()
        }
    }

    /// The pairing no longer works: stop, and stop retrying.
    private func expire(_ why: String) {
        log.add(.error, "pairing refused: \(why)")
        stop(.expired)
    }

    /// Another device joined as `phone`, or the server removed this one. Retrying would push the
    /// other device out in turn, so stop and let the owner rejoin.
    private func takenOver(_ reason: String) {
        log.add(.error, reason)
        stop(.left)
    }

    /// Leaves the room for good (until the owner joins again): no retries, late results ignored.
    private func stop(_ c: Connection) {
        wanted = false
        retryTask?.cancel()
        retryTask = nil
        generation += 1
        let old = room
        room = nil
        detachTaps()
        set(c)
        Task { [weak self] in
            await old?.disconnect()
            guard let self, !self.wanted else { return }
            self.audio.deactivate()
        }
    }

    // MARK: - Sending

    private func greet() {
        greeted = true
        var out: [FromPhone] = [.hello(protocol: phoneProtocolVersion)]
        out += greeting()
        out += log.drain()
        for m in out { _ = transmit(m) }
    }

    /// Queues `m` behind earlier sends so the voice side sees them in order.
    private func transmit(_ m: FromPhone) -> Bool {
        guard let r = room, r.connectionState == .connected else { return false }
        let data: Data
        do {
            data = try PhoneCodec.encode(m)
        } catch {
            log.add(.error, "not sent: \(RoomController.describe(error))")
            return false
        }
        let previous = sendChain
        let options = DataPublishOptions(reliable: true)
        sendChain = Task { [weak self] in
            _ = await previous?.value
            do {
                try await r.localParticipant.publish(data: data, options: options)
            } catch {
                guard let self else { return }
                self.log.add(.error, "send failed: \(RoomController.describe(error))")
                self.onUnsent(m)
            }
        }
        return true
    }

    private func setMicrophone(_ on: Bool) {
        micOn = on
        guard let r = room, r.connectionState == .connected else { return }
        micGiven = on
        audio.noteAppMicChange()
        Task { [weak self] in
            do {
                try await r.localParticipant.setMicrophone(enabled: on)
            } catch {
                guard let self else { return }
                if on && r === self.room && self.micOn { self.micFailed(error) }
                else { self.log.add(.error, "microphone \(on ? "on" : "off") failed: \(RoomController.describe(error))") }
            }
        }
    }

    /// The microphone could not be published: it is off, the owner sees `mic off`, and the voice
    /// side is told when the room is up (otherwise the greeting tells it).
    private func micFailed(_ error: Error) {
        micOn = false
        log.add(.error, "microphone: could not turn on, so it is off: \(RoomController.describe(error))")
        onMicFailed()
        if connection == .connected { _ = transmit(.mic(on: false)) }
    }

    // MARK: - Room events (on the main actor, in the order LiveKit sent them)

    fileprivate func stateChanged(_ r: Room, _ state: ConnectionState) {
        guard r === room else { return }
        switch state {
        case .connecting: set(attempt == 0 ? .connecting : .reconnecting)
        case .reconnecting: set(.reconnecting)
        case .connected: set(.connected)
        default: break // disconnects arrive through `disconnected` or the join's error
        }
    }

    /// A reconnect publishes the tracks again on its own time, also one the owner muted meanwhile.
    fileprivate func microphonePublished(_ r: Room) {
        guard r === room, !micOn else { return }
        setMicrophone(false)
    }

    /// Quick reconnects skip `stateChanged`; these cover both kinds.
    fileprivate func reconnectStarted(_ r: Room) {
        guard r === room else { return }
        set(.reconnecting)
    }

    fileprivate func reconnectCompleted(_ r: Room) {
        guard r === room, r.connectionState == .connected else { return }
        // Also covers a first join whose mic publish raced a reconnect and skipped `joined()`.
        joined()
    }

    /// Someone joined after this phone did. A voice that restarted knows nothing of the phone, so it
    /// is greeted as on a connect.
    fileprivate func participantConnected(_ r: Room, identity: String?) {
        guard r === room, let identity, identity.hasPrefix("voice-") else { return }
        log.add(.info, "\(identity) joined the room")
        onVoiceJoined()
        if greeted { greet() }
    }

    /// LiveKit gave up on a connection that had been up.
    fileprivate func disconnected(_ r: Room, error: LiveKitError?) {
        guard r === room, wanted else { return }
        detachTaps()
        if let error, RoomController.isRefusal(error) {
            expire(RoomController.describe(error))
            return
        }
        if let error, let reason = RoomController.takeover(error) {
            takenOver(reason)
            return
        }
        log.add(.error, "disconnected: \(error.map { RoomController.describe($0) } ?? "no reason given")")
        scheduleRetry()
    }

    fileprivate func received(_ r: Room, from identity: String?, data: Data) {
        guard r === room, let identity, identity.hasPrefix("voice-") else { return }
        do {
            onMessage(try PhoneCodec.decodeToPhone(data))
        } catch {
            log.add(.error, "dropped a message from \(identity): \(RoomController.describe(error))")
        }
    }

    fileprivate func subscribed(_ r: Room, identity: String?, sid: String, track: Track?) {
        guard r === room, let identity, identity.hasPrefix("voice-"),
              let audioTrack = track as? RemoteAudioTrack else { return }
        tappedOutput?.remove(audioRenderer: outputTap)
        outputTap.reset()
        audioTrack.add(audioRenderer: outputTap)
        tappedOutput = audioTrack
        tappedOutputSid = sid
        log.add(.info, "voice audio from \(identity)")
    }

    fileprivate func unsubscribed(_ r: Room, sid: String) {
        guard r === room, sid == tappedOutputSid else { return }
        tappedOutput?.remove(audioRenderer: outputTap)
        tappedOutput = nil
        tappedOutputSid = nil
        outputTap.reset()
    }

    // MARK: - Helpers

    private func detachTaps() {
        AudioManager.shared.remove(localAudioRenderer: micTap)
        tappedOutput?.remove(audioRenderer: outputTap)
        tappedOutput = nil
        tappedOutputSid = nil
        micTap.reset()
        outputTap.reset()
    }

    private func set(_ c: Connection) {
        guard c != connection else { return }
        connection = c
        log.add(c == .expired ? .error : .info, "connection: \(c)")
        if c == .connected {
            startDraining()
        } else {
            stopDraining()
            greeted = false
        }
        onConnection(c)
    }

    /// The log reaches the voice side at connect (in the greeting) and then every 2 s.
    private func startDraining() {
        drainTask?.cancel()
        drainTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: RoomController.drainInterval)
                guard !Task.isCancelled, let self, self.connection == .connected else { return }
                for m in self.log.drain() { _ = self.transmit(m) }
            }
        }
    }

    private func stopDraining() {
        drainTask?.cancel()
        drainTask = nil
    }

    /// LiveKit checks a refused join against its validate endpoint and reports any 4xx but
    /// 404 and 429 (a bad, expired or revoked token) as `.validation`.
    private static func isRefusal(_ error: Error) -> Bool {
        guard let e = error as? LiveKitError else { return false }
        return e.type == .validation
    }

    /// A disconnect that a retry must not undo: why, for the log; nil for any other error.
    private static func takeover(_ error: Error) -> String? {
        guard let e = error as? LiveKitError else { return nil }
        switch e.type {
        case .duplicateIdentity: return "another device joined the room as this phone; not rejoining"
        case .participantRemoved: return "the server removed this phone from the room; not rejoining"
        default: return nil
        }
    }

    private static func describe(_ error: Error) -> String {
        if let e = error as? PhoneProtocolError { return e.message }
        if let e = error as? LiveKitError { return e.localizedDescription }
        return String(describing: error)
    }

    private static func kind(_ m: FromPhone) -> String {
        switch m {
        case .hello: return "hello"
        case .mic: return "mic"
        case .audio: return "audio"
        case .said: return "said"
        case .decide: return "decide"
        case .settings: return "settings"
        case .command: return "command"
        case .log: return "log"
        case .focus: return "focus"
        }
    }
}

/// LiveKit calls its delegates on its own queue, in order. This hops each event to the main
/// queue (still in order) and hands it to the controller.
final class RoomEvents: NSObject, RoomDelegate, @unchecked Sendable {
    weak var owner: RoomController?

    private func onMain(_ body: @escaping @MainActor (RoomController) -> Void) {
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                guard let owner = self?.owner else { return }
                body(owner)
            }
        }
    }

    func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState,
              from oldConnectionState: ConnectionState) {
        onMain { $0.stateChanged(room, connectionState) }
    }

    func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication) {
        onMain { $0.microphonePublished(room) }
    }

    func room(_ room: Room, didStartReconnectWithMode reconnectMode: ReconnectMode) {
        onMain { $0.reconnectStarted(room) }
    }

    func room(_ room: Room, didCompleteReconnectWithMode reconnectMode: ReconnectMode) {
        onMain { $0.reconnectCompleted(room) }
    }

    func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        onMain { $0.disconnected(room, error: error) }
    }

    /// Not called for who is in the room already when this phone joins.
    func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        let identity = participant.identity?.stringValue
        onMain { $0.participantConnected(room, identity: identity) }
    }

    func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data,
              forTopic topic: String, encryptionType: EncryptionType) {
        let identity = participant?.identity?.stringValue
        onMain { $0.received(room, from: identity, data: data) }
    }

    func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        let identity = participant.identity?.stringValue
        let sid = publication.sid.stringValue
        let track = publication.track
        onMain { $0.subscribed(room, identity: identity, sid: sid, track: track) }
    }

    func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication) {
        let sid = publication.sid.stringValue
        onMain { $0.unsubscribed(room, sid: sid) }
    }
}
