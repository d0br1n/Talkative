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
    let log: RemoteLog

    private let tokens: TokenStore
    private let pairing: PairingClient
    private let audio: AudioSessionController
    private let room: RoomController
    /// The owner's mic choice when an interruption began (or their latest during it); nil when
    /// none is in progress.
    private var micBeforeInterruption: Bool?
    /// The scene is in the foreground and active.
    private var active = true
    /// Ends overdue approvals once a second while any with a deadline is shown and the scene is active.
    private var expiryTask: Task<Void, Never>?
    private var voice = VoiceHold()
    private var stopTask: Task<Void, Never>?
    /// How long a choice or an answer is shown as on its way without the voice's word for it.
    private static let patience: UInt64 = 8_000_000_000
    private static let answerShown: UInt64 = 800_000_000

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
            lastAddress = AppModel.address(of: saved.pairURL)
            join()
        }
    }

    // MARK: - Actions

    /// Pairs with the voice side and keeps the credentials in the Keychain. `enter` then joins with them.
    func pair(address: String, code: String) async throws -> Credentials {
        let c = try await pairing.pair(address: address, code: code)
        do {
            try tokens.save(c)
        } catch {
            log.add(.error, "keychain: could not save the pairing: \(error)")
        }
        return c
    }

    func enter(_ c: Credentials) {
        state = ConversationState()
        watchApprovals()
        lastAddress = AppModel.address(of: c.pairURL)
        credentials = c
        join()
    }

    func join() {
        guard let c = credentials else { return }
        room.join(c, mic: state.mic)
    }

    func leave() {
        room.leave()
    }

    /// Leaves, forgets the pairing, and goes back to the pair screen.
    func unpair() {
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
        if case .mic(let on) = m, micBeforeInterruption != nil { micBeforeInterruption = on }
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

    /// The scene's phase, from the root view. In the background the level taps stop posting;
    /// back in the foreground, overdue approvals end and an interruption whose end never came
    /// is treated as ended.
    func setActive(_ on: Bool) {
        guard on != active else { return }
        active = on
        room.setLevelsPosting(on)
        watchApprovals()
        guard on else { return }
        expireApprovals()
        if micBeforeInterruption != nil {
            do {
                try audio.activate()
            } catch {
                // a call still holds the session: keep waiting for the real end
                log.add(.error, "audio session: reactivate failed, still interrupted: \(error.localizedDescription)")
                return
            }
            log.add(.info, "interruption: no end arrived; ending it on return to the foreground")
            interruptionEnded()
        }
    }

    // MARK: - Wiring

    private func wire() {
        room.onConnection = { [weak self] c in self?.connectionChanged(c) }
        room.onVoiceJoined = { [weak self] in self?.dispatch(.voiceJoined) }
        room.onMessage = { [weak self] m in self?.received(m) }
        room.onUnsent = { [weak self] m in self?.dispatch(.unsent(m)) }
        room.onMicFailed = { [weak self] in self?.dispatch(.sent(.mic(on: false))) }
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
        let wanted = state.replaysWanted
        dispatch(.received(m))
        // the voice answers every hello with all it has
        if state.replaysWanted != wanted { room.send(.hello(protocol: phoneProtocolVersion)) }
    }

    private func dispatch(_ action: StoreAction) {
        let cards = self.cards, focus = state.focus
        TalkativeCore.reduce(&state, action)
        watchApprovals()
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
        if c == .expired { credentials = nil }
    }

    private func interruptionBegan() {
        if micBeforeInterruption == nil { micBeforeInterruption = state.mic }
        if state.mic { deliver(.mic(on: false)) }
    }

    private func interruptionEnded() {
        let wasOn = micBeforeInterruption ?? state.mic
        micBeforeInterruption = nil
        if wasOn { deliver(.mic(on: true)) }
    }

    private static func address(of url: URL) -> String {
        guard let host = url.host else { return "" }
        if let port = url.port, port != PairAddress.defaultPort { return "\(host):\(port)" }
        return host
    }

    #if targetEnvironment(simulator)
    /// Puts one situation on screen, without a room: for the screenshots.
    private func show(_ demo: Demo) {
        demo.actions.forEach { TalkativeCore.reduce(&state, $0) }
        if demo != .pair { credentials = Demo.credentials }
        if demo == .speaking {
            speaking = true
            outputRMS = 0.2
            outputBars = Demo.voice
        }
        if demo == .stopping { stop.tapped(busy: canStop, atRest: false, now: Date()) }
    }
    #endif
}
