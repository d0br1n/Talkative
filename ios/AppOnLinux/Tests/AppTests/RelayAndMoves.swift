import AVFoundation
import XCTest
import LiveKit
import TalkativeCore
@testable import App

func setupJSON(_ connection: String, _ extra: String = "") -> String {
    #"{"t":"setup","voice":"p","voices":[{"id":"p","name":"P"}],"speech":"m","speeches":[{"id":"m","name":"M"}],"harnesses":[],"connection":"\#(connection)","version":"0.7.0","notes":[]\#(extra)}"#
}

/// As `Computer`, with the envelope of a relay.
@MainActor final class Sealed {
    let end: SealedEnd
    let name: String
    var audio = true
    var here = true
    var got: [[String: Any]] = []
    var last = ""
    /// Extra for the answer to hello.
    var onHello: (Room) -> Void = { _ in }
    var onSetup: (Room, [String: Any]) -> Void = { _, _ in }
    init(_ name: String, key: Data) { self.name = name; end = SealedEnd(key: key, side: .computer)! }
    var kinds: [String] { got.compactMap { $0["t"] as? String } }
    func say(_ r: Room, _ json: String) { if let d = end.seal(Data(json.utf8)) { r.labSaysRaw(name, d) } }
    func status(_ r: Room, force: Bool = false) {
        let s = #"{"t":"status","agent":"ready","thinking":false,"jobs":0,"audio":\#(audio)}"#
        if !force, s == last { return }
        last = s; say(r, s)
    }
    func all(_ r: Room) { status(r, force: true); say(r, #"{"t":"settings","verbosity":"normal","model":"opus","effort":"high"}"#) }
    func hear(_ r: Room, _ data: Data) {
        guard here else { return }
        let x = end.receive(data)
        if let reply = x.reply { r.labSaysRaw(name, reply) }
        if x.opened { all(r) }
        guard let t = x.text, let m = (try? JSONSerialization.jsonObject(with: t)) as? [String: Any] else { return }
        got.append(m)
        switch m["t"] as? String {
        case "hello": all(r); onHello(r)
        case "audio": audio = m["on"] as! Bool; status(r)
        case "said": say(r, #"{"t":"heard","text":"\#(m["text"]!)"}"#)
        case "setup": onSetup(r, m)
        default: break
        }
    }
}

@MainActor final class RelayAndMoves: AppCase {
    // MARK: unpairing in an empty room
    func testUnpairAfterTheComputerUnpaired() async {
        pair(); await listening()
        room.labSays("voice-1", setupJSON("tailscale"))
        await until("setup") { model.state.computer.inForce != nil }
        // `talkative unpair` on the computer
        room.labSays("voice-1", #"{"t":"error","text":"This iPhone was unpaired on the computer."}"#)
        await settle()
        voice.here = false; room.labLeaves("voice-1")
        await settle()
        XCTAssertEqual(status, "Connecting")
        let t0 = Date()
        model.unpair()
        await settle()
        model.unpair() // tapped again
        while model.credentials != nil, Date().timeIntervalSince(t0) < 9 { try? await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertNil(model.credentials)
        XCTAssertLessThan(Date().timeIntervalSince(t0), 1, "nobody is there to wait for")
        XCTAssertFalse(model.stillPairedThere)
    }

    // MARK: a 0.7.0 voice whose library knows the phone late: it keeps the hello, and drops mic and audio
    func testOldVoiceThatDropsTheChoice() async {
        pair(); await listening()
        model.send(.audio(on: false))
        await until("voice") { !voice.audio }
        await settle()
        let new = Computer("voice-2")
        start(new)
        Lab.shared.onJoined = { _ in }
        var known = false
        var hello = false
        Lab.shared.onSent = { r, m in DispatchQueue.main.async { MainActor.assumeIsolated {
            if known { return new.hear(r, m) }
            if m["t"] as? String == "hello" { hello = true }
        } } }
        room.labDrops(LiveKitError(.network))
        await until("rejoin") { Lab.shared.rooms.count == 2 && sent.contains("audio") }
        await settle()
        known = true
        new.phoneJoined(room)
        if hello { new.hear(room, ["t": "hello", "protocol": 3]) }
        await settle()
        XCTAssertFalse(model.state.audio); XCTAssertFalse(new.audio, "it is told once more")
    }

    // MARK: by a relay
    static let key = Data(0..<32)
    var computer: Sealed!
    func relay(_ c: Sealed) {
        computer = c
        Lab.shared.there = [c.name]
        Lab.shared.onSent = { _, _ in }
        Lab.shared.onJoined = { _ in }
        Lab.shared.onRaw = { r, d in DispatchQueue.main.async { MainActor.assumeIsolated { self.computer?.hear(r, d) } } }
    }
    func pairByRelay() { model.enter(Credentials(pairURL: URL(string: "wss://x.livekit.cloud")!, livekitURL: "wss://x.livekit.cloud", token: "t", pairKey: Self.key)) }

    func testRelay() async {
        relay(Sealed("voice-1", key: Self.key))
        pairByRelay()
        await until("Listening") { status == "Listening" && room.labIsPublished && computer.kinds.contains("audio") }
        await settle()
        XCTAssertTrue(computer.kinds.contains("log"))
        model.send(.audio(on: false))
        await until("off") { !computer.audio }
        await settle()
        computer.here = false
        room.labLeaves("voice-1")
        await settle()
        XCTAssertEqual(status, "Reconnecting")
        XCTAssertNotNil(model.state.settings)
        model.say("lost"); await settle()
        XCTAssertEqual(model.state.unsent, 1)
        model.setActive(false); model.setActive(true)
        await settle()
        XCTAssertEqual(Lab.shared.rooms.count, 1, "nothing waits for a retry")
        relay(Sealed("voice-2", key: Self.key))
        room.labComes("voice-2")
        await until("back") { status == "Listening" && computer.kinds.contains("audio") }
        await settle()
        XCTAssertFalse(model.state.audio); XCTAssertFalse(computer.audio)
        model.say("now"); await until("heard") { model.state.lastHeard == "now" }
        XCTAssertEqual(Lab.shared.rooms.count, 1)
    }

    func testRelayListLate() async {
        relay(Sealed("voice-1", key: Self.key))
        Lab.shared.listIsLate = true
        pairByRelay()
        await until("Listening") { status == "Listening" && computer.kinds.contains("audio") }
        model.say("now"); await until("heard") { model.state.lastHeard == "now" }
        await settle()
        XCTAssertEqual(status, "Listening")
    }

    // MARK: moving

    private func moves(toRelay: Bool, oldLeavesFirst: Bool, idInAnswer: Bool) async {
        let label = "\(toRelay) \(oldLeavesFirst) \(idInAnswer)"
        try? await setUp()
        let old = voice!
        let sealed = Sealed(toRelay ? "voice-9" : "voice-1", key: Self.key)
        func isRelay(_ r: Room) -> Bool { Lab.shared.urls[ObjectIdentifier(r)]?.hasPrefix("wss") ?? false }
        let direct = toRelay ? old : Computer("voice-9")
        if !toRelay { voice = direct }
        computer = sealed
        Lab.shared.there = ["voice-1"]
        var move: (Room, String) -> Void = { _, _ in }
        var id = ""
        var answered = false
        let first: () -> Room = { Lab.shared.rooms[0] }
        func answer(_ r: Room) {
            if answered { return }
            answered = true
            // the computer has the audio choice whatever the way: it is one conversation
            if toRelay { sealed.audio = old.audio } else { direct.audio = sealed.audio }
            if oldLeavesFirst { first().labLeaves("voice-1") }
            Task { @MainActor in
                if oldLeavesFirst { try? await Task.sleep(nanoseconds: 30_000_000) }
                let s = setupJSON(toRelay ? "relay" : "tailscale", idInAnswer ? #","id":"\#(id)""# : "")
                if toRelay { sealed.say(r, s) } else { r.labSays("voice-9", s) }
                if !oldLeavesFirst { try? await Task.sleep(nanoseconds: 30_000_000); first().labLeaves("voice-1") }
            }
        }
        Lab.shared.onSent = { r, m in DispatchQueue.main.async { MainActor.assumeIsolated {
            guard !isRelay(r) else { return }
            direct.hear(r, m)
            if m["t"] as? String == "setup", m["connection"] != nil { move(r, m["id"] as! String) }
            if !toRelay, m["t"] as? String == "hello" { answer(r) }
        } } }
        Lab.shared.onJoined = { r in DispatchQueue.main.async { MainActor.assumeIsolated { if !isRelay(r) { direct.phoneJoined(r) } } } }
        Lab.shared.onRaw = { r, d in DispatchQueue.main.async { MainActor.assumeIsolated { if isRelay(r) { sealed.hear(r, d) } } } }
        sealed.onHello = { r in if toRelay { answer(r) } }
        move = { r, i in
            id = i; Lab.shared.there = ["voice-9"]
            r.labSays("voice-1", #"{"t":"move","id":"\#(i)","to":"relay","address":"wss://x.livekit.cloud","room":"r","token":"t2","key":"\#(Self.key.base64EncodedString())"}"#)
        }
        sealed.onSetup = { r, m in
            guard m["connection"] != nil else { return }
            id = m["id"] as! String; Lab.shared.there = ["voice-9"]
            sealed.say(r, #"{"t":"move","id":"\#(id)","to":"tailscale","address":"ws://100.64.0.1:7880","room":"r","token":"t2"}"#)
        }
        if toRelay { pair() } else { pairByRelay() }
        await until("Listening \(label)") { status == "Listening" && room.labIsPublished }
        await settle()
        if toRelay { room.labSays("voice-1", setupJSON("tailscale")) } else { sealed.say(room, setupJSON("relay")) }
        await until("setup") { model.state.computer.inForce != nil }
        model.send(.audio(on: false)); await settle()
        model.set(SetupChange(connection: toRelay ? .relay : .tailscale))
        await until("moved \(label)", for: 5) { Lab.shared.rooms.count == 2 && model.credentials?.isRelay == toRelay }
        await until("back \(label)") { status == "Listening" && model.state.settings != nil && room.labIsPublished }
        await settle(); await settle()
        XCTAssertEqual(status, "Listening", label)
        XCTAssertFalse(model.state.audio, label)
        XCTAssertFalse(toRelay ? sealed.audio : direct.audio, label)
        XCTAssertFalse(model.state.computer.isSaving(.connection), label)
        XCTAssertNil(model.state.computer.refusal(.connection), label)
        XCTAssertTrue(model.state.mic, label)
        model.say("hi"); await until("heard \(label)") { model.state.lastHeard == "hi" }
        XCTAssertEqual(model.state.unsent, 0, label)
        model.leave()
    }
    func testMoves() async {
        for toRelay in [true, false] { for first in [true, false] { for id in [true, false] { await moves(toRelay: toRelay, oldLeavesFirst: first, idInAnswer: id) } } }
    }
}
