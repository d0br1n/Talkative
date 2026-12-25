import { describe, expect, test } from "bun:test";
import {
  LINK_VERSION, LinkError, SESSION_STATES, decodeAgentToVoice, decodeVoiceToAgent, encodeLink,
  type AgentToVoice, type VoiceToAgent,
} from "../../src/shared/link";

const SESSIONS = SESSION_STATES.map((state, i) => ({ id: `s${i}`, title: "Fix login", project: "shop", harness: "Codex", state, followed: i > 0 }));

const agentToVoice: AgentToVoice[] = [
  { t: "hello", version: LINK_VERSION, secret: "s" },
  { t: "agent", state: "ready" },
  { t: "agent", state: "crashed", detail: "exit 1" },
  { t: "agent", state: "ready", model: "opus", effort: "high" },
  { t: "agent", state: "ready", model: "opus", effort: "high", mode: "ask", nextMode: "auto", backend: "t3" },
  { t: "agent", state: "ready", mode: "full", backend: "t3" },
  { t: "agent", state: "unreachable", detail: "closed", backend: "t3" },
  { t: "agent", state: "refused", backend: "t3" },
  { t: "agent", state: "unsupported", backend: "t3" },
  { t: "agent", state: "ready", backend: "claude" },
  { t: "sessions", sessions: SESSIONS, focus: "s1", projects: ["shop"], harnesses: ["Claude", "Codex"] },
  { t: "sessions", sessions: [], focus: null, projects: [], harnesses: [] },
  { t: "turnStart", turnId: "a", origin: "owner" },
  { t: "turnStart", turnId: "a", origin: "agent", session: "s1" },
  { t: "turnStart", turnId: "a", origin: "agent" },
  { t: "blockStart", turnId: "a", block: 0 },
  { t: "delta", turnId: "a", block: 0, text: "hi" },
  { t: "blockEnd", turnId: "a", block: 0 },
  { t: "tool", turnId: "a", phase: "start", name: "Bash", summary: "ls" },
  { t: "job", phase: "start", id: "j", label: "build" },
  { t: "job", phase: "end", id: "j", label: "build", summary: "ok" },
  { t: "turnEnd", turnId: "a", ok: true },
  { t: "turnEnd", turnId: "a", ok: false, error: "boom" },
  { t: "approval", id: "p", tool: "Bash", summary: "Bash: git push origin main", detail: "{}" },
  { t: "approval", id: "p", tool: "Run", summary: "Run: git push", detail: "", session: "Fix login", waits: true },
  { t: "approvalDone", id: "p", allow: true, by: "timeout" },
  { t: "question", id: "q", session: "s1", text: "Which colour?", options: ["Blue", "Green"] },
  { t: "question", id: "q", session: "s1", text: "Its name?", options: [] },
  { t: "questionDone", id: "q" },
  { t: "sessionEvent", id: "e3", session: "s1", kind: "finished", text: "All done." },
  { t: "sessionEvent", id: "e4", session: "s1", kind: "failed", text: "" },
  { t: "notice", text: "No agent is ready." },
  { t: "notice", text: "No agent is ready.", refused: "n1" },
  { t: "turnEnd", turnId: "o-2", ok: false, error: "not sent", refused: true },
  { t: "setup", terminals: false, harnesses: [], note: "The phone talks to a Claude of its own." },
  { t: "setup", terminals: true, harnesses: [{ id: "codex", name: "Codex", on: true, sessions: 1 }, { id: "pi", name: "Pi", on: true, sessions: 0, step: "Install the plugin" }], fixed: true, id: "x", error: "no" },
];
const voiceToAgent: VoiceToAgent[] = [
  { t: "welcome", version: 1 },
  { t: "turn", turnId: "a", text: "hello", verbosity: "brief" },
  { t: "interrupt" },
  { t: "newConversation" },
  { t: "settings" },
  { t: "settings", model: "opus", effort: "high" },
  { t: "settings", mode: "auto" },
  { t: "settings", mode: "ask", id: "ask-1" },
  { t: "decide", id: "p", allow: false },
  { t: "focus", id: "s1" },
  { t: "newSession", id: "n1" },
  { t: "newSession", id: "n1", project: "shop", harness: "Codex" },
  { t: "setup", id: "x" },
  { t: "setup", id: "x", terminals: true, harnesses: [{ id: "codex", on: false }] },
];

describe("link codec", () => {
  test("round-trips every AgentToVoice variant", () => {
    for (const m of agentToVoice) expect(decodeAgentToVoice(encodeLink(m))).toEqual(m);
  });
  test("round-trips every VoiceToAgent variant", () => {
    for (const m of voiceToAgent) expect(decodeVoiceToAgent(encodeLink(m))).toEqual(m);
  });
  test("missing field throws LinkError", () => {
    expect(() => decodeVoiceToAgent('{"t":"turn","turnId":"a"}')).toThrow(LinkError);
  });
  test("unknown t throws", () => {
    expect(() => decodeAgentToVoice('{"t":"nope"}')).toThrow(LinkError);
  });
  test("malformed JSON and non-objects throw", () => {
    expect(() => decodeAgentToVoice("{")).toThrow(LinkError);
    expect(() => decodeAgentToVoice("[]")).toThrow(LinkError);
    expect(() => decodeVoiceToAgent("null")).toThrow(LinkError);
  });
  test("mistyped or bad enum field throws", () => {
    expect(() => decodeAgentToVoice('{"t":"agent","state":"bogus"}')).toThrow(LinkError);
    expect(() => decodeAgentToVoice('{"t":"delta","turnId":"a","block":"0","text":"x"}')).toThrow(LinkError);
    expect(() => decodeVoiceToAgent('{"t":"settings","effort":"max"}')).toThrow(LinkError);
    // full access is only given in T3 Code
    expect(() => decodeVoiceToAgent('{"t":"settings","mode":"full"}')).toThrow(LinkError);
    expect(() => decodeAgentToVoice('{"t":"agent","state":"ready","effort":"max"}')).toThrow(LinkError);
    expect(() => decodeAgentToVoice('{"t":"agent","state":"ready","model":3}')).toThrow(LinkError);
    expect(() => decodeVoiceToAgent('{"t":"turn","turnId":"a","text":"x","verbosity":"loud"}')).toThrow(LinkError);
  });
  test("a list with one bad session is refused whole, and focus is a string or null", () => {
    const sessions = (list: unknown, focus: unknown = null) => JSON.stringify({ t: "sessions", sessions: list, focus, projects: [], harnesses: [] });
    const [good] = SESSIONS;
    expect(() => decodeAgentToVoice(sessions([good]))).not.toThrow();
    for (const bad of [{ ...good, state: "asleep" }, { ...good, followed: "yes" }, { ...good, title: undefined }, null, "s1"]) {
      expect(() => decodeAgentToVoice(sessions([good, bad]))).toThrow(LinkError);
    }
    expect(() => decodeAgentToVoice(sessions(good))).toThrow(LinkError);
    expect(() => decodeAgentToVoice(sessions([], 3))).toThrow(LinkError);
    expect(() => decodeAgentToVoice('{"t":"sessions","sessions":[],"projects":[],"harnesses":[]}')).toThrow(LinkError);
    expect(() => decodeAgentToVoice('{"t":"question","id":"q","session":"s","text":"x","options":[1]}')).toThrow(LinkError);
    expect(() => decodeAgentToVoice('{"t":"sessionEvent","session":"s","kind":"started","text":""}')).toThrow(LinkError);
  });
});
