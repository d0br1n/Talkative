// What the app uses of LiveKit 2.20.0, for the tests on Linux: no network and no sound, and a `Lab` to say what happens.
import AVFoundation
import Combine
import Foundation

public enum ConnectionState: Int, Sendable { case disconnected, connecting, reconnecting, connected, disconnecting }
public enum ReconnectMode: Int, Sendable { case quick, full }
public enum EncryptionType: Int, Sendable { case none, gcm, custom }
public enum E2EEState: Int, Sendable { case new, ok, key_ratcheted, missing_key, encryption_failed, decryption_failed, internal_error }
public enum LiveKitErrorType: Int, Sendable {
    case unknown = 0
    case cancelled = 100
    case timedOut = 101
    case failedToParseUrl = 102
    case failedToConvertData = 103
    case invalidState = 104
    case invalidParameter = 105

    case webRTC = 201

    case network // Network issue
    case validation // Validation issue
    // HTTP 404 from validation endpoint; distinct from .validation so the
    // v1 → v0 RTC path fallback can fire without masking token/permission errors.
    case serviceNotFound

    // Server
    case duplicateIdentity = 500
    case serverShutdown = 501
    case participantRemoved = 502
    case roomDeleted = 503
    case stateMismatch = 504
    case joinFailure = 505
    case insufficientPermissions = 506

    //
    case serverPingTimedOut = 601

    // Device related
    case deviceNotFound = 701
    case captureFormatNotFound = 702
    case unableToResolveFPSRange = 703
    case capturerDimensionsNotResolved = 704
    case deviceAccessDenied = 705

    // Audio
    case audioEngine = 801
    case audioSession = 802
    case soundPlayer = 803

    case codecNotSupported = 901

    // Encryption
    case encryptionFailed = 1001
    case decryptionFailed = 1002

    // LiveKit Cloud
    case onlyForCloud = 1101
    case regionManager = 1102
}
public class LiveKitError: NSError, @unchecked Sendable {
    public let type: LiveKitErrorType
    public init(_ type: LiveKitErrorType, message: String? = nil, internalError: Error? = nil) {
        self.type = type
        super.init(domain: "io.livekit.swift-sdk", code: type.rawValue, userInfo: [NSLocalizedDescriptionKey: "\(type)"])
    }
    @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }
}

public class Track: NSObject, @unchecked Sendable {
    public final class Sid: NSObject, Sendable { public let stringValue: String; init(_ s: String) { stringValue = s } }
    public enum Kind: Int, Sendable { case audio, video, none }
}
public protocol AudioRenderer: Sendable { func render(pcmBuffer: AVAudioPCMBuffer) }
public class RemoteAudioTrack: Track, @unchecked Sendable {
    public var volume: Double { get { 0 } set {} }
    public func add(audioRenderer: AudioRenderer) {}
    public func remove(audioRenderer: AudioRenderer) {}
}
public class TrackPublication: NSObject, @unchecked Sendable, ObservableObject {
    public var sid: Track.Sid { Track.Sid("") }
    public var kind: Track.Kind { .audio }
    public var track: Track? { nil }
    public var isSubscribed: Bool { false }
    public var encryptionType: EncryptionType { .none }
}
public class LocalTrackPublication: TrackPublication, @unchecked Sendable {}
public class RemoteTrackPublication: TrackPublication, @unchecked Sendable { public func set(subscribed newValue: Bool) async throws {} }

public class Participant: NSObject, @unchecked Sendable, ObservableObject {
    public final class Identity: NSObject, Sendable {
        public let stringValue: String
        public init(from stringValue: String) { self.stringValue = stringValue }
        override public func isEqual(_ object: Any?) -> Bool { (object as? Identity)?.stringValue == stringValue }
        override public var hash: Int { stringValue.hash }
    }
    var name: Identity?
    init(_ name: String) { self.name = Identity(from: name) }
    public var identity: Identity? { name }
    public var audioTracks: [TrackPublication] { [] }
}
public class RemoteParticipant: Participant, @unchecked Sendable {}
public class LocalParticipant: Participant, @unchecked Sendable {
    weak var room: Room?
    public func publish(data: Data, options: DataPublishOptions? = nil) async throws {
        guard let room, room.connectionState == .connected else { throw LiveKitError(.invalidState) }
        room.labTake(data)
    }
    @discardableResult public func setMicrophone(enabled: Bool, captureOptions: AudioCaptureOptions? = nil, publishOptions: AudioPublishOptions? = nil) async throws -> LocalTrackPublication? {
        guard let room else { throw LiveKitError(.invalidState) }
        try await room.labMicrophone(enabled)
        return nil
    }
    public func isMicrophoneEnabled() -> Bool { room?.labIsPublished ?? false }
}
public final class DataPublishOptions: NSObject, Sendable { public init(name: String? = nil, destinationIdentities: [Participant.Identity] = [], topic: String? = nil, reliable: Bool = false) {} }
public final class AudioPublishOptions: NSObject, Sendable { public init(name: String? = nil, encoding: Int? = nil, dtx: Bool = true, red: Bool = true, streamName: String? = nil, preConnect: Bool = false) {} }
public final class ConnectOptions: NSObject, Sendable {
    public let reconnectAttempts: Int
    override public init() { reconnectAttempts = 10 }
    public init(autoSubscribe: Bool = true, reconnectAttempts: Int = 10, enableMicrophone: Bool = false) { self.reconnectAttempts = reconnectAttempts }
}
public enum KeyDerivationAlgorithm: Int, Sendable { case pbkdf2 = 0, hkdf = 1 }
public enum KeySize: Int, Sendable { case bits128 = 128, bits256 = 256 }
public final class KeyProviderOptions: NSObject, Sendable {
    public convenience init(sharedKey: Bool = true, ratchetSalt: Data = Data(), ratchetWindowSize: Int32 = 0, uncryptedMagicBytes: Data = Data(), failureTolerance: Int32 = -1, keyRingSize: Int32 = 16,
                            discardFrameWhenCryptorNotReady: Bool = false, keyDerivationAlgorithm: KeyDerivationAlgorithm = .pbkdf2) { self.init(sharedKey: sharedKey, keySize: .bits128) }
    public init(sharedKey: Bool = true, ratchetSalt: Data = Data(), ratchetWindowSize: Int32 = 0, uncryptedMagicBytes: Data = Data(), failureTolerance: Int32 = -1, keyRingSize: Int32 = 16,
                discardFrameWhenCryptorNotReady: Bool = false, keyDerivationAlgorithm: KeyDerivationAlgorithm = .pbkdf2, keySize: KeySize = .bits128) {}
}
public final class BaseKeyProvider: NSObject, Sendable {
    public init(isSharedKey: Bool, sharedKey: String? = nil) {}
    public init(options: KeyProviderOptions = KeyProviderOptions()) {}
    public func setKey(key: String, participantId: String? = nil, index: Int32? = nil) {}
    public func setKey(keyData: Data, participantId: String? = nil, index: Int32? = nil) {}
    public func setSifTrailer(trailer: Data) {}
}
@available(*, deprecated, message: "Migrate to 'EncryptionOptions' instead.")
public final class E2EEOptions: NSObject, Sendable { public init(keyProvider: BaseKeyProvider, encryptionType: EncryptionType = .gcm) {} }
public final class EncryptionOptions: NSObject, Sendable { public init(keyProvider: BaseKeyProvider, encryptionType: EncryptionType = .gcm) {} }
public final class DataStreamOptions: NSObject, Sendable { override public init() {} }
public final class RoomOptions: NSObject, Sendable {
    override public init() {}
    public init(defaultAudioPublishOptions: AudioPublishOptions = AudioPublishOptions(), dataStreamOptions: DataStreamOptions = DataStreamOptions(), adaptiveStream: Bool = false, dynacast: Bool = false,
                e2eeOptions: E2EEOptions? = nil, encryptionOptions: EncryptionOptions? = nil) {}
    public convenience init(defaultAudioPublishOptions: AudioPublishOptions = AudioPublishOptions(), adaptiveStream: Bool = false, dynacast: Bool = false,
                            e2eeOptions: E2EEOptions? = nil, encryptionOptions: EncryptionOptions? = nil) { self.init() }
}

/// WebRTC's sound engine, by the rules of ModifyEngineState and ApplyDeviceEngineState in its audio_engine_device.mm. A step that fails is undone, and the state stays what it was.
public final class Adm: @unchecked Sendable {
    public struct S: Equatable { public var ie = false, ir = false, oe = false, or = false, available = true, muted = true, interrupted = false
        var inE: Bool { available && ie }; var inR: Bool { available && ir }; var ouE: Bool { available && (inE || oe) }; var ouR: Bool { available && (inR || or) }
        var anyE: Bool { inE || ouE }; var anyR: Bool { inR || ouR } }
    public private(set) var state = S()
    public private(set) var there = false, runs = false, withInput = false
    public var log: [String] = []
    /// Whether iOS lets an engine start now, by whether it has input.
    public var mayStart: (Bool) -> Bool = { _ in true }
    private let lock = NSRecursiveLock()
    public init() {}
    @discardableResult public func change(_ what: String, _ f: (inout S) -> Void) -> Int { lock.withLock {
        let p = state; var n = p; f(&n)
        if p == n { log.append("\(what): no change"); return 0 }
        let graph = p.inE != n.inE || p.ouE != n.ouE, recreate = p.ouE && n.ouE && p.inE && !n.inE
        let begins = !p.interrupted && n.interrupted, ends = p.interrupted && !n.interrupted
        let created = n.anyE && (!p.anyE || recreate)
        if p.anyR, !n.anyR || graph || begins || recreate { runs = false }
        if recreate { there = false }
        if created { there = true }
        if n.anyR, !p.anyR || (ends && !runs) || graph || recreate {
            guard mayStart(n.inE) else {
                if created { there = false }
                log.append("\(what): the engine did not start, -3001"); return -3001
            }
            runs = true; withInput = n.inE
        }
        if p.anyE, !n.anyE { there = false }
        state = n
        log.append("\(what): ok, engine \(there ? (runs ? (withInput ? "runs with the microphone" : "runs, voice only") : "stopped") : "none")")
        return 0
    } }
    public func startLocalRecording() -> Int { change("start recording") { $0.ie = true; $0.ir = true; $0.muted = false } }
    public func stopRecording() -> Int { change("stop recording") { $0.ie = false; $0.ir = false } }
    public func playout() { if !state.or, change("init playout", { $0.oe = true }) == 0 { change("start playout") { $0.or = true } } }
    public func stopPlayout() { change("stop playout") { $0.oe = false; $0.or = false } }
    public func mute(_ on: Bool) { change("mute \(on)") { $0.muted = on } }
    public func interruption(_ on: Bool) { change(on ? "interruption begins" : "interruption ends") { $0.interrupted = on } }
    public func available(_ on: Bool) -> Int { change("available \(on)") { $0.available = on } }
    /// The owner is heard, and hears the voice.
    public var isHeard: Bool { runs && withInput && !state.muted }
    public var hears: Bool { runs }
}
/// What a test does with LiveKit. All of it is reset before each test.
public final class Lab: @unchecked Sendable {
    public init() {}
    nonisolated(unsafe) public static var shared = Lab()
    public var rooms: [Room] = []
    /// The address of each room, by the order of `rooms`.
    public var urls: [ObjectIdentifier: String] = [:]
    /// Who is in the room when the phone joins.
    public var there: [String] = []
    /// LiveKit has not filled the list of the others yet when `connect` returns.
    public var listIsLate = false
    /// Thrown by the next joins.
    public var joinErrors: [LiveKitError] = []
    public var engineRuns = false
    /// How long a publish takes, and each call that waits for the engine.
    public var publishTime: UInt64 = 2_000_000
    public var engineTime: TimeInterval = 0
    /// The real engine's rules, when a test wants them.
    public var adm: Adm?
    /// What was asked of the engine.
    public var engineCalls: [String] = []
    /// Thrown by the next microphone publishes.
    public var micErrors: [Error] = []
    /// Runs when a microphone publish failed, before the app hears of it.
    public var onMicError: (Room) -> Void = { _ in }
    /// What the phone sent into a room.
    public var onSent: (Room, [String: Any]) -> Void = { _, _ in }
    /// The same as it is, before it is read.
    public var onRaw: (Room, Data) -> Void = { _, _ in }
    /// The phone is in the room.
    public var onJoined: (Room) -> Void = { _ in }
}
public class Room: NSObject, @unchecked Sendable, ObservableObject {
    private let lock = NSLock()
    private let queue = DispatchQueue(label: "lk.delegates")
    private var delegates: [() -> RoomDelegate?] = []
    private var state = ConnectionState.disconnected
    private var others: [Participant.Identity: RemoteParticipant] = [:]
    public private(set) var labSent: [[String: Any]] = []
    public private(set) var labMic: [Bool] = []
    public private(set) var labIsPublished = false
    public private(set) var labAttempts = 10
    private var hasPublication = false
    public init(delegate: RoomDelegate? = nil, connectOptions: ConnectOptions? = nil, roomOptions: RoomOptions? = nil) {
        super.init()
        labAttempts = connectOptions?.reconnectAttempts ?? 10
        if let delegate { add(delegate: delegate) }
        Lab.shared.rooms.append(self)
    }
    public var connectionState: ConnectionState { lock.withLock { state } }
    public var remoteParticipants: [Participant.Identity: RemoteParticipant] { lock.withLock { others } }
    public lazy var localParticipant: LocalParticipant = { let p = LocalParticipant("phone"); p.room = self; return p }()
    public func add(delegate: RoomDelegate) { delegates.append { [weak delegate] in delegate } }
    private func tell(_ what: @escaping @Sendable (RoomDelegate) -> Void) {
        queue.async { [self] in for d in delegates { if let d = d() { what(d) } } }
    }
    private func become(_ s: ConnectionState) {
        let old = lock.withLock { let old = state; state = s; return old }
        if s != old { tell { $0.room(self, didUpdateConnectionState: s, from: old) } }
    }
    public func connect(url: String, token: String, connectOptions: ConnectOptions? = nil, roomOptions: RoomOptions? = nil) async throws {
        Lab.shared.urls[ObjectIdentifier(self)] = url
        become(.connecting)
        if !Lab.shared.joinErrors.isEmpty {
            let e = Lab.shared.joinErrors.removeFirst()
            become(.disconnected)
            throw e
        }
        if !Lab.shared.listIsLate { labFillList() }
        become(.connected)
        if !Lab.shared.there.isEmpty { Lab.shared.adm?.playout() }
        Lab.shared.onJoined(self)
    }
    public func disconnect() async { if connectionState != .disconnected { labSoundEnds(); become(.disconnected) } }

    // MARK: the test's side
    func labTake(_ data: Data) {
        let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        lock.withLock { labSent.append(m) }
        Lab.shared.onRaw(self, data)
        Lab.shared.onSent(self, m)
    }
    private var labRunner: Task<Void, Never>?
    public private(set) var labHasPublication = false
    /// As `_publishSerialRunner`: one after the other, in the order of the calls. A first publish tells the delegate.
    func labMicrophone(_ on: Bool) async throws {
        let before = lock.withLock { let b = labRunner; return b }
        let mine = Task { () -> Error? in
            await before?.value
            lock.withLock { labMic.append(on) }
            if Lab.shared.adm == nil, lock.withLock({ on ? labIsPublished : !labHasPublication }) { return nil }
            try? await Task.sleep(nanoseconds: Lab.shared.publishTime)
            if let adm = Lab.shared.adm { do { try await labMicrophone(on, adm); return nil } catch { return error } }
            if on, !Lab.shared.micErrors.isEmpty {
                let e = Lab.shared.micErrors.removeFirst()
                if (e as? LiveKitError)?.type == .audioEngine { Lab.shared.engineRuns = false }
                Lab.shared.onMicError(self)
                return e
            }
            if connectionState != .connected { return LiveKitError(.invalidState) }
            if on { Lab.shared.engineRuns = true }
            let new = lock.withLock { let n = on && !labHasPublication; if on { labHasPublication = true }; labIsPublished = on; return n }
            if new { tell { $0.room(self, participant: self.localParticipant, didPublishTrack: LocalTrackPublication()) } }
            return nil
        }
        lock.withLock { labRunner = Task { _ = await mine.value } }
        if let e = await mine.value { throw e }
    }
    /// LocalParticipant.set(source:enabled:) and _publish of 2.20.0.
    private func labMicrophone(_ on: Bool, _ adm: Adm) async throws {
        if lock.withLock({ hasPublication }) { adm.mute(!on); return lock.withLock { labIsPublished = on } }
        guard on else { return }
        guard adm.startLocalRecording() == 0 else { throw LiveKitError(.audioEngine) }
        // frames are waited for only while input is available
        if adm.state.available, !adm.isHeard { _ = adm.stopRecording(); throw LiveKitError(.timedOut) }
        lock.withLock { hasPublication = true; labIsPublished = true }
    }
    private func labSoundEnds() { lock.withLock { hasPublication = false }; if let a = Lab.shared.adm { _ = a.stopRecording(); a.stopPlayout() } }
    /// The answer to a join says who is there. The delegate is told nothing of them.
    public func labFillList() {
        lock.withLock { for n in Lab.shared.there { others[Participant.Identity(from: n)] = RemoteParticipant(n) } }
    }
    public func labComes(_ name: String) {
        let p = RemoteParticipant(name)
        lock.withLock { others[p.identity!] = p }
        tell { $0.room(self, participantDidConnect: p) }
    }
    /// A participant that leaves is out of the list before the delegate hears of it.
    public func labLeaves(_ name: String) {
        guard let p = lock.withLock({ others.removeValue(forKey: Participant.Identity(from: name)) }) else { return }
        tell { $0.room(self, participantDidDisconnect: p) }
    }
    /// Data of somebody the room does not know yet comes from nobody.
    public func labSaysRaw(_ name: String, _ data: Data) {
        let p = remoteParticipants[Participant.Identity(from: name)]
        tell { $0.room(self, participant: p, didReceiveData: data, forTopic: "", encryptionType: .none) }
    }
    public func labSays(_ name: String, _ json: String) {
        let p = remoteParticipants[Participant.Identity(from: name)]
        tell { $0.room(self, participant: p, didReceiveData: Data(json.utf8), forTopic: "", encryptionType: .none) }
    }
    public func labQuickReconnect(_ meanwhile: () -> Void = {}) {
        tell { $0.room(self, didStartReconnectWithMode: .quick) }
        meanwhile()
        tell { $0.room(self, didCompleteReconnectWithMode: .quick) }
    }
    /// As in 2.20.0: everybody is reported as gone while still in the list (`emptiedFirst`: the app looks after that), then the
    /// list is emptied, and filled again by the new join without a word.
    /// No microphone is published.
    public func labRollback() { lock.withLock { labIsPublished = false; labHasPublication = false } }
    public func labStartsReconnect() { tell { $0.room(self, didStartReconnectWithMode: .quick) } }
    public func labRepublishes() { lock.withLock { labIsPublished = true; labHasPublication = true }; Lab.shared.engineRuns = true; tell { $0.room(self, participant: self.localParticipant, didPublishTrack: LocalTrackPublication()) } }
    public func labFullReconnect(emptiedFirst: Bool, meanwhile: () async -> Void) async {
        tell { $0.room(self, didStartReconnectWithMode: .quick) }
        become(.reconnecting)
        let all = lock.withLock { labIsPublished = false; labHasPublication = false; return Array(others.values) }
        for p in all { tell { $0.room(self, participantDidDisconnect: p) } }
        if !emptiedFirst { try? await Task.sleep(nanoseconds: 20_000_000) }
        lock.withLock { others = [:] }
        await meanwhile()
        if !Lab.shared.listIsLate { labFillList() }
        become(.connected)
        tell { $0.room(self, didCompleteReconnectWithMode: .full) }
    }
    public func labDrops(_ e: LiveKitError) {
        lock.withLock { others = [:]; labIsPublished = false; labHasPublication = false }
        labSoundEnds()
        become(.disconnected)
        tell { $0.room(self, didDisconnectWithError: e) }
    }
}
public class LKAudioBuffer: NSObject {
    public var channels: Int { 0 }
    public var frames: Int { 0 }
    public func rawBuffer(forChannel channel: Int) -> UnsafeMutablePointer<Float> { fatalError() }
}
public protocol AudioCustomProcessingDelegate: AnyObject, Sendable {
    func audioProcessingInitialize(sampleRate sampleRateHz: Int, channels: Int)
    func audioProcessingProcess(audioBuffer: LKAudioBuffer)
    func audioProcessingRelease()
}
public final class AudioCaptureOptions: NSObject, Sendable { public static let noProcessing = AudioCaptureOptions() }
public final class MixerEngineObserver: @unchecked Sendable { public func capture(appAudio inputBuffer: AVAudioPCMBuffer) {} }
public final class AudioSessionEngineObserver: @unchecked Sendable { public var isAutomaticConfigurationEnabled = true }
public struct AudioEngineAvailability: Sendable {
    public static let `default` = AudioEngineAvailability(isInputAvailable: true, isOutputAvailable: true)
    public static let none = AudioEngineAvailability(isInputAvailable: false, isOutputAvailable: false)
    public let isInputAvailable: Bool
    public let isOutputAvailable: Bool
    public init(isInputAvailable: Bool, isOutputAvailable: Bool) { self.isInputAvailable = isInputAvailable; self.isOutputAvailable = isOutputAvailable }
}
public class AudioManager: @unchecked Sendable {
    public let audioSession = AudioSessionEngineObserver()
    public let mixer = MixerEngineObserver()
    public func setManualRenderingMode(_ enabled: Bool) throws {}
    public var isEngineRunning: Bool { Lab.shared.adm?.runs ?? Lab.shared.engineRuns }
    public func stopLocalRecording() throws { Thread.sleep(forTimeInterval: Lab.shared.engineTime); if let a = Lab.shared.adm { if a.stopRecording() != 0 { throw LiveKitError(.audioEngine) }; return }; Lab.shared.engineCalls.append("stop recording") }
    public func setEngineAvailability(_ a: AudioEngineAvailability) throws {
        Thread.sleep(forTimeInterval: Lab.shared.engineTime)
        if let adm = Lab.shared.adm {
            if adm.available(a.isOutputAvailable) != 0 { throw LiveKitError(.audioEngine) }
            return
        }
        Lab.shared.engineCalls.append(a.isOutputAvailable ? "available" : "not available")
        Lab.shared.engineRuns = a.isOutputAvailable
    }
    public static let shared = AudioManager()
    public var engineAvailability: AudioEngineAvailability { (Lab.shared.adm?.state.available ?? true) ? .default : .none }
    public var capturePostProcessingDelegate: AudioCustomProcessingDelegate?
    public func add(localAudioRenderer delegate: AudioRenderer) {}
    public func remove(localAudioRenderer delegate: AudioRenderer) {}
}
public protocol RoomDelegate: AnyObject, Sendable {
    func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState, from oldConnectionState: ConnectionState)
    func room(_ room: Room, didStartReconnectWithMode reconnectMode: ReconnectMode)
    func room(_ room: Room, didCompleteReconnectWithMode reconnectMode: ReconnectMode)
    func room(_ room: Room, didUpdateReconnectMode reconnectMode: ReconnectMode)
    func room(_ room: Room, didDisconnectWithError error: LiveKitError?)
    func room(_ room: Room, participantDidConnect participant: RemoteParticipant)
    func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant)
    func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication)
    func room(_ room: Room, participant: RemoteParticipant, didPublishTrack publication: RemoteTrackPublication)
    func room(_ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication)
    func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication)
    func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication)
    func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType)
    func room(_ room: Room, trackPublication: TrackPublication, didUpdateE2EEState state: E2EEState)
}
public extension RoomDelegate {
    func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState, from oldConnectionState: ConnectionState) {}
    func room(_ room: Room, didStartReconnectWithMode reconnectMode: ReconnectMode) {}
    func room(_ room: Room, didCompleteReconnectWithMode reconnectMode: ReconnectMode) {}
    func room(_ room: Room, didUpdateReconnectMode reconnectMode: ReconnectMode) {}
    func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {}
    func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {}
    func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {}
    func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication) {}
    func room(_ room: Room, participant: RemoteParticipant, didPublishTrack publication: RemoteTrackPublication) {}
    func room(_ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication) {}
    func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {}
    func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication) {}
    func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType) {}
    func room(_ room: Room, trackPublication: TrackPublication, didUpdateE2EEState state: E2EEState) {}
}
