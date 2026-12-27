import { describe, expect, spyOn, test } from "bun:test";
import type { AgentToVoice } from "../../src/shared/link.js";
import { encodePhone } from "../../src/shared/phone.js";
import { ASK_NOT_SENT, MUTED, SETTINGS_NOT_SENT } from "../../src/voice/conversation.js";
import { LINES } from "../../src/voice/lines.js";
import { FOCUS_NOT_SENT } from "../../src/voice/session-mode.js";
import { rig, session, sessionRig, settle, silence } from "./harness.js";

const LOGIN = session("login", "Fix the login redirect");
const NOTES = session("notes", "Write release notes", { project: "docs", harness: "Codex" });
const TESTS = session("tests", "Fix flaky checkout tests");
const LIST = [LOGIN, NOTES, TESTS];
const ON_LOGIN = "You're talking to Fix the login redirect, on Claude.";
const ON_NOTES = "You're talking to Write release notes, on Codex.";
const ITEMS = [
  "One: Fix the login redirect, on Claude, in shop.",
  "Two: Write release notes, on Codex, in docs.",
  "Three: Fix flaky checkout tests, on Claude, in shop.",
];
const QUESTION: Extract<AgentToVoice, { t: "question" }> = {
  t: "question", id: "q1", session: "login", text: "Which colour should it be?", options: ["Blue", "Green"],
};
const ASKED = ["Which colour should it be?", "The options are Blue, or Green."];
const APPROVAL = { t: "approval", id: "a1", tool: "Run", summary: "Run: git push", detail: "{}", session: "Write release notes", waits: true } as const;

const on = (o: Partial<Parameters<typeof sessionRig>[0]> = {}) => sessionRig({ list: LIST, focus: "login", ...o });

describe("the mode", () => {
  test("sessions turn it on, and only a claude backend turns it off", async () => {
    const r = rig();
    r.conv.onPhone({ t: "hello", protocol: 2 });
    r.conv.onPhone({ t: "said", text: "what's running" });
    expect(r.agent.of("turn")).toHaveLength(1);
    r.agentSays({ t: "sessions", sessions: LIST, focus: "login", projects: [], harnesses: [] });
    r.conv.onPhone({ t: "said", text: "what's running" });
    expect(r.agent.of("turn")).toHaveLength(1);
    r.agentSays({ t: "agent", state: "ready" });
    r.conv.onPhone({ t: "said", text: "what's running" });
    expect(r.agent.of("turn")).toHaveLength(1);
    r.agentSays({ t: "agent", state: "ready", backend: "claude" });
    r.conv.onPhone({ t: "said", text: "what's running" });
    expect(r.agent.of("turn")).toHaveLength(2);
    // the phone is left with no session, not with a stale one
    expect(r.phone.last("sessions")).toEqual({ t: "sessions", sessions: [], focus: null, projects: [], harnesses: [] });
  });

  test("an ordinary utterance goes to the focused session", async () => {
    const r = await on();
    r.said("Run the tests");
    expect(r.agent.sent).toEqual([{ t: "turn", turnId: "o-1", text: "Run the tests", verbosity: "normal", session: "login" }]);
    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner", session: "login" },
      { t: "delta", turnId: "o-1", block: 0, text: "All of them pass now. " }, { t: "turnEnd", turnId: "o-1", ok: true },
    );
    expect(await r.news()).toEqual(["All of them pass now."]);
  });
});

describe("asking the voice", () => {
  test("the list is numbered, with what each is doing", async () => {
    const r = await on({ list: [session("a", "Deploy it", { state: "needsApproval" }), { ...NOTES, state: "working" }], focus: null });
    r.said("What's running?");
    expect(await r.news()).toEqual(["One: Deploy it, on Claude, in shop, needs your approval.", "Two: Write release notes, on Codex, in docs, working."]);
    expect(r.agent.sent).toEqual([]);
  });
  test("no sessions", async () => {
    const r = await on({ list: [], focus: null });
    r.said("list sessions");
    r.said("run the tests");
    expect(await r.news()).toEqual([LINES.noSessions, LINES.noSessions]);
    expect(r.agent.sent).toEqual([]);
  });
  test("who am I talking to", async () => {
    const r = await on();
    r.said("Who am I talking to?");
    expect(await r.news()).toEqual([ON_LOGIN]);
    r.sessions(null);
    await r.news();
    r.said("Which session is this?");
    expect(await r.news()).toEqual([LINES.noSession]);
  });
  test("with no focus nothing is sent or kept: it asks which, and a number answers", async () => {
    const r = await on({ focus: null });
    r.said("Run the tests");
    expect(await r.news()).toEqual([LINES.whichSession, ...ITEMS]);
    expect(r.agent.sent).toEqual([]);
    r.sessions(null, [TESTS, NOTES, LOGIN]); // the order moved on after the list was spoken
    r.said("switch to number two");
    r.said("switch to three");
    expect(r.agent.of("focus").map((m) => m.id)).toEqual(["notes", "tests"]);
    r.sessions("tests");
    expect(r.agent.of("turn")).toEqual([]);
  });
});

describe("changing session", () => {
  test("cuts the reply, asks for the focus, and says who it is once confirmed", async () => {
    const r = await on();
    r.speaker.auto = false;
    r.said("explain it");
    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner", session: "login" },
      { t: "delta", turnId: "o-1", block: 0, text: "The first sentence is here. The second one is here. And a tail" },
    );
    expect(await r.news()).toEqual(["The first sentence is here."]);
    r.said("Switch to release notes.");
    expect(r.speaker.stops).toBe(1);
    expect(r.agent.of("focus")).toEqual([{ t: "focus", id: "notes" }]);
    r.speaker.auto = true;
    // the old session's last words, before the agent side got there, as it leaves, and late
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: " that goes on. " }, { t: "turnEnd", turnId: "o-1", ok: true });
    r.agentSays({ t: "turnStart", turnId: "agent-1", origin: "agent", session: "login" }, { t: "delta", turnId: "agent-1", block: 0, text: "Another thing happened here. " });
    expect(await r.news()).toEqual([]);
    r.sessions("notes");
    r.agentSays({ t: "delta", turnId: "agent-1", block: 0, text: "And one more thing here. " }, { t: "turnEnd", turnId: "agent-1", ok: true });
    expect(await r.news()).toEqual([ON_NOTES]);
    r.agentSays(
      { t: "turnStart", turnId: "agent-2", origin: "agent", session: "notes" },
      { t: "delta", turnId: "agent-2", block: 0, text: "The notes are written. " },
    );
    expect(await r.news()).toEqual(["The notes are written."]);
  });

  test("the confirmation says when it works or needs an approval", async () => {
    const r = await on();
    r.said("switch to codex");
    r.sessions("notes", [LOGIN, { ...NOTES, state: "working" }, TESTS]);
    expect(await r.news()).toEqual([`${ON_NOTES} It's working.`]);
    // its state changing later is not news
    r.sessions("notes", [LOGIN, { ...NOTES, state: "needsApproval" }, TESTS]);
    expect(await r.news()).toEqual([]);
    r.said("which session is this");
    expect(await r.news()).toEqual([`${ON_NOTES} It needs your approval.`]);
  });

  test("words said at once are for the new session: they wait until it has the focus", async () => {
    const r = await on();
    r.said("switch to codex");
    r.said("add a heading");
    r.said("and a date");
    expect(r.agent.sent).toEqual([{ t: "focus", id: "notes" }]);
    r.sessions("login"); // sent before the change got there
    expect(r.agent.of("turn")).toEqual([]);
    r.sessions("notes");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["add a heading", "and a date"]);
    expect(await r.news()).toEqual([ON_NOTES]);
  });

  test("tell X to Y does both, and its own reply is spoken", async () => {
    const r = await on();
    r.said("Tell release notes to add a Heading.");
    expect(r.agent.sent).toEqual([{ t: "focus", id: "notes" }]);
    r.sessions("notes");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["add a Heading."]);
    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner", session: "notes" },
      { t: "delta", turnId: "o-1", block: 0, text: "The heading is in. " },
    );
    expect(await r.news()).toEqual([ON_NOTES, "The heading is in."]);
  });

  test("tell the session that has the focus only sends", async () => {
    const r = await on();
    r.said("tell the login session to run the tests");
    expect(r.agent.sent).toEqual([{ t: "turn", turnId: "o-1", text: "run the tests", verbosity: "normal", session: "login" }]);
  });

  test("the session it is already on is only named again", async () => {
    const r = await on();
    r.said("switch to login");
    expect(r.agent.sent).toEqual([]);
    expect(await r.news()).toEqual([ON_LOGIN]);
  });

  test("several matches are listed, numbered, and asked", async () => {
    const r = await on();
    r.said("switch to fix");
    expect(r.agent.sent).toEqual([]);
    expect(await r.news()).toEqual([LINES.severalSessions, ITEMS[0]!, "Two: Fix flaky checkout tests, on Claude, in shop."]);
    r.said("talk to two");
    expect(r.agent.of("focus")).toEqual([{ t: "focus", id: "tests" }]);
  });

  test("no match: a short name is not found, a long one is an instruction", async () => {
    const r = await on();
    r.said("switch to billing");
    expect(await r.news()).toEqual([LINES.unknownSession]);
    expect(r.agent.sent).toEqual([]);
    r.said("switch to the staging branch and rerun the tests");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["switch to the staging branch and rerun the tests"]);
  });

  test("a session that left before it was focused: said so, and the words go nowhere", async () => {
    const r = await on();
    r.said("switch to codex");
    r.said("add a heading");
    r.sessions("login", [LOGIN, TESTS]);
    expect(await r.news()).toEqual([LINES.unknownSession, LINES.notSent, ON_LOGIN]);
    expect(r.agent.of("turn")).toEqual([]);
    r.said("run the tests");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["run the tests"]);
  });

  test("a change nobody confirms fails aloud, and the words go nowhere", async () => {
    const r = await on({ switchTimeoutMs: 20 });
    r.said("switch to codex");
    r.said("add a heading");
    await Bun.sleep(50);
    expect(await r.news()).toEqual([LINES.switchFailed, LINES.notSent, ON_LOGIN]);
    expect(r.agent.of("turn")).toEqual([]);
  });

  test("a second change replaces the first: its words are not sent to the second", async () => {
    const r = await on();
    r.said("tell release notes to add a heading");
    r.said("switch to flaky tests");
    r.sessions("notes");
    r.sessions("tests");
    expect(r.agent.of("turn")).toEqual([]);
    expect(await r.news()).toEqual([LINES.notSent, "You're talking to Fix flaky checkout tests, on Claude."]);
  });

  test("a change that cannot be sent keeps the words from the session in focus", async () => {
    const r = await on();
    r.agent.up = false;
    r.said("tell release notes to add a heading");
    r.agent.up = true;
    expect(await r.news()).toEqual([LINES.notConnected]);
    r.said("run the tests");
    expect(r.agent.sent).toEqual([{ t: "turn", turnId: "o-1", text: "run the tests", verbosity: "normal", session: "login" }]);
  });

  test("the focused session disappears: said so, and speech goes nowhere", async () => {
    const r = await on();
    r.sessions(null, [NOTES, TESTS]);
    expect(await r.news()).toEqual(["Fix the login redirect is gone from the list.", LINES.noSession]);
    r.said("run the tests");
    expect(r.agent.sent).toEqual([]);
  });

  test("it disappears while the owner talks to it: they are asked which one instead", async () => {
    const r = await on();
    r.stt.texts.push("delete the branch");
    r.talk(600);
    r.sessions(null, [NOTES]);
    r.pause();
    expect(await r.news()).toEqual(["Fix the login redirect is gone from the list.", LINES.noSession, LINES.whichSession, ITEMS[1]!.replace("Two", "One")]);
    expect(r.agent.sent).toEqual([]);
  });

  test("the phone picks: confirmed aloud too; one it cannot have is refused there", async () => {
    const r = await on();
    r.conv.onPhone({ t: "focus", id: "notes" });
    expect(r.agent.sent).toEqual([{ t: "focus", id: "notes" }]);
    r.sessions("notes");
    expect(await r.news()).toEqual([ON_NOTES]);
    r.phone.got = [];
    r.conv.onPhone({ t: "focus", id: "gone" });
    expect(r.phone.of("error")).toEqual([{ t: "error", text: LINES.unknownSession }]);
    expect(r.phone.of("sessions")).toHaveLength(1);
    r.agentSays({ t: "agent", state: "unreachable" });
    r.conv.onPhone({ t: "focus", id: "login" });
    expect(r.phone.of("error").at(-1)).toEqual({ t: "error", text: FOCUS_NOT_SENT });
    expect(r.agent.sent).toHaveLength(1);
  });

  test("a session picked on the phone while the owner talks does not get words begun before it", async () => {
    const r = await on();
    r.stt.texts.push("delete the branch");
    r.talk(600);
    r.conv.onPhone({ t: "focus", id: "notes" });
    r.pause();
    await settle();
    r.sessions("notes");
    expect(r.agent.of("turn")).toEqual([]);
    expect(await r.news()).toEqual([LINES.notSent, ON_NOTES]);
    await r.utter("add a heading");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["add a heading"]);
    // named outright, there is no doubt
    r.stt.texts.push("tell the login session to run the tests");
    r.talk(600);
    r.conv.onPhone({ t: "focus", id: "tests" });
    r.pause();
    await settle();
    r.sessions("login");
    expect(r.agent.of("turn").at(-1)?.text).toBe("run the tests");
  });

  test("stop while a change is under way: words that waited are not sent", async () => {
    const r = await on();
    r.said("tell release notes to delete everything");
    r.said("stop");
    r.sessions("notes");
    expect(r.agent.sent).toEqual([{ t: "focus", id: "notes" }, { t: "interrupt" }]);
  });
});

describe("a new session", () => {
  const draft = (id: string, o = {}) => session(id, "New session", { followed: false, ...o });
  type Rig = Awaited<ReturnType<typeof on>>;
  const asked = (r: Rig) => r.agent.of("newSession").at(-1)!.id;

  test("in a project, with a harness, by their exact names", async () => {
    const r = await on();
    r.said("New session in docs with codex");
    expect(r.agent.sent).toEqual([{ t: "newSession", id: expect.stringMatching(/^[0-9a-f-]{36}$/), project: "docs", harness: "Codex" }]);
    r.said("write a changelog");
    expect(r.agent.of("turn")).toEqual([]);
    r.sessions(asked(r), [draft(asked(r), { project: "docs", harness: "Codex" }), ...LIST]);
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["write a changelog"]);
    expect(await r.news()).toEqual(["You're talking to a new session, on Codex, in docs."]);
  });
  test("new conversation, spoken or from the phone, sends no fields and announces no restart", async () => {
    const r = await on();
    r.said("new conversation");
    r.sessions(asked(r), [draft(asked(r)), ...LIST]);
    expect(await r.news()).toEqual(["You're talking to a new session, on Claude, in shop."]);
    r.conv.onPhone({ t: "command", name: "new conversation" });
    expect(r.agent.sent).toEqual([{ t: "newSession", id: expect.any(String) }, { t: "newSession", id: expect.any(String) }]);
    expect(new Set(r.agent.of("newSession").map((m) => m.id)).size).toBe(2);
  });
  test("the phone is told what a new one can name, and again when that changes", async () => {
    const r = await on();
    r.sessions("login", [LOGIN]);
    expect(r.phone.last("sessions")).toEqual({ t: "sessions", sessions: [LOGIN], focus: "login", projects: ["shop", "docs"], harnesses: ["Claude", "Codex"] });
    r.phone.got = [];
    r.sessions("login", [LOGIN]);
    expect(r.phone.of("sessions")).toEqual([]);
    r.agentSays({ t: "sessions", sessions: [LOGIN], focus: "login", projects: ["shop", "docs"], harnesses: ["Claude", "Codex", "OpenCode"] });
    expect(r.phone.of("sessions").map((m) => m.harnesses)).toEqual([["Claude", "Codex", "OpenCode"]]);
  });
  test("more projects than one message holds are left out, and the sessions still arrive", async () => {
    const r = await on();
    const projects = Array.from({ length: 2000 }, (_, i) => `project number ${i} with quite a long name`);
    r.agentSays({ t: "sessions", sessions: LIST, focus: "login", projects, harnesses: ["Claude"] });
    const m = r.phone.last("sessions")!;
    expect(m.sessions).toHaveLength(3);
    expect(m.projects!.length).toBeGreaterThan(300);
    expect(m.projects).toEqual(projects.slice(0, m.projects!.length));
    expect(() => encodePhone(m)).not.toThrow();
  });
  test("the phone chooses where: it goes to the agent side as it was named", async () => {
    const r = await on();
    r.conv.onPhone({ t: "newSession", project: "docs", harness: "Codex" });
    expect(r.agent.sent).toEqual([{ t: "newSession", id: expect.stringMatching(/^[0-9a-f-]{36}$/), project: "docs", harness: "Codex" }]);
    r.said("write a changelog");
    r.sessions(asked(r), [draft(asked(r), { project: "docs", harness: "Codex" }), ...LIST]);
    expect(await r.news()).toEqual(["You're talking to a new session, on Codex, in docs."]);
    expect(r.agent.of("turn").map((m) => [m.session, m.text])).toEqual([[asked(r), "write a changelog"]]);
  });
  test("the phone's choice is refused by name: the owner stays where they were, and hears why", async () => {
    const r = await on();
    r.conv.onPhone({ t: "newSession", project: "docs", harness: "Codex" });
    r.agentSays({ t: "notice", text: "Codex isn't ready in T3 Code.", refused: asked(r) });
    expect(await r.news()).toEqual(["Codex isn't ready in T3 Code.", ON_LOGIN]);
    expect(r.phone.last("sessions")!.focus).toBe("login");
  });
  test("with reading aloud off, the phone shows why it was refused", async () => {
    const r = await on();
    r.conv.onPhone({ t: "audio", on: false });
    r.phone.got = [];
    r.conv.onPhone({ t: "newSession", harness: "Codex" });
    r.agentSays({ t: "notice", text: "Codex isn't ready in T3 Code.", refused: asked(r) });
    await settle();
    expect(r.phone.of("narration").map((m) => m.text).join(" ")).toContain("Codex isn't ready in T3 Code.");
  });
  test("a choice made while the agent side is away is refused aloud, and nothing is sent later", async () => {
    const r = await on();
    r.conv.onAgentConnection(false);
    await r.news();
    r.agent.sent = [];
    r.conv.onPhone({ t: "harnesses" });
    r.conv.onPhone({ t: "newSession", project: "docs", harness: "Codex" });
    expect(await r.news()).toEqual([LINES.notConnected]);
    expect(r.agent.sent).toEqual([]);
  });
  test("a choice that comes when there are no sessions any more starts nothing over", async () => {
    const r = await on();
    r.agentSays({ t: "agent", state: "ready", backend: "claude" });
    r.agent.sent = [];
    r.phone.got = [];
    r.conv.onPhone({ t: "newSession", project: "docs", harness: "Codex" });
    expect(r.agent.sent).toEqual([]);
    expect(r.phone.of("error")).toEqual([{ t: "error", text: LINES.newSessionFailed }]);
  });
  test("a project or harness it does not know, or cannot tell", async () => {
    const r = await on();
    r.said("new session in billing");
    r.said("new session with gemini");
    expect(await r.news()).toEqual(["I don't know that project. I know shop, and docs.", "I don't know that harness. I know Claude, and Codex."]);
    expect(r.agent.sent).toEqual([]);
  });
  test("refused with a notice: words said for it do not reach the old session", async () => {
    const r = await on();
    r.said("new session");
    r.said("write a changelog");
    r.agentSays({ t: "notice", text: "No agent is ready in T3 Code.", refused: asked(r) });
    expect(await r.news()).toEqual(["No agent is ready in T3 Code.", LINES.notSent, ON_LOGIN]);
    r.sessions("login");
    expect(r.agent.of("turn")).toEqual([]);
  });
});

describe("questions", () => {
  test("the focused session's is spoken with its options and shown; the next words answer it", async () => {
    const r = await on();
    r.agentSays(QUESTION);
    expect(await r.news()).toEqual(ASKED);
    expect(r.phone.of("delta").map((d) => d.text).join("")).toBe("Which colour should it be?\n\nThe options are Blue, or Green.");
    r.agentSays(QUESTION); // sent again
    expect(await r.news()).toEqual([]);
    r.said("Blue");
    expect(r.agent.sent).toEqual([{ t: "turn", turnId: "o-1", text: "Blue", verbosity: "normal", session: "login", question: "q1" }]);
    // the next one of the same request has the same id
    r.agentSays({ ...QUESTION, text: "And which size would you like?", options: [] });
    expect(await r.news()).toEqual(["And which size would you like?"]);
  });

  test("another session's is announced once, and asked when the focus moves there", async () => {
    const r = await on({ focus: "notes" });
    r.agentSays(QUESTION);
    r.agentSays(QUESTION);
    expect(await r.news()).toEqual(["Fix the login redirect has a question."]);
    r.said("switch to login");
    r.sessions("login", [{ ...LOGIN, state: "needsAnswer" }, NOTES, TESTS]);
    expect(await r.news()).toEqual([ON_LOGIN, ...ASKED]);
    r.said("Green");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Green"]);
  });

  test("words said before the question was heard are not its answer", async () => {
    const r = await on({ focus: "notes" });
    r.agentSays(QUESTION);
    await r.news();
    r.said("tell the login session to run the tests");
    r.sessions("login");
    expect(await r.news()).toEqual([ON_LOGIN, LINES.askedFirst, ...ASKED]);
    expect(r.agent.of("turn")).toEqual([]);
    r.said("Blue");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Blue"]);
  });

  test("an utterance the question crossed is not its answer; the one after it is", async () => {
    const r = await on();
    r.stt.texts.push("run the tests");
    r.talk(600);
    r.agentSays(QUESTION);
    expect(await r.news()).toEqual([]);
    r.pause();
    expect(await r.news()).toEqual([...ASKED, LINES.askedFirst]);
    expect(r.agent.of("turn")).toEqual([]);
    await r.utter("Blue");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Blue"]);
  });

  test("a barge-in on it is the answer; one before it was heard asks it again", async () => {
    const r = await on();
    r.speaker.auto = false;
    r.agentSays(QUESTION);
    expect(await r.news()).toEqual([ASKED[0]!]);
    r.stt.texts.push("Blue");
    r.talk(600);
    expect(r.speaker.stops).toBe(1);
    r.pause();
    expect(await r.news()).toEqual([]);
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Blue"]);

    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner", session: "login" },
      { t: "delta", turnId: "o-1", block: 0, text: "There is one more thing. " },
      { ...QUESTION, id: "q2" },
    );
    expect(await r.news()).toEqual(["There is one more thing."]);
    r.stt.texts.push("wait a second");
    r.talk(600);
    r.speaker.auto = true;
    r.pause();
    expect(await r.news()).toEqual([LINES.askedFirst, ...ASKED]);
    expect(r.agent.of("turn")).toHaveLength(1);
  });

  test("one that cannot be spoken can still be answered, once the owner was told of it", async () => {
    const r = await on();
    const synth = r.tts.synth.bind(r.tts);
    r.tts.synth = (text) => (ASKED.includes(text) ? Promise.reject(new Error("no voice")) : synth(text));
    r.agentSays(QUESTION);
    await r.news();
    r.said("run the tests");
    expect(await r.news()).toEqual([LINES.askedFirst]);
    r.said("Blue");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Blue"]);
  });

  test("done: forgotten, and not asked on return", async () => {
    const r = await on({ focus: "notes" });
    r.agentSays(QUESTION, { t: "questionDone", id: "q1" });
    expect(await r.news()).toEqual(["Fix the login redirect has a question."]);
    r.said("switch to login");
    r.sessions("login");
    expect(await r.news()).toEqual([ON_LOGIN]);
  });

  test("with the audio off it is shown, and answered like any other", async () => {
    const r = await on();
    r.conv.onPhone({ t: "audio", on: false });
    r.agentSays(QUESTION);
    expect(await r.news()).toEqual([]);
    expect(r.phone.of("delta")).toHaveLength(1);
    r.said("Blue");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Blue"]);
  });
});

describe("approvals", () => {
  test("the line names the session; the card has no deadline and a decision goes through", async () => {
    let clock = 0;
    const r = await on({ now: () => clock });
    r.agentSays(APPROVAL);
    expect(await r.news()).toEqual(["Write release notes needs your approval on your phone."]);
    expect(r.phone.of("approval")).toEqual([{ t: "approval", id: "a1", tool: "Run", summary: "Run: git push", detail: "{}", session: "Write release notes" }]);
    clock = 30 * 86_400_000;
    r.conv.onPhone({ t: "decide", id: "a1", allow: true });
    expect(r.agent.sent).toEqual([{ t: "decide", id: "a1", allow: true }]);
    r.agentSays({ t: "approvalDone", id: "a1", allow: true, by: "owner" });
    expect(await r.news()).toEqual([LINES.approved]);
  });
  test("answered in T3 Code: the card goes, and nothing says the owner decided", async () => {
    const r = await on();
    r.agentSays(APPROVAL);
    await r.news();
    r.agentSays({ t: "approvalDone", id: "a1", allow: false, by: "owner" });
    expect(r.phone.of("approvalDone")).toEqual([{ t: "approvalDone", id: "a1", allow: false, by: "owner" }]);
    expect(await r.news()).toEqual([]);
    // a tap that crossed it ends the card, and is not sent
    r.conv.onPhone({ t: "decide", id: "a1", allow: true });
    expect(r.agent.sent).toEqual([]);
  });
  test("a protocol 1 phone gets a deadline a day ahead, and never the sessions", async () => {
    const r = await on({ protocol: 1, now: () => 5000 });
    r.agentSays(APPROVAL);
    expect(r.phone.last("approval")).toMatchObject({ id: "a1", expiresAt: 5000 + 86_400_000 });
    r.sessions("notes");
    r.conv.onPhoneJoined();
    expect(r.phone.of("sessions")).toEqual([]);
    r.said("who am I talking to");
    expect((await r.news()).at(-1)).toBe(ON_NOTES);
  });
  test("one held back while the owner talks survives the change of session they ask for", async () => {
    const r = await on();
    r.stt.texts.push("switch to flaky tests");
    r.talk(600);
    r.agentSays(APPROVAL);
    expect(await r.news()).toEqual([]);
    r.pause();
    await settle();
    r.sessions("tests");
    expect(await r.news()).toEqual(["Write release notes needs your approval on your phone.", "You're talking to Fix flaky checkout tests, on Claude."]);
  });
});

describe("news from other sessions", () => {
  const DONE = { t: "sessionEvent", id: "e1", session: "notes", kind: "finished", text: "The notes are ready. I put them in the docs." } as const;
  const NEWS = "Write release notes is done. The notes are ready.";

  test("finished and failed", async () => {
    const r = await on();
    r.agentSays(DONE, { ...DONE, id: "e0", session: "tests", kind: "failed", text: "Usage limit reached" });
    expect(await r.news()).toEqual([NEWS, "Fix flaky checkout tests failed. Usage limit reached"]);
  });
  test("waits while the owner talks, and until their words were acted on", async () => {
    const r = await on();
    r.stt.texts.push("run the tests");
    r.talk(600);
    r.agentSays(DONE);
    expect(await r.news()).toEqual([]);
    r.pause();
    expect(r.agent.of("turn")).toEqual([]);
    expect(r.tts.synthed).not.toContain(NEWS);
    expect(await r.news()).toEqual([NEWS]);
    expect(r.agent.of("turn")).toHaveLength(1);
  });
  test("never lands inside a reply: it follows the last sentence", async () => {
    const r = await on();
    r.said("explain it");
    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner", session: "login" },
      { t: "delta", turnId: "o-1", block: 0, text: "The first sentence is here. " }, DONE,
    );
    expect(await r.news()).toEqual(["The first sentence is here."]);
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "The second one is here." }, { t: "turnEnd", turnId: "o-1", ok: true });
    expect(await r.news()).toEqual(["The second one is here.", NEWS]);
  });
  test("a stopped reply holds nothing back, nor does one that waits for the owner", async () => {
    for (const end of [(r: Awaited<ReturnType<typeof on>>) => r.said("stop"), (r: Awaited<ReturnType<typeof on>>) => r.sessions("login", [{ ...LOGIN, state: "needsApproval" }, NOTES])]) {
      const r = await on();
      r.said("explain it");
      r.agentSays(
        { t: "turnStart", turnId: "o-1", origin: "owner", session: "login" },
        { t: "delta", turnId: "o-1", block: 0, text: "The first sentence is here. " }, DONE,
      );
      await r.news();
      end(r);
      expect(await r.news()).toEqual([NEWS]);
    }
  });
  test("what waits to be said when reading aloud goes off is shown, and nothing said before it", async () => {
    const r = await on();
    r.speaker.auto = false;
    r.agentSays(DONE);
    expect(await r.news()).toEqual([NEWS]);
    r.said("explain it");
    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner", session: "login" },
      { t: "delta", turnId: "o-1", block: 0, text: "The first sentence is here. " },
      { ...DONE, id: "e2", session: "tests", text: "They pass." }, // waits for the reply
      { ...APPROVAL, session: LOGIN.title }, // waits for the mouth
    );
    await settle();
    r.conv.onPhone({ t: "audio", on: false });
    await settle();
    expect(r.phone.of("narration")).toEqual([
      { t: "narration", text: "Fix the login redirect needs your approval on your phone. Fix flaky checkout tests is done. They pass." },
    ]);
    // once
    r.conv.onPhone({ t: "audio", on: false });
    r.conv.onPhone({ t: "audio", on: true });
    await settle();
    expect(r.phone.of("narration")).toHaveLength(1);
    expect(await r.news()).toEqual([]);
  });
  test("a notice is spoken and shown", async () => {
    const r = await on();
    r.agentSays({ t: "notice", text: "`Deploy` needs something you can only give in T3 Code." });
    expect(await r.news()).toEqual(["Deploy needs something you can only give in T3 Code."]);
    expect(r.phone.of("narration")).toEqual([{ t: "narration", text: "`Deploy` needs something you can only give in T3 Code." }]);
  });
});

describe("while no phone is there", () => {
  const event = (id: string, text: string, session = "notes"): AgentToVoice => ({ t: "sessionEvent", id, session, kind: "finished", text });
  const DONE = event("e1", "The notes are ready.");
  const NEWS = "Write release notes is done. The notes are ready.";
  const NEEDS = "Write release notes needs your approval on your phone.";

  test("what would be announced waits for it, unless it is over by then", async () => {
    const r = await on();
    r.conv.onPhoneGone();
    r.agentSays(
      APPROVAL, { ...APPROVAL, id: "a2", session: TESTS.title }, DONE, { ...QUESTION, session: "tests" },
      { t: "approvalDone", id: "a2", allow: true, by: "owner" },
    );
    expect(await r.news()).toEqual([]);
    r.conv.onPhoneJoined();
    r.conv.onPhone({ t: "hello", protocol: 3 });
    expect(await r.news()).toEqual([NEEDS, NEWS, "Fix flaky checkout tests has a question."]);
  });
  test("of much news the newest three are said, after how much there was before; what needs the owner is all said", async () => {
    const r = await on();
    r.conv.onPhoneGone();
    r.agentSays(event("e1", "Number one."), APPROVAL, ...[2, 3, 4, 5].map((n) => event(`e${n}`, `This is number ${n}.`)), { ...APPROVAL, id: "a2", session: TESTS.title });
    const said = (n: number) => `Write release notes is done. This is number ${n}.`;
    const TESTS_NEED = "Fix flaky checkout tests needs your approval on your phone.";
    r.speaker.auto = false;
    r.conv.onPhoneJoined();
    expect(await r.news()).toEqual(["You missed 2 older updates. Here are the newest."]);
    // it goes again before the rest is said, and more happens
    r.conv.onPhoneGone();
    r.speaker.auto = true;
    r.speaker.finish();
    r.agentSays(event("e6", "This is number 6."));
    expect(await r.news()).toEqual([]);
    r.conv.onPhoneJoined();
    expect(await r.news()).toEqual([NEEDS, "You missed 1 older update. Here are the newest.", said(4), said(5), TESTS_NEED, said(6)]);
  });
  test("news that waits for a reply with the phone there is not shortened", async () => {
    const r = await on();
    r.said("explain it");
    r.agentSays({ t: "turnStart", turnId: "o-1", origin: "owner", session: "login" }, { t: "delta", turnId: "o-1", block: 0, text: "The first sentence is here. " });
    r.agentSays(...[1, 2, 3, 4, 5].map((n) => event(`e${n}`, `This is number ${n}.`)), { t: "turnEnd", turnId: "o-1", ok: true });
    r.conv.onPhone({ t: "hello", protocol: 3 });
    expect(await r.news()).toHaveLength(6);
  });
  test("it is there without having joined: anything from it tells", async () => {
    for (const sign of [(r: Awaited<ReturnType<typeof on>>) => r.conv.onFrame(silence()), (r: Awaited<ReturnType<typeof on>>) => r.conv.onPhone({ t: "mic", on: false })]) {
      const r = await on();
      r.conv.onPhoneGone(); // only its microphone's track, while it reconnects
      r.agentSays(DONE);
      expect(await r.news()).toEqual([]);
      sign(r);
      expect(await r.news()).toEqual([NEWS]);
    }
  });
  test("a voice that just started keeps it for the first phone", async () => {
    const r = rig({ connected: false });
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready", backend: "t3" }, { t: "sessions", sessions: LIST, focus: "login", projects: [], harnesses: [] }, APPROVAL, DONE);
    await settle();
    r.speaker.played = [];
    r.conv.onPhoneJoined();
    await settle();
    expect(r.spoken()).toEqual([ON_LOGIN, NEEDS, NEWS]);
  });
  test("with the audio off it is shown when the phone is back", async () => {
    const r = await on();
    r.conv.onPhone({ t: "audio", on: false });
    r.conv.onPhoneGone();
    r.agentSays(APPROVAL, DONE, { t: "notice", text: "`Deploy` needs something you can only give in T3 Code." });
    await settle();
    r.phone.got = [];
    r.conv.onPhoneJoined();
    await settle();
    expect(r.phone.of("narration").map((m) => m.text)).toEqual([`${NEEDS} ${NEWS} Deploy needs something you can only give in T3 Code.`]);
    expect(await r.news()).toEqual([]);
  });
  test("audio off, said just before it goes, does not throw away what waits", async () => {
    const r = await on();
    r.stt.texts.push("Audio off");
    r.talk(600);
    r.agentSays(DONE);
    r.pause();
    r.conv.onPhoneGone();
    await settle();
    r.phone.got = [];
    r.conv.onPhoneJoined();
    await settle();
    expect(r.phone.of("narration")).toEqual([{ t: "narration", text: NEWS }]);
  });
  test("a line being made when it goes is not lost, and one phone hears it once", async () => {
    for (const away of [true, false]) {
      const r = await on();
      let made = () => {};
      const { synth } = r.tts;
      r.tts.synth = async (text) => {
        await new Promise<void>((yes) => (made = yes));
        return synth.call(r.tts, text);
      };
      r.agentSays(DONE);
      r.conv.onPhoneGone();
      if (!away) r.conv.onPhoneJoined(); // at once: by a relay it can be there anew without having left
      r.tts.synth = synth;
      made();
      await r.news();
      r.phone.got = [];
      if (away) {
        r.conv.onPhoneJoined();
        expect(await r.news()).toEqual([NEWS]);
      }
      expect(r.phone.of("speaking").map((m) => m.turnId)).toEqual(away ? ["voice"] : []);
      expect(r.spoken().filter((l) => l === NEWS)).toHaveLength(away ? 2 : 1);
    }
  });
});

describe("T3 Code and the link come and go", () => {
  test("unreachable, then back: said once each, down on the phone, and words are not sent meanwhile", async () => {
    const r = await on();
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    r.agentSays({ t: "agent", state: "unreachable", detail: "closed" }, { t: "agent", state: "unreachable", detail: "closed" });
    quiet.mockRestore();
    expect(r.phone.last("status")).toMatchObject({ agent: "down" });
    expect(r.phone.of("error")).toEqual([{ t: "error", text: "closed" }]);
    r.said("run the tests");
    r.said("switch to codex");
    expect(r.agent.sent).toEqual([]);
    r.agentSays({ t: "agent", state: "ready", backend: "t3" });
    expect(r.phone.last("status")).toMatchObject({ agent: "ready" });
    expect(await r.news()).toEqual([LINES.t3Unreachable, LINES.t3Unreachable, LINES.t3Unreachable, LINES.t3Back]);
  });

  test("the link drops during a reply: the focus is said again, and the rest of the reply is not", async () => {
    const r = await on();
    r.said("explain it");
    await settle();
    r.agentSays({ t: "turnStart", turnId: "o-1", origin: "owner", session: "login" }, { t: "delta", turnId: "o-1", block: 0, text: "The first sentence is here. " });
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    // out of T3 Code's reach is not a restart: the closed turn stays closed
    r.agentSays({ t: "agent", state: "unreachable" }, { t: "agent", state: "ready" });
    r.sessions("login");
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "The second one is late. " }, { t: "turnEnd", turnId: "o-1", ok: true });
    expect(await r.news()).toEqual(["The first sentence is here.", LINES.lost, LINES.t3Unreachable, LINES.t3Back, ON_LOGIN]);
  });

  test("the link drops while words wait for a change: they are not sent when it is back", async () => {
    const r = await on();
    r.said("tell release notes to add a heading");
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready" });
    r.sessions("login");
    expect(r.agent.of("turn")).toEqual([]);
    expect(await r.news()).toEqual([LINES.lost, LINES.notSent, LINES.back, ON_LOGIN]);
  });

  test("a question sent again after a drop: asked again in focus, not announced again elsewhere", async () => {
    const r = await on();
    r.agentSays(QUESTION, { ...QUESTION, id: "q2", session: "notes" });
    await r.news();
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready" });
    r.sessions("login");
    r.agentSays(QUESTION, { ...QUESTION, id: "q2", session: "notes" });
    expect(await r.news()).toEqual([LINES.lost, LINES.back, ON_LOGIN, ...ASKED]);
  });

  test("a fresh connector gets no settings pushed, and approvals it sends again are shown again", async () => {
    const r = rig({ connected: false });
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "starting", backend: "t3", model: "opus", effort: "high" });
    expect(r.agent.sent).toEqual([]);
    expect(r.phone.last("settings")).toMatchObject({ model: "opus", effort: "high" });
  });
});

describe("the phone", () => {
  test("gets the sessions on join and on change, not on every message", async () => {
    const r = await on();
    r.sessions("login");
    expect(r.phone.of("sessions")).toEqual([]);
    r.sessions("notes");
    expect(r.phone.of("sessions")).toEqual([{ t: "sessions", sessions: LIST, focus: "notes", projects: ["shop", "docs"], harnesses: ["Claude", "Codex"] }]);
    r.phone.got = [];
    r.conv.onPhoneJoined();
    expect(r.phone.got.map((m) => m.t)).toEqual(["status", "sessions", "settings"]);
  });

  test("one that joins later hears who it is talking to, once, and the open question", async () => {
    const r = rig({ connected: false });
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready", backend: "t3" }, { t: "sessions", sessions: LIST, focus: "login", projects: [], harnesses: [] }, QUESTION);
    await settle();
    r.speaker.played = [];
    r.conv.onPhoneJoined();
    r.conv.onPhone({ t: "hello", protocol: 2 });
    r.conv.onPhone({ t: "hello", protocol: 2 });
    await settle();
    expect(r.spoken()).toEqual([ON_LOGIN, ...ASKED]);
    expect(r.phone.of("sessions").length).toBeGreaterThan(0);
  });
});

describe("model and effort", () => {
  test("are sent on, not assumed: the agent's next state says what is in force", async () => {
    const r = await on();
    r.conv.onPhone({ t: "settings", model: "opus" });
    expect(r.agent.sent).toEqual([{ t: "settings", model: "opus" }]);
    expect(r.phone.last("settings")).toMatchObject({ model: "sonnet" });
    r.agentSays({ t: "agent", state: "ready", model: "opus", effort: "high" });
    expect(r.phone.last("settings")).toMatchObject({ model: "opus", effort: "high" });
    // even the value believed in force: the focused session may have another
    r.conv.onPhone({ t: "settings", model: "opus", verbosity: "brief" });
    expect(r.agent.sent).toHaveLength(2);
    expect(r.phone.last("settings")).toMatchObject({ model: "opus", verbosity: "brief" });
    expect(await r.news()).toEqual([]);
  });
  test("a restart after them is one to announce: nobody asked for it", async () => {
    const r = await on();
    r.conv.onPhone({ t: "settings", model: "opus" });
    r.agentSays({ t: "agent", state: "restarting" });
    expect(await r.news()).toEqual([LINES.restarting]);
  });
  test("that cannot be sent", async () => {
    const r = await on();
    r.agent.up = false;
    r.conv.onPhone({ t: "settings", effort: "high" });
    expect(r.phone.of("error")).toEqual([{ t: "error", text: SETTINGS_NOT_SENT }]);
  });
});

describe("auto mode", () => {
  const AGENT = { t: "agent", state: "ready", backend: "t3", model: "sonnet", effort: "default" } as const;
  const SETTINGS = { t: "settings", verbosity: "normal", model: "sonnet", effort: "default" } as const;

  test("is sent on, and the phone shows what the agent side says of it", async () => {
    const r = await on();
    r.agentSays({ ...AGENT, mode: "ask" });
    r.conv.onPhone({ t: "settings", mode: "auto" });
    expect(r.agent.sent).toEqual([{ t: "settings", mode: "auto" }]);
    expect(r.phone.last("settings")).toEqual({ ...SETTINGS, mode: "ask" });
    r.agentSays({ ...AGENT, mode: "ask", nextMode: "auto" });
    expect(r.phone.last("settings")).toEqual({ ...SETTINGS, mode: "ask", nextMode: "auto" });
    r.agentSays({ ...AGENT, mode: "auto" });
    expect(r.phone.last("settings")).toEqual({ ...SETTINGS, mode: "auto" });
    const sent = r.phone.of("settings").length;
    r.agentSays({ ...AGENT, mode: "auto" });
    expect(r.phone.of("settings")).toHaveLength(sent);
    expect(await r.news()).toEqual([]);
  });

  test("ask is asked for again when the link dropped before the agent side had it, once, and auto never", async () => {
    for (const [mode, linkUp, error] of [["ask", false, ASK_NOT_SENT], ["ask", true, null], ["auto", false, SETTINGS_NOT_SENT], ["auto", true, null]] as const) {
      const r = await on();
      const was = mode === "ask" ? "auto" : "ask";
      r.agentSays({ ...AGENT, mode: was });
      if (!linkUp) r.conv.onAgentConnection(false);
      r.agent.up = linkUp;
      r.conv.onPhone({ t: "settings", mode });
      expect(r.phone.last("error")?.text ?? null).toBe(error);
      if (linkUp) r.conv.onAgentConnection(false);
      r.agent.up = true;
      r.agent.sent = [];
      r.conv.onAgentConnection(true);
      r.agentSays({ t: "agent", state: "starting", backend: "t3" });
      expect(r.agent.sent).toEqual([]);
      r.agentSays({ ...AGENT, mode: was }, { ...AGENT, mode: was });
      expect(r.agent.sent).toEqual(mode === "ask" ? [{ t: "settings", mode: "ask", id: "ask-1" }] : []);
    }
  });

  test("a session that seems to ask is no proof that the agent side has the choice", async () => {
    const r = await on();
    r.agentSays({ ...AGENT, mode: "ask", nextMode: "auto" });
    r.conv.onPhone({ t: "settings", mode: "ask" });
    r.agentSays({ ...AGENT, mode: "ask" });
    r.conv.onAgentConnection(false);
    r.agent.sent = [];
    r.conv.onAgentConnection(true);
    r.agentSays({ ...AGENT, mode: "ask" });
    expect(r.agent.sent).toEqual([{ t: "settings", mode: "ask", id: "ask-1" }]);
  });

  test("ask goes out before the first words on a new link", async () => {
    const r = await on();
    r.agentSays({ ...AGENT, mode: "auto" });
    r.conv.onPhone({ t: "settings", mode: "ask" });
    r.conv.onAgentConnection(false);
    r.agent.sent = [];
    r.conv.onAgentConnection(true);
    r.said("Run the tests");
    r.agentSays({ ...AGENT, mode: "auto" });
    expect(r.agent.sent.map((m) => m.t)).toEqual(["settings", "turn"]);
  });

  test("ask is not asked for again once the agent side has it, for another session, or after auto", async () => {
    const has = (r: Awaited<ReturnType<typeof on>>) => r.agentSays({ t: "got", turnId: "ask-1" });
    const moves = (r: Awaited<ReturnType<typeof on>>) => r.sessions("notes");
    const auto = (r: Awaited<ReturnType<typeof on>>) => r.conv.onPhone({ t: "settings", mode: "auto" });
    for (const then of [has, moves, auto]) {
      const r = await on();
      r.agentSays({ ...AGENT, mode: "auto" });
      r.conv.onPhone({ t: "settings", mode: "ask" });
      then(r);
      r.conv.onAgentConnection(false);
      r.agent.sent = [];
      r.conv.onAgentConnection(true);
      r.agentSays({ ...AGENT, mode: "auto" });
      expect(r.agent.sent).toEqual([]);
    }
  });

  test("no words turn it on", async () => {
    const r = await on();
    r.agentSays({ ...AGENT, mode: "ask" });
    for (const words of ["auto", "auto mode", "auto mode on", "turn on auto mode", "full access"]) r.said(words);
    expect(r.agent.of("settings")).toEqual([]);
    expect(r.agent.of("turn")).toHaveLength(5);
  });

  test("is no longer shown when the single Claude is back", async () => {
    const r = await on();
    r.agentSays({ ...AGENT, mode: "auto" });
    r.agentSays({ t: "agent", state: "starting", backend: "claude", model: "sonnet", effort: "default" });
    expect(r.phone.last("settings")).toEqual(SETTINGS);
  });
});

test("muting drops what was being said, and says so when it was a sentence", async () => {
  for (const [quiet, told] of [[0, []], [240, [MUTED]], [400, []]] as const) {
    const r = await on();
    r.stt.texts = ["Run the tests"];
    r.talk(600);
    r.feed(silence, quiet);
    r.conv.onPhone({ t: "mic", on: false });
    await settle();
    expect(r.phone.of("narration").map((m) => m.text)).toEqual([...told]);
    expect(r.agent.of("turn")).toHaveLength(quiet === 400 ? 1 : 0); // its turn had ended
  }
});

test("an agent that waits for the owner's answer is not thinking", async () => {
  const r = await on();
  const thinking = () => r.phone.last("status")?.thinking;
  r.said("Ask me something");
  expect(thinking()).toBe(true);
  r.sessions("login", [{ ...LIST[0]!, state: "needsAnswer" }, ...LIST.slice(1)]);
  expect(thinking()).toBe(false);
  r.sessions("login", [{ ...LIST[0]!, state: "working" }, ...LIST.slice(1)]);
  expect(thinking()).toBe(true);
});
