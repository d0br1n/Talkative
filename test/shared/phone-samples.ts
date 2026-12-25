// Every phone message variant, shared by the codec test and the Swift fixtures.
import { SESSION_STATES, type SessionInfo } from "../../src/shared/link";
import { PHONE_PROTOCOL, type FromPhone, type ToPhone } from "../../src/shared/phone";

/** One session in every state; the first is on Codex. */
const SESSIONS: SessionInfo[] = SESSION_STATES.map((state, i) => ({
  id: `s${i}`, title: `Fix the "${state}" café`, project: "talkative",
  harness: i === 0 ? "Codex" : "Claude", state, followed: i % 2 === 0,
}));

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
  // cut through an emoji, as a cap that counts UTF-16 units does
  { t: "approval", id: "p", tool: "Run", summary: `Run: git commit -m "${HALF_EMOJI}`, detail: HALF_EMOJI, session: HALF_EMOJI },
  { t: "sessions", sessions: [{ ...SESSIONS[4]!, title: `Ship it ${HALF_EMOJI}` }], focus: null },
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
  { dir: "fromPhone", json: '{"t":"focus"}' },
  { dir: "fromPhone", json: '{"t":"focus","id":3}' },
];
