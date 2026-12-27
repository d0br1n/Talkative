import AVFoundation
import XCTest
import LiveKit
import TalkativeCore
@testable import App

/// The voice side as of 0.7.0, as far as the phone can tell: what it says when the phone joins and when it says hello.
@MainActor final class Computer {
    let name: String
    var audio = true
    var here = true
    var got: [[String: Any]] = []
    var answersHello = true
    private var last = ""

    init(_ name: String) { self.name = name }

    var kinds: [String] { got.compactMap { $0["t"] as? String } }
    func all(_ t: String, _ key: String) -> [Any] { got.filter { $0["t"] as? String == t }.compactMap { $0[key] } }

    func status(_ r: Room, force: Bool = false) {
        let s = #"{"t":"status","agent":"ready","thinking":false,"jobs":0,"audio":\#(audio)}"#
        if !force, s == last { return }
        last = s
        r.labSays(name, s)
    }
    func phoneJoined(_ r: Room) {
        guard here else { return }
        status(r, force: true)
        r.labSays(name, #"{"t":"settings","verbosity":"normal","model":"opus","effort":"high"}"#)
    }
    func hear(_ r: Room, _ m: [String: Any]) {
        guard here else { return }
        got.append(m)
        switch m["t"] as? String {
        case "hello": if answersHello { phoneJoined(r) }
        case "audio": audio = m["on"] as! Bool; status(r)
        case "said": r.labSays(name, #"{"t":"heard","text":"\#(m["text"]!)"}"#)
        default: break
        }
    }
}

@MainActor class AppCase: XCTestCase {
    var model: AppModel!
    var voice: Computer!
    var session: AVAudioSession { AVAudioSession.sharedInstance() }

    override func setUp() async throws {
        Lab.shared = Lab()
        session.labRefusals = 0
        session.labTries = 0
        model = AppModel()
        start(Computer("voice-1"))
    }

    override func tearDown() async throws { model.leave(); model = nil; voice = nil; Lab.shared = Lab() }

    /// This voice side is the one that runs, and is in the room before the phone.
    func start(_ v: Computer) {
        voice = v
        Lab.shared.there = [v.name]
        Lab.shared.onSent = { r, m in DispatchQueue.main.async { MainActor.assumeIsolated { self.voice?.hear(r, m) } } }
        Lab.shared.onJoined = { r in DispatchQueue.main.async { MainActor.assumeIsolated { self.voice?.phoneJoined(r) } } }
    }
    func nobody() { voice.here = false; Lab.shared.there = [] }

    var room: Room { Lab.shared.rooms.last! }
    var status: String { StatusLine(model.state, speaking: false).title }
    var sent: [String] { room.labSent.compactMap { $0["t"] as? String } }

    func pair() { model.enter(Credentials(pairURL: URL(string: "http://100.64.0.1:7890/pair")!, livekitURL: "ws://100.64.0.1:7880", token: "t")) }

    func until(_ what: String, for s: Double = 3, line: UInt = #line, _ c: () -> Bool) async {
        let end = Date().addingTimeInterval(s)
        while !c() {
            if Date() > end { return XCTFail("never: \(what); \(status), mic \(model.state.mic), audio \(model.state.audio)", line: line) }
            try? await Task.sleep(nanoseconds: 2_000_000)
        }
    }
    /// All that is under way has arrived.
    func settle() async { try? await Task.sleep(nanoseconds: 60_000_000) }

    func listening(line: UInt = #line) async {
        await until("Listening", line: line) { status == "Listening" && room.labIsPublished && model.state.settings != nil && voice.kinds.contains("audio") }
        await settle()
    }
}
