import Foundation

public let phoneProtocolVersion = 3
public let maxPhoneMessageBytes = 60_000

public enum Verbosity: String, Codable, CaseIterable { case brief, normal, full }
public enum Effort: String, Codable, CaseIterable { case `default` = "default", low, medium, high }
public enum PhoneModel: String, Codable, CaseIterable { case haiku, sonnet, opus }
public enum PhoneCommand: String, Codable { case stop, newConversation = "new conversation", quiet }
public enum LogLevel: String, Codable { case info, error }
public enum DecidedBy: String { case owner, timeout }

/// What the owner can choose for a session: its agent asks before it acts, or its harness judges each action.
public enum ModeChoice: String, CaseIterable { case ask, auto }

/// What a session's agent does before it acts.
public enum AgentMode: Equatable {
    case ask, auto
    /// It never asks. Only T3 Code gives this.
    case full
    /// A mode this app does not know, from a newer voice side: the settings must still arrive, since they end a replay.
    case other(String)

    public init(rawValue: String) {
        switch rawValue {
        case "ask": self = .ask
        case "auto": self = .auto
        case "full": self = .full
        default: self = .other(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .ask: return "ask"
        case .auto: return "auto"
        case .full: return "full"
        case .other(let s): return s
        }
    }
}

public struct PhoneProtocolError: Error, Equatable {
    public let message: String
    public init(_ message: String) { self.message = message }
    public init(message: String) { self.message = message }
}

public enum ToPhone: Equatable {
    case heard(text: String)
    /// The words last heard are a command of the owner's own: the agent gets this instead of them.
    case meant(text: String)
    case blockStart(turnId: String, block: Int)
    case blockEnd(turnId: String, block: Int)
    case delta(turnId: String, block: Int, text: String)
    case sentence(turnId: String, index: Int, text: String)
    case speaking(turnId: String, index: Int)
    case narration(text: String)
    case status(agent: AgentHealth, thinking: Bool, jobs: Int, audio: Bool)
    case error(text: String)
    /// Without `expiresAt` it waits until it is answered. `session` is its session's title.
    case approval(id: String, tool: String, summary: String, detail: String, expiresAt: Int64? = nil, session: String? = nil)
    case approvalDone(id: String, allow: Bool, by: DecidedBy)
    /// Without `mode` there is none to choose. `nextMode` is the owner's choice, in force once the agent has finished.
    case settings(verbosity: Verbosity, model: String, effort: Effort, mode: AgentMode? = nil, nextMode: ModeChoice? = nil)
    /// Every session and the id of the focused one. `projects` and `harnesses` are what a `newSession` can name; an
    /// older voice side does not send them.
    case sessions([SessionInfo], focus: String?, projects: [String]? = nil, harnesses: [String]? = nil)
    /// The computer's own settings, the ones in force. With an `id` it answers the phone's `setup` of that id, and
    /// `error` says why it was not done, or not all of it.
    case setup(ComputerSetup, id: String? = nil, error: String? = nil)
    /// Come to another room as well: the phone asked for another way to reach the computer.
    case move(Move)
    /// By a relay only: the room token to use from now on.
    case token(String)
    /// Every voice command there is now. With a `request` it answers the phone's `savePhrase` or `dropPhrase` of that
    /// one, and `error` says why nothing was changed. An older voice side never sends it.
    case phrases(own: [Phrase], builtIn: [BuiltInPhrase], request: String? = nil, error: String? = nil)
    /// What was heard after a `listen`.
    case listened(Listened)
}

public enum FromPhone: Equatable {
    case hello(protocol: Int)
    case mic(on: Bool)
    case audio(on: Bool)
    case said(text: String)
    case decide(id: String, allow: Bool)
    case settings(verbosity: Verbosity?, model: PhoneModel?, effort: Effort?, mode: ModeChoice? = nil)
    case command(PhoneCommand)
    case log(level: LogLevel, text: String)
    case focus(id: String)
    /// Goes on in a new session, which starts with the owner's next words. Only by the names that came with the sessions.
    case newSession(project: String?, harness: String?)
    /// The owner is about to choose one: the computer looks which harnesses are ready now.
    case harnesses
    /// Changes what is in it. With nothing in it, it asks how things are.
    case setup(id: String, SetupChange)
    /// Keeps a voice command, new or changed. Like the two below only for a computer that sent `phrases`.
    case savePhrase(request: String, Phrase)
    case dropPhrase(request: String, id: String)
    /// What the owner says next comes back as `listened` and goes to no agent. Without a phrase that is over.
    /// `id` is the command being changed.
    case listen(phrase: String? = nil, id: String? = nil)
}

public enum PhoneCodec {
    public static func decodeToPhone(_ data: Data) throws -> ToPhone {
        let r = try Reader(data)
        switch r.type {
        case "heard": return .heard(text: try r.string("text"))
        case "meant": return .meant(text: try r.string("text"))
        case "blockStart": return .blockStart(turnId: try r.string("turnId"), block: try r.int("block"))
        case "blockEnd": return .blockEnd(turnId: try r.string("turnId"), block: try r.int("block"))
        case "delta":
            return .delta(turnId: try r.string("turnId"), block: try r.int("block"), text: try r.string("text"))
        case "sentence":
            return .sentence(turnId: try r.string("turnId"), index: try r.int("index"), text: try r.string("text"))
        case "speaking": return .speaking(turnId: try r.string("turnId"), index: try r.int("index"))
        case "narration": return .narration(text: try r.string("text"))
        case "status":
            return .status(agent: try r.enumValue("agent"), thinking: try r.bool("thinking"),
                           jobs: try r.int("jobs"), audio: try r.bool("audio"))
        case "error": return .error(text: try r.string("text"))
        case "settings":
            return .settings(verbosity: try r.enumValue("verbosity"), model: try r.string("model"),
                             effort: try r.enumValue("effort"),
                             mode: try r.optional("mode", r.string).map(AgentMode.init(rawValue:)),
                             nextMode: try r.optional("nextMode", r.string).flatMap(ModeChoice.init(rawValue:)))
        case "approval":
            return .approval(id: try r.string("id"), tool: try r.string("tool"), summary: try r.string("summary"),
                             detail: try r.string("detail"), expiresAt: try r.optional("expiresAt", r.int64),
                             session: try r.optional("session", r.string))
        case "approvalDone":
            return .approvalDone(id: try r.string("id"), allow: try r.bool("allow"), by: try r.enumValue("by"))
        case "sessions":
            return .sessions(try r.list("sessions").map(session), focus: try r.nullableString("focus"),
                             projects: try r.optional("projects", r.strings), harnesses: try r.optional("harnesses", r.strings))
        case "setup":
            return .setup(try setup(r), id: try r.optional("id", r.string), error: try r.optional("error", r.string))
        case "move":
            return .move(Move(id: try r.string("id"), to: try r.enumValue("to"), address: try r.string("address"), room: try r.string("room"),
                              token: try r.string("token"), key: try r.optional("key", r.base64)))
        case "token": return .token(try r.string("token"))
        case "phrases":
            return .phrases(own: try r.list("own").map(phrase),
                            builtIn: try r.list("builtIn").map { BuiltInPhrase(phrase: try $0.string("phrase"), does: try $0.string("does")) },
                            request: try r.optional("request", r.string), error: try r.optional("error", r.string))
        case "listened":
            return .listened(Listened(phrase: try r.string("phrase"), text: try r.string("text"), fits: try r.bool("fits"),
                                      problem: try r.optional("problem", r.string)))
        default: throw PhoneProtocolError("unknown message type: \(r.type)")
        }
    }

    /// Strict on every field but `state`: a state this app does not know must not lose the whole list.
    private static func session(_ r: Reader) throws -> SessionInfo {
        SessionInfo(id: try r.string("id"), title: try r.string("title"), project: try r.string("project"),
                    harness: try r.string("harness"), state: SessionState(rawValue: try r.string("state")),
                    followed: try r.bool("followed"))
    }

    /// Strict on every field but `does`, like a session on its state.
    private static func phrase(_ r: Reader) throws -> Phrase {
        Phrase(id: try r.string("id"), phrase: try r.string("phrase"), heard: try r.strings("heard"), does: PhraseKind(rawValue: try r.string("does")),
               text: try r.optional("text", r.string), project: try r.optional("project", r.string), harness: try r.optional("harness", r.string),
               session: try r.optional("session", r.string), title: try r.optional("title", r.string))
    }

    private static func object(_ p: Phrase) -> [String: Any] {
        var o: [String: Any] = ["id": p.id, "phrase": p.phrase, "heard": p.heard, "does": p.does.rawValue]
        if let text = p.text { o["text"] = text }
        if let project = p.project { o["project"] = project }
        if let harness = p.harness { o["harness"] = harness }
        if let session = p.session { o["session"] = session }
        if let title = p.title { o["title"] = title }
        return o
    }

    /// Lenient on words only: a connection or a note this app does not know is shown as it came.
    private static func setup(_ r: Reader) throws -> ComputerSetup {
        func engines(_ k: String) throws -> [Engine] { try r.list(k).map { Engine(id: try $0.string("id"), name: try $0.string("name")) } }
        return ComputerSetup(
            voice: try r.string("voice"), voices: try engines("voices"), speech: try r.string("speech"), speeches: try engines("speeches"),
            terminals: try r.optional("terminals", r.bool),
            harnesses: try r.list("harnesses").map {
                HarnessInfo(id: try $0.string("id"), name: try $0.string("name"), on: try $0.bool("on"), sessions: try $0.int("sessions"),
                            step: try $0.optional("step", $0.string))
            },
            connection: try r.string("connection"),
            ways: try r.optional("ways", r.list)?.map { WayInfo(id: try $0.string("id"), ready: try $0.bool("ready"), text: try $0.optional("text", $0.string)) },
            version: try r.string("version"), newer: try r.optional("newer", r.string),
            notes: try r.list("notes").map { SetupNote(what: try $0.string("what"), text: try $0.string("text"), locked: try $0.bool("locked")) })
    }

    public static func decodeFromPhone(_ data: Data) throws -> FromPhone {
        let r = try Reader(data)
        switch r.type {
        case "hello": return .hello(protocol: try r.int("protocol"))
        case "mic": return .mic(on: try r.bool("on"))
        case "audio": return .audio(on: try r.bool("on"))
        case "said": return .said(text: try r.string("text"))
        case "decide": return .decide(id: try r.string("id"), allow: try r.bool("allow"))
        case "settings":
            return .settings(verbosity: try r.optionalEnum("verbosity"), model: try r.optionalEnum("model"),
                             effort: try r.optionalEnum("effort"), mode: try r.optionalEnum("mode"))
        case "command": return .command(try r.enumValue("name"))
        case "log": return .log(level: try r.enumValue("level"), text: try r.string("text"))
        case "focus": return .focus(id: try r.string("id"))
        case "newSession": return .newSession(project: try r.optional("project", r.string), harness: try r.optional("harness", r.string))
        case "harnesses": return .harnesses
        case "setup":
            let access = try [r.optional("relayAddress", r.string), r.optional("relayKey", r.string), r.optional("relaySecret", r.string)].compactMap { $0 }
            return .setup(id: try r.string("id"), SetupChange(
                voice: try r.optional("voice", r.string), speech: try r.optional("speech", r.string), terminals: try r.optional("terminals", r.bool),
                harnesses: try r.optional("harnesses", r.list)?.map { HarnessSwitch(id: try $0.string("id"), on: try $0.bool("on")) } ?? [],
                connection: try r.optionalEnum("connection"),
                relay: access.count == 3 ? RelayAccess(sent: access[0], key: access[1], secret: access[2]) : nil,
                unpair: try r.optional("unpair", r.bool) ?? false))
        case "savePhrase": return .savePhrase(request: try r.string("request"), try phrase(r))
        case "dropPhrase": return .dropPhrase(request: try r.string("request"), id: try r.string("id"))
        case "listen": return .listen(phrase: try r.optional("phrase", r.string), id: try r.optional("id", r.string))
        default: throw PhoneProtocolError("unknown message type: \(r.type)")
        }
    }

    public static func encode(_ m: FromPhone) throws -> Data {
        var o: [String: Any]
        switch m {
        case .hello(let p): o = ["t": "hello", "protocol": p]
        case .mic(let on): o = ["t": "mic", "on": on]
        case .audio(let on): o = ["t": "audio", "on": on]
        case .said(let text): o = ["t": "said", "text": text]
        case .decide(let id, let allow): o = ["t": "decide", "id": id, "allow": allow]
        case .settings(let v, let mo, let e, let mode):
            o = ["t": "settings"]
            if let v { o["verbosity"] = v.rawValue }
            if let mo { o["model"] = mo.rawValue }
            if let e { o["effort"] = e.rawValue }
            if let mode { o["mode"] = mode.rawValue }
        case .command(let c): o = ["t": "command", "name": c.rawValue]
        case .log(let l, let text): o = ["t": "log", "level": l.rawValue, "text": text]
        case .focus(let id): o = ["t": "focus", "id": id]
        case .newSession(let project, let harness):
            o = ["t": "newSession"]
            if let project { o["project"] = project }
            if let harness { o["harness"] = harness }
        case .harnesses: o = ["t": "harnesses"]
        case .setup(let id, let c):
            o = ["t": "setup", "id": id]
            if let v = c.voice { o["voice"] = v }
            if let s = c.speech { o["speech"] = s }
            if let on = c.terminals { o["terminals"] = on }
            if !c.harnesses.isEmpty { o["harnesses"] = c.harnesses.map { ["id": $0.id, "on": $0.on] as [String: Any] } }
            if let way = c.connection { o["connection"] = way.rawValue }
            if let r = c.relay { o["relayAddress"] = r.address; o["relayKey"] = r.key; o["relaySecret"] = r.secret }
            if c.unpair { o["unpair"] = true }
        case .savePhrase(let request, let p):
            o = object(p)
            o["t"] = "savePhrase"
            o["request"] = request
        case .dropPhrase(let request, let id): o = ["t": "dropPhrase", "request": request, "id": id]
        case .listen(let phrase, let id):
            o = ["t": "listen"]
            if let phrase { o["phrase"] = phrase }
            if let id { o["id"] = id }
        }
        return try serialize(o)
    }

    public static func encode(_ m: ToPhone) throws -> Data {
        var o: [String: Any]
        switch m {
        case .heard(let text): o = ["t": "heard", "text": text]
        case .meant(let text): o = ["t": "meant", "text": text]
        case .blockStart(let id, let b): o = ["t": "blockStart", "turnId": id, "block": b]
        case .blockEnd(let id, let b): o = ["t": "blockEnd", "turnId": id, "block": b]
        case .delta(let id, let b, let text): o = ["t": "delta", "turnId": id, "block": b, "text": text]
        case .sentence(let id, let i, let text): o = ["t": "sentence", "turnId": id, "index": i, "text": text]
        case .speaking(let id, let i): o = ["t": "speaking", "turnId": id, "index": i]
        case .narration(let text): o = ["t": "narration", "text": text]
        case .status(let a, let th, let j, let au):
            o = ["t": "status", "agent": a.rawValue, "thinking": th, "jobs": j, "audio": au]
        case .error(let text): o = ["t": "error", "text": text]
        case .approval(let id, let tool, let s, let d, let e, let session):
            o = ["t": "approval", "id": id, "tool": tool, "summary": s, "detail": d]
            if let e { o["expiresAt"] = e }
            if let session { o["session"] = session }
        case .approvalDone(let id, let allow, let by):
            o = ["t": "approvalDone", "id": id, "allow": allow, "by": by.rawValue]
        case .settings(let v, let m, let e, let mode, let nextMode):
            o = ["t": "settings", "verbosity": v.rawValue, "model": m, "effort": e.rawValue]
            if let mode { o["mode"] = mode.rawValue }
            if let nextMode { o["nextMode"] = nextMode.rawValue }
        case .sessions(let list, let focus, let projects, let harnesses):
            let sessions: [[String: Any]] = list.map {
                ["id": $0.id, "title": $0.title, "project": $0.project, "harness": $0.harness,
                 "state": $0.state.rawValue, "followed": $0.followed]
            }
            o = ["t": "sessions", "sessions": sessions, "focus": focus ?? NSNull()]
            if let projects { o["projects"] = projects }
            if let harnesses { o["harnesses"] = harnesses }
        case .setup(let s, let id, let error):
            func engines(_ list: [Engine]) -> [[String: Any]] { list.map { ["id": $0.id, "name": $0.name] } }
            o = ["t": "setup", "voice": s.voice, "voices": engines(s.voices), "speech": s.speech, "speeches": engines(s.speeches),
                 "connection": s.connection, "version": s.version]
            o["harnesses"] = s.harnesses.map { h -> [String: Any] in
                var e: [String: Any] = ["id": h.id, "name": h.name, "on": h.on, "sessions": h.sessions]
                if let step = h.step { e["step"] = step }
                return e
            }
            o["notes"] = s.notes.map { ["what": $0.what, "text": $0.text, "locked": $0.locked] as [String: Any] }
            if let ways = s.ways {
                o["ways"] = ways.map { w -> [String: Any] in
                    var e: [String: Any] = ["id": w.id, "ready": w.ready]
                    if let text = w.text { e["text"] = text }
                    return e
                }
            }
            if let on = s.terminals { o["terminals"] = on }
            if let newer = s.newer { o["newer"] = newer }
            if let id { o["id"] = id }
            if let error { o["error"] = error }
        case .move(let m):
            o = ["t": "move", "id": m.id, "to": m.to.rawValue, "address": m.address, "room": m.room, "token": m.token]
            if let key = m.key { o["key"] = key.base64EncodedString() }
        case .token(let token): o = ["t": "token", "token": token]
        case .phrases(let own, let builtIn, let request, let error):
            o = ["t": "phrases", "own": own.map(object), "builtIn": builtIn.map { ["phrase": $0.phrase, "does": $0.does] }]
            if let request { o["request"] = request }
            if let error { o["error"] = error }
        case .listened(let l):
            o = ["t": "listened", "phrase": l.phrase, "text": l.text, "fits": l.fits]
            if let problem = l.problem { o["problem"] = problem }
        }
        return try serialize(o)
    }

    private static func serialize(_ o: [String: Any]) throws -> Data {
        let data = try JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes])
        if data.count > maxPhoneMessageBytes {
            throw PhoneProtocolError("message exceeds \(maxPhoneMessageBytes) bytes")
        }
        return data
    }
}

/// Field access that mirrors `src/shared/validate.ts`: extra fields are ignored,
/// a boolean is never a number and a number is never a boolean.
private struct Reader {
    let type: String
    let obj: [String: Any]

    init(_ data: Data) throws {
        let any: Any
        do { any = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) }
        catch { throw PhoneProtocolError("malformed JSON") }
        guard let o = any as? [String: Any] else { throw PhoneProtocolError("message is not an object") }
        guard let t = o["t"] as? String else { throw PhoneProtocolError("unknown message type: \(String(describing: o["t"]))") }
        obj = o
        type = t
    }

    /// An object inside a message; `type` names the message in errors.
    private init(type: String, obj: [String: Any]) {
        self.type = type
        self.obj = obj
    }

    private static func isBool(_ v: Any) -> Bool {
        if v is Bool && !(v is NSNumber) { return true }
        if let n = v as? NSNumber { return String(cString: n.objCType) == "c" }
        return false
    }

    private func value(_ k: String) throws -> Any {
        guard let v = obj[k], !(v is NSNull) else { throw PhoneProtocolError("\(type): missing field \(k)") }
        return v
    }

    func string(_ k: String) throws -> String {
        guard let s = try value(k) as? String else { throw PhoneProtocolError("\(type): bad field \(k)") }
        return s
    }

    /// The field's text never gets into the error: it is a key.
    func base64(_ k: String) throws -> Data {
        guard let d = Data(base64Encoded: try string(k)) else { throw PhoneProtocolError("\(type): bad field \(k)") }
        return d
    }

    func bool(_ k: String) throws -> Bool {
        let v = try value(k)
        guard Reader.isBool(v), let b = v as? Bool else { throw PhoneProtocolError("\(type): bad field \(k)") }
        return b
    }

    /// A JSON number that is a whole value; 1.5 is a number in TypeScript but has no Int form, so it throws.
    func int64(_ k: String) throws -> Int64 {
        let v = try value(k)
        guard !Reader.isBool(v), let n = v as? NSNumber else { throw PhoneProtocolError("\(type): bad field \(k)") }
        let d = n.doubleValue
        guard d == d.rounded(), abs(d) < 9.0e18 else { throw PhoneProtocolError("\(type): bad field \(k)") }
        return n.int64Value
    }

    func int(_ k: String) throws -> Int { Int(try int64(k)) }

    func list(_ k: String) throws -> [Reader] {
        guard let items = try value(k) as? [Any] else { throw PhoneProtocolError("\(type): bad field \(k)") }
        return try items.map {
            guard let o = $0 as? [String: Any] else { throw PhoneProtocolError("\(type): bad field \(k)") }
            return Reader(type: type, obj: o)
        }
    }

    func strings(_ k: String) throws -> [String] {
        guard let items = try value(k) as? [Any] else { throw PhoneProtocolError("\(type): bad field \(k)") }
        return try items.map {
            guard let s = $0 as? String else { throw PhoneProtocolError("\(type): bad field \(k)") }
            return s
        }
    }

    /// Required, but may be null.
    func nullableString(_ k: String) throws -> String? {
        obj[k] is NSNull ? nil : try string(k)
    }

    /// May be left out, but not null.
    func optional<T>(_ k: String, _ read: (String) throws -> T) throws -> T? {
        obj[k] == nil ? nil : try read(k)
    }

    func enumValue<E: RawRepresentable>(_ k: String) throws -> E where E.RawValue == String {
        guard let e = E(rawValue: try string(k)) else { throw PhoneProtocolError("\(type): bad field \(k)") }
        return e
    }

    func optionalEnum<E: RawRepresentable>(_ k: String) throws -> E? where E.RawValue == String {
        guard let v = obj[k] else { return nil }
        guard let s = v as? String, let e = E(rawValue: s) else { throw PhoneProtocolError("\(type): bad field \(k)") }
        return e
    }
}
