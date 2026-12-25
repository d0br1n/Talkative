# Design: a plugin for every harness, live sessions and QR pairing (milestone 6)

Date: 2026-12-25. Status: scope chosen by the owner in conversation ("also connect live sessions"); the calls in section 11 are for the owner to check.
This document extends [`2026-12-24-t3-connector-design.md`](2026-12-24-t3-connector-design.md) (the T3 spec). T3 Code stays a backend. Live sessions are a second one beside it.

## 1. Intent

Talkative should be a plugin that installs in any agent harness, with a skill that does the setup, so that a new owner gets from nothing to talking in one guided conversation. The plugin also links the sessions the owner already has open in their terminals, without T3 Code. The phone is paired by scanning a QR code.

## 2. Goals

1. One repository serves every harness. The owner installs it with that harness's own command.
2. A `setup` skill takes a machine from nothing to a paired phone. It asks before anything that needs `sudo`, opens a port, starts at login or changes the harness.
3. A session opened in a terminal shows up on the phone next to the T3 Code ones, with the same focus, commands, announcements and approvals.
4. Pairing by QR code. Typing the address and the code keeps working.
5. The desk keeps working as before: whoever answers first, at the desk or on the phone, has answered.

## 3. Non-goals

- Starting a new terminal session from the phone. New sessions are T3 Code's.
- Changing the model, effort or permission mode of a live session from the phone.
- Linking sessions nobody sits at: `claude -p`, SDK hosts, subagents, T3 Code's own agents.
- A public plugin directory listing.
- Windows without WSL2.

## 4. Anti-goals

- The owner's words, or an approval, reaching the wrong session.
- A plugin that slows down or breaks a harness when Talkative is not running, not set up, or old.
- One session listed twice, or one approval asked twice, because T3 Code and a plugin both see it.
- Anything on the tailnet or in the owner's browser being able to put words into a session.
- A pairing link that joins the phone to somebody else's server without the owner noticing.

## 5. Architecture

```
iPhone ─▶ VOICE SIDE ◀─ link ─ AGENT SIDE
                                 Connector: one focus, one list, one set of approvals
                                   └ Sources
                                      ├ T3Client ──────────▶ T3 Code server
                                      └ LiveClient
                                          ├ LiveServer (loopback HTTP) ◀── bridge in Claude Code, OpenCode, Pi, …
                                          └ Codex client ──▶ the daemon that every `codex` session runs on
```

The `Connector` of the T3 spec already holds what is hard: the focus, following, replies that survive a dropped link, questions, announcements, stop. It reaches its sessions through a small `Client` interface. `LiveClient` offers live sessions through that same interface, so nothing above it is written twice.

| Unit | Does | Depends on |
|---|---|---|
| `src/live/protocol.ts` | The messages between a bridge and the agent side, checked on arrival | nothing |
| `src/live/server.ts` | Loopback HTTP: the token, batches of events in, commands out by long poll | `protocol.ts` |
| `src/live/client.ts` | The live sessions, as a `Client` | `protocol.ts`, `t3/wire.ts` types |
| `src/live/codex.ts` | Codex's shared daemon, as live sessions | `client.ts` |
| `src/agent/sources.ts` | T3 Code and live sessions as one `Client` | both clients |
| `src/setup/` | `setup`, `doctor`, `pair`, services | `config.ts` |
| `plugins/talkative/` | The plugin: skills, manifests, bridges. Thin: the work is in the CLI | the installed CLI |

### 5.1 Three ways into a session

| Way | Harnesses | What it can do |
|---|---|---|
| **Module**: the harness runs our code inside the session | Claude Code, OpenCode, Pi, … | everything: word-by-word replies, words in, stop, approvals |
| **Daemon**: the harness has a server that the agent side joins | Codex | everything |
| **Hooks**: the harness runs a command at certain moments | the others | what its hooks allow; section 8 lists it per harness |

A bridge says what it can do, and the voice never promises more.

## 6. Live sessions

### 6.1 Which sessions

A session is linked when a person sits at it. In Claude Code that is `isInteractive` with a terminal surface; T3 Code's agents, `claude -p` and Talkative's own coordinator are not. `TALKATIVE_LIVE=off` in a session's environment keeps it out.

Ids are `live-<harness>-<the harness's session id>`, so the focus survives a restart of either end.

### 6.2 The protocol (version 1)

HTTP on `127.0.0.1`, port 7892. `~/.talkative/live.json` (mode 600) holds the address and a token. A bridge that finds no file does nothing; one that gets no answer looks again every few seconds. It never delays the harness.

- `POST /v1/up`: a numbered batch of events of one session. Every event names what it is about by id, and text carries its position, so a repeated batch changes nothing.
- `GET /v1/down`: a long poll of at most 25 s for commands. The next poll confirms the last.
- **409** from either means that the agent side does not know this bridge (it restarted). The bridge then sends its journal: the last turn and what is still open.
- **410** means that another terminal has the same session open and was used last. The bridge is quiet until a turn begins in its own terminal, or the other one is gone.
- The token is a new one each time the agent side starts. While it is down, bridges show the last one to whatever has the port.

Events: `turn`, `took`, `unsaid`, `text`, `tool`, `done`, `background`, `approval`, `question`, `desk`, `over`, `settled`, `bye`.
Commands: `say`, `stop`, `decide`, `answer`.

A session with no poll for 45 s is gone, unless it named a process that still runs.

### 6.3 Words in

- The bridge says when the words began a turn (`turn.by`) or entered the running one (`took`). Only then does the voice treat them as heard.
- **What was stopped stays in Claude Code's conversation, without a mark** when it had begun a turn. The bridge adds a note that names it and says that it no longer counts.
- **Stop takes back words that wait.** Seen in Claude Code: a message sent while it works starts a turn of its own after an interrupt. The bridge remembers which words were waiting at the stop and ends a turn that starts with them.

### 6.4 Approvals and questions

- The desk's dialog and the phone's card are open at the same time. The first answer counts.
- Claude Code asks through its ordinary `PermissionRequest` hook (`claude/hook.sh`, `src/live/claude.ts`), not through the bridge's module. Seen on a real Team login: a built-in guard passes over a user's module for these events, by design, and leaves ordinary hooks alone. A scripted model with an API key does not show that.
- That hook may not be told when the desk answers. The bridge watches the session's state and reports `settled`.
- A plan is announced, not asked: its dialog is about how to go on.
- The phone allows or denies this one call. A bridge never sends a rule, a mode or an "always".
- When the agent side goes away, an approval stays open at the desk. The hook asks again when it is back, unless the bridge says that the desk has answered.
- What a subagent of Claude Code asks is the exception: its dialog opens at the desk only once the hook has answered. The phone has 30 s, then the desk gets it and the owner hears so.

### 6.5 With T3 Code

- `Sources` merges both lists. Without T3 Code configured there is no trace of it in what the owner hears.
- T3 Code going away does not take the live sessions with it: the owner hears "I can't reach T3 Code.", its sessions stay listed, and words to them are refused.

## 7. Setup and pairing

### 7.1 The CLI does the work, the skill leads the conversation

- `talkative doctor [--json]` only looks. Per step: done, to do, or needs the owner, with the reason and the command.
- `talkative setup` does the steps that need no decision and is safe to repeat. Steps with consequences run only when named: `--with livekit`, `--with services`.
- The skill runs `doctor`, explains, asks, runs, and looks again.

The plugin's own folder is not where Talkative runs from: harnesses keep plugins in a folder that changes with every version. `scripts/install.sh` puts the program in `~/.talkative/app` and a launcher in `~/.talkative/bin/talkative`, which every skill and bridge uses.

### 7.2 The QR code

`talkative pair` prints a QR code with `talkative://pair?v=1&a=<host[:port]>&c=<word-word-word>`: the address and the one-time code, nothing else. Not the room token, not the link secret. The code still works once, changes after each pairing, and locks after five wrong tries.

- It is shown in the terminal only. The pairing port serves no page with it: other people's devices can be on the tailnet.
- An agent's command output is folded or hidden in most harnesses, so the skill has the owner run it: `! ~/.talkative/bin/talkative pair` where the harness has a `!` prefix, else in a terminal.

### 7.3 On the phone

- The pairing screen gets a scan button. The iPhone's own camera works too, through the `talkative://` link.
- A link never pairs by itself. Any web page can open one, and pairing with a stranger's server would hand them the microphone. The app shows the address, says what pairing means, and waits for a tap. If the phone is paired already, it says that this replaces the pairing.
- Only an address on the tailnet or this network is accepted without a warning.

## 8. Harnesses

Filled in from the tests of this milestone: see [`docs/harnesses.md`](../harnesses.md).

## 9. Security

- The live token lets its holder put words into the owner's sessions, like T3 Code's. It never leaves the machine: the server binds loopback only, and the file is mode 600.
- A web page cannot use it: requests with an `Origin` header are refused, and without the token everything is 401.
- What a session sends is spoken and shown, never matched as a command (as in the T3 spec, section 9).
- Installing a plugin runs its code in every session of that harness. The README says so.

## 10. Testing

- Unit tests for the protocol, the server, `LiveClient` and `Sources`; the whole path through the real `Connector` and voice.
- Each bridge against the **real harness** with a scripted model on loopback and a scratch home: a reply, words in, steering, stop, stop with words waiting, approve, deny, answered at the desk, a question, the agent side restarting. What could not be tested that way is listed as untested in `docs/harnesses.md`.
- The pairing link: the same samples checked by the TypeScript and the Swift side.
- The same bridges against a real login, where there is one: it showed what the scripted model could not (6.4).
- By hand, on the owner's phone: scanning, and one live session with a real login.

## 11. Calls made here (for the owner to check)

- Every session you sit at is linked once the plugin is installed; `TALKATIVE_LIVE=off` opts one out.
- Codex is joined through its shared daemon, which OpenAI labels experimental.
- Live sessions cannot be started, or have their mode changed, from the phone.
- A scanned link asks before it pairs.
