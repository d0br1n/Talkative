import Combine
import Foundation
import TalkativeCore

private let barCount = 14

/// Everything the screens read and every action they take.
@MainActor
final class AppModel: ObservableObject {
    @Published private(set) var state = ConversationState()
    @Published private(set) var credentials: Credentials? = nil
    // The levels change ~30 times a second each. They are not published, so they never redraw
    // the screens: only the live mark reads them, on its own timeline.
    private(set) var outputBars: [Double] = Array(repeating: 0, count: barCount)
    private(set) var micBars: [Double] = Array(repeating: 0, count: barCount)
    private(set) var outputRMS: Double = 0
    private(set) var micRMS: Double = 0
    /// The agent's voice is to be heard, the short silences between words included.
    @Published private(set) var speaking = false
    @Published private(set) var stop = StopControl()
    /// Approvals whose answer has just arrived, and where they stood: shown a moment longer to say so.
    @Published private(set) var answered: [(card: Approval, at: Int)] = []
    /// The voice side's address from the last pairing (`host` or `host:port`), for the pair
    /// screen to fill in after the pairing expired.
    @Published private(set) var lastAddress = ""
    /// The scanner for a pairing code is open.
    @Published var scanning = false
    /// Unpairing did not reach the computer: the pair screen says what is left to do there.
    @Published private(set) var stillPairedThere = false
    let log: RemoteLog

    private let tokens: TokenStore
    private let pairing: PairingClient
    private let audio: AudioSessionController
    private var room: RoomController
    /// The other way to the computer, while it is tried.
    private var change: WayChange?
    /// The id of the request to forget this phone, until the computer has answered.
    private var unpairing: String?
    /// The owner's mic choice when an interruption began (or their latest during it); nil when
    /// none is in progress.
    private var micBeforeInterruption: Bool?
    /// Tries the microphone again while the phone is locked.
    private var micTask: Task<Void, Never>?
    /// The owner is muted, and only says a phrase to try it out.
    private var mutesAfterTrying = false
    /// The scene is in the foreground and active.
    private var active = true
    /// Ends overdue approvals once a second while any with a deadline is shown and the scene is active.
    private var expiryTask: Task<Void, Never>?
    private var voice = VoiceHold()
    private var stopTask: Task<Void, Never>?
    /// How long a choice or an answer is shown as on its way without the voice's word for it.
    private static let patience: UInt64 = 8_000_000_000
    private static let answerShown: UInt64 = 800_000_000
    /// How long the computer has to keep or delete a voice command.
    private static let commandPatience: UInt64 = 10_000_000_000
    /// The owner has 20 s to begin, which the computer counts and says when they are over. What they begin just before
    /// that still counts, so this waits longer: it is for a computer that says nothing.
    private static let tryOutPatience: UInt64 = 26_000_000_000

    init() {
        let log = RemoteLog()
        let tokens = TokenStore()
        let audio = AudioSessionController(log: log)
        self.log = log
        self.tokens = tokens
        self.audio = audio
        pairing = PairingClient(http: URLSessionTransport())
        room = RoomController(log: log, audio: audio)
        let saved = tokens.load()

        wire()
        #if targetEnvironment(simulator)
        if let demo = Demo.current {
            show(demo)
            return
        }
        #endif
        if let saved {
            credentials = saved
            lastAddress = AppModel.address(of: saved)
            join()
        }
    }

    // MARK: - Actions

    /// Pairs with the voice side and keeps the credentials in the Keychain; `enter` then joins with them. Until the
    /// voice side has agreed, an old pairing goes on as it was.
    func pair(address: String, code: String) async throws -> Credentials {
        let c = try await pairing.pair(address: address, code: code)
        save(c)
        return c
    }

    /// The same by a relay, with what its QR code held.
    func pair(offer: RelayOffer) async throws -> Credentials {
        guard let c = Credentials(try await RelayPairing(offer).run()) else { throw RelayPairingError.refused }
        save(c)
        return c
    }

    func enter(_ c: Credentials) {
        endChange()
        unpairing = nil
        stillPairedThere = false
        keep(c)
        state = ConversationState()
        watchApprovals()
        join()
    }

    private func keep(_ c: Credentials) {
        save(c)
        lastAddress = AppModel.address(of: c)
        credentials = c
    }

    private func save(_ c: Credentials) {
        do {
            try tokens.save(c)
        } catch {
            log.add(.error, "keychain: could not save the pairing: \(error)")
        }
    }

    func join() {
        guard let c = credentials else { return }
        endInterruption()
        room.join(c, mic: state.mic)
        // the room tells only of changes, and a new pairing began with a new state
        dispatch(.connection(room.connection))
    }

    func leave() {
        room.leave()
    }

    /// Forgets the pairing at both ends. The computer first, if it is there: it needs the connection for that.
    func unpair() {
        guard unpairing == nil else { return }
        // without its settings nobody is there to be told
        guard state.connection == .connected, state.settings != nil, let there = state.computer.inForce, !there.isLocked(.unpair) else {
            // over Tailscale the phone alone forgets, as before; by a relay the computer waits for this phone still
            stillPairedThere = credentials?.isRelay ?? false
            return forget()
        }
        let id = set(SetupChange(unpair: true))
        unpairing = id
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: AppModel.unpairPatience)
            guard let self, self.unpairing == id else { return }
            self.stillPairedThere = true
            self.forget()
        }
    }

    /// Leaves, forgets the pairing, and goes back to the pair screen.
    private func forget() {
        unpairing = nil
        endChange()
        room.leave()
        tokens.delete()
        credentials = nil
        lastAddress = ""
        state = ConversationState()
        watchApprovals()
    }

    /// The owner's own action.
    func send(_ m: FromPhone) {
        // Their mic choice during an interruption is the one its end restores.
        if case .mic(let on) = m, micBeforeInterruption != nil {
            micBeforeInterruption = on
            // its end may have passed without the microphone coming back
            if on, endInterruption() { return }
        }
        deliver(m)
    }

    func decide(id: String, allow: Bool) {
        send(.decide(id: id, allow: allow))
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: AppModel.patience)
            self?.dispatch(.answerOver(id: id))
        }
    }

    /// The pending approvals, with those just answered still in their places: nothing may slide under
    /// a finger that is about to tap again.
    var cards: [Approval] {
        var all = state.approvals
        for a in answered where !all.contains(where: { $0.id == a.card.id }) { all.insert(a.card, at: min(a.at, all.count)) }
        return all
    }

    /// Something for stop to end: the agent's work, or its voice.
    var canStop: Bool { state.busy || speaking }

    /// Always sent, whatever the button looks like.
    func stopAgent() {
        if state.connection == .connected, state.agent != .down { stop.tapped(busy: canStop, atRest: state.isAtRest && !speaking, now: Date()) }
        send(.command(.stop))
        guard stopTask == nil else { return }
        stopTask = Task { [weak self] in
            while let self, self.stop.isPending, !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 150_000_000)
                var next = self.stop
                next.tick(busy: self.canStop, now: Date())
                if next != self.stop { self.stop = next }
            }
            self?.stopTask = nil
        }
    }

    /// What the voice bars show, at these levels.
    func barsMode(output: Double, mic: Double) -> VoiceBars.Mode {
        VoiceBars.mode(connected: state.connection == .connected, agent: state.agent, busy: state.busy,
                       waiting: state.waitsForOwner, outputRMS: output, micRMS: mic, micOn: state.mic)
    }

    func say(_ text: String) {
        send(.said(text: text))
    }

    /// Asks the voice side to switch; its next `sessions` shows the result.
    func focus(session id: String) {
        send(.focus(id: id))
    }

    /// Changes the computer's settings. It shows as being saved until the computer has answered.
    @discardableResult
    func set(_ change: SetupChange) -> String {
        let id = UUID().uuidString
        send(.setup(id: id, change))
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: AppModel.setupPatience)
            guard let self else { return }
            // no word on a move either: the way that is known to work stays
            if self.change?.move.id == id { self.endChange() }
            self.dispatch(.setupOver(id: id))
        }
        return id
    }

    /// Keeps or deletes a voice command. What comes of it is in `state.commands`, by its request.
    func changeCommand(_ m: FromPhone, request: String) {
        send(m)
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: AppModel.commandPatience)
            self?.dispatch(.commandOver(request: request))
        }
    }

    /// What the owner says next comes back in `state.tryOut`, under the number this gives, and no agent gets it.
    /// `id` is the command being changed.
    func tryOut(_ phrase: String, id: String?) -> Int? {
        if !state.mic, !endInterruption() {
            // a call or Siri has the microphone: say so, and do not listen to nothing
            dispatch(.sent(.listen(phrase: phrase, id: id)))
            dispatch(.unsent(.listen(phrase: phrase, id: id)))
            return state.tryOut?.number
        }
        let muted = !state.mic
        if muted { send(.mic(on: true)) }
        send(.listen(phrase: phrase, id: id))
        mutesAfterTrying = muted
        muteAgain()
        guard let number = state.tryOut?.number else { return nil }
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: AppModel.tryOutPatience)
            guard let self, self.state.tryOut?.number == number, self.state.tryOut?.isListening == true else { return }
            self.dispatch(.tryOutOver(number: number))
            // whatever the computer's clock says: from here on the agent gets what is said
            self.send(.listen())
        }
        return number
    }

    /// The agent gets the owner's words again.
    func endTryOut() {
        if state.tryOut?.isListening == true { send(.listen()) }
    }

    /// The microphone was on for a try-out only, and that is over.
    private func muteAgain() {
        guard mutesAfterTrying, state.tryOut?.isListening != true else { return }
        mutesAfterTrying = false
        send(.mic(on: false))
    }

    /// The scene's phase, from the root view. In the background the level taps stop posting;
    /// back in the foreground, overdue approvals end, an interruption whose end never came is
    /// treated as ended, and a rejoin waits no longer.
    func setActive(_ on: Bool) {
        guard on != active else { return }
        active = on
        room.setLevelsPosting(on)
        watchApprovals()
        guard on else { return }
        expireApprovals()
        endMicTries()
        // out of the room it has no use for the sound, which another app may be playing
        if state.connection != .left, state.connection != .expired { endInterruption() }
        room.hurry()
    }

    /// Ends an interruption whose end never came. False while something still holds the microphone.
    @discardableResult
    private func endInterruption() -> Bool {
        guard micBeforeInterruption != nil else { return true }
        do {
            try audio.activate()
        } catch {
            // a call still holds the session: keep waiting for the real end
            log.add(.error, "audio session: reactivate failed, still interrupted: \(error.localizedDescription)")
            return false
        }
        log.add(.info, "microphone: back to what the owner chose")
        interruptionEnded()
        return true
    }

    // MARK: - The computer's settings, and the way to it

    /// Loading another voice can take a minute, and so can another way to the computer.
    private static let setupPatience: UInt64 = 150_000_000_000
    private static let unpairPatience: UInt64 = 6_000_000_000

    /// What a message means for the pairing itself. True when that is all there is to it.
    private func aboutPairing(_ m: ToPhone) -> Bool {
        switch m {
        case .token(let token):
            guard let c = credentials?.renewed(token: token), c.isRelay, let end = c.expiresAt, end > Date() else { return true }
            keep(c)
            room.renew(c)
            return true
        case .move(let move):
            // only what the owner has just asked for
            guard state.computer.isSaving(id: move.id), let c = Credentials(move) else {
                log.add(.error, "did not follow the computer to another room")
                return true
            }
            endChange()
            let w = WayChange(move, credentials: c, log: log, audio: audio)
            w.onMoved = { [weak self] m in self?.moved(m) }
            change = w
            w.start()
            return true
        case .setup(_, let id, let error):
            if let id, id == unpairing {
                // the owner wants this phone to forget it either way
                stillPairedThere = error != nil
                forget()
                return true
            }
            // said on the old way: that one stays
            if let id, id == change?.move.id { endChange() }
            return false
        default:
            return false
        }
    }

    /// The computer is on the new way, and said this there. The old room ends, and the new one takes its place.
    private func moved(_ m: ToPhone) {
        guard let w = change else { return }
        change = nil
        room.retire()
        room = w.room
        wire()
        room.setLevelsPosting(active)
        keep(w.credentials)
        dispatch(.connection(room.connection))
        dispatch(.voiceJoined)
        received(m)
        room.settle(mic: state.mic)
    }

    private func endChange() {
        change?.stop()
        change = nil
    }

    // MARK: - Wiring

    private func wire() {
        room.onConnection = { [weak self] c in self?.connectionChanged(c) }
        room.onVoiceJoined = { [weak self] in self?.dispatch(.voiceJoined) }
        room.onVoiceLeft = { [weak self] in self?.dispatch(.voiceLeft) }
        room.onMessage = { [weak self] m in self?.received(m) }
        room.onUnsent = { [weak self] m in self?.dispatch(.unsent(m)) }
        room.onMicFailed = { [weak self] why in
            guard let self else { return }
            // in a pocket nobody sees that it is off: the choice is kept, as in a call
            if why == .notNow, !self.active, self.state.mic, self.micBeforeInterruption == nil {
                self.micBeforeInterruption = true
                self.tryMicrophoneAgain()
            }
            let trying = self.state.tryOut?.isListening == true
            self.dispatch(.sent(.mic(on: false)))
            // the computer has not heard of it, and would take the next words for the phrase
            if trying { self.room.send(.listen()) }
            if why == .denied {
                self.dispatch(.received(.error(text: "Talkative may not use the microphone. Allow it in the Settings app, under Talkative.")))
            }
        }
        room.greeting = { [weak self] in
            guard let self else { return [] }
            return [.mic(on: self.state.mic), .audio(on: self.state.audio)]
        }
        room.onMicLevels = { [weak self] bars, rms in
            self?.micBars = bars
            self?.micRMS = rms
        }
        room.onOutputLevels = { [weak self] bars, rms in
            self?.outputBars = bars
            self?.outputRMS = rms
            self?.heardVoice(rms)
        }
        audio.onInterruptionBegan = { [weak self] in self?.interruptionBegan() }
        audio.onInterruptionEnded = { [weak self] in self?.interruptionEnded() }
        audio.onQuiet = { [weak self] in self?.deliver(.command(.quiet)) }
        audio.micIsOn = { [weak self] in self?.state.mic ?? false }
    }

    private func deliver(_ m: FromPhone) {
        dispatch(.sent(m))
        room.send(m)
        muteAgain()
        guard case .settings = m, !state.wish.isEmpty else { return }
        let wishes = state.wishes
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: AppModel.patience)
            self?.dispatch(.wishOver(wishes: wishes))
        }
    }

    private func heardVoice(_ rms: Double) {
        guard rms > VoiceBars.loud else { return }
        voice.heard(rms: rms, now: Date())
        guard !speaking else { return }
        speaking = true
        Task { [weak self] in
            while let self, self.voice.isOn(now: Date()), !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 150_000_000)
            }
            self?.speaking = false
        }
    }

    private func received(_ m: ToPhone) {
        if aboutPairing(m) { return }
        let wanted = state.replaysWanted, trying = state.tryOut?.isListening == true
        dispatch(.received(m))
        // a voice that did not hear of the choice, which this app keeps
        if case .status(_, _, _, let audio) = m, audio != state.audio { room.send(.audio(on: state.audio)) }
        // it may be the late answer to one before, of the same phrase: the computer would go on listening for this one
        if case .listened = m, trying, state.tryOut?.isListening != true { room.send(.listen()) }
        // the voice answers every hello with all it has
        if state.replaysWanted != wanted { room.send(.hello(protocol: phoneProtocolVersion)) }
    }

    private func dispatch(_ action: StoreAction) {
        let cards = self.cards, focus = state.focus
        TalkativeCore.reduce(&state, action)
        watchApprovals()
        // the computer has to hear first that it is over: `deliver` does it for this one
        if case .sent(.listen) = action {} else { muteAgain() }
        if stop.isPending, state.connection != .connected || state.agent == .down || state.focus != focus { stop.failed() }
        switch action {
        case .unsent(.command(.stop)), .voiceJoined:
            stop.failed()
        case .received(.approvalDone(let id, let allow, .owner)):
            if let at = cards.firstIndex(where: { $0.id == id && $0.answer == allow }) { confirm(cards[at], at: at) }
        default:
            break
        }
    }

    private func confirm(_ card: Approval, at: Int) {
        answered.append((card, at))
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: AppModel.answerShown)
            self?.answered.removeAll { $0.card.id == card.id }
        }
    }

    /// Runs the once-a-second expiry while an approval with a deadline is shown and the scene is active.
    private func watchApprovals() {
        guard active, state.approvals.contains(where: { $0.expiresAt != nil }) else {
            expiryTask?.cancel()
            expiryTask = nil
            return
        }
        guard expiryTask == nil else { return }
        expiryTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled, let self else { return }
                self.expireApprovals()
            }
        }
    }

    /// Ends the approvals whose deadline passed; touches the state only when one did.
    private func expireApprovals() {
        let now = Date()
        guard state.approvals.contains(where: { $0.isOverdue(now: now) }) else { return }
        dispatch(.expire(now: now))
    }

    private func connectionChanged(_ c: Connection) {
        dispatch(.connection(c))
        // An expired pairing goes back to the pair screen; the Keychain item stays until a new
        // pairing replaces it, so the address is still there after a relaunch.
        if c == .expired {
            endChange()
            credentials = nil
        }
    }

    /// The waits before each. Few: with the phone locked iOS may refuse every one, and each may cut the voice off.
    private static let micTries: [UInt64] = [5_000_000_000, 20_000_000_000, 60_000_000_000]
    /// How long the last one may take to fail.
    private static let micAnswer: UInt64 = 20_000_000_000

    private func tryMicrophoneAgain() {
        guard micTask == nil else { return }
        micTask = Task { [weak self] in
            var tries = AppModel.micTries
            while true {
                try? await Task.sleep(nanoseconds: tries.first ?? AppModel.micAnswer)
                guard let self, !Task.isCancelled else { return }
                // it works again
                guard self.micBeforeInterruption != nil else { return self.micTask = nil }
                if self.state.connection == .connecting || self.state.connection == .reconnecting { continue }
                // after the last one only opening the app, or a call that ends, tries again
                guard self.state.connection == .connected, !tries.isEmpty else { return }
                tries.removeFirst()
                self.endInterruption()
            }
        }
    }

    private func endMicTries() {
        micTask?.cancel()
        micTask = nil
    }

    private func interruptionBegan() {
        endMicTries()
        if micBeforeInterruption == nil { micBeforeInterruption = state.mic }
        if state.mic { deliver(.mic(on: false)) }
    }

    private func interruptionEnded() {
        let wasOn = micBeforeInterruption ?? state.mic
        micBeforeInterruption = nil
        if wasOn { deliver(.mic(on: true)) }
    }

    /// A relay's address is no computer's: nothing for the pair screen.
    private static func address(of c: Credentials) -> String {
        let url = c.pairURL
        guard !c.isRelay, let host = url.host else { return "" }
        if let port = url.port, port != PairAddress.defaultPort { return "\(host):\(port)" }
        return host
    }

    #if targetEnvironment(simulator)
    /// Puts one situation on screen, without a room: for the screenshots.
    private func show(_ demo: Demo) {
        demo.actions.forEach { TalkativeCore.reduce(&state, $0) }
        if demo != .pair, demo != .offer { credentials = Demo.credentials }
        if demo == .speaking {
            speaking = true
            outputRMS = 0.2
            outputBars = Demo.voice
        }
        if demo == .stopping { stop.tapped(busy: canStop, atRest: false, now: Date()) }
    }
    #endif
}
