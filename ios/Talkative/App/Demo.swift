import Foundation
import TalkativeCore

/// Situations to look at in the simulator, for `ios/scripts/screens.sh`: `-demo approval` and so on.
/// None of it is in the app for a phone.
enum Demo: String, CaseIterable {
    case empty, working, speaking, approval, two, approving, asked, muted, stopping, typing, code, down, settings, sessions, pair
    case computer, relay, offer
    /// A new session: with several agents, with one, with no session to go by, and just started.
    case new, alone, unsure, started
    /// Voice commands: the page, one of them open, the page without own ones, a new one, and one that was said.
    case commands, command, nocommands, commandnew, meant

    #if targetEnvironment(simulator)
    static let current = UserDefaults.standard.string(forKey: "demo").flatMap(Demo.init(rawValue:))
    #else
    static let current: Demo? = nil
    #endif

    static var opensSettings: Bool { current == .settings || current == .computer || current == .relay || opensCommands }
    static var opensCommands: Bool { current == .commands || current == .command || current == .nocommands || current == .commandnew }
    var opensNewSession: Bool { self == .new || self == .alone || self == .unsure || self == .started }
    /// The code that was just scanned.
    static var scanned: PairingCode? { current == .offer ? PairingCode("talkative://pair?v=1&a=100.101.102.103&c=amber-wire-lantern") : nil }

    static var isTyping: Bool { current == .typing }

    /// The voice command that is open.
    static var draft: CommandDraft? {
        #if targetEnvironment(simulator)
        switch current {
        case .command?:
            var d = CommandDraft(phrases[0])
            d.take(Listened(phrase: d.words, text: "Chip it.", fits: false))
            return d
        case .commandnew?:
            var d = CommandDraft()
            d.does = .new
            d.choose(project: "Website")
            return d
        default:
            return nil
        }
        #else
        return nil
        #endif
    }
}

#if targetEnvironment(simulator)
extension Demo {
    static let credentials = Credentials(pairURL: URL(string: "http://100.101.102.103:7890")!, livekitURL: "ws://100.101.102.103:7880", token: "demo")
    static let voice = (0..<14).map { 0.95 - 0.04 * Double($0) }

    /// As the computer reports itself, with a voice on its way and a harness that still needs something.
    static let setup = ComputerSetup(
        voice: "kokoro", voices: [Engine(id: "kokoro", name: "Kokoro"), Engine(id: "piper", name: "Piper")],
        speech: "whisper", speeches: [Engine(id: "whisper", name: "Whisper"), Engine(id: "parakeet", name: "Parakeet")],
        terminals: true,
        harnesses: [HarnessInfo(id: "claude", name: "Claude Code", on: true, sessions: 2),
                    HarnessInfo(id: "codex", name: "Codex", on: true, sessions: 0, step: "Install the Talkative plugin in Codex."),
                    HarnessInfo(id: "opencode", name: "OpenCode", on: false, sessions: 0)],
        connection: "tailscale", ways: [WayInfo(id: "relay", ready: false)], version: "0.6.0")

    static let phrases = [
        Phrase(id: "s", phrase: "Ship it", does: .say, text: "Run the tests. If they pass, commit everything, push, and tell me when the build is done."),
        Phrase(id: "n", phrase: "Work mode", does: .new, project: "Website", harness: "Codex"),
        Phrase(id: "g", phrase: "Back to the sound", does: .switch, session: "a", title: "Voice sound check"),
    ]
    static let builtIn = [
        BuiltInPhrase(phrase: "Stop", does: "Stops the voice, and what the agent is doing."),
        BuiltInPhrase(phrase: "What's running", does: "Reads out your sessions, and what each one is doing."),
        BuiltInPhrase(phrase: "Switch to …", does: "Goes to the session with that name, or “number two” of the last list."),
        BuiltInPhrase(phrase: "New session", does: "Starts a new session. You can add “in” and a project, and “with” and an agent."),
        BuiltInPhrase(phrase: "Audio off", does: "Stops reading aloud. You still see everything in the app."),
    ]

    var actions: [StoreAction] {
        if self == .pair || self == .offer { return [] }
        let list = [
            SessionInfo(id: "a", title: "Voice sound check", project: "Talkative", harness: "Claude Code", state: at, followed: true),
            SessionInfo(id: "b", title: "iPhone redesign", project: "Talkative", harness: "Claude Code", state: .needsApproval, followed: true),
            SessionInfo(id: "c", title: "Release notes for the next version", project: "Talkative", harness: "Codex", state: .idle, followed: false),
        ]
        var a: [StoreAction] = [.connection(self == .down ? .reconnecting : .connected),
                                .received(.status(agent: .ready, thinking: at == .working, jobs: self == .working ? 1 : 0, audio: true)),
                                .received(.sessions(list, focus: self == .unsure ? nil : "a", projects: ["Talkative", "Website", "Notes"],
                                                    harnesses: self == .alone ? ["Claude Code"] : ["Claude Code", "Codex", "OpenCode"]))]
        let mode: AgentMode = self == .working || self == .settings ? .auto : .ask
        a.append(.received(.settings(verbosity: .normal, model: "opus", effort: .default, mode: mode, nextMode: self == .settings ? .ask : nil)))
        a.append(.received(.setup(Demo.setup, id: nil, error: nil)))
        a.append(.received(.phrases(own: self == .nocommands ? [] : Demo.phrases, builtIn: Demo.builtIn)))
        if self == .computer { a.append(.sent(.setup(id: "v", SetupChange(voice: "piper")))) }
        if self == .empty { return a }
        a += [.received(.heard(text: "How's the refactor going?")),
              .received(.delta(turnId: "1", block: 0, text: "Two of the three modules are done. The tests are still running.")),
              .received(.heard(text: "Push it when they pass."))]
        switch self {
        case .approval, .approving, .two:
            if self == .two {
                a.append(.received(.approval(id: "w", tool: "Edit", summary: "Edit: ios/project.yml", detail: "Raise the version", session: "iPhone redesign")))
            }
            a.append(.received(.approval(id: "x", tool: "Run", summary: "Run: git push origin main",
                                         detail: "git push origin main\n\nPushes the finished branch.", session: "Voice sound check")))
            if self == .approving { a.append(.sent(.decide(id: "x", allow: true))) }
        case .speaking:
            a += [.received(.approval(id: "x", tool: "Run", summary: "Run: git push origin main", detail: "", session: "Voice sound check")),
                  .received(.approvalDone(id: "x", allow: true, by: .owner)),
                  .received(.delta(turnId: "2", block: 0, text: "Pushed. The build is running, and I'll tell you when it's done.")),
                  .received(.sentence(turnId: "2", index: 0, text: "Pushed.")),
                  .received(.sentence(turnId: "2", index: 1, text: "The build is running, and I'll tell you when it's done.")),
                  .received(.speaking(turnId: "2", index: 0))]
        case .code:
            a += [.received(.delta(turnId: "2", block: 0, text: "This is the change.\n```\nfunc stop() {\n    room.leave(reason: .owner, notify: true, after: 0)\n}\n```\nIt also says why.")),
                  .received(.narration(text: "Edit: RoomController.swift")), .received(.error(text: "The agent could not read that file."))]
        case .asked:
            a.append(.received(.delta(turnId: "2", block: 0, text: "Should I push to staging or to production?")))
        case .meant:
            a += [.received(.heard(text: "Ship it.")), .received(.meant(text: Demo.phrases[0].text ?? "")),
                  .received(.delta(turnId: "2", block: 0, text: "The tests pass. I'm pushing now."))]
        case .muted:
            a.append(.sent(.mic(on: false)))
        default:
            break
        }
        return a
    }

    private var at: SessionState {
        switch self {
        case .working, .stopping, .settings, .typing, .speaking: return .working
        case .approval, .approving, .two: return .needsApproval
        case .asked: return .needsAnswer
        default: return .idle
        }
    }
}
#endif
