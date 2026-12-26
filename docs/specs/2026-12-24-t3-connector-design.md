# Design: talk to every agent session, through T3 Code (milestone 4)

Date: 2026-12-24. Status: direction approved by the owner in conversation; the calls in section 12 are for the owner to check.
This document extends [`2026-11-24-phone-voice-agent-design.md`](2026-11-24-phone-voice-agent-design.md) and replaces it where they differ: its non-goal on several sessions (3) and its constraint that the agent side only drives `claude -p` (5.5).

## 1. Intent

Claude Code now has its own spoken conversations (beta since 2026-12-15), one session at a time. The owner wants Talkative to be the voice for **all** their agent sessions, across harnesses and subscriptions: pick any session, talk to its main agent, and hear when another one finishes or needs something.

T3 Code (MIT) already runs those sessions: Claude Code, Codex, OpenCode and others, on the owner's own logins. Talkative connects to an **unmodified** T3 Code server as one more client. It is not a fork, and it ships no T3 Code source.

## 2. Goals

1. Talk to the main agent of any T3 Code thread, on any harness, with the same ear, mouth, barge-in and phone app as today.
2. Say which session you mean, by name or number, and always know which one you are talking to.
3. Hear, unprompted, when a session you have talked to finishes or fails, and when any active session needs an approval or an answer.
4. Start a new session by voice, in a project, on a harness.
5. Keep the first spoken sentence close to today's delay (5.3 of the first spec).
6. Keep the single-Claude agent side working, chosen by configuration, for owners without T3 Code.

## 3. Non-goals

- A model that interprets commands or relays for the agents. You talk to the agents themselves. Session commands are a small fixed grammar.
- Approving by voice. Approvals stay on the phone (6.8 of the first spec).
- Managing T3 Code: projects, worktrees, diffs, settings, archiving.
- Talking to provider-run subagents. They are read-only in T3 Code; you talk to their parent.
- "What you missed" on rejoin (6.7 of the first spec), which is still to be built.
- Several T3 Code servers at once.

## 4. Anti-goals

- The owner's words reaching the wrong session. When the target is unclear, ask; never guess.
- A session change the owner did not hear.
- Speech stopping forever because T3 Code restarted or its connection dropped.
- Declining, approving or answering anything in T3 Code that the owner did not decide.

## 5. What was measured

On 2026-12-24, T3 Code 0.1.17 on this repo's Oracle ARM server, Claude Sonnet 5.6, over the connection this design uses:

- Pairing by token, listing, launching, sending, streaming, approving and interrupting all work from a non-T3 client.
- T3 Code releases assistant text at Markdown paragraph boundaries, not word by word. With a request for a short first sentence in its own paragraph, first text came 1.1–2.2 s after the run reached `running` (4 follow-ups in an open thread) and 2.1 s in a new thread (1 run). A plain one-paragraph reply arrived whole at 3.1 s (1 run). These few runs show the approach works.
- The comparison goal 5 needs, from the live check (11): the first sentence was ready a median 1.3 s after the turn was sent through T3 Code (1.1–2.2 s), and 0.9 s through `claude -p` (0.8–1.0 s). Eight questions each, Sonnet at default effort, idle session, one sitting. T3 Code costs about 0.4 s and varies more.
- A message sent mid-run with `deliveryIntent: "steer"` reached Claude: it moved a 14 s command to the background and answered 8 s later, in the same run.
- Focusing an existing thread, idle or mid-run, gives a snapshot with all its messages. Questions, declining, and a background job waking the agent with a new run all behave as this design needs. All were recorded, and the recordings drive the fake server in the tests.
- `run.updated` with status `completed` arrives **twice** per run (the turn, then its checkpoint). A client must end a turn once, by run id.
- Codex was not tested: it is not installed on this machine.
- T3 Code's Linux binary does not start on Oracle's UEK kernel ([pingdotgg/t3code#12628](https://github.com/pingdotgg/t3code/issues/12628)). See 10.

## 6. Architecture

```
iPhone app ── audio + data ──▶ VOICE SIDE ◀── link (WebSocket, text) ── AGENT SIDE
                               ear, mouth, session commands,             T3 connector ──▶ T3 Code server
                               announcements                             (or the single       └─ Claude, Codex, …
                                                                          Claude coordinator)
```

Only the agent side changes backend. `bun src/main.ts agent` runs the T3 connector when `agent.t3` is in the config, and the Claude coordinator otherwise. The connector runs on the same machine as T3 Code and reaches it on loopback.

| Unit | Does | Depends on |
|---|---|---|
| `src/t3/rpc.ts` | One WebSocket: Effect RPC as JSON (Request, Chunk, Ack, Exit, Ping), requests and streams | nothing of ours |
| `src/t3/client.ts` | Version check, ticket, reconnect with backoff, the two subscriptions, the commands | `rpc.ts`, `wire.ts` |
| `src/t3/wire.ts` | T3 Code's JSON to our types and back; tolerant of missing and unknown fields | nothing |
| `src/t3/directory.ts` | Projects, sessions and their state from the shell stream | `wire.ts` |
| `src/t3/connector.ts` | Focus, turns, approvals, questions, session events: T3 Code to link messages and back | the above, `shared/link.ts` |
| `src/voice/sessions.ts` | The voice's mirror of the session list; name and number matching | `shared/link.ts` |
| `src/voice/session-commands.ts` | The spoken grammar (8.1), pure | `sessions.ts` |

### 6.1 Which sessions exist

A **session** is a T3 Code thread that is top-level (not a subagent, a task handed over from a linked machine, or a workflow's step), not archived, not settled and not snoozed. At most 30, ordered: needs the owner, then working, then most recently updated.

State, in this order of precedence: `needsApproval`, `needsAnswer`, `working` (a live run, pending background work or running subagents), `failed`, `idle`.

### 6.2 Focus and following

- **Focus** is the one session the owner's words go to and whose replies are spoken in full. The connector owns it. It survives a restart, in `~/.talkative/t3-state.json`.
- With no focus, speech is not sent anywhere: the voice asks which session, and lists them.
- A session is **followed** once the owner has focused it. Follows are kept with the focus and end when the session leaves the list.
- **Words never go to a session the owner did not mean.** A change of focus is asked for and then confirmed. What the owner says in between waits for the confirmation; if the change fails, or the focus moved while they were talking, their words are not sent and they hear so.
- Changing focus silences what is being spoken, ends the old session's open turns on the link, and is always confirmed aloud with the title and harness. The old session's agent keeps working.

### 6.3 Turns

- An owner's turn is `message.dispatch` with our own message id. `run.created.userMessageId` ties a new run to the turn.
- **Speaking while the agent works steers it** (`deliveryIntent: "auto"`): the words reach the running turn, and no new run is created. T3 Code queues them instead when a steer would be refused: just after a stop, or while a run is starting. Queuing, as in the single-Claude mode, would mean minutes of unexplained silence, because these agents were not told to keep their turns short. The steered message appears in the thread with the running run's id: at that point the connector ends the turn that was open on that run and gives the rest of its output to the new one.
- An agent that waits for an approval cannot hear anything until it is answered. Words sent to it then are kept by T3 Code, do not decline the approval, and the voice says that they wait.
- **"Stop"** cancels the owner's own voice messages that are still queued in the focused session, then interrupts the live run with `holdQueue: true`, so nothing starts in its place. Words that had no run yet when they said stop are looked up and stopped wherever they turn up, even after the owner has moved on.
- Runs in the focused session that the owner did not start by voice (typed at the desk, or background work waking the agent) are spoken as `origin: "agent"` turns.
- Text already in the thread when it is focused is not spoken, except the last words of a run that ended just before, which nobody has announced yet.
- **When the link to the voice drops,** the connector stops reading the thread. On the next welcome it opens the open turns again and reads the thread afresh, so a reply that came meanwhile is spoken then. The voice confirms each block it has whole; one it never confirmed is sent again, so a drop can repeat a reply but not lose one.
- The connector confirms each of the owner's turns as it arrives. Words that nobody confirmed, because the link dropped or is dead, are never sent twice: the voice says "I'm not sure your last words got through." After a reconnect the connector takes a fresh snapshot and passes on only what goes beyond what it already sent; a run that ended meanwhile ends its turn then. It does not use T3 Code's resume cursors.
- Each assistant message is a block. If T3 Code rewrites text it already sent, the rest of that message goes out as a new block, without repeating the common start.
- Commands and file changes become `tool` messages; T3 Code's own steps (workspace preparation, checkpoints) do not.
- A run ends its turn once. `failed` carries the thread's last error. `interrupted` and `cancelled` end it as ok, because the owner did that.

### 6.4 The spoken style

T3 Code owns the agent process, so there is no system prompt to append to. Each voice message ends with one bracketed line that asks for a spoken reply: a first sentence under twelve words in a paragraph of its own, short paragraphs, code only in code blocks, long work in the background, and the verbosity. It goes at the end, so T3 Code's generated titles come from the owner's words.

### 6.5 Approvals and questions

- When any session starts waiting, the connector reads the request's details from the thread and sends an `approval` or a `question` with the session's title.
- **Approve** sends `accept`; **deny** sends `decline`. Never `acceptForSession` or `acceptAlways`.
- T3 Code's requests wait until someone answers, on the phone or in T3 Code. The connector never answers on a timeout, so these cards have no deadline. If the owner answers in T3 Code, the card goes away.
- **Questions** are spoken with their options, one at a time. The owner's next words to that session are the answer to it, if they began to speak after they heard it, and are sent only once every question in the request is answered. Words that plainly name one option count as that option, even when they are also a command ("continue"); anything more ("don't delete") goes in the owner's own words. A question in another session is announced; the owner switches to it to answer.
- Requests only the owner can satisfy in T3 Code (secrets, sign-ins) are announced as such.

### 6.6 Session events

A followed session that is not focused is announced when it finishes (no live run, no background work left) or fails: its title, then the first sentence of its last message. The announcement waits for the owner to stop talking and for the reply they are hearing, but not for the end of a long run that has gone quiet. One that was cut before it began to sound is said again later.

### 6.7 Failure

| What happens | What the owner hears |
|---|---|
| T3 Code is unreachable or restarts | "I can't reach T3 Code." and then "T3 Code is back." |
| The token is missing, expired or revoked | "T3 Code won't let me in." The log says how to issue a new one |
| T3 Code speaks another protocol version | "This version of T3 Code isn't supported." |
| A message is refused | "I didn't send what you said.", with the reason on the phone |
| A run fails, even long after its first words | "It failed:" and the reason, when it is short |

Reconnects use backoff from 0.5 s to 10 s, forever. A server version Talkative was not tested with is logged once and still used; the protocol version must be exactly 2.

T3 Code can be set to hold all text until a turn ends (`responseStreamingMode: "turn"`). Replies then start late whatever the agent writes, so the connector and the setup command say so.

## 7. The link (version 2)

All single-Claude messages stay. New or changed, agent to voice:

- `agent.state` also `"unreachable" | "refused" | "unsupported"`, and `agent.backend?: "claude" | "t3"`.
- `sessions { sessions: SessionInfo[], focus: string | null, projects: string[], harnesses: string[] }` on every welcome and change. `SessionInfo { id, title, project, harness, state, followed }`. Its presence turns session mode on in the voice.
- `agent.mode?: "ask" | "auto" | "full"`: what the focused session's agent does before it acts, from its runtime mode in T3 Code. `agent.nextMode?`: what the owner chose, until T3 Code takes it.
- `turnStart.session?`: the session id.
- `approval.session?`: the session's title; `approval.waits?: true`: no deadline.
- `question { id, session, text, options }`, where `session` is the session id, and `questionDone { id }`.
- `sessionEvent { id, session, kind: "finished" | "failed", text }`: sent on every welcome until the voice confirms it.
- `got { turnId }`: the connector has these words.
- `sessions.waiting?`: the ids of every open approval and question. One the voice still shows and that is not among them is over.
- `notice { text, refused? }`: one line for the owner, spoken and shown. `refused` is the id of a `newSession` that cannot be made.
- `turnEnd.refused?: true`: the owner's words were not sent anywhere.

Voice to agent:

- `turn.session?`: the session the owner was talking to when they started to speak. The connector refuses a turn meant for another one, so a switch made while words are still being recognised cannot misdirect them.
- `turn.question?`: the question they had heard by then. Only then are the words its answer.
- `focus { id }`.
- `got { what }`: the voice has `<turnId>/<block>` or `event/<id>` whole.
- `newSession { id, project?, harness? }`: the voice makes up the id, and only a focus on it confirms the new session. Missing values come from the focused session. Nothing is created until the next turn, whose words become the first message.
- `harnesses`: the owner is about to choose one, so look which are ready now. T3 Code itself looks only now and then, and one that was just installed would stay unknown. What it finds arrives as a new `sessions`, like every other change of T3 Code's agents (`subscribeServerConfig`).

Two projects of one title are named with the folder they are in ("shop in work", "shop in old"), everywhere.

## 8. The voice side

### 8.1 Spoken session commands

A whole utterance, matched after normalising. Anything else goes to the focused session.

| Say | Does |
|---|---|
| "what's running", "list sessions", "which sessions", "who needs me" | speaks the list, numbered, at most five, then how many more |
| "switch to …", "talk to …" | a name, or "number two" from the last list spoken. With no match: four words or fewer after the verb gets "I can't find that session"; anything longer is an instruction ("switch to the staging branch and rerun the tests") and goes to the agent. "Twitch to" and "which to", which the recogniser made of "switch to" in testing, count only when a session's name follows |
| "tell … to …", "ask … to …" | focuses that session and sends the rest, but only when the name is the whole title, two or more words of it in a row, "the … session" or a number, and fits one session. If it fits several, the voice asks which and keeps the words. Otherwise it is an ordinary turn ("tell the user to log in") |
| "who am I talking to", "which session is this" | says the focused session |
| "new session", with optional "in \<project\>" and "with \<harness\>" | as `newSession` |
| "new conversation" | a new session in the same project and harness |

Since December 26, 2026 the owner can add commands of their own: [`2026-12-26-voice-commands-design.md`](2026-12-26-voice-commands-design.md). The first of these that fits wins: "stop"; an answer that names an option of the question the owner has heard; the other fixed commands; an answer to what the voice asked; the session commands above; the owner's own; and anything else is for the agent. None of their own can have the words of one above, or begin like one.

**Matching a name:** the spoken words against the title, project and harness. All spoken words must be found, allowing small recognition errors on words of five letters or more. One match switches. Several: the voice lists those and asks, and the next words may be just the number or the name. A name that is the whole of one title beats longer ones. None: it says so. It never picks the closest.

### 8.2 The phone

Phone protocol 2 adds `sessions` and, from the phone, `focus { id }`. `approval.expiresAt` becomes optional. The voice remembers the protocol the phone said in `hello`: an app on protocol 1 gets no `sessions`, and gets approvals with a deadline 24 hours away, so an installed app keeps working by voice.

The app shows the focused session's title at the top. Tapping it opens the list, and tapping a session switches to it. A new session is started from that list. The app then asks for the agent and the project, and starts out with those of the focused session. For that, `sessions` to the phone has carried `projects` and `harnesses` since December 26, 2026, and the phone answers with `newSession { project?, harness? }`, by exactly those names. It sends `harnesses` when the choice opens. The version stays 3: an app that gets no such lists sends the command "new conversation" as before, and an older app takes no notice of them. An approval card names its session when that is not the one on screen. A card without a deadline says that it waits for an answer here or in T3 Code.

The owner's own voice commands, and the list of what is built in, are on the phone too: `phrases`, `meant` and `listened` to it, and `savePhrase`, `dropPhrase` and `listen` from it. They are in section 5 of [the same design](2026-12-26-voice-commands-design.md), and the version stays 3 for them as well.

Model and effort in the settings act on the focused session, and only when its harness is Claude. Otherwise the phone is told why nothing changed.

`settings.mode` from the phone is `ask` or `auto`, for the focused session of any harness that has it. To the phone, `settings` carries `mode` and `nextMode` as the agent side reports them; an app that does not know a mode still takes the settings. T3 Code 0.1.17 refuses `thread.runtime-mode.set` while a turn is active, which is when an approval is on the screen and the owner wants auto, and for Claude also while work left in the background runs. So the connector keeps the choice and sets it when the session is done. The two choices are not kept alike. `ask` survives an outage of T3 Code, a dropped link and a restart of the agent side; only one that the voice could not pass on yet is lost if the voice restarts too. `auto` is refused when T3 Code is away, and one that waits is forgotten when the agent side restarts or its link to the voice drops. It does not answer the approvals of the run under way itself: that would be full access, without the harness's own check.

## 9. Security

- The token is issued by the owner with `t3 auth session issue`, limited to `orchestration:read` and `orchestration:operate`. It is read from standard input, never from an argument, and kept in `~/.talkative/t3-token`, mode 600. It is never logged or put in a URL; the socket uses T3 Code's short-lived ticket.
- `orchestration:operate` lets its holder run agents as the owner. The connector only sends it to loopback, a Tailscale address or an `https` URL, and refuses anything else.
- Sessions started by voice run in `auto-accept-edits`, not in T3 Code's default of full access, which matches what the Claude coordinator does today. `agent.t3.mode` changes it. Existing sessions keep the mode they have.
- The app can switch a session between asking and auto mode. In auto mode the harness judges each action; seen with Claude on T3 Code 0.1.17, it ran a forced push and a `sudo` command that the owner had asked for without a question, and what it does ask arrives as an ordinary approval. The microphone is open, so words not meant for the agent can then lead to commands. Therefore only a tap changes the mode, never speech; full access cannot be given from the app and does not pass to new sessions; the main screen names the mode; and it has a mute button.
- Titles, messages and questions from T3 Code are spoken and shown. They are never matched as commands.

## 10. Setting it up

`bun src/main.ts t3 --url http://127.0.0.1:3773` reads the token from standard input, checks it against the server and writes the config. `bun src/main.ts t3 --off` goes back to the Claude coordinator. `deploy/README.md` covers it, including Oracle Linux, where `scripts/t3-uek-fix.py` applies the workaround from the T3 Code issue: it shortens one size field in the program's header.

## 11. Testing

- Unit tests with a fake T3 Code server that speaks the same RPC, driven by events recorded from the real one.
- Three rounds of adversarial review: the connector and the app; the voice and the seam between them; and a replay of all findings with random conversations through the real connector and voice against a simulated T3 Code.
- Voice tests in the existing harness: every command, ambiguity, focus changes mid-reply, announcements while the owner speaks.
- Swift codec fixtures regenerated, and store tests for sessions.
- A live check, `bun scripts/t3-live-check.ts`, against a real T3 Code server: it reports dispatch-to-first-text on an idle, existing thread over ten turns, next to the same prompts through `claude -p`. It is run by hand because it uses the owner's subscription.
- Acceptance: typed turns from the fake phone through the voice, the link, the connector and a real T3 Code server, with two sessions, a switch and an approval.
- By hand, on the phone: switching by voice with the screen locked, and a Codex session.

### Known gaps

- News of a session that ends while the agent side itself restarts is not told (part of "what you missed", 3).
- A session left in the moment between its last words and the end of its run may be announced although its reply was heard.
- Very rapid switches back and forth within one link round trip can confirm the first one early.

## 12. Calls made here (for the owner to check)

- A fixed command grammar rather than a model that interprets commands: predictable and private, but less forgiving.
- Completion is announced only for sessions you have talked to; approvals and questions for every active session.
- Voice-started sessions use `auto-accept-edits`.
- T3 Code approvals wait forever instead of counting as a denial after 30 minutes.
- Speaking while an agent works steers it instead of queuing.
- The single-Claude mode stays.
- An untested T3 Code version is used with a warning, not refused.
