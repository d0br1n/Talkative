import Foundation
import LiveKit
import TalkativeCore
import UIKit

/// Why the microphone is off although the owner wants it on.
enum MicFailure {
    /// The owner has not allowed it.
    case denied
    /// There is none, or not for this phone.
    case missing
    /// It did not start, or did not get through: later it may.
    case notNow
}

/// The phone's end of the LiveKit room: joins with the paired token, publishes the microphone,
/// plays the voice's audio, carries the phone protocol on the reliable data channel, and
/// rejoins with backoff after an unexpected disconnect. By a relay it is `connected` only while the
/// computer is there and has shown that it has the pair key; `RelayRoom` knows when.
@MainActor
final class RoomController {
    var onConnection: @MainActor (Connection) -> Void = { _ in }
    var onMessage: @MainActor (ToPhone) -> Void = { _ in }
    /// A message that could not be sent because the room is not connected, or nobody is there to get it.
    var onUnsent: @MainActor (FromPhone) -> Void = { _ in }
    /// Publishing the microphone failed: the mic is off.
    var onMicFailed: @MainActor (MicFailure) -> Void = { _ in }
    /// A voice side joined the room this phone is in; called before it is greeted.
    var onVoiceJoined: @MainActor () -> Void = {}
    /// No voice side is in the room. Not by a relay: that is `connected` only with the computer.
    var onVoiceLeft: @MainActor () -> Void = {}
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
    /// Only by a relay.
    private var relay: RelayRoom?
    private var credentials: Credentials?
    /// Another way to the computer is tried, beside the one in use: no sound yet, and nothing said but hello.
    private var isTrial: Bool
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
    /// The computer keeps 20 lines a second, and the greeting can fall into the same second as the lines after it.
    private static let drainLines = 10
    /// The server forgets a phone it does not hear within this. LiveKit then has to join anew, and what it still held
    /// to be sent is lost.
    private static let serverMemory: TimeInterval = 20
    /// Since when LiveKit has been trying to get the connection back.
    private var lostSince: Date?
    /// What LiveKit has taken since then. A new join loses it, without a word.
    private var held: [FromPhone] = []
    private let grace = Grace()
    /// After a new join LiveKit publishes the microphone again, which may take this long.
    private static let republishTime: UInt64 = 20_000_000_000
    /// The sound engine may only start again when the app is opened.
    private static let wakeTime: UInt64 = 2_000_000_000
    private var micCheck: Task<Void, Never>?
    /// How many of our own changes of the microphone are under way.
    private var micChanges = 0
    /// The sound engine is being put right after a microphone that failed.
    private var soundRepair: Task<Void, Never>?
    private var tappedOutput: RemoteAudioTrack?
    private var tappedOutputSid: String?

    init(log: RemoteLog, audio: AudioSessionController, trial: Bool = false) {
        self.log = log
        self.audio = audio
        isTrial = trial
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

    /// The owner looks at the app: rejoin now if that only waits for its time, and see that they can be heard.
    func hurry() {
        guard wanted else { return }
        // to LiveKit a refusal is one more failure, while it tries by itself
        if lostSince != nil, credentials?.isExpired(now: Date()) == true { return expire("the pairing token has expired") }
        guard let waiting = retryTask else {
            if micCheck == nil { checkMicrophone(after: RoomController.wakeTime) }
            return
        }
        waiting.cancel()
        retryTask = nil
        attempt = 1
        connect()
    }

    /// Another room has taken the place of this one, or this one was only tried: nothing more is told of it, and the
    /// sound of the other goes on.
    func retire() {
        onConnection = { _ in }
        onMessage = { _ in }
        onUnsent = { _ in }
        onMicFailed = { _ in }
        onVoiceJoined = {}
        onVoiceLeft = {}
        stop(.left, keepAudio: true)
    }

    /// The way that was tried is the one in use from now on.
    func settle(mic: Bool) {
        isTrial = false
        RelayRoom.guardMicrophone(with: relay?.sound)
        setMicrophone(mic)
        if connection == .connected { greet() }
    }

    /// The computer gave the phone a new token. The one in use is good until the next join.
    func renew(_ credentials: Credentials) {
        self.credentials = credentials
    }

    /// Whether the level taps post to the main actor (off while the scene is not active).
    func setLevelsPosting(_ on: Bool) {
        micTap.setPosting(on)
        outputTap.setPosting(on)
    }

    /// Sends on the reliable channel, in order. `mic` also turns the local microphone on or off.
    func send(_ m: FromPhone) {
        if case .mic(let on) = m { setMicrophone(on) }
        if (hasListener && !isForgotten) || RoomController.isGreeting(m), transmit(m) { return }
        log.add(.info, "not sent while \(connection): \(RoomController.kind(m))")
        onUnsent(m)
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
        lostSince = nil
        held = []
        micCheck?.cancel()
        micCheck = nil
        detachTaps()
        relay?.end()
        relay = c.pairKey.flatMap { RelayRoom(key: $0, delegate: events) }
        // never by a relay without the key
        guard relay != nil || !c.isRelay else { return expire("the pairing is not whole") }
        if let relay { attach(relay) }
        let r = relay?.room ?? Room(delegate: events, connectOptions: ConnectOptions(reconnectAttempts: RelayRoom.reconnectTries))
        room = r
        if !isTrial { RelayRoom.guardMicrophone(with: relay?.sound) }
        micGiven = nil
        set(attempt == 0 ? .connecting : .reconnecting)
        do {
            try audio.activate()
        } catch {
            log.add(.error, "audio session: activate failed: \(error.localizedDescription)")
        }
        Task { [weak self] in
            await old?.disconnect()
            await self?.soundRepair?.value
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
                    self.micChanges += 1
                    defer { self.micChanges -= 1 }
                    do {
                        try await RoomController.giveEngineBack()
                        try await r.localParticipant.setMicrophone(enabled: true)
                    } catch {
                        if gen == self.generation { self.micNotPublished(error) }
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
        if relay?.isOpen ?? true { set(.connected) }
        AudioManager.shared.add(localAudioRenderer: micTap)
        // A tap while the room was not up only changed `micOn`. Only then: while a reconnect publishes the tracks
        // again, LiveKit would publish a second one, which mute does not reach.
        if micOn != micGiven { setMicrophone(micOn) }
        relay?.joined()
        // by a relay the computer may have been there before the microphone was
        if connection == .connected, relay == nil || !greeted { greet() }
        lookForVoice()
        checkMicrophone(after: RoomController.republishTime)
    }

    /// By a relay nothing is said before the computer is there, and all of it again when it is there anew.
    private func attach(_ relay: RelayRoom) {
        relay.send = { [weak self] packet in self?.publish(packet) }
        relay.onMessage = { [weak self] data in self?.read(data, from: "the computer") }
        relay.onClosed = { [weak self] in
            self?.log.add(.info, "the computer left the relay's room")
            self?.set(.reconnecting)
        }
        relay.onOpened = { [weak self] in
            guard let self else { return }
            self.log.add(.info, "the computer is there")
            if self.connection == .connected { self.onVoiceJoined() } else { self.set(.connected) }
            self.greet()
        }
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
    private func stop(_ c: Connection, keepAudio: Bool = false) {
        wanted = false
        retryTask?.cancel()
        retryTask = nil
        generation += 1
        lostSince = nil
        held = []
        micCheck?.cancel()
        micCheck = nil
        grace.end()
        let old = room
        room = nil
        relay?.end()
        relay = nil
        detachTaps()
        set(c)
        Task { [weak self] in
            await old?.disconnect()
            guard let self, !self.wanted, !keepAudio, !self.isTrial else { return }
            self.audio.deactivate()
        }
    }

    // MARK: - Sending

    private func greet() {
        greeted = true
        var out: [FromPhone] = [.hello(protocol: phoneProtocolVersion)]
        if !isTrial {
            out += greeting()
            if hasListener { out += log.drain(atMost: RoomController.drainLines) }
        }
        for m in out { _ = transmit(m) }
    }

    /// Somebody gets what is sent. LiveKit fills the list of the others on its own time after a join, and tells nobody.
    private var hasListener: Bool {
        relay != nil || room?.remoteParticipants.keys.contains { $0.stringValue.hasPrefix("voice-") } ?? false
    }

    /// LiveKit has tried for so long to get the connection back that nothing it still holds gets there.
    private var isForgotten: Bool {
        lostSince.map { Date().timeIntervalSince($0) > RoomController.serverMemory } ?? false
    }

    /// What the greeting says as well. It goes out also when nobody seems to be there: if the list was only late, the
    /// answer to it is what shows that the voice is there.
    private static func isGreeting(_ m: FromPhone) -> Bool {
        switch m {
        case .hello, .mic, .audio: return true
        default: return false
        }
    }

    /// While LiveKit connects anew it reports everybody as gone; `joined()` looks again after that.
    private func lookForVoice() {
        guard !hasListener, room?.connectionState == .connected else { return }
        log.add(.info, "no voice in the room")
        onVoiceLeft()
    }

    /// Queues `m` behind earlier sends so the voice side sees them in order.
    private func transmit(_ m: FromPhone) -> Bool {
        guard let r = room, r.connectionState == .connected else { return false }
        var data: Data
        do {
            data = try PhoneCodec.encode(m)
        } catch {
            log.add(.error, "not sent: \(RoomController.describe(error))")
            return false
        }
        if let relay {
            guard let sealed = relay.seal(data) else { return false }
            data = sealed
        }
        publish(data, m)
        return true
    }

    /// `m`: what is in it, for when it does not go out.
    private func publish(_ data: Data, _ m: FromPhone? = nil) {
        guard let r = room, r.connectionState == .connected else { return }
        let previous = sendChain
        let options = DataPublishOptions(reliable: true)
        sendChain = Task { [weak self] in
            _ = await previous?.value
            do {
                try await r.localParticipant.publish(data: data, options: options)
                if let m, self?.lostSince != nil { self?.held.append(m) }
            } catch {
                guard let self else { return }
                self.log.add(.error, "send failed: \(RoomController.describe(error))")
                if let m { self.onUnsent(m) }
            }
        }
    }

    private func setMicrophone(_ on: Bool) {
        micOn = on
        guard let r = room, r.connectionState == .connected else { return }
        micGiven = on
        audio.noteAppMicChange()
        micChanges += 1
        Task { [weak self] in
            defer { self?.micChanges -= 1 }
            await self?.soundRepair?.value
            // several may have waited for that, and they do not go on in their order
            guard self?.micOn == on else { return }
            do {
                if on { try await RoomController.giveEngineBack() }
                try await r.localParticipant.setMicrophone(enabled: on)
            } catch {
                guard let self else { return }
                if on && r === self.room && self.micOn { self.micNotPublished(error) }
                else { self.log.add(.error, "microphone \(on ? "on" : "off") failed: \(RoomController.describe(error))") }
            }
        }
    }

    /// A connection that drops meanwhile ends a publish too. That is no word on the microphone: it stays on, and
    /// `joined()` publishes it again.
    private func micNotPublished(_ error: Error) {
        switch (error as? LiveKitError)?.type {
        // after a time-out no rejoin has to follow
        case .deviceAccessDenied?, .deviceNotFound?, .audioEngine?, .audioSession?, .insufficientPermissions?, .timedOut?:
            micFailed(error)
        default:
            micGiven = nil
            log.add(.error, "microphone: not published, again on the next join: \(RoomController.describe(error))")
        }
    }

    /// The microphone could not be published: it is off, the owner sees `mic off`, and the voice
    /// side is told when the room is up (otherwise the greeting tells it).
    private func micFailed(_ error: Error) {
        micOn = false
        log.add(.error, "microphone: could not turn on, so it is off: \(RoomController.describe(error))")
        note("microphone failed")
        repairSound(anew: (error as? LiveKitError)?.type == .audioEngine)
        switch (error as? LiveKitError)?.type {
        case .deviceAccessDenied?: onMicFailed(.denied)
        case .deviceNotFound?, .insufficientPermissions?: onMicFailed(.missing)
        default: onMicFailed(.notNow)
        }
        if connection == .connected { _ = transmit(.mic(on: false)) }
    }

    /// What a failed microphone leaves behind in LiveKit's sound engine (2.20.0): it may still be recording, for nobody.
    /// And to add the microphone the engine was stopped: when that fails, the voice stays silent, until the engine is
    /// taken away and given back (`anew`). These calls wait for the engine, so not on the main thread.
    private func repairSound(anew: Bool) {
        let before = soundRepair
        soundRepair = Task.detached {
            await before?.value
            try? AudioManager.shared.stopLocalRecording()
            guard anew else { return }
            try? AudioManager.shared.setEngineAvailability(.none)
            try? AudioManager.shared.setEngineAvailability(.default)
        }
    }

    /// While a call has the sound, iOS refuses that too, and the engine stays away: no sound would ever start again.
    private static func giveEngineBack() async throws {
        try await Task.detached {
            guard !AudioManager.shared.engineAvailability.isOutputAvailable else { return }
            try AudioManager.shared.setEngineAvailability(.default)
        }.value
    }

    /// Whether the owner can be heard. LiveKit only logs when it cannot publish the microphone again after a new join.
    private func checkMicrophone(after wait: UInt64) {
        micCheck?.cancel()
        micCheck = Task { [weak self] in
            try? await Task.sleep(nanoseconds: wait)
            try? await RoomController.giveEngineBack()
            let runs = await Task.detached { AudioManager.shared.isEngineRunning }.value
            guard let self, !Task.isCancelled else { return }
            self.micCheck = nil
            guard self.micChanges == 0, let r = self.room, r.connectionState == .connected, self.lostSince == nil else { return }
            if self.micOn, !r.localParticipant.isMicrophoneEnabled() {
                self.log.add(.error, "microphone: on, but not published; publishing it again")
                self.setMicrophone(true)
                self.checkMicrophone(after: RoomController.republishTime)
            } else if self.micOn, !runs {
                self.log.add(.error, "microphone: published, but the sound engine has stopped; joining again")
                self.attempt = 1
                self.connect()
            } else {
                self.grace.end()
            }
        }
    }

    /// For the log: whether iOS keeps the app and its sound going while the phone is locked.
    private func note(_ what: String) {
        let place = UIApplication.shared.applicationState == .background ? "in the background" : "open"
        Task { [log] in
            let runs = await Task.detached { AudioManager.shared.isEngineRunning }.value
            log.add(.info, "\(what): the app is \(place), the sound engine \(runs ? "runs" : "has stopped")")
        }
    }

    // MARK: - Room events (on the main actor, in the order LiveKit sent them)

    fileprivate func stateChanged(_ r: Room, _ state: ConnectionState) {
        guard r === room else { return }
        switch state {
        case .connecting: set(attempt == 0 ? .connecting : .reconnecting)
        case .reconnecting:
            // LiveKit closes the old connection now, and its sound with it, and joins anew
            grace.begin()
            note("joining anew")
            tellHeld()
            set(.reconnecting)
        case .connected: if relay?.isOpen ?? true { set(.connected) }
        default: break // disconnects arrive through `disconnected` or the join's error
        }
    }

    private func tellHeld() {
        for m in held { onUnsent(m) }
        held = []
    }

    /// A reconnect publishes the tracks again on its own time, also one the owner muted meanwhile.
    fileprivate func microphonePublished(_ r: Room) {
        guard r === room else { return }
        guard micOn else { return setMicrophone(false) }
        note("microphone published")
    }

    /// Quick reconnects skip `stateChanged`; these cover both kinds.
    fileprivate func reconnectStarted(_ r: Room) {
        guard r === room else { return }
        if lostSince == nil { lostSince = Date() }
        micCheck?.cancel()
        micCheck = nil
        note("connection lost")
        set(.reconnecting)
    }

    fileprivate func reconnectCompleted(_ r: Room) {
        guard r === room, r.connectionState == .connected else { return }
        lostSince = nil
        held = []
        // Also covers a first join whose mic publish raced a reconnect and skipped `joined()`.
        joined()
    }

    /// Someone joined after this phone did. A voice that restarted knows nothing of the phone, so it
    /// is greeted as on a connect.
    fileprivate func participantConnected(_ r: Room, identity: String?) {
        guard r === room else { return }
        if let relay { return relay.somebodyJoined() }
        guard let identity, identity.hasPrefix("voice-") else { return }
        log.add(.info, "\(identity) joined the room")
        onVoiceJoined()
        if greeted { greet() }
    }

    fileprivate func participantLeft(_ r: Room, identity: String?) {
        guard r === room else { return }
        relay?.left(identity)
        lookForVoice()
    }

    fileprivate func trackAppeared(_ r: Room) {
        guard r === room else { return }
        relay?.trackAppeared()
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
        tellHeld()
        lostSince = nil
        grace.begin()
        note("LiveKit gave up")
        scheduleRetry()
    }

    fileprivate func received(_ r: Room, from identity: String?, data: Data) {
        guard r === room else { return }
        // by a relay the envelope says who it is from, and LiveKit does not know at first
        if let relay { return relay.received(data, from: identity) }
        guard let identity, identity.hasPrefix("voice-") else { return }
        read(data, from: identity)
    }

    private func read(_ data: Data, from sender: String) {
        do {
            onMessage(try PhoneCodec.decodeToPhone(data))
        } catch {
            log.add(.error, "dropped a message from \(sender): \(RoomController.describe(error))")
        }
    }

    fileprivate func subscribed(_ r: Room, identity: String?, sid: String, track: Track?) {
        guard r === room, let identity, relay != nil || identity.hasPrefix("voice-"),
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

    /// The log reaches the voice side at connect (in the greeting) and then every 2 s, a few lines at a time.
    private func startDraining() {
        drainTask?.cancel()
        drainTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: RoomController.drainInterval)
                guard !Task.isCancelled, let self, self.connection == .connected else { return }
                guard self.hasListener else { continue }
                for m in self.log.drain(atMost: RoomController.drainLines) { _ = self.transmit(m) }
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
        case .newSession: return "newSession"
        case .harnesses: return "harnesses"
        case .setup: return "setup"
        case .savePhrase: return "savePhrase"
        case .dropPhrase: return "dropPhrase"
        case .listen: return "listen"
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

    func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        let identity = participant.identity?.stringValue
        onMain { $0.participantLeft(room, identity: identity) }
    }

    func room(_ room: Room, participant: RemoteParticipant, didPublishTrack publication: RemoteTrackPublication) {
        onMain { $0.trackAppeared(room) }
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
