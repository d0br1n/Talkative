import AVFoundation
import LiveKit
import TalkativeCore
import XCTest

/// The phone's end, as the app has it, against the computer's own code in another process. It pairs with a link as a
/// QR code holds it, or joins with what it is given. `scripts/relay-interop.ts` starts it, and looks at what the
/// others in the room heard.
final class InteropTests: XCTestCase {
    private struct Given: Decodable {
        /// `open`: all goes well. `shut`: the pair key is a wrong one. `deaf`: only the keys for sound are. `liar`: the
        /// relay says that no track is encrypted. `naked`: the same, and nothing guards the microphone.
        let expect: String
        let link: String?
        let address, token, key: String?
    }

    /// What each one plays, in hertz: whole waves in ten milliseconds.
    private static let phone = 500.0, computer = 800.0, guest = 1300.0

    @MainActor
    func testTheRelaysRoom() async throws {
        guard let text = ProcessInfo.processInfo.environment["RELAY_INTEROP"] else { throw XCTSkip("scripts/relay-interop.ts starts this") }
        let given = try JSONDecoder().decode(Given.self, from: Data(text.utf8))
        // no microphone and no loudspeaker: the test gives the sound itself
        try AudioManager.shared.setManualRenderingMode(true)

        let end: Phone
        if let link = given.link {
            let grant = try await RelayPairing(XCTUnwrap(RelayOffer(link))).run()
            end = try Phone(address: grant.address, token: grant.token, key: grant.key)
        } else {
            end = try Phone(address: XCTUnwrap(given.address), token: XCTUnwrap(given.token), key: XCTUnwrap(given.key.flatMap { Data(base64Encoded: $0) }))
        }
        RelayRoom.guardMicrophone(with: given.expect == "naked" ? nil : end.relay.sound)
        // it sounds before the microphone is published: the first moment is the one that could get out unencrypted
        let tone = Task.detached { await Tone.play(InteropTests.phone) }
        defer { tone.cancel() }
        try await end.join()

        if given.expect == "shut" {
            try await Task.sleep(nanoseconds: 10_000_000_000)
            XCTAssertFalse(end.relay.isOpen)
            XCTAssertFalse(end.relay.sound.isOpen, "the microphone must stay silent")
            XCTAssertEqual(end.messages, [])
            XCTAssertEqual(end.ear.count(of: InteropTests.computer), 0)
        } else if given.expect == "liar" || given.expect == "naked" {
            let opened = await wait(20) { end.relay.isOpen && !end.messages.isEmpty }
            XCTAssertTrue(opened, "the envelope does not depend on what the relay says")
            try await Task.sleep(nanoseconds: 8_000_000_000)
            XCTAssertFalse(end.relay.sound.isOpen, "the microphone must stay silent")
            XCTAssertEqual(end.ear.count(of: InteropTests.computer), 0, "a track that is said to be unencrypted is not listened to")
        } else {
            let opened = await wait(20) { end.relay.isOpen && !end.messages.isEmpty }
            XCTAssertTrue(opened, "the envelope opens and carries a message")
            let ready = await wait(20) { end.relay.sound.isOpen }
            XCTAssertTrue(ready, "LiveKit reports that the phone's own track is encrypted")
            XCTAssertEqual(end.messages.first, #"{"t":"narration","text":"from the computer"}"#)
            if given.expect == "open" {
                let heard = await wait(20) { end.ear.count(of: InteropTests.computer) >= 100 }
                XCTAssertTrue(heard, "the computer's sound arrives: \(end.ear.report)")
                XCTAssertTrue(end.states.contains(.ok), "LiveKit reports that the computer's track is encrypted: \(end.states.map(\.rawValue))")
                XCTAssertEqual(end.volume, 1)
            } else {
                try await Task.sleep(nanoseconds: 8_000_000_000)
                XCTAssertEqual(end.ear.count(of: InteropTests.computer), 0, end.ear.report)
                XCTAssertNotEqual(end.volume, 1, "what cannot be decrypted is not played")
            }
            // the computer has to hear the phone as well
            try await Task.sleep(nanoseconds: 4_000_000_000)
        }
        XCTAssertEqual(end.ear.count(of: InteropTests.guest), 0, "somebody without the key is not heard: \(end.ear.report)")
        XCTAssertFalse(end.messages.contains { $0.contains("guest") })
        await end.leave()
    }

    @MainActor
    private func wait(_ seconds: Double, for done: @MainActor () -> Bool) async -> Bool {
        let until = Date().addingTimeInterval(seconds)
        while Date() < until {
            if done() { return true }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return done()
    }
}

/// `RoomController` in small: it hands what LiveKit reports to the app's `RelayRoom`.
@MainActor
private final class Phone {
    let relay: RelayRoom
    let ear = Ear()
    private(set) var messages: [String] = []
    /// What LiveKit said of the encryption of the tracks of others.
    private(set) var states: [E2EEState] = []
    private(set) var volume: Double?

    private let events: Events
    private let address, token: String
    private var sending: Task<Void, Never>?
    private var track: RemoteAudioTrack?

    init(address: String, token: String, key: Data) throws {
        let events = Events()
        self.events = events
        self.address = address
        self.token = token
        relay = try XCTUnwrap(RelayRoom(key: key, delegate: events))
        events.owner = self
        relay.send = { [weak self] in self?.send($0) }
        relay.onMessage = { [weak self] in self?.messages.append(String(decoding: $0, as: UTF8.self)) }
        relay.onOpened = { [weak self] in
            guard let self, let hello = self.relay.seal(Data(#"{"t":"hello","protocol":3}"#.utf8)), let said = self.relay.seal(Data(#"{"t":"said","text":"from the phone"}"#.utf8)) else { return }
            self.send(hello)
            self.send(said)
        }
    }

    func join() async throws {
        try await relay.room.connect(url: address, token: token)
        // a pure tone is what noise suppression takes for noise
        try await relay.room.localParticipant.setMicrophone(enabled: true, captureOptions: .noProcessing)
        relay.joined()
    }

    func leave() async {
        volume = nil
        relay.end()
        await relay.room.disconnect()
    }

    private func send(_ packet: Data) {
        let before = sending
        let to = relay.room.localParticipant
        sending = Task {
            await before?.value
            do { try await to.publish(data: packet, options: DataPublishOptions(reliable: true)) } catch { XCTFail("send: \(error)") }
        }
    }

    fileprivate func received(_ data: Data, from identity: String?) { relay.received(data, from: identity) }
    fileprivate func cameOrLeft(_ identity: String?, left: Bool) { left ? relay.left(identity) : relay.somebodyJoined() }
    fileprivate func published() { relay.trackAppeared() }
    fileprivate func subscribed(_ t: RemoteAudioTrack) {
        track = t
        t.add(audioRenderer: ear)
    }
    fileprivate func reported(_ state: E2EEState) {
        states.append(state)
        volume = track?.volume
    }
}

/// Hops what LiveKit reports to the main queue, in its order.
private final class Events: NSObject, RoomDelegate, @unchecked Sendable {
    weak var owner: Phone?

    private func onMain(_ body: @escaping @MainActor (Phone) -> Void) {
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated { if let owner = self?.owner { body(owner) } }
        }
    }

    func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType) {
        let identity = participant?.identity?.stringValue
        onMain { $0.received(data, from: identity) }
    }
    func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        let identity = participant.identity?.stringValue
        onMain { $0.cameOrLeft(identity, left: false) }
    }
    func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        let identity = participant.identity?.stringValue
        onMain { $0.cameOrLeft(identity, left: true) }
    }
    func room(_ room: Room, participant: RemoteParticipant, didPublishTrack publication: RemoteTrackPublication) {
        onMain { $0.published() }
    }
    func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        guard let track = publication.track as? RemoteAudioTrack else { return }
        onMain { $0.subscribed(track) }
    }
    func room(_ room: Room, trackPublication: TrackPublication, didUpdateE2EEState state: E2EEState) {
        guard trackPublication is RemoteTrackPublication else { return }
        onMain { $0.reported(state) }
    }
}

/// Counts the pieces of ten milliseconds in which one tone is nearly all there is.
private final class Ear: NSObject, AudioRenderer, @unchecked Sendable {
    private let lock = NSLock()
    private var heard: [Double: Int] = [:]
    private var pieces = 0
    private var loud = 0

    func count(of tone: Double) -> Int { lock.withLock { heard[tone] ?? 0 } }
    var report: String { lock.withLock { "\(pieces) pieces, \(loud) of them loud, tones \(heard)" } }

    func render(pcmBuffer b: AVAudioPCMBuffer) {
        let frames = Int(b.frameLength), step = b.stride, rate = b.format.sampleRate
        var samples: [Double] = []
        if let d = b.floatChannelData { samples = (0..<frames).map { Double(d[0][$0 * step]) } }
        else if let d = b.int16ChannelData { samples = (0..<frames).map { Double(d[0][$0 * step]) / 32768 } }
        let piece = Int(rate / 100)
        guard piece > 0 else { return }
        for start in stride(from: 0, to: samples.count - piece + 1, by: piece) { listen(Array(samples[start..<start + piece]), rate) }
    }

    private func listen(_ s: [Double], _ rate: Double) {
        let energy = s.reduce(0) { $0 + $1 * $1 }
        let tones: [Double] = energy / Double(s.count) < 0.0005 ? [] : [500.0, 800, 1300].filter { tone in
            var re = 0.0, im = 0.0
            for (i, x) in s.enumerated() {
                let w = 2 * Double.pi * tone * Double(i) / rate
                re += x * cos(w); im += x * sin(w)
            }
            return 2 * (re * re + im * im) / (Double(s.count) * energy) > 0.8
        }
        lock.withLock {
            pieces += 1
            if energy / Double(s.count) >= 0.0005 { loud += 1 }
            for t in tones { heard[t, default: 0] += 1 }
        }
    }
}

private enum Tone {
    /// Into the microphone's place, in real time, until it is cancelled. Before the microphone is there it goes nowhere.
    static func play(_ hertz: Double) async {
        let rate = 48_000.0, frames = 480
        guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else { return }
        var at = 0
        let began = Date()
        while !Task.isCancelled {
            // a little ahead of the clock, so that it has no gaps
            while Double(at) / rate < Date().timeIntervalSince(began) + 0.1 {
                guard let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)), let out = b.floatChannelData else { return }
                b.frameLength = AVAudioFrameCount(frames)
                for i in 0..<frames { out[0][i] = Float(0.3 * sin(2 * Double.pi * hertz * Double(at + i) / rate)) }
                at += frames
                AudioManager.shared.mixer.capture(appAudio: b)
            }
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }
}
