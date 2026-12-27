// What goes wrong when the owner, the agents and the link do things at the same moment.
import { describe, expect, test } from "bun:test";
import type { AgentToVoice, SessionInfo } from "../../src/shared/link.js";
import { DECIDE_NOT_SENT } from "../../src/voice/conversation.js";
import { LINES } from "../../src/voice/lines.js";
import { rig, session, sessionRig, settle } from "./harness.js";

const LOGIN = session("login", "Fix the login redirect");
const NOTES = session("notes", "Write release notes", { project: "docs", harness: "Codex" });
const TESTS = session("tests", "Fix flaky checkout tests");
const LIST = [LOGIN, NOTES, TESTS];
const ON_LOGIN = "You're talking to Fix the login redirect, on Claude.";
const ON_NOTES = "You're talking to Write release notes, on Codex.";
const QUESTION: Extract<AgentToVoice, { t: "question" }> = {
  t: "question", id: "q1", session: "login", text: "Which colour should it be?", options: ["Blue", "Green"],
};
const ASKED = ["Which colour should it be?", "The options are Blue, or Green."];
const APPROVAL = { t: "approval", id: "a1", tool: "Run", summary: "Run: git push", detail: "{}", session: "Write release notes", waits: true } as const;
const NEEDS = "Write release notes needs your approval on your phone.";
const DONE = { t: "sessionEvent", id: "e2", session: "notes", kind: "finished", text: "The notes are ready. I put them in the docs." } as const;
const NEWS = "Write release notes is done. The notes are ready.";

const on = (o: Partial<Parameters<typeof sessionRig>[0]> = {}) => sessionRig({ list: LIST, focus: "login", ...o });
type Rig = Awaited<ReturnType<typeof on>>;
const start = (turnId: string, s = "login", origin: "owner" | "agent" = "owner"): AgentToVoice => ({ t: "turnStart", turnId, origin, session: s });
const text = (turnId: string, words: string): AgentToVoice => ({ t: "delta", turnId, block: 0, text: words });
const end = (turnId: string): AgentToVoice => ({ t: "turnEnd", turnId, ok: true });
const turns = (r: Rig) => r.agent.of("turn").map((m) => [m.session, m.text]);
const asked = (r: Rig) => r.agent.of("newSession").at(-1)!.id;
const draft = (id: string): SessionInfo => session(id, "New session", { followed: false });
/** An utterance during which `meanwhile` happens. */
async function during(r: Rig, words: string, meanwhile: () => void) {
  r.stt.texts.push(words);
  r.talk(600);
  meanwhile();
  r.pause();
  await settle();
}

describe("a change of session that fails", () => {
  const fails: Record<string, (r: Rig) => void> = {
    refused: (r) => r.agentSays({ t: "notice", text: "Codex isn't ready in T3 Code.", refused: asked(r) }),
    "the link drops": (r) => r.conv.onAgentConnection(false),
  };
  for (const [how, fail] of Object.entries(fails)) {
    test(`${how} while the owner is saying something for it: that goes nowhere`, async () => {
      const r = await on();
      r.said("new session with codex");
      await during(r, "delete the old changelog and write a new one", () => fail(r));
      expect(turns(r)).toEqual([]);
      expect((await r.news()).filter((l) => l === LINES.notSent)).toHaveLength(1);
    });
  }
  test("a switch to a session that left, too", async () => {
    const r = await on();
    r.said("switch to codex");
    await during(r, "delete the draft", () => r.sessions("login", [LOGIN, TESTS]));
    expect(turns(r)).toEqual([]);
  });

  test("the reply under way in the session that keeps the focus goes on being spoken", async () => {
    const r = await on();
    r.said("why does the build fail");
    r.agentSays(start("o-1"));
    r.said("new session with codex");
    r.agentSays({ t: "notice", text: "Codex isn't ready in T3 Code.", refused: asked(r) });
    expect(await r.news()).toEqual(["Codex isn't ready in T3 Code.", ON_LOGIN]);
    r.agentSays(text("o-1", "The build fails because of a missing key. "), end("o-1"));
    expect(await r.news()).toEqual(["The build fails because of a missing key."]);
  });
});

describe("a new session is confirmed by its id alone", () => {
  test("not by an unrelated notice, nor by the switch asked for before it", async () => {
    const r = await on();
    r.said("switch to codex");
    r.said("new session with claude");
    r.said("write a changelog");
    r.sessions("notes");
    r.agentSays({ t: "notice", text: "Billing needs something you can only give in T3 Code." });
    expect(turns(r)).toEqual([]);
    expect(await r.news()).toEqual(["Billing needs something you can only give in T3 Code."]);
    const id = asked(r);
    r.sessions(id, [draft(id), ...LIST]);
    expect(turns(r)).toEqual([[id, "write a changelog"]]);
    expect(await r.news()).toEqual(["You're talking to a new session, on Claude, in shop."]);
  });
  test("a refusal of one that was given up changes nothing", async () => {
    const r = await on();
    r.said("new session with codex");
    const first = asked(r);
    r.said("switch to codex");
    r.agentSays({ t: "notice", text: "Codex isn't ready.", refused: first });
    r.sessions("notes");
    expect(await r.news()).toEqual(["Codex isn't ready.", ON_NOTES]);
  });
});

describe("taps while the owner talks", () => {
  test("new conversation: what they were saying was not for it", async () => {
    const r = await on();
    await during(r, "delete the branch we made", () => r.conv.onPhone({ t: "command", name: "new conversation" }));
    const id = asked(r);
    r.sessions(id, [draft(id), ...LIST]);
    expect(turns(r)).toEqual([]);
    expect(await r.news()).toContain(LINES.notSent);
  });
  test("a new session where they chose: what they were saying was not for it", async () => {
    const r = await on();
    await during(r, "delete the branch we made", () => r.conv.onPhone({ t: "newSession", project: "docs", harness: "Codex" }));
    const id = asked(r);
    r.sessions(id, [draft(id), ...LIST]);
    expect(turns(r)).toEqual([]);
    expect(await r.news()).toContain(LINES.notSent);
  });
  test("the session that has the focus already: nothing changes", async () => {
    const r = await on();
    await during(r, "run the tests", () => r.conv.onPhone({ t: "focus", id: "login" }));
    expect(turns(r)).toEqual([["login", "run the tests"]]);
  });
});

describe("questions", () => {
  test("one that begins to sound during the owner's words is not answered by them", async () => {
    const r = await on();
    r.speaker.auto = false;
    r.said("push it");
    r.agentSays(start("o-1"), text("o-1", "I will push it now if you like. "), QUESTION);
    await settle();
    r.stt.texts.push("yes please");
    r.talk(200); // too short to cut the voice
    r.speaker.finish();
    await settle();
    r.speaker.finish();
    r.pause();
    await settle();
    expect(turns(r)).toEqual([["login", "push it"]]);
    r.speaker.auto = true;
    r.speaker.finish();
    r.said("Blue");
    expect(r.agent.of("turn").at(-1)).toMatchObject({ text: "Blue", question: "q1" });
  });

  test("an option that sounds like a command is the answer; stop is still stop", async () => {
    const r = await on();
    r.agentSays({ ...QUESTION, text: "What now?", options: ["Continue", "Switch to release notes", "Stop"] });
    await r.news();
    r.said("Stop");
    expect(r.agent.sent).toEqual([{ t: "interrupt" }]);
    r.said("Switch to release notes.");
    expect(r.agent.of("focus")).toEqual([]);
    expect(r.agent.of("turn")).toMatchObject([{ text: "Switch to release notes.", question: "q1" }]);
    r.agentSays({ ...QUESTION, id: "q2", text: "And now?", options: ["Continue", "Abort"] });
    await r.news();
    await r.utter("Continue");
    expect(r.agent.of("turn").at(-1)).toMatchObject({ text: "Continue", question: "q2" });
    r.said("continue"); // nothing is asked any more
    expect(await r.news()).toEqual([LINES.nothingWaiting]);
  });

  test("two at once are asked one after the other", async () => {
    const r = await on();
    const second = { ...QUESTION, id: "q2", text: "Which size would you like?", options: ["Small", "Large"] };
    r.agentSays(QUESTION, second);
    expect(await r.news()).toEqual(ASKED);
    r.said("Blue");
    expect(await r.news()).toEqual(["Which size would you like?", "The options are Small, or Large."]);
    r.said("Large");
    expect(r.agent.of("turn")).toMatchObject([{ text: "Blue", question: "q1" }, { text: "Large", question: "q2" }]);
    // one answered in T3 Code makes way for the next
    r.agentSays({ ...QUESTION, id: "q3" }, { ...second, id: "q4" });
    await r.news();
    r.agentSays({ t: "questionDone", id: "q3" });
    expect(await r.news()).toEqual(["Which size would you like?", "The options are Small, or Large."]);
  });

  test("one cut by a noise before it sounded is asked again", async () => {
    for (const noise of ["", "what's running"]) {
      const r = await on();
      r.speaker.auto = false;
      r.said("go");
      r.agentSays(start("o-1"), text("o-1", "There is one more thing. "), QUESTION);
      expect(await r.news()).toEqual(["There is one more thing."]);
      r.stt.texts.push(noise);
      r.talk(600);
      r.speaker.auto = true;
      r.pause();
      expect((await r.news()).slice(-2)).toEqual(ASKED);
      r.said("Blue");
      expect(r.agent.of("turn").at(-1)).toMatchObject({ text: "Blue", question: "q1" });
    }
  });

  test("one cut by words that a lost connection ended is asked again when the phone is back", async () => {
    const r = await on();
    r.speaker.auto = false;
    r.said("go");
    r.agentSays(start("o-1"), text("o-1", "There is one more thing. "), QUESTION);
    await r.news();
    r.talk(600);
    r.speaker.auto = true;
    r.conv.onPhoneGone();
    await r.news();
    r.conv.onPhoneJoined();
    expect((await r.news()).slice(-3)).toEqual([...ASKED, LINES.cutOff]);
  });

  test("one that was heard is not asked again when the phone is back, and is answered at once", async () => {
    const r = await on();
    r.agentSays(QUESTION);
    expect((await r.news()).slice(-2)).toEqual(ASKED);
    r.conv.onPhoneGone();
    r.conv.onPhoneJoined();
    r.conv.onPhone({ t: "hello", protocol: 3 });
    r.conv.onPhone({ t: "said", text: "Blue" });
    expect(await r.news()).toEqual([]);
    expect(r.agent.of("turn").at(-1)).toMatchObject({ text: "Blue", question: "q1" });
  });

  test("one never heard is told of when the owner goes elsewhere", async () => {
    const r = await on();
    r.speaker.auto = false;
    r.said("go");
    r.agentSays(start("o-1"), text("o-1", "The first point is speed. "), QUESTION);
    await r.news();
    r.said("switch to release notes");
    r.speaker.auto = true;
    r.sessions("notes");
    expect(await r.news()).toEqual([ON_NOTES, "Fix the login redirect has a question."]);
    // one they did hear is not
    r.said("switch to the login session");
    r.sessions("login");
    expect(await r.news()).toEqual([ON_LOGIN, ...ASKED]);
    r.said("switch to release notes");
    r.sessions("notes");
    expect(await r.news()).toEqual([ON_NOTES]);
  });
});

describe("which one", () => {
  test("the next utterance may choose: by number or name, once", async () => {
    const r = await on();
    r.said("switch to fix");
    r.said("number two");
    expect(r.agent.sent).toEqual([{ t: "focus", id: "tests" }]);
    r.sessions("tests");
    r.said("switch to fix");
    r.said("run the tests"); // about something else
    r.said("number one");
    expect(turns(r)).toEqual([["tests", "run the tests"], ["tests", "number one"]]);
  });
  test("with no focus too", async () => {
    const r = await on({ focus: null });
    r.said("run the tests");
    r.said("release notes");
    expect(r.agent.sent).toEqual([{ t: "focus", id: "notes" }]);
  });
  test("a command in between is not a choice, and ends the offer", async () => {
    const r = await on();
    r.said("switch to fix");
    r.said("continue");
    r.said("number two");
    expect(r.agent.of("focus")).toEqual([]);
  });
  test("words told to a name several have wait for the choice", async () => {
    const twins = [session("a", "Billing"), session("b", "Billing")];
    const r = await on({ list: twins, focus: null });
    r.said("tell billing to run the tests");
    r.said("two");
    r.sessions("b");
    expect(turns(r)).toEqual([["b", "run the tests"]]);
  });
  test("a harness, with the project that was said", async () => {
    const r = await on();
    r.said("new session in docs with gemini");
    r.said("Codex.");
    expect(r.agent.sent).toEqual([{ t: "newSession", id: expect.any(String), project: "docs", harness: "Codex" }]);
  });
});

describe("lines that wait behind a reply", () => {
  /** Three sentences, the first sounding, and then news of others. */
  async function busy(...news: AgentToVoice[]) {
    const r = await on();
    r.speaker.auto = false;
    r.said("explain it");
    r.agentSays(start("o-1"), text("o-1", "The first point is speed. The second point is cost. The third is time. "));
    await r.news();
    r.agentSays(...news);
    await settle();
    return r;
  }
  const finish = (r: Rig) => { r.speaker.auto = true; r.speaker.finish(); };

  test("are said after a barge-in cut them", async () => {
    const r = await busy(APPROVAL, { ...QUESTION, session: "tests" });
    r.stt.texts.push("run the tests");
    r.talk(600);
    finish(r);
    r.pause();
    expect(await r.news()).toEqual([NEEDS, "Fix flaky checkout tests has a question."]);
    // and only once
    r.said("stop");
    expect(await r.news()).toEqual([]);
  });
  test("after a stop, a tap on quiet or a switch as well", async () => {
    for (const cut of [(r: Rig) => r.said("stop"), (r: Rig) => r.conv.onPhone({ t: "command", name: "quiet" }), (r: Rig) => r.said("switch to release notes")]) {
      const r = await busy(APPROVAL);
      cut(r);
      finish(r);
      expect(await r.news()).toEqual([NEEDS]);
    }
  });
  test("the phone sees one as a line of the voice's own", async () => {
    const r = await on();
    r.agentSays(APPROVAL);
    await r.news();
    expect(r.phone.of("speaking").map((m) => m.turnId)).toEqual(["voice"]);
  });
  test("that their words were not sent is one: a second change right behind it does not swallow it", async () => {
    const r = await busy();
    r.said("switch to release notes");
    r.said("add a heading");
    r.conv.onPhone({ t: "focus", id: "tests" });
    r.conv.onPhone({ t: "focus", id: "login" });
    finish(r);
    expect(await r.news()).toEqual([LINES.notSent]);
  });
  test("are dropped when what they are about is over", async () => {
    const r = await busy(APPROVAL, { ...QUESTION, session: "tests" });
    r.agentSays({ t: "approvalDone", id: "a1", allow: true, by: "owner" }, { t: "questionDone", id: "q1" });
    finish(r);
    expect(await r.news()).toEqual(["The second point is cost.", "The third is time."]);

    const talking = await on();
    await during(talking, "run it", () => talking.agentSays(APPROVAL, { t: "approvalDone", id: "a1", allow: true, by: "owner" }));
    expect(await talking.news()).toEqual([]);
  });
});

describe("news of other sessions", () => {
  test("waits for a reply being heard, not for the end of a long run", async () => {
    const r = await on({ replyGapMs: 30 });
    r.said("run the tests");
    r.agentSays(start("o-1"), text("o-1", "I am starting the tests now. "), DONE);
    expect(await r.news()).toEqual(["I am starting the tests now."]);
    // no frame comes: the microphone may be off
    await Bun.sleep(60);
    expect(await r.news()).toEqual([NEWS]);
  });
  test("comes after the sentences still queued, however long they take", async () => {
    const r = await on({ replyGapMs: 1 });
    r.speaker.auto = false;
    r.said("explain it");
    r.agentSays(start("o-1"), text("o-1", "The first point is speed. The second point is cost. "), DONE);
    await Bun.sleep(20);
    expect(await r.news()).toEqual(["The first point is speed."]);
    r.speaker.auto = true;
    r.speaker.finish();
    expect(await r.news()).toEqual(["The second point is cost.", NEWS]);
  });
});

describe("a reply and the owner's voice", () => {
  test("one cut by a voice command, or by a noise, speaks again from what comes next", async () => {
    for (const words of ["what's running", ""]) {
      const r = await on();
      r.speaker.auto = false;
      r.said("run the tests");
      r.agentSays(start("o-1"), text("o-1", "I am starting the tests now. "));
      await r.news();
      r.stt.texts.push(words);
      r.talk(600);
      r.speaker.auto = true;
      r.pause();
      await r.news();
      r.agentSays(text("o-1", "All of the tests pass now. "), end("o-1"));
      expect(await r.news()).toEqual(["All of the tests pass now."]);
    }
  });
  test("one cut by words for the agent, or by a stop, stays cut", async () => {
    for (const words of ["and then push", "stop"]) {
      const r = await on();
      r.speaker.auto = false;
      r.said("run the tests");
      r.agentSays(start("o-1"), text("o-1", "I am starting the tests now. "));
      await r.news();
      r.stt.texts.push(words);
      r.talk(600);
      r.speaker.auto = true;
      r.pause();
      await r.news();
      r.agentSays(text("o-1", "All of the tests pass now. "));
      expect(await r.news()).toEqual([]);
    }
  });
  test("none starts over the owner, not even one they asked for", async () => {
    const r = await on();
    r.said("run the tests");
    r.stt.texts.push("");
    r.talk(600);
    r.agentSays(start("o-1"), text("o-1", "All of the tests pass now. "));
    expect(await r.news()).toEqual([]);
    r.pause();
    expect(await r.news()).toEqual(["All of the tests pass now."]);
  });
  test("one that ended and was cut before it was heard is told of after the switch", async () => {
    const r = await on();
    // held while they said it, and cut by what they said
    await during(r, "switch to release notes", () => r.agentSays(start("agent-1", "login", "agent"), text("agent-1", "The migration failed. The table is locked. "), end("agent-1")));
    r.sessions("notes");
    expect((await r.news()).join(" ")).toContain("The migration failed.");

    const s = await on();
    s.speaker.auto = false;
    s.agentSays(start("agent-1", "login", "agent"), text("agent-1", "One thing first. "), end("agent-1"));
    await s.news();
    s.agentSays(start("agent-2", "login", "agent"), text("agent-2", "The migration failed. The table is locked. "), end("agent-2"));
    s.said("switch to release notes");
    s.speaker.auto = true;
    s.sessions("notes");
    expect(await s.news()).toEqual([ON_NOTES, "Fix the login redirect is done. The migration failed."]);
  });
  test("while its agent is still at work it is what the session says, not its end", async () => {
    const r = await on();
    r.said("run the tests");
    r.agentSays(start("o-1"));
    r.said("switch to release notes");
    r.agentSays(text("o-1", "I am starting the tests now. "), end("o-1"));
    r.sessions("notes", [{ ...LOGIN, state: "working" }, NOTES, TESTS]);
    expect(await r.news()).toEqual([ON_NOTES, "Fix the login redirect says: I am starting the tests now."]);
  });
});

describe("top", () => {
  test("is a misheard stop, unless the agent asked something in its own words", async () => {
    const r = await on();
    r.said("add a banner");
    r.agentSays(start("o-1"), text("o-1", "Should it go at the top or at the bottom of the page?"), end("o-1"));
    await r.news();
    r.said("Top.");
    expect(turns(r).at(-1)).toEqual(["login", "Top."]);
    r.said("Top.");
    expect(r.agent.sent.at(-1)).toEqual({ t: "interrupt" });
  });
  test("means nothing to the single Claude", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "Top." });
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Top."]);
  });
});

describe("turns the voice and the agent side count differently", () => {
  test("words the agent side refused are reported aloud, whatever has the focus now", async () => {
    const r = await on();
    r.said("delete the branch");
    r.sessions(null, [NOTES, TESTS]);
    r.agentSays(start("o-1"), { t: "turnEnd", turnId: "o-1", ok: false, error: "the session is gone", refused: true });
    expect(await r.news()).toEqual(["Fix the login redirect is gone from the list.", LINES.noSession, LINES.notSent]);
    expect(r.phone.of("error").map((m) => m.text)).toEqual(["the session is gone"]);
  });
  test("a turn sent again after a drop is spoken, and counts as thinking until it ends", async () => {
    const r = await on();
    r.said("run the tests");
    r.agentSays(start("o-1"));
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready", backend: "t3" });
    r.sessions("login");
    await r.news();
    expect(r.phone.last("status")).toMatchObject({ thinking: false });
    r.agentSays(start("o-1"));
    expect(r.phone.last("status")).toMatchObject({ thinking: true });
    r.agentSays(text("o-1", "Two tests fail. "), end("o-1"));
    expect(await r.news()).toEqual(["Two tests fail."]);
    expect(r.phone.last("status")).toMatchObject({ thinking: false });
  });
  test("each voice process has its own turn ids", async () => {
    const r = await on({ turnPrefix: "ox7" });
    r.said("run the tests");
    expect(r.agent.of("turn")[0]!.turnId).toBe("ox7-1");
  });
  test("and its own question ids: the phone would put a question into the old one with the same id", async () => {
    const ids = await Promise.all(["o-a", "o-b", undefined].map(async (turnPrefix) => {
      const r = await on({ turnPrefix });
      r.agentSays(QUESTION);
      expect(await r.news()).toEqual(ASKED);
      const id = r.phone.last("blockStart")!.turnId;
      expect(r.phone.of("delta").map((m) => m.turnId)).toEqual([id]);
      return id;
    }));
    expect(ids).toEqual(["question-o-a-1", "question-o-b-1", "question-1"]);
  });
});

describe("with the audio off", () => {
  test("the voice's own lines are shown, together, and a question on the screen can be answered", async () => {
    const r = await on({ focus: null });
    r.conv.onPhone({ t: "audio", on: false });
    r.said("run the tests");
    r.agentSays(APPROVAL);
    expect(await r.news()).toEqual([]);
    const shown = r.phone.of("narration").map((m) => m.text);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toStartWith(`${LINES.whichSession} One: Fix the login redirect`);
    expect(shown[0]).toEndWith(NEEDS);
  });
  test("a question cut by turning it off was read", async () => {
    const r = await on();
    r.speaker.auto = false;
    r.said("go");
    r.agentSays(start("o-1"), text("o-1", "There is one more thing. "), QUESTION);
    await settle();
    r.conv.onPhone({ t: "audio", on: false });
    r.said("Blue");
    expect(r.agent.of("turn").at(-1)).toMatchObject({ text: "Blue", question: "q1" });
  });
});

describe("the phone after a restart of the voice", () => {
  test("a decision on a card the voice does not know yet is not lost: the phone keeps the card", async () => {
    const r = rig({ connected: false });
    r.conv.onPhone({ t: "decide", id: "a1", allow: true });
    expect(r.phone.got).toEqual([{ t: "error", text: DECIDE_NOT_SENT }]);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready", backend: "t3" });
    r.phone.got = [];
    r.conv.onPhone({ t: "decide", id: "a1", allow: true });
    expect(r.phone.got).toEqual([{ t: "approvalDone", id: "a1", allow: false, by: "timeout" }]);
  });
  test("a hello is answered in the order the phone counts on, and no settings come before the approvals of a new link", async () => {
    const r = await on();
    r.agentSays(APPROVAL);
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 2 });
    expect(r.phone.got.map((m) => m.t)).toEqual(["approval", "status", "sessions", "settings"]);

    const v = rig({ connected: false });
    v.conv.onPhone({ t: "hello", protocol: 2 });
    v.phone.got = [];
    v.conv.onAgentConnection(true);
    v.agentSays({ t: "agent", state: "ready", backend: "t3", model: "opus" }, { t: "sessions", sessions: LIST, focus: "login", projects: [], harnesses: [] }, APPROVAL);
    const order = v.phone.got.map((m) => (m.t === "status" ? `status ${m.agent}` : m.t));
    expect(order.indexOf("settings")).toBeLessThan(order.indexOf("status ready"));
    expect(order.lastIndexOf("settings")).toBeLessThan(order.indexOf("approval"));
  });
});

describe("the last check", () => {
  const QUESTION = { t: "question" as const, id: "q1", session: "login", text: "Should I delete the old data?", options: [] };

  test("words begun while a session that does not exist is looked for are not for the old one", async () => {
    for (const asked of ["switch to the relief notes", "new session in the garage"]) {
      const r = await on();
      r.stt.texts.push(asked);
      r.talk(600);
      r.pause(); // it is being transcribed when they go on
      r.talk(600);
      await settle();
      r.stt.texts.push("delete the old draft");
      r.pause();
      await settle();
      expect(r.agent.of("turn")).toEqual([]);
      expect((await r.news()).at(-1)).toBe(LINES.notSent);
    }
  });

  test("repeating words that were not sent does not answer a question nobody heard", async () => {
    const r = await on();
    r.said("clean up");
    r.speaker.auto = false; // the reply is still sounding, and then the line that says why their words were not sent
    r.agentSays(start("o-1"), text("o-1", "I looked at everything there is. "), QUESTION);
    await settle();
    r.stt.texts.push("run the tests");
    r.talk(600); // over the reply: the question behind it is cut
    r.pause();
    await settle();
    r.stt.texts.push("run the tests");
    r.talk(600);
    r.pause();
    await settle();
    expect(r.spoken()).not.toContain(QUESTION.text);
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["clean up"]);
    // once it sounds, it can be answered
    r.speaker.auto = true;
    r.speaker.finish();
    expect(await r.news()).toContain(QUESTION.text);
    r.said("Yes");
    expect(r.agent.of("turn").at(-1)).toMatchObject({ text: "Yes", question: "q1" });
  });

  test("words nobody confirmed are told: at a drop, and on a connection that is dead", async () => {
    const r = await on();
    r.agent.acks = false;
    r.said("deploy it");
    r.conv.onAgentConnection(false);
    expect(await r.news()).toEqual([LINES.lost, LINES.maybeLost]);

    const s = await on({ gotTimeoutMs: 5 });
    s.agent.acks = false;
    s.said("deploy it");
    await Bun.sleep(15);
    expect(await s.news()).toEqual([LINES.maybeLost]);
  });

  test("a card and a question that are no longer open end with the list", async () => {
    const r = await on();
    r.agentSays({ t: "approval", id: "a1", tool: "Run", summary: "Run: x", detail: "", session: "Write release notes", waits: true }, QUESTION);
    await r.news();
    r.agentSays({ t: "sessions", sessions: [LOGIN, NOTES, TESTS], focus: "login", projects: [], harnesses: [], waiting: [] });
    expect(r.phone.last("approvalDone")).toMatchObject({ id: "a1", by: "timeout" });
    r.said("run the tests");
    expect(r.agent.of("turn").at(-1)).toEqual({ t: "turn", turnId: "o-1", text: "run the tests", verbosity: "normal", session: "login" });
  });

  test("news that comes twice is told once, and confirmed each time", async () => {
    const r = await on();
    const event = { t: "sessionEvent" as const, id: "e", session: "notes", kind: "finished" as const, text: "Done." };
    r.agentSays(event, event);
    expect(await r.news()).toEqual(["Write release notes is done. Done."]);
    expect(r.agent.receipts).toEqual([{ t: "got", what: "event/e" }, { t: "got", what: "event/e" }]);
  });

  test("a run that fails long after its first words is told, with a short reason", async () => {
    const r = await on();
    r.said("run the tests");
    r.agentSays(start("o-1"), text("o-1", "I am starting the tests now. "));
    await r.news();
    r.agentSays({ t: "turnEnd", turnId: "o-1", ok: false, error: "usage limit reached" });
    expect(await r.news()).toEqual(["It failed: usage limit reached"]);
  });
});
