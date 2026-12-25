import Foundation

/// What the phone shows and sets of the computer itself, under "This computer". Protocol 3.
/// Words this app does not know stay as they came: they must not lose the whole message.
public struct ComputerSetup: Equatable {
    public let voice: String, voices: [Engine]
    public let speech: String, speeches: [Engine]
    /// Sessions in terminals. Nil: not known now, and a note says why.
    public let terminals: Bool?
    public let harnesses: [HarnessInfo]
    /// `tailscale`, `relay`, `network` or `local`.
    public let connection: String
    /// The other ways to reach this computer.
    public let ways: [WayInfo]?
    public let version: String
    /// The version that runs after the computer's next restart.
    public let newer: String?
    public let notes: [SetupNote]

    public init(voice: String, voices: [Engine], speech: String, speeches: [Engine], terminals: Bool? = nil, harnesses: [HarnessInfo] = [],
                connection: String, ways: [WayInfo]? = nil, version: String, newer: String? = nil, notes: [SetupNote] = []) {
        self.voice = voice; self.voices = voices; self.speech = speech; self.speeches = speeches
        self.terminals = terminals; self.harnesses = harnesses; self.connection = connection; self.ways = ways
        self.version = version; self.newer = newer; self.notes = notes
    }

    public func note(_ part: SetupPart) -> SetupNote? { notes.first { $0.what == part.word } }
    /// It cannot be changed from the phone now.
    public func isLocked(_ part: SetupPart) -> Bool { note(part)?.locked ?? false }

    public func way(_ way: Way) -> WayInfo? { ways?.first { $0.id == way.rawValue } }
}

/// One of several to choose from.
public struct Engine: Equatable, Identifiable {
    public let id, name: String
    public init(id: String, name: String) { self.id = id; self.name = name }
}

public struct HarnessInfo: Equatable, Identifiable {
    public let id, name: String
    /// Off: its sessions are not listed.
    public let on: Bool
    /// How many of its sessions are open now.
    public let sessions: Int
    /// What is still to be done on the computer before its sessions show up.
    public let step: String?
    public init(id: String, name: String, on: Bool, sessions: Int, step: String? = nil) {
        self.id = id; self.name = name; self.on = on; self.sessions = sessions; self.step = step
    }
}

/// The ways to reach the computer that can be chosen here.
public enum Way: String, CaseIterable {
    case tailscale, relay

    public var name: String { self == .tailscale ? "Tailscale" : "Relay" }
    /// Any value of `connection`, as the owner reads it.
    public static func name(of connection: String) -> String {
        if let way = Way(rawValue: connection) { return way.name }
        return ["network": "Local network", "local": "This computer only"][connection] ?? connection
    }
}

/// A way that is not in use. `ready`: choosing it is enough. When not, `text` says why.
public struct WayInfo: Equatable {
    public let id: String, ready: Bool, text: String?
    public init(id: String, ready: Bool, text: String? = nil) { self.id = id; self.ready = ready; self.text = text }
}

/// A sentence about one part, ready to be shown.
public struct SetupNote: Equatable {
    public let what, text: String
    public let locked: Bool
    public init(what: String, text: String, locked: Bool) { self.what = what; self.text = text; self.locked = locked }
}

public enum SetupPart: Hashable {
    case voice, speech, terminals, harness(String), connection, unpair

    var word: String {
        switch self {
        case .voice: return "voice"
        case .speech: return "speech"
        case .terminals: return "terminals"
        case .harness: return "harness"
        case .connection: return "connection"
        case .unpair: return "unpair"
        }
    }
}

public struct HarnessSwitch: Equatable {
    public let id: String, on: Bool
    public init(id: String, on: Bool) { self.id = id; self.on = on }
}

/// The owner's own relay, as they type it in. It goes to the computer and is kept nowhere on the phone.
public struct RelayAccess: Equatable, CustomStringConvertible, CustomDebugStringConvertible {
    public let address, key, secret: String

    /// Nil when something is missing, or the address is none of a relay.
    public init?(address: String, key: String, secret: String) {
        let key = key.trimmingCharacters(in: .whitespacesAndNewlines), secret = secret.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let address = RelayAddress.typed(address), !key.isEmpty, !secret.isEmpty else { return nil }
        self.address = address; self.key = key; self.secret = secret
    }

    init(sent address: String, key: String, secret: String) { self.address = address; self.key = key; self.secret = secret }

    public var description: String { "a relay" }
    public var debugDescription: String { description }
}

/// What the owner changes. The computer answers once it is in force, or says why it is not.
public struct SetupChange: Equatable {
    public var voice: String?
    public var speech: String?
    public var terminals: Bool?
    public var harnesses: [HarnessSwitch]
    /// Alone, except for `relay`: a relay that the computer does not know yet, or another one.
    public var connection: Way?
    public var relay: RelayAccess?
    /// Forget this phone. Alone.
    public var unpair: Bool

    public init(voice: String? = nil, speech: String? = nil, terminals: Bool? = nil, harnesses: [HarnessSwitch] = [],
                connection: Way? = nil, relay: RelayAccess? = nil, unpair: Bool = false) {
        self.voice = voice; self.speech = speech; self.terminals = terminals; self.harnesses = harnesses
        self.connection = connection; self.relay = relay; self.unpair = unpair
    }

    var parts: Set<SetupPart> {
        var p = Set(harnesses.map { SetupPart.harness($0.id) })
        if voice != nil { p.insert(.voice) }
        if speech != nil { p.insert(.speech) }
        if terminals != nil { p.insert(.terminals) }
        if connection != nil { p.insert(.connection) }
        if unpair { p.insert(.unpair) }
        return p
    }
}

/// The computer asks the phone to come to another room as well. Has the pair key in it: never log one.
public struct Move: Equatable {
    /// Of the change that asked for it.
    public let id: String
    public let to: Way
    public let address, room, token: String
    /// For a relay.
    public let key: Data?

    public enum Verdict { case moved, stays }

    /// What the computer's settings say about this move; nil for all else. With an error the old way stays. On the
    /// new way the answer can also be the settings that it sends to every phone that says hello.
    public func verdict(_ m: ToPhone) -> Verdict? {
        guard case .setup(let setup, let id, let error) = m else { return nil }
        if id == self.id { return error == nil ? .moved : .stays }
        return id == nil && error == nil && setup.connection == to.rawValue ? .moved : nil
    }
}

/// The computer's settings as the phone shows them: what is in force there, and what the owner changed. A change shows
/// at once, and as being saved, until the computer has answered it. Then what the computer says is shown again: the
/// change, or what was there before and why.
public struct ComputerState: Equatable {
    public struct Refusal: Equatable {
        public let text: String
        let id: String
        let parts: Set<SetupPart>
    }

    private struct Pending: Equatable {
        let id: String
        let change: SetupChange
        /// The phone or the computer was away since: the answer may be lost.
        var doubted = false
    }

    /// Nil: the computer has said nothing of them. An older one never does.
    public private(set) var inForce: ComputerSetup?
    public private(set) var refusal: Refusal?
    /// Oldest first, as they are answered.
    private var pending: [Pending] = []

    public init() {}

    static let lost = "The connection was lost in between. This is what the computer has now."
    static let silent = "The computer didn't answer. This is what it had last."
    static let notSent = "Not connected, so nothing was changed."

    // MARK: - What is shown

    public var voice: String? { chosen(\.voice) ?? inForce?.voice }
    public var speech: String? { chosen(\.speech) ?? inForce?.speech }
    public var terminals: Bool? { chosen(\.terminals) ?? inForce?.terminals }
    public func isOn(_ harness: HarnessInfo) -> Bool {
        pending.last { $0.change.parts.contains(.harness(harness.id)) }?.change.harnesses.last { $0.id == harness.id }?.on ?? harness.on
    }

    public func isSaving(_ part: SetupPart) -> Bool { pending.contains { $0.change.parts.contains(part) } }
    /// Why the last change of this part was not done.
    public func refusal(_ part: SetupPart) -> String? { refusal.flatMap { $0.parts.contains(part) ? $0.text : nil } }
    public func isSaving(id: String) -> Bool { pending.contains { $0.id == id } }

    private func chosen<T>(_ value: KeyPath<SetupChange, T?>) -> T? {
        pending.last { $0.change[keyPath: value] != nil }?.change[keyPath: value]
    }

    // MARK: - What happens

    mutating func sent(id: String, _ change: SetupChange) {
        refusal = nil
        var c = change
        c.relay = nil // the secret in it is not kept
        // with nothing in it, it only asks how things are
        if !c.parts.isEmpty { pending.append(Pending(id: id, change: c)) }
    }

    mutating func received(_ setup: ComputerSetup, id: String?, error: String?) {
        inForce = setup
        if let id, let at = pending.firstIndex(where: { $0.id == id }) {
            let parts = pending[at].change.parts
            // they are answered in their order: nothing more comes for the ones before it
            pending.removeSubrange(...at)
            if let error { refusal = Refusal(text: error, id: id, parts: parts) }
        } else if let r = refusal, r.id == id {
            // the answer came after all
            refusal = error.map { Refusal(text: $0, id: r.id, parts: r.parts) }
        } else if let last = pending.last(where: \.doubted) {
            pending.removeAll { $0.doubted }
            if !isInForce(last.change) { refusal = Refusal(text: ComputerState.lost, id: last.id, parts: last.change.parts) }
        }
    }

    /// The phone or the computer came back. What it says next is what counts.
    mutating func doubt() {
        for i in pending.indices { pending[i].doubted = true }
    }

    mutating func unsent(id: String) { drop(id, ComputerState.notSent) }
    /// Nothing came for a long time.
    mutating func over(id: String) { drop(id, ComputerState.silent) }

    private mutating func drop(_ id: String, _ why: String) {
        guard let at = pending.firstIndex(where: { $0.id == id }) else { return }
        refusal = Refusal(text: why, id: id, parts: pending.remove(at: at).change.parts)
    }

    private func isInForce(_ c: SetupChange) -> Bool {
        guard let now = inForce else { return false }
        return (c.voice ?? now.voice) == now.voice && (c.speech ?? now.speech) == now.speech && (c.terminals == nil || c.terminals == now.terminals)
            && c.harnesses.allSatisfy { h in now.harnesses.contains { $0.id == h.id && $0.on == h.on } }
            && (c.connection == nil || c.connection?.rawValue == now.connection) && !c.unpair
    }
}
