// The owner's own voice commands in a conversation: when one runs, what the phone hears of it, and trying one out.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToVoice, SessionInfo } from "../../src/shared/link.js";
import type { FromPhone, Phrase } from "../../src/shared/phone.js";
import { MUTED } from "../../src/voice/conversation.js";
import { LINES } from "../../src/voice/lines.js";
import { Phrases, SAYS } from "../../src/voice/phrases.js";
import { phrases, rig, say, session, sessionRig, settle, silence, tone } from "./harness.js";

const LOGIN = session("login", "Fix the login redirect");
const NOTES = session("notes", "Write release notes", { project: "docs", harness: "Codex" });
const LIST = [LOGIN, NOTES];
const ON_LOGIN = "You're talking to Fix the login redirect, on Claude.";
const ON_NOTES = "You're talking to Write release notes, on Codex.";
const QUESTION: Extract<AgentToVoice, { t: "question" }> = {
  t: "question", id: "q1", session: "login", text: "Which colour should it be?", options: ["Blue", "Green"],
};

const TEXT = "Run the tests.\nIf they pass, push.";
const SHIP = say("Ship it", TEXT, { heard: ["Chip it"] });
const WORK: Phrase = { id: "work", phrase: "Work mode", heard: [], does: "new", project: "docs", harness: "Codex" };
const FRESH: Phrase = { id: "fresh", phrase: "Start fresh", heard: [], does: "new" };
const BACK: Phrase = { id: "back", phrase: "Back to the notes", heard: [], does: "switch", session: "notes", title: "Write release notes" };
const OWN = [SHIP, WORK, FRESH, BACK];

let dir: string;
let own: Phrases;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "talkative-own-"));
  own = phrases(join(dir, "phrases.json"), ...OWN);
  spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  spyOn(console, "error").mockRestore();
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

const alone = (o: Parameters<typeof rig>[0] = {}) => rig({ phrases: own, ...o });
const among = (o: Partial<Parameters<typeof sessionRig>[0]> = {}) => sessionRig({ list: LIST, focus: "login", phrases: own, ...o });
const typed = (r: ReturnType<typeof rig>, text: string) => r.conv.onPhone({ t: "said", text });
const texts = (r: ReturnType<typeof rig>) => r.agent.of("turn").map((m) => m.text);
/** What the phone got that is about these commands, in order. */
const about = (r: ReturnType<typeof rig>) => r.phone.got.filter((m) => ["heard", "meant", "phrases", "listened"].includes(m.t));

describe("without sessions", () => {
  test("the agent gets the text, and the phone what was said and what it meant", async () => {
    const r = alone();
    await r.utter("Ship it.");
    expect(about(r)).toEqual([{ t: "heard", text: "Ship it." }, { t: "meant", text: TEXT }]);
    expect(r.agent.sent).toEqual([{ t: "turn", turnId: "o-1", text: TEXT, verbosity: "normal" }]);
    typed(r, "chip it");
    expect(texts(r)).toEqual([TEXT, TEXT]);
    typed(r, "ship it now");
    expect(r.agent.of("turn").at(-1)!.text).toBe("ship it now");
    expect(r.phone.of("meant")).toHaveLength(2);
  });
  test("there is no session to start or to go to", async () => {
    const r = alone();
    typed(r, "work mode");
    typed(r, "back to the notes");
    await settle();
    expect(r.spoken()).toEqual([LINES.newSessionFailed, LINES.unknownSession]);
    expect(r.agent.sent).toEqual([]);
    expect(r.phone.of("meant")).toEqual([]);
  });
  test("with the agent away that is the reason, not the session", async () => {
    for (const away of [[{ t: "agent", state: "unreachable", backend: "t3" }], [{ t: "agent", state: "crashed" }]] as AgentToVoice[][]) {
      const r = alone();
      r.agentSays(...away);
      await settle();
      const before = r.spoken().length;
      for (const text of ["work mode", "back to the notes", "ship it"]) typed(r, text);
      await settle();
      const said = r.spoken().slice(before);
      expect(said).toHaveLength(3);
      expect(new Set(said).size).toBe(1);
      expect(r.agent.sent).toEqual([]);
    }
  });
  test("its text is no command of the voice's, nor another of the owner's", () => {
    own.save(say("Wrap up", "stop"));
    own.save(say("Good night", "Ship it"));
    const r = alone();
    typed(r, "wrap up");
    typed(r, "good night");
    expect(r.agent.sent.map((m) => m.t === "turn" && m.text)).toEqual(["stop", "Ship it"]);
  });
  test("with the agent away it is refused like other words", async () => {
    const r = alone();
    r.agentSays({ t: "agent", state: "crashed" });
    typed(r, "ship it");
    await settle();
    expect(r.spoken()).toEqual([LINES.cantStart, LINES.notConnected]);
    expect(r.agent.sent).toEqual([]);
  });
  test("a voice without them sends the words as they are, and tells the phone of none", async () => {
    const r = rig();
    r.conv.onPhone({ t: "hello", protocol: 3 });
    r.conv.onPhone({ t: "listen", phrase: "Ship it" });
    r.conv.onPhone({ t: "savePhrase", request: "r1", ...SHIP });
    r.conv.onPhone({ t: "dropPhrase", request: "r2", id: SHIP.id });
    await r.utter("ship it");
    expect(about(r)).toEqual([{ t: "heard", text: "ship it" }]);
    expect(texts(r)).toEqual(["ship it"]);
  });
});

describe("with sessions", () => {
  test("a text goes to the focused session", async () => {
    const r = await among();
    r.said("Ship it");
    expect(about(r)).toEqual([{ t: "heard", text: "Ship it" }, { t: "meant", text: TEXT }]);
    expect(r.agent.sent).toEqual([{ t: "turn", turnId: "o-1", text: TEXT, verbosity: "normal", session: "login" }]);
  });
  test("its text is read as no command, when it is sent and when it had to wait", async () => {
    own.save(say("Wrap up", "switch to login"));
    own.save(say("Good night", "Ship it"));
    const r = await among({ focus: "notes" });
    r.said("wrap up");
    expect(texts(r)).toEqual(["switch to login"]);
    r.said("switch to login");
    r.said("wrap up");
    r.said("good night");
    expect(texts(r)).toHaveLength(1);
    r.sessions("login");
    expect(texts(r)).toEqual(["switch to login", "switch to login", "Ship it"]);
    expect(r.agent.of("focus")).toHaveLength(1);
  });

  test("words held while the focus moves: the phone knows at once what was meant, the session gets it once it is there", async () => {
    const r = await among();
    r.said("switch to release notes");
    r.said("ship it");
    expect(about(r).slice(1)).toEqual([{ t: "heard", text: "ship it" }, { t: "meant", text: TEXT }]);
    expect(texts(r)).toEqual([]);
    r.sessions("notes");
    expect(r.agent.of("turn")).toEqual([expect.objectContaining({ text: TEXT, session: "notes" })]);
  });

  test("a new session, by exact names, or like the one the owner is in", async () => {
    const r = await among();
    r.said("Work mode.");
    r.said("start fresh");
    const id = expect.any(String);
    expect(r.agent.sent).toEqual([{ t: "newSession", id, project: "docs", harness: "Codex" }, { t: "newSession", id }]);
    expect(r.phone.of("meant")).toEqual([]);
  });
  test("a project or agent that is gone is asked for, and nothing near it is taken", async () => {
    own.save({ ...WORK, project: "doc", harness: "Code" });
    const r = await among();
    r.agentSays({ t: "sessions", sessions: LIST, focus: "login", projects: ["docs", "doc site"], harnesses: ["Codex", "Claude Code"] });
    r.said("work mode");
    expect(await r.news()).toEqual(["doc isn't available now. I know docs, and doc site."]);
    expect(r.agent.sent).toEqual([]);
    // the answer settles the project, and the agent is asked for next: "Code" fits "Claude Code", but is not it
    r.said("docs");
    expect(await r.news()).toEqual(["Code isn't available now. I know Codex, and Claude Code."]);
    expect(r.agent.sent).toEqual([]);
    r.said("Codex");
    expect(r.agent.sent).toEqual([{ t: "newSession", id: expect.any(String), project: "docs", harness: "Codex" }]);
  });
  test("a name that another one begins with, or that says nothing when spoken, is still that name", async () => {
    own.save({ ...WORK, project: "my project" });
    own.save({ ...FRESH, harness: "Claude" });
    const r = await among();
    r.agentSays({
      t: "sessions", sessions: LIST, focus: "login", projects: ["my project", "my project two"], harnesses: ["Claude Code", "Codex", "Claude"],
    });
    r.said("work mode");
    r.said("start fresh");
    expect(r.agent.of("newSession").map(({ project, harness }) => [project, harness])).toEqual([["my project", "Codex"], [undefined, "Claude"]]);
  });

  test("goes to a session by what it is, whatever it is called now", async () => {
    const r = await among();
    r.said("back to the notes");
    expect(r.agent.sent).toEqual([{ t: "focus", id: "notes" }]);
    r.sessions("notes");
    expect(await r.news()).toEqual([ON_NOTES]);
    // already there: named again, as when it is said in full
    r.said("back to the notes");
    expect(await r.news()).toEqual([ON_NOTES]);
    expect(r.agent.sent).toHaveLength(1);
  });
  test("a session that is gone cannot be found, also when another has its title", async () => {
    const r = await among({ list: [LOGIN, session("other", "Old title")] });
    r.said("back to the notes");
    expect(await r.news()).toEqual([LINES.unknownSession]);
    expect(r.agent.sent).toEqual([]);
  });

  test("with the agent away none of them does anything, and each says so", async () => {
    const r = await among();
    r.agentSays({ t: "agent", state: "unreachable" });
    await r.news();
    for (const text of ["ship it", "work mode", "back to the notes"]) {
      r.said(text);
      expect(await r.news()).toEqual([LINES.t3Unreachable]);
    }
    expect(r.agent.sent).toEqual([]);
  });
  test("a text is refused aloud when the focus moved while it was said", async () => {
    const r = await among();
    r.stt.texts.push("ship it");
    r.talk(600);
    r.conv.onPhone({ t: "focus", id: "notes" });
    r.pause();
    await settle();
    r.sessions("notes");
    expect(texts(r)).toEqual([]);
    expect(await r.news()).toEqual([LINES.notSent, ON_NOTES]);
    expect(r.phone.of("meant")).toEqual([{ t: "meant", text: TEXT }]);
  });
  test("with no focus it is not sent: which session is asked, and a number answers", async () => {
    const r = await among({ focus: null });
    r.said("ship it");
    expect((await r.news())[0]).toBe(LINES.whichSession);
    r.said("two");
    expect(r.agent.sent).toEqual([{ t: "focus", id: "notes" }]);
  });
});

describe("which of the things words can be comes first", () => {
  test("stop, also while a question is open", async () => {
    const r = await among();
    r.agentSays({ ...QUESTION, options: ["Stop", "Go on"] });
    await r.news();
    r.said("stop");
    expect(r.agent.sent).toEqual([{ t: "interrupt" }]);
  });
  test("an option of the question that is also a phrase is the answer", async () => {
    own.save(say("Blue", "Paint everything blue."));
    const r = await among();
    r.agentSays(QUESTION);
    await r.news();
    r.said("Blue");
    expect(r.agent.sent).toEqual([expect.objectContaining({ t: "turn", text: "Blue", question: "q1" })]);
    expect(r.phone.of("meant")).toEqual([]);
    // with no question open it is the command
    r.said("Blue");
    expect(r.agent.of("turn").at(-1)).toMatchObject({ text: "Paint everything blue." });
  });
  test("any other phrase while a question is open: its text is the answer", async () => {
    const r = await among();
    r.agentSays(QUESTION);
    await r.news();
    r.said("ship it");
    expect(r.agent.sent).toEqual([expect.objectContaining({ t: "turn", text: TEXT, question: "q1" })]);
  });
  test("a text said before the question was heard is no answer to it", async () => {
    const r = await among();
    r.stt.texts.push("ship it");
    r.talk(600);
    r.agentSays(QUESTION);
    r.pause();
    expect(await r.news()).toContain(LINES.askedFirst);
    expect(r.agent.sent).toEqual([]);
  });
  test("the answer to what the voice asked", async () => {
    const twins = [session("a", "Billing page"), session("b", "Billing mails")];
    own.save(say("Mails", "Read my mails."));
    const r = await among({ list: twins, focus: "a" });
    r.said("switch to billing");
    r.said("mails");
    expect(r.agent.sent).toEqual([{ t: "focus", id: "b" }]);
    r.sessions("b");
    r.said("mails");
    expect(texts(r)).toEqual(["Read my mails."]);
  });
  test("an own command that is no answer to it runs, and ends the asking", async () => {
    const r = await among({ list: [LOGIN, session("tests", "Fix flaky checkout tests")] });
    r.said("switch to fix");
    r.said("ship it");
    r.said("two");
    expect(texts(r)).toEqual([TEXT, "two"]);
  });
});

describe("telling the phone", () => {
  const hello = (r: ReturnType<typeof rig>, protocol = 3) => r.conv.onPhone({ t: "hello", protocol });

  test("after its hello, before the settings that end what it missed", () => {
    const r = alone();
    r.conv.onPhoneJoined();
    expect(r.phone.of("phrases")).toEqual([]);
    hello(r);
    expect(r.phone.got.slice(-2)).toEqual([{ t: "phrases", own: OWN, builtIn: own.builtIn(false) }, expect.objectContaining({ t: "settings" })]);
    // it may have lost what it had
    hello(r);
    expect(r.phone.of("phrases")).toHaveLength(2);
  });
  test("other commands are built in with sessions: told when that changes, and only then", () => {
    const r = alone();
    r.agentSays({ t: "sessions", sessions: LIST, focus: "login", projects: [], harnesses: [] });
    expect(r.phone.of("phrases")).toEqual([]);
    hello(r);
    expect(r.phone.last("phrases")!.builtIn).toEqual(own.builtIn(true));
    r.agentSays({ t: "sessions", sessions: [LOGIN], focus: "login", projects: [], harnesses: [] }, { t: "agent", state: "ready", backend: "t3" });
    expect(r.phone.of("phrases")).toHaveLength(1);
    r.agentSays({ t: "agent", state: "ready", backend: "claude" }, { t: "agent", state: "ready", backend: "claude" });
    expect(r.phone.of("phrases")).toHaveLength(2);
    expect(r.phone.last("phrases")).toEqual({ t: "phrases", own: OWN, builtIn: own.builtIn(false) });
    r.conv.onPhoneGone();
    r.agentSays({ t: "sessions", sessions: LIST, focus: "login", projects: [], harnesses: [] });
    expect(r.phone.of("phrases")).toHaveLength(2);
  });
  test("a command that switches to a session goes by its title of now, also once that session is gone", () => {
    const r = alone();
    const list = (...sessions: SessionInfo[]) => r.agentSays({ t: "sessions", sessions, focus: "login", projects: [], harnesses: [] });
    list(...LIST);
    hello(r);
    r.phone.got = [];
    list(LOGIN, { ...NOTES, title: " Notes for 0.8 " });
    const now = [SHIP, WORK, FRESH, { ...BACK, title: "Notes for 0.8" }];
    expect(r.phone.of("phrases")).toEqual([{ t: "phrases", own: now, builtIn: own.builtIn(true) }]);
    list(LOGIN, { ...NOTES, title: "" });
    list(LOGIN, { ...NOTES, title: "Notes for 0.8" });
    list(LOGIN);
    expect(r.phone.of("phrases")).toHaveLength(1);
    expect(new Phrases(join(dir, "phrases.json")).own).toEqual(now);
  });
  test("a title that cannot be kept in the file is told all the same, and complained of once", () => {
    const r = alone();
    hello(r);
    chmodSync(dir, 0o500);
    const complaints = spyOn(console, "error").mockImplementation(() => {});
    complaints.mockClear();
    for (let i = 0; i < 3; i++) r.agentSays({ t: "sessions", sessions: [LOGIN, { ...NOTES, title: "Notes for 0.8" }], focus: "login", projects: [], harnesses: [] });
    expect(r.phone.last("phrases")!.own).toContainEqual({ ...BACK, title: "Notes for 0.8" });
    expect(complaints.mock.calls).toHaveLength(1);
  });
  test("the sessions of an agent side that says hello after the phone does", () => {
    const r = alone();
    hello(r);
    expect(r.phone.last("phrases")!.builtIn).toEqual(own.builtIn(false));
    r.agentSays({ t: "sessions", sessions: LIST, focus: "login", projects: [], harnesses: [] });
    r.agentSays({ t: "sessions", sessions: LIST, focus: "notes", projects: [], harnesses: [] });
    expect(r.phone.of("phrases").slice(1)).toEqual([{ t: "phrases", own: OWN, builtIn: own.builtIn(true) }]);
  });
  test("every save and drop is answered, with its request, and a refused one with the reason", () => {
    const r = alone();
    hello(r);
    r.phone.got = [];
    const next = say("Wrap up", "Commit it.");
    const send = (m: FromPhone) => {
      r.conv.onPhone(m);
      return r.phone.got.splice(0);
    };
    const builtIn = own.builtIn(false);
    expect(send({ t: "savePhrase", request: "r1", ...next })).toEqual([{ t: "phrases", own: [...OWN, next], builtIn, request: "r1" }]);
    // the answer got lost, and it is sent again
    expect(send({ t: "savePhrase", request: "r1", ...next })).toEqual([{ t: "phrases", own: [...OWN, next], builtIn, request: "r1" }]);
    expect(send({ t: "savePhrase", request: "r2", ...next, phrase: "Stop" })).toEqual([
      { t: "phrases", own: [...OWN, next], builtIn, request: "r2", error: SAYS.builtIn("Stop") },
    ]);
    expect(send({ t: "savePhrase", request: "r3" } as FromPhone)).toEqual([expect.objectContaining({ request: "r3", error: SAYS.notUnderstood })]);
    expect(send({ t: "dropPhrase", request: "r4" } as FromPhone)).toEqual([expect.objectContaining({ request: "r4", error: SAYS.notUnderstood })]);
    expect(send({ t: "dropPhrase", request: "r5", id: next.id })).toEqual([{ t: "phrases", own: OWN, builtIn, request: "r5" }]);
    chmodSync(dir, 0o500);
    expect(send({ t: "dropPhrase", request: "r6", id: SHIP.id })).toEqual([{ t: "phrases", own: OWN, builtIn, request: "r6", error: SAYS.notSaved }]);
  });
  test("one that was just kept runs", async () => {
    const r = await among();
    r.conv.onPhone({ t: "savePhrase", request: "r1", ...say("Wrap up", "Commit it.") });
    r.said("wrap up");
    expect(texts(r)).toEqual(["Commit it."]);
  });
});

describe("trying one out", () => {
  const listen = (r: ReturnType<typeof rig>, phrase: string | undefined = "Ship it", id?: string) =>
    r.conv.onPhone({ t: "listen", phrase, ...(id !== undefined && { id }) });
  /** Nothing but this reached anyone: no agent, no transcript. */
  const only = (r: ReturnType<typeof rig>, ...listened: object[]) => {
    expect(about(r)).toEqual(listened.map((l) => ({ t: "listened", phrase: "Ship it", ...l })) as never);
    expect(r.agent.sent).toEqual([]);
  };

  test("the next utterance goes to the phone and nowhere else, and the one after it to the agent", async () => {
    for (const r of [alone(), await among()]) {
      listen(r, "Wrap up");
      await r.utter("Rapidol.");
      only(r, { phrase: "Wrap up", text: "Rapidol.", fits: false });
      await r.utter("run the tests");
      expect(texts(r)).toEqual(["run the tests"]);
      expect(r.phone.of("heard")).toEqual([{ t: "heard", text: "run the tests" }]);
    }
  });
  test("a command of the owner's, or of the voice's, does not run by it", async () => {
    const r = await among();
    for (const [text, answer] of [
      ["Chip it", { fits: true }], ["Audio off", { fits: false, problem: SAYS.builtIn("Audio off") }],
      ["Switch to release notes", { fits: false, problem: SAYS.opening("switch to") }],
      ["Work mode", { fits: false, problem: SAYS.taken("Work mode", "Work mode") }],
    ] as const) {
      r.phone.got = [];
      listen(r, "Ship it", SHIP.id);
      await r.utter(text);
      only(r, { text, ...answer });
    }
    expect(await r.news()).toEqual([]);
  });
  test("one that is under way already is for the agent", async () => {
    const r = alone();
    r.stt.texts.push("run the tests");
    r.talk(600);
    listen(r);
    r.pause();
    await settle();
    expect(texts(r)).toEqual(["run the tests"]);
    expect(r.phone.of("listened")).toEqual([]);
    await r.utter("ship it");
    expect(r.phone.of("listened")).toEqual([{ t: "listened", phrase: "Ship it", text: "ship it", fits: false, problem: SAYS.taken("ship it", "Ship it") }]);
    expect(r.agent.of("turn")).toHaveLength(1);
  });
  test("a sound from just before does not take the phrase to the agent", async () => {
    // the pause of the real one: a recording stays open that long after any sound
    const ear = { endOfTurnPauseMs: 1500 };
    const phrase = async (r: ReturnType<typeof rig>) => {
      r.talk(600);
      r.feed(silence, 1600);
      await settle();
    };
    for (const make of [() => Promise.resolve(alone({ ear })), () => among({ ear })]) {
      const soft = await make();
      soft.feed(() => tone(0.015), 80);
      soft.feed(silence, 100);
      listen(soft, "Ship it", SHIP.id);
      soft.stt.texts.push("Ship it.");
      await phrase(soft);
      only(soft, { text: "Ship it.", fits: true });

      for (const quiet of [0, 60, 400]) {
        const r = await make();
        r.stt.texts.push("OK, let's see.", "Ship it.");
        r.talk(400);
        if (quiet) r.feed(silence, quiet);
        listen(r, "Ship it", SHIP.id);
        r.feed(silence, 300);
        await phrase(r);
        expect(texts(r)).toEqual(["OK, let's see."]);
        expect(r.phone.of("listened")).toEqual([{ t: "listened", phrase: "Ship it", text: "Ship it.", fits: true }]);
      }

      // no gap to end it at: a knock, or the first of the phrase itself
      for (const gap of [0, 40, 100, 160]) {
        const r = await make();
        r.stt.texts.push("Ship it.");
        r.feed(() => tone(0.03), 80);
        listen(r, "Ship it", SHIP.id);
        if (gap) r.feed(silence, gap);
        await phrase(r);
        only(r, { text: "Ship it.", fits: true });
      }

      const again = await make();
      again.stt.texts.push("Shi", "Ship it.");
      listen(again, "Ship it", SHIP.id);
      again.talk(300);
      again.conv.onPhone({ t: "listen" });
      listen(again, "Ship it", SHIP.id);
      again.feed(silence, 300);
      await phrase(again);
      only(again, { text: "Ship it.", fits: true });
    }
  });
  test("a sentence with a short gap is still one, after a try-out and when one was taken back", async () => {
    const sentence = async (r: ReturnType<typeof rig>) => {
      r.stt.calls = 0;
      r.stt.texts.push("One sentence.");
      r.talk(500);
      r.feed(silence, 260);
      r.talk(500);
      r.feed(silence, 1600);
      await settle();
      expect(r.stt.calls).toBe(1);
      expect(texts(r).at(-1)).toBe("One sentence.");
    };
    const ear = { endOfTurnPauseMs: 1500 };
    const r = alone({ ear });
    r.stt.texts.push("OK, let's see.", "Ship it.");
    r.talk(400);
    listen(r, "Ship it", SHIP.id);
    r.feed(silence, 300);
    r.talk(600);
    r.feed(silence, 1600);
    await settle();
    await sentence(r);

    r.talk(400);
    listen(r);
    r.conv.onPhone({ t: "mic", on: false });
    r.conv.onPhone({ t: "mic", on: true });
    await sentence(r);

    r.stt.texts.push("Half a sentence, and the rest.");
    r.stt.calls = 0;
    r.talk(500);
    listen(r);
    r.conv.onPhone({ t: "listen" });
    r.talk(500);
    r.feed(silence, 260);
    r.talk(500);
    r.feed(silence, 1600);
    await settle();
    expect(r.stt.calls).toBe(1);
    expect(texts(r).at(-1)).toBe("Half a sentence, and the rest.");
  });
  test("a soft sound while the words are transcribed does not answer for them", async () => {
    const r = alone();
    let done: (text: string) => void = () => {};
    r.stt.transcribe = () => new Promise((resolve) => (done = resolve));
    listen(r, "Ship it", SHIP.id);
    r.talk(600);
    r.pause();
    await settle();
    r.feed(() => tone(0.015), 80);
    r.pause();
    await settle();
    expect(about(r)).toEqual([]);
    done("Ship it.");
    await settle();
    only(r, { text: "Ship it.", fits: true });
  });
  test("said again before the answer is there: nobody gets it", async () => {
    const r = await among();
    const waiting: ((text: string) => void)[] = [];
    r.stt.transcribe = () => new Promise((resolve) => waiting.push(resolve));
    listen(r, "Ship it", SHIP.id);
    r.talk(600);
    r.pause();
    await settle();
    r.talk(600);
    waiting[0]!("Ship it.");
    await settle();
    r.pause();
    await settle();
    waiting[1]!("Ship it.");
    await settle();
    only(r, { text: "Ship it.", fits: true });
    r.stt.transcribe = () => Promise.resolve("run the tests");
    r.talk(600);
    r.pause();
    await settle();
    expect(texts(r)).toEqual(["run the tests"]);
  });
  test("stop still stops, and is reported; what only sounds like it does not", async () => {
    const r = await among();
    listen(r);
    await r.utter("Top.");
    only(r, { text: "Top.", fits: false, problem: SAYS.mishearing("Top") });
    listen(r);
    await r.utter("Stop.");
    expect(r.phone.last("listened")).toEqual({ t: "listened", phrase: "Ship it", text: "Stop.", fits: false, problem: SAYS.builtIn("Stop") });
    expect(r.agent.sent).toEqual([{ t: "interrupt" }]);
    expect(r.phone.of("heard")).toEqual([]);
  });

  test("a question that waits is not answered by it, and nor is what the voice asked", async () => {
    own.save(say("Blue", "x"));
    const r = await among();
    r.agentSays(QUESTION);
    await r.news();
    listen(r, "Blue");
    await r.utter("Blue");
    expect(r.agent.sent).toEqual([]);
    await r.utter("Green");
    expect(r.agent.of("turn")).toEqual([expect.objectContaining({ text: "Green", question: "q1" })]);

    const twins = [session("a", "Billing page"), session("b", "Billing mails")];
    const s = await among({ list: twins, focus: "a" });
    s.said("switch to billing");
    await s.news();
    listen(s);
    await s.utter("two");
    expect(s.agent.sent).toEqual([]);
    await s.utter("two");
    expect(s.agent.sent).toEqual([{ t: "focus", id: "b" }]);
  });
  test("a reply that it cut goes on", async () => {
    const r = await among();
    r.speaker.auto = false;
    r.said("explain it");
    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner", session: "login" },
      { t: "delta", turnId: "o-1", block: 0, text: "The first sentence is here. " },
    );
    expect(await r.news()).toEqual(["The first sentence is here."]);
    listen(r, "Wrap up");
    r.stt.texts.push("wrap up");
    r.talk(600);
    r.speaker.auto = true;
    r.pause();
    await settle();
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "And here is the second one. " });
    expect(await r.news()).toEqual(["And here is the second one."]);
    expect(r.phone.of("listened")).toEqual([{ t: "listened", phrase: "Wrap up", text: "wrap up", fits: true }]);
  });

  test("no words: an empty answer, also when the transcription fails", async () => {
    const r = alone();
    listen(r);
    await r.utter("");
    only(r, { text: "", fits: false });
    r.stt.transcribe = () => Promise.reject(new Error("no model"));
    listen(r);
    await r.utter("");
    expect(r.phone.of("listened")).toHaveLength(2);
    expect(r.phone.of("error")).toEqual([{ t: "error", text: "transcription failed: no model" }]);
  });
  test("a sound that is no utterance does not use it up", async () => {
    const r = alone();
    listen(r, "Wrap up");
    r.feed(() => tone(0.015), 200); // speech, but too quiet to be a person
    r.pause();
    await settle();
    expect(about(r)).toEqual([]);
    await r.utter("wrap up");
    only(r, { phrase: "Wrap up", text: "wrap up", fits: true });
  });

  test("it ends when the phone says so, and words begun in it are for nobody", async () => {
    const r = alone();
    listen(r);
    r.conv.onPhone({ t: "listen" });
    await r.utter("run the tests");
    expect(texts(r)).toEqual(["run the tests"]);
    listen(r);
    r.stt.texts.push("ship it");
    r.talk(600);
    r.conv.onPhone({ t: "listen" });
    r.pause();
    await settle();
    expect(r.agent.of("turn")).toHaveLength(1);
    expect(r.phone.of("listened")).toEqual([]);
  });
  test("a second one takes the place of the first, whose words are not taken for its", async () => {
    const r = alone();
    listen(r, "Wrap up");
    r.stt.texts.push("wrap up");
    r.talk(600);
    listen(r, "Good night");
    r.pause();
    await settle();
    only(r);
    await r.utter("good night");
    only(r, { phrase: "Good night", text: "good night", fits: true });
  });
  test("a phone that says hello again, or left, waits for nothing", async () => {
    const r = alone();
    listen(r);
    r.conv.onPhone({ t: "hello", protocol: 3 });
    await r.utter("run the tests");
    expect(r.agent.of("turn")).toHaveLength(1);
    listen(r);
    r.conv.onPhoneGone();
    await r.utter("run the tests");
    expect(r.agent.of("turn")).toHaveLength(2);
    // what was heard before it left is for no agent, and not for the next phone either
    listen(r);
    r.stt.texts.push("ship it");
    r.talk(600);
    r.pause();
    r.conv.onPhoneGone();
    await settle();
    expect(r.agent.of("turn")).toHaveLength(2);
    expect(r.phone.of("listened")).toEqual([]);
  });

  describe("time", () => {
    test("when it is over the phone hears of nothing heard, and the next words are the agent's", async () => {
      const r = alone({ listenMs: 20 });
      listen(r);
      await Bun.sleep(40);
      only(r, { text: "", fits: false });
      await r.utter("run the tests");
      expect(texts(r)).toEqual(["run the tests"]);
      expect(r.phone.of("listened")).toHaveLength(1);
    });
    test("words that began before that still count", async () => {
      const r = alone({ listenMs: 20 });
      listen(r, "Wrap up");
      r.stt.texts.push("wrap up");
      r.talk(600);
      await Bun.sleep(40);
      expect(about(r)).toEqual([]);
      r.pause();
      await settle();
      only(r, { phrase: "Wrap up", text: "wrap up", fits: true });
    });
    test("a slow transcription is waited for", async () => {
      const r = alone({ listenMs: 20 });
      let done: (text: string) => void = () => {};
      r.stt.transcribe = () => new Promise((resolve) => (done = resolve));
      listen(r, "Wrap up");
      r.talk(600);
      r.pause();
      await Bun.sleep(40);
      only(r);
      done("wrap up");
      await settle();
      only(r, { phrase: "Wrap up", text: "wrap up", fits: true });
    });
    test("a sound that was no utterance, and ends after it, ends it", async () => {
      const r = alone({ listenMs: 20 });
      listen(r);
      r.feed(() => tone(0.015), 200);
      await Bun.sleep(40);
      expect(about(r)).toEqual([]);
      r.feed(silence, 400);
      only(r, { text: "", fits: false });
      await r.utter("run the tests");
      expect(r.agent.of("turn")).toHaveLength(1);
    });
  });

  describe("the microphone goes off", () => {
    test("before or during the words: nothing was heard, and none of it was a turn that got lost", async () => {
      const r = alone();
      listen(r);
      r.conv.onPhone({ t: "mic", on: false });
      only(r, { text: "", fits: false });
      r.conv.onPhone({ t: "mic", on: true });
      listen(r);
      r.talk(600);
      r.feed(silence, 260); // a pause that could yet end it
      r.conv.onPhone({ t: "mic", on: false });
      only(r, { text: "", fits: false }, { text: "", fits: false });
      expect(r.phone.of("narration").map((n) => n.text)).not.toContain(MUTED);
      r.conv.onPhone({ t: "mic", on: true });
      await r.utter("run the tests");
      expect(texts(r)).toEqual(["run the tests"]);
    });
    test("while it was off already: the time ends it", async () => {
      const r = alone({ listenMs: 20 });
      r.conv.onPhone({ t: "mic", on: false });
      listen(r);
      await Bun.sleep(40);
      only(r, { text: "", fits: false });
    });
    test("after the words: they are still answered", async () => {
      const r = alone();
      listen(r, "Wrap up");
      r.stt.texts.push("wrap up");
      r.talk(600);
      r.pause();
      r.conv.onPhone({ t: "mic", on: false });
      await settle();
      only(r, { phrase: "Wrap up", text: "wrap up", fits: true });
    });
  });
});
