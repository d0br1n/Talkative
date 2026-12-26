// Every phone message variant, shared by the codec test and the Swift fixtures.
import { SESSION_STATES, type SessionInfo } from "../../src/shared/link";
import { PHONE_PROTOCOL, type FromPhone, type Phrase, type ToPhone } from "../../src/shared/phone";

/** One session in every state; the first is on Codex. */
const SESSIONS: SessionInfo[] = SESSION_STATES.map((state, i) => ({
  id: `s${i}`, title: `Fix the "${state}" café`, project: "talkative",
  harness: i === 0 ? "Codex" : "Claude", state, followed: i % 2 === 0,
}));

/** One of the owner's own voice commands of every kind. */
const OWN: Phrase[] = [
  { id: "p1", phrase: "Ship it", heard: ["chip it", "Chip it."], does: "say", text: "Run the tests.\nIf they pass, commit \"everything\" and push." },
  { id: "p2", phrase: "Work mode", heard: [], does: "new", project: "café", harness: "Codex" },
  { id: "p3", phrase: "Start fresh", heard: [], does: "new" },
  { id: "p4", phrase: "Back to the ear", heard: [], does: "switch", session: "s1", title: "Fix the ear" },
];

/** Not a valid string: encodePhone must not send it as it is. */
export const HALF_EMOJI = "🎉".slice(0, 1);

export const TO_PHONE_SAMPLES: ToPhone[] = [
  { t: "heard", text: "hi" },
  { t: "blockStart", turnId: "a", block: 0 },
  { t: "blockEnd", turnId: "a", block: 0 },
  { t: "delta", turnId: "a", block: 0, text: "x" },
  { t: "sentence", turnId: "a", index: 1, text: "Hello." },
  { t: "speaking", turnId: "a", index: 1 },
  { t: "narration", text: "running" },
  { t: "status", agent: "ready", thinking: false, jobs: 0, audio: true },
  { t: "error", text: "bad" },
  { t: "settings", verbosity: "normal", model: "sonnet", effort: "default" },
  { t: "settings", verbosity: "normal", model: "sonnet", effort: "default", mode: "ask", nextMode: "auto" },
  { t: "settings", verbosity: "normal", model: "sonnet", effort: "default", mode: "auto" },
  { t: "settings", verbosity: "normal", model: "sonnet", effort: "default", mode: "full" },
  { t: "approval", id: "p", tool: "Bash", summary: "s", detail: "{}", expiresAt: 1700000000000 },
  { t: "approval", id: "p", tool: "Bash", summary: "s", detail: "{}", expiresAt: 1700000000000, session: "Fix the ear" },
  { t: "approval", id: "p", tool: "Bash", summary: "s", detail: "{}", session: "Fix the ear" },
  { t: "approval", id: "p", tool: "Bash", summary: "s", detail: "{}" },
  { t: "approvalDone", id: "p", allow: false, by: "owner" },
  { t: "sessions", sessions: SESSIONS, focus: "s0" },
  { t: "sessions", sessions: SESSIONS.slice(1, 2), focus: null },
  { t: "sessions", sessions: [], focus: null },
  { t: "sessions", sessions: SESSIONS.slice(0, 1), focus: "s0", projects: ["talkative", "café"], harnesses: ["Claude", "Codex"] },
  { t: "sessions", sessions: [], focus: null, projects: [], harnesses: [] },
  // cut through an emoji, as a cap that counts UTF-16 units does
  { t: "approval", id: "p", tool: "Run", summary: `Run: git commit -m "${HALF_EMOJI}`, detail: HALF_EMOJI, session: HALF_EMOJI },
  { t: "sessions", sessions: [{ ...SESSIONS[4]!, title: `Ship it ${HALF_EMOJI}` }], focus: null },
  { t: "meant", text: "Run the tests.\nThen push." },
  { t: "phrases", own: OWN, builtIn: [{ phrase: "Stop", does: "Stops the agent." }] },
  { t: "phrases", own: [], builtIn: [], request: "r1" },
  { t: "phrases", own: OWN.slice(0, 1), builtIn: [], request: "r2", error: "\u201CStop\u201D is built in." },
  { t: "listened", phrase: "Ship it", text: "Chip it.", fits: false },
  { t: "listened", phrase: "Ship it", text: "Ship it.", fits: true },
  { t: "listened", phrase: "Shop", text: "Stop.", fits: false, problem: "It sounds like \u201CStop\u201D, which is built in." },
];

export const FROM_PHONE_SAMPLES: FromPhone[] = [
  { t: "hello", protocol: PHONE_PROTOCOL },
  { t: "mic", on: true },
  { t: "audio", on: false },
  { t: "said", text: "hello" },
  { t: "decide", id: "p", allow: true },
  { t: "settings" },
  { t: "settings", verbosity: "brief" },
  { t: "settings", verbosity: "full", model: "opus", effort: "high" },
  { t: "settings", mode: "auto" },
  { t: "settings", mode: "ask" },
  { t: "command", name: "stop" },
  { t: "command", name: "new conversation" },
  { t: "command", name: "quiet" },
  { t: "log", level: "info", text: "connected" },
  { t: "log", level: "error", text: "mic failed" },
  { t: "focus", id: "s1" },
  { t: "newSession" },
  { t: "newSession", project: "café", harness: "Codex" },
  { t: "newSession", harness: "Claude" },
  { t: "harnesses" },
  ...OWN.map((p, i): FromPhone => ({ t: "savePhrase", request: `r${i}`, ...p })),
  { t: "dropPhrase", request: "r9", id: "p1" },
  { t: "listen", phrase: "Ship it" },
  { t: "listen", phrase: "Ship it", id: "p1" },
  { t: "listen" },
];

type Setup = Extract<ToPhone, { t: "setup" }>;
const SETUP: Setup = {
  t: "setup", voice: "piper-medium", voices: [{ id: "piper-medium", name: "Piper" }], speech: "moonshine-base", speeches: [{ id: "moonshine-base", name: "Moonshine" }],
  harnesses: [], connection: "tailscale", version: "0.5.0", notes: [],
};

/**
 * Protocol 3, on a list of their own: an app that says 2 is never sent these, and its codec does not know them.
 * `connection` and what a note is about can get values that an app does not know: it must keep the rest.
 */
export const SETUP_TO_PHONE_SAMPLES: Setup[] = [
  SETUP,
  {
    ...SETUP, id: "7", voices: [{ id: "kokoro", name: "Kokoro" }, ...SETUP.voices], terminals: true, newer: "0.6.0",
    harnesses: [
      { id: "claude", name: "Claude Code", on: true, sessions: 2 },
      { id: "codex", name: "Codex", on: false, sessions: 0 },
      { id: "copilot", name: "Copilot", on: true, sessions: 0, step: "Turn on its experimental mode on the computer: copilot config experimental true" },
    ],
    notes: [{ what: "terminals", text: "When these are off, the phone talks to a Claude of its own.", locked: false }, { what: "connection", text: "The connection is changed on the computer.", locked: true }],
  },
  { ...SETUP, id: "8", error: "Kokoro didn't start on this computer, so it stays with Piper. The computer's log says why.", terminals: false, connection: "relay" },
  { ...SETUP, connection: "network", notes: [{ what: "voice", text: "x", locked: true }, { what: "speech", text: "x", locked: false }] },
  { ...SETUP, connection: "local", notes: [{ what: "terminals", text: "The agent side isn't connected.", locked: true }, { what: "unpair", text: "x", locked: true }] },
];

export const SETUP_FROM_PHONE_SAMPLES: Extract<FromPhone, { t: "setup" }>[] = [
  { t: "setup", id: "1" },
  { t: "setup", id: "2", voice: "kokoro" },
  { t: "setup", id: "3", speech: "moonshine-base", voice: "piper-medium" },
  { t: "setup", id: "4", terminals: false },
  { t: "setup", id: "5", harnesses: [{ id: "codex", on: false }, { id: "claude", on: true }] },
  { t: "setup", id: "6", unpair: true },
];

/** A list of one session with some fields changed; `undefined` leaves one out. */
const sessionWith = (over: Record<string, unknown>) =>
  JSON.stringify({ t: "sessions", sessions: [{ ...SESSIONS[4], ...over }], focus: null });

/** Bad for both codecs. A session state the app does not know is not here: the app keeps that session. */
export const BAD_SAMPLES: { dir: "toPhone" | "fromPhone"; json: string }[] = [
  { dir: "toPhone", json: "{" },
  { dir: "fromPhone", json: "{" },
  { dir: "toPhone", json: '{"t":"nope"}' },
  { dir: "fromPhone", json: '{"t":"nope"}' },
  { dir: "fromPhone", json: '{"t":"mic"}' },
  { dir: "toPhone", json: '{"t":"settings","verbosity":"normal","model":"sonnet"}' },
  { dir: "fromPhone", json: '{"t":"settings","model":"gpt"}' },
  { dir: "fromPhone", json: '{"t":"settings","mode":"full"}' },
  { dir: "fromPhone", json: '{"t":"command","name":"approve"}' },
  { dir: "toPhone", json: '{"t":"status","agent":"x","thinking":false,"jobs":0,"audio":true}' },
  { dir: "fromPhone", json: '{"t":"said","text":5}' },
  { dir: "fromPhone", json: '{"t":"log","level":"debug","text":"x"}' },
  { dir: "toPhone", json: '{"t":"approval","id":"p","tool":"Bash","summary":"s","detail":"{}","expiresAt":"soon"}' },
  { dir: "toPhone", json: '{"t":"approval","id":"p","tool":"Bash","summary":"s","detail":"{}","expiresAt":null}' },
  { dir: "toPhone", json: '{"t":"approval","id":"p","tool":"Bash","summary":"s","detail":"{}","session":5}' },
  { dir: "toPhone", json: '{"t":"sessions","sessions":[]}' },
  { dir: "toPhone", json: '{"t":"sessions","sessions":[],"focus":5}' },
  { dir: "toPhone", json: '{"t":"sessions","focus":null}' },
  { dir: "toPhone", json: '{"t":"sessions","sessions":{},"focus":null}' },
  { dir: "toPhone", json: '{"t":"sessions","sessions":["a"],"focus":null}' },
  { dir: "toPhone", json: sessionWith({ followed: undefined }) },
  { dir: "toPhone", json: sessionWith({ followed: 1 }) },
  { dir: "toPhone", json: sessionWith({ title: null }) },
  { dir: "toPhone", json: sessionWith({ state: 5 }) },
  { dir: "toPhone", json: '{"t":"sessions","sessions":[],"focus":null,"projects":"shop"}' },
  { dir: "toPhone", json: '{"t":"sessions","sessions":[],"focus":null,"harnesses":["Claude",5]}' },
  { dir: "toPhone", json: '{"t":"sessions","sessions":[],"focus":null,"harnesses":null}' },
  { dir: "fromPhone", json: '{"t":"newSession","project":5}' },
  { dir: "fromPhone", json: '{"t":"newSession","harness":null}' },
  { dir: "toPhone", json: '{"t":"meant"}' },
  { dir: "toPhone", json: '{"t":"phrases","own":[]}' },
  { dir: "toPhone", json: '{"t":"phrases","own":[{"id":"a","phrase":"x","does":"say"}],"builtIn":[]}' },
  { dir: "toPhone", json: '{"t":"phrases","own":[{"id":"a","phrase":"x","heard":[5],"does":"say"}],"builtIn":[]}' },
  { dir: "toPhone", json: '{"t":"phrases","own":[],"builtIn":[{"phrase":"Stop"}]}' },
  { dir: "toPhone", json: '{"t":"listened","phrase":"x","text":"x"}' },
  { dir: "toPhone", json: '{"t":"listened","text":"x","fits":true}' },
  { dir: "fromPhone", json: '{"t":"savePhrase"}' },
  { dir: "fromPhone", json: '{"t":"dropPhrase","id":"p1"}' },
  { dir: "fromPhone", json: '{"t":"listen","phrase":5}' },
  { dir: "fromPhone", json: '{"t":"focus"}' },
  { dir: "fromPhone", json: '{"t":"focus","id":3}' },
];

const setupWith = (over: Record<string, unknown>) => JSON.stringify({ ...SETUP, ...over });

export const SETUP_BAD_SAMPLES: { dir: "toPhone" | "fromPhone"; json: string }[] = [
  { dir: "fromPhone", json: '{"t":"setup"}' },
  { dir: "fromPhone", json: '{"t":"setup","id":1}' },
  { dir: "toPhone", json: '{"t":"setup"}' },
  { dir: "toPhone", json: setupWith({ voice: undefined }) },
  { dir: "toPhone", json: setupWith({ voices: ["kokoro"] }) },
  { dir: "toPhone", json: setupWith({ voices: [{ id: "kokoro" }] }) },
  { dir: "toPhone", json: setupWith({ terminals: "on" }) },
  { dir: "toPhone", json: setupWith({ harnesses: [{ id: "claude", name: "Claude Code", on: 1, sessions: 0 }] }) },
  { dir: "toPhone", json: setupWith({ notes: [{ what: "voice", text: "x" }] }) },
  { dir: "toPhone", json: setupWith({ version: null }) },
];
