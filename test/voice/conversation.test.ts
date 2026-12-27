import { describe, expect, spyOn, test } from "bun:test";
import { encodePhone } from "../../src/shared/phone.js";
import { SETTINGS_NOT_SENT } from "../../src/voice/conversation.js";
import { LINES } from "../../src/voice/lines.js";
import { Mouth } from "../../src/voice/mouth.js";
import { FakePhone, FakeSpeaker, FakeTts, phrases, rig, session, sessionRig, settle, silence, tone } from "./harness.js";

const APPROVAL = { t: "approval", id: "req-1", tool: "Bash", summary: "Bash: git push origin main", detail: "{}" } as const;

describe("1. an utterance ends", () => {
  test("STT runs, the phone hears it, and a turn goes to the agent with o-<n> ids", async () => {
    const r = rig({ verbosity: "brief" });
    await r.utter("What time is it");
    expect(r.stt.calls).toBe(1);
    expect(r.phone.of("heard")).toEqual([{ t: "heard", text: "What time is it" }]);
    expect(r.agent.of("turn")).toEqual([{ t: "turn", turnId: "o-1", text: "What time is it", verbosity: "brief" }]);
    await r.utter("And the date");
    expect(r.agent.of("turn").map((m) => m.turnId)).toEqual(["o-1", "o-2"]);
  });

  test("a phone `said` is an utterance without STT", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "Hello there" });
    await settle();
    expect(r.stt.calls).toBe(0);
    expect(r.phone.of("heard")).toEqual([{ t: "heard", text: "Hello there" }]);
    expect(r.agent.of("turn")).toEqual([{ t: "turn", turnId: "o-1", text: "Hello there", verbosity: "normal" }]);
  });

  test("stop stops the mouth and interrupts the agent", async () => {
    const r = rig();
    r.speaker.auto = false;
    r.conv.onPhone({ t: "said", text: "Tell me a story" });
    r.reply("o-1", "owner", ["Once upon a time there was a fox. "], false);
    await settle();
    expect(r.spoken()).toEqual(["Once upon a time there was a fox."]);
    // typed, so no barge-in plays a part: the command alone stops the voice
    r.conv.onPhone({ t: "said", text: "Stop." });
    expect(r.speaker.stops).toBe(1);
    expect(r.agent.of("interrupt")).toHaveLength(1);
    expect(r.agent.of("turn")).toHaveLength(1);
    // what is still in flight for that turn is not spoken
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "It ran into the woods. And then it slept. " });
    await settle();
    expect(r.spoken()).toEqual(["Once upon a time there was a fox."]);
  });

  test("new conversation tells the agent and says so; its own restart is not announced again", async () => {
    const r = rig();
    await r.utter("New conversation");
    expect(r.agent.of("newConversation")).toHaveLength(1);
    expect(r.agent.of("turn")).toHaveLength(0);
    r.agentSays({ t: "agent", state: "restarting" }, { t: "agent", state: "ready" });
    await settle();
    expect(r.spoken()).toEqual([LINES.newConversation]);
  });

  test("audio off and audio on toggle the audio and send status", async () => {
    const r = rig();
    await r.utter("Audio off");
    expect(r.phone.last("status")).toMatchObject({ audio: false });
    expect(r.agent.of("turn")).toHaveLength(0);
    await r.utter("audio on");
    expect(r.phone.last("status")).toMatchObject({ audio: true });
    expect(r.agent.of("turn")).toHaveLength(0);
  });

  test("continue never approves: it points at the phone, or says nothing is waiting", async () => {
    const r = rig();
    await r.utter("Continue");
    expect(r.spoken()).toEqual([LINES.nothingWaiting]);
    r.agentSays(APPROVAL);
    await settle();
    await r.utter("continue.");
    expect(r.spoken()).toEqual([LINES.nothingWaiting, LINES.needApproval, LINES.approveOnPhone]);
    expect(r.agent.of("decide")).toHaveLength(0);
    expect(r.agent.of("turn")).toHaveLength(0);
  });
});

describe("2. agent deltas", () => {
  test("go to the phone raw and to the mouth as speakable sentences", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "show me" });
    const chunks = ["Here is the fix you asked for. ", "```ts\nconst x = 1;\n```\n", "Run the tests after."];
    r.reply("o-1", "owner", chunks);
    await settle();
    expect(r.phone.of("delta").map((d) => d.text)).toEqual(chunks);
    expect(r.spoken()).toEqual(["Here is the fix you asked for.", "It's on your screen.", "Run the tests after."]);
    expect(r.phone.of("sentence").map((s) => [s.turnId, s.index, s.text])).toEqual([
      ["o-1", 0, "Here is the fix you asked for."],
      ["o-1", 1, "It's on your screen."],
      ["o-1", 2, "Run the tests after."],
    ]);
    expect(r.phone.of("speaking").map((s) => [s.turnId, s.index])).toEqual([["o-1", 0], ["o-1", 1], ["o-1", 2]]);
  });

  test("with the audio off nothing is spoken but the phone still gets everything", async () => {
    const r = rig();
    r.conv.onPhone({ t: "audio", on: false });
    r.conv.onPhone({ t: "said", text: "status" });
    r.reply("o-1", "owner", ["All three builds are green. ", "Nothing else to report."]);
    await settle();
    expect(r.tts.synthed).toEqual([]);
    expect(r.spoken()).toEqual([]);
    expect(r.phone.of("delta")).toHaveLength(2);
    expect(r.phone.of("sentence")).toHaveLength(2);
  });

  test("a block boundary ends the sentence before it", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "check it" });
    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner" },
      { t: "blockStart", turnId: "o-1", block: 0 },
      { t: "delta", turnId: "o-1", block: 0, text: "I will look at the logs now." },
      { t: "blockEnd", turnId: "o-1", block: 0 },
    );
    await settle();
    expect(r.spoken()).toEqual(["I will look at the logs now."]);
    expect(r.phone.of("blockStart")).toEqual([{ t: "blockStart", turnId: "o-1", block: 0 }]);
    expect(r.phone.of("blockEnd")).toEqual([{ t: "blockEnd", turnId: "o-1", block: 0 }]);
  });
});

describe("a text too long for one message to the phone", () => {
  // control characters and quotes grow in JSON; one emoji lies across the first cut
  const LONG = `${"x".repeat(8_999)}\u{1F600}${"\u0001".repeat(9_000)}${'"'.repeat(3_000)}`;
  const whole = (r: ReturnType<typeof rig>, turnId: string) => {
    const deltas = r.phone.of("delta").filter((d) => d.turnId === turnId);
    for (const d of deltas) {
      expect(() => encodePhone(d)).not.toThrow();
      expect(d.text.isWellFormed()).toBe(true);
    }
    return deltas.map((d) => d.text).join("");
  };

  test("a reply arrives in pieces, whole", () => {
    const r = rig();
    r.agentSays({ t: "turnStart", turnId: "o-1", origin: "owner" }, { t: "delta", turnId: "o-1", block: 0, text: LONG });
    expect(whole(r, "o-1") === LONG).toBe(true);
  });
  test("a question too", async () => {
    const r = await sessionRig({ list: [session("login", "Fix the login redirect")], focus: "login" });
    r.agentSays({ t: "question", id: "q1", session: "login", text: LONG, options: [] });
    expect(whole(r, "question-1") === LONG).toBe(true);
  });
});

describe("3. barge-in", () => {
  test("stops the mouth, leaves the turn running, and the rest stays on the phone only", async () => {
    const r = rig();
    r.speaker.auto = false;
    r.conv.onPhone({ t: "said", text: "explain" });
    r.reply("o-1", "owner", ["First sentence is here. Second sentence is here. "], false);
    await settle();
    expect(r.spoken()).toEqual(["First sentence is here."]);
    r.stt.texts.push("hang on");
    r.talk(500); // loud for 500 ms while speaking: a barge-in
    expect(r.speaker.stops).toBe(1);
    expect(r.agent.of("interrupt")).toHaveLength(0);
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "Third sentence is here." }, { t: "turnEnd", turnId: "o-1", ok: true });
    r.pause();
    await settle();
    expect(r.spoken()).toEqual(["First sentence is here."]);
    expect(r.phone.of("delta").map((d) => d.text).join("")).toContain("Third sentence is here.");
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["explain", "hang on"]);
  });
});

describe("4. an unprompted turn mid-utterance (Review Focus 3)", () => {
  test("is held until the utterance ends, then spoken", async () => {
    const r = rig();
    r.stt.texts.push("okay");
    r.talk(200); // the owner is mid-utterance
    r.reply("agent-1", "agent", ["The build job finished. All tests passed. "]);
    await settle();
    expect(r.tts.synthed).toEqual([]);
    expect(r.phone.of("delta")).toHaveLength(1);
    r.pause();
    await settle();
    expect(r.spoken()).toEqual(["The build job finished.", "All tests passed."]);
    expect(r.phone.of("heard")).toEqual([{ t: "heard", text: "okay" }]);
  });

  test("an unprompted turn with nobody talking is spoken at once", async () => {
    const r = rig();
    r.reply("agent-1", "agent", ["The build job finished. All tests passed. "]);
    await settle();
    expect(r.spoken()).toEqual(["The build job finished.", "All tests passed."]);
  });
});

describe("5. status", () => {
  test("tool narration, the job count, and thinking", async () => {
    const r = rig();
    const before = r.phone.of("status").length;
    r.conv.onPhone({ t: "said", text: "deploy it" });
    expect(r.phone.last("status")).toEqual({ t: "status", agent: "ready", thinking: true, jobs: 0, audio: true });
    r.agentSays(
      { t: "turnStart", turnId: "o-1", origin: "owner" },
      { t: "tool", turnId: "o-1", phase: "start", name: "Bash", summary: "Bash: git push" },
      { t: "tool", turnId: "o-1", phase: "end", name: "Bash", summary: "Bash: git push" },
      { t: "job", phase: "start", id: "j1", label: "build" },
      { t: "job", phase: "start", id: "j2", label: "lint" },
    );
    expect(r.phone.of("narration")).toEqual([{ t: "narration", text: "Bash: git push" }]);
    expect(r.phone.last("status")).toMatchObject({ thinking: true, jobs: 2 });
    r.agentSays({ t: "turnEnd", turnId: "o-1", ok: true });
    expect(r.phone.last("status")).toMatchObject({ thinking: false, jobs: 2 });
    r.agentSays({ t: "job", phase: "end", id: "j1", label: "build" });
    expect(r.phone.last("status")).toMatchObject({ thinking: false, jobs: 1 });
    // one status per change: thinking on, j1, j2, thinking off, j1 end
    expect(r.phone.of("status").length - before).toBe(5);
    await settle();
    expect(r.tts.synthed).toEqual([]);
  });
});

describe("6. the link drops (Review Focus 1)", () => {
  test("closes the open turn, goes down, says so once, refuses turns, and comes back", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "long job" });
    r.agentSays({ t: "turnStart", turnId: "o-1", origin: "owner" }, { t: "job", phase: "start", id: "j1", label: "x" });
    expect(r.phone.last("status")).toMatchObject({ thinking: true, jobs: 1 });
    r.agent.up = false;
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(false);
    expect(r.phone.last("status")).toEqual({ t: "status", agent: "down", thinking: false, jobs: 0, audio: true });
    await settle();
    expect(r.spoken()).toEqual([LINES.lost]);
    await r.utter("Are you there");
    expect(r.agent.of("turn")).toHaveLength(1);
    expect(r.spoken()).toEqual([LINES.lost, LINES.notConnected]);
    r.agent.up = true;
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready" });
    await settle();
    expect(r.spoken()).toEqual([LINES.lost, LINES.notConnected, LINES.back]);
    expect(r.phone.last("status")).toEqual({ t: "status", agent: "ready", thinking: false, jobs: 0, audio: true });
  });

  test("no `back` line on the first connection", async () => {
    const r = rig({ connected: false });
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready" });
    await settle();
    expect(r.spoken()).toEqual([]);
    expect(r.phone.last("status")).toMatchObject({ agent: "ready" });
  });

  test("restarting and crashed are spoken once each and reset the job count", async () => {
    const r = rig();
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    r.agentSays({ t: "job", phase: "start", id: "j1", label: "x" });
    r.agentSays({ t: "agent", state: "restarting" }, { t: "agent", state: "restarting" });
    expect(r.phone.last("status")).toMatchObject({ agent: "restarting", jobs: 0 });
    r.agentSays({ t: "job", phase: "start", id: "j2", label: "y" });
    r.agentSays({ t: "agent", state: "crashed", detail: "login expired" }, { t: "agent", state: "crashed" });
    expect(r.phone.last("status")).toMatchObject({ agent: "down", jobs: 0 });
    r.agentSays({ t: "agent", state: "ready" });
    expect(r.phone.last("status")).toMatchObject({ agent: "ready" });
    await settle();
    quiet.mockRestore();
    expect(r.spoken()).toEqual([LINES.restarting, LINES.cantStart, LINES.back]);
  });
});

describe("7. streaming", () => {
  test("the first sentence reaches tts.synth before turnEnd, and the next is made while it plays", async () => {
    const r = rig();
    r.speaker.auto = false;
    r.conv.onPhone({ t: "said", text: "go" });
    r.agentSays({ t: "turnStart", turnId: "o-1", origin: "owner" });
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "The first sentence " });
    expect(r.tts.synthed).toEqual([]);
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "is done. The second " });
    expect(r.tts.synthed).toEqual(["The first sentence is done."]);
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "one follows. And more" });
    await settle();
    // the first plays; the second is already made
    expect(r.spoken()).toEqual(["The first sentence is done."]);
    expect(r.tts.synthed).toEqual(["The first sentence is done.", "The second one follows."]);
    r.agentSays({ t: "turnEnd", turnId: "o-1", ok: true });
    r.speaker.finish();
    await settle();
    r.speaker.finish();
    await settle();
    r.speaker.finish();
    await settle();
    expect(r.spoken()).toEqual(["The first sentence is done.", "The second one follows.", "And more"]);
  });
});

describe("8. approvals in the app (Review Focus 6)", () => {
  test("stored, sent with expiresAt, announced once per id, and re-sent on phone hello", async () => {
    const r = rig({ now: () => 5_000 });
    r.agentSays(APPROVAL);
    expect(r.phone.of("approval")).toEqual([{ ...APPROVAL, expiresAt: 5_000 + 1_800_000 }]);
    r.agentSays(APPROVAL); // the same id again
    await settle();
    expect(r.spoken()).toEqual([LINES.needApproval]);
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.of("approval")).toEqual([{ ...APPROVAL, expiresAt: 1_805_000 }]);
  });

  test("a phone joining the room gets the status and pending approvals without saying hello", () => {
    const r = rig({ now: () => 5_000 });
    r.agentSays(APPROVAL);
    r.phone.got = [];
    r.conv.onPhoneJoined();
    expect(r.phone.of("approval")).toEqual([{ ...APPROVAL, expiresAt: 1_805_000 }]);
    expect(r.phone.of("status")).toHaveLength(1);
  });

  test("decide is forwarded only for a pending id", () => {
    const r = rig();
    r.conv.onPhone({ t: "decide", id: "nope", allow: true });
    expect(r.agent.of("decide")).toEqual([]);
    r.agentSays(APPROVAL);
    r.conv.onPhone({ t: "decide", id: "req-1", allow: true });
    expect(r.agent.of("decide")).toEqual([{ t: "decide", id: "req-1", allow: true }]);
    r.agentSays({ t: "approvalDone", id: "req-1", allow: true, by: "owner" });
    r.conv.onPhone({ t: "decide", id: "req-1", allow: false });
    expect(r.agent.of("decide")).toHaveLength(1);
  });

  test("approvalDone clears the entry, reaches the phone, and says how it ended", async () => {
    const r = rig();
    for (const id of ["a", "b", "c"]) r.agentSays({ ...APPROVAL, id });
    await settle(); // one that is over before it is said is not said
    r.agentSays(
      { t: "approvalDone", id: "a", allow: true, by: "owner" },
      { t: "approvalDone", id: "b", allow: false, by: "owner" },
      { t: "approvalDone", id: "c", allow: false, by: "timeout" },
    );
    await settle();
    expect(r.phone.of("approvalDone").map((m) => m.id)).toEqual(["a", "b", "c"]);
    expect(r.spoken()).toEqual([LINES.needApproval, LINES.needApproval, LINES.needApproval, LINES.approved, LINES.denied, LINES.timedOut]);
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.of("approval")).toEqual([]);
  });

  test("the notice is held while the owner is mid-utterance", async () => {
    const r = rig();
    r.stt.texts.push("one moment");
    r.talk(200);
    r.agentSays(APPROVAL);
    expect(r.phone.of("approval")).toHaveLength(1);
    await settle();
    expect(r.spoken()).toEqual([]);
    r.pause();
    await settle();
    expect(r.spoken()).toEqual([LINES.needApproval]);
  });

  test("a link drop keeps it listed; the agent's re-send replaces it with no duplicate", async () => {
    let clock = 0;
    const r = rig({ now: () => clock });
    r.agentSays(APPROVAL);
    clock = 60_000;
    r.agent.up = false;
    r.conv.onAgentConnection(false);
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.of("approval").map((m) => m.id)).toEqual(["req-1"]);
    r.agent.up = true;
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready" }, APPROVAL); // connectAgent re-sends pending approvals after the welcome; the deadline stays
    await settle();
    expect(r.spoken().filter((l) => l === LINES.needApproval)).toHaveLength(1);
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.of("approval")).toEqual([{ ...APPROVAL, expiresAt: 1_800_000 }]);
    r.conv.onPhone({ t: "decide", id: "req-1", allow: false });
    expect(r.agent.of("decide")).toEqual([{ t: "decide", id: "req-1", allow: false }]);
  });
});

describe("mixed: barge-in, then an unprompted job report", () => {
  test("the cut reply stays cut; the job report waits for the owner and is then spoken", async () => {
    const r = rig();
    r.speaker.auto = false;
    r.conv.onPhone({ t: "said", text: "what's left" });
    r.reply("o-1", "owner", ["Two things are left on the list. The first is the docs. "], false);
    await settle();
    expect(r.spoken()).toEqual(["Two things are left on the list."]);
    r.stt.texts.push("never mind that");
    r.talk(500); // barge-in; the owner keeps talking
    expect(r.speaker.stops).toBe(1);
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "The second is the deploy." }, { t: "turnEnd", turnId: "o-1", ok: true });
    r.agentSays({ t: "job", phase: "start", id: "j1", label: "tests" }, { t: "job", phase: "end", id: "j1", label: "tests" });
    r.reply("agent-1", "agent", ["The test job finished. Everything passed. "]);
    await settle();
    expect(r.spoken()).toEqual(["Two things are left on the list."]);
    r.speaker.auto = true;
    r.pause();
    await settle();
    expect(r.spoken()).toEqual(["Two things are left on the list.", "The test job finished.", "Everything passed."]);
    expect(r.agent.of("interrupt")).toHaveLength(0);
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["what's left", "never mind that"]);
    expect(r.phone.last("status")).toMatchObject({ jobs: 0 });
  });
});

describe("Mouth", () => {
  test("plays in order, emits speaking as each starts, and stop drops the queue", async () => {
    const tts = new FakeTts();
    const speaker = new FakeSpeaker();
    const phone = new FakePhone();
    speaker.auto = false;
    const mouth = new Mouth({ tts, speaker, phone });
    expect(mouth.has(() => true)).toBe(false);
    mouth.say("t", 0, "One two three.");
    mouth.say("t", 1, "Four five six.");
    mouth.say("t", 2, "Seven eight nine.");
    expect(mouth.has(() => true)).toBe(true);
    await settle();
    expect(phone.got).toEqual([{ t: "speaking", turnId: "t", index: 0 }]);
    expect(tts.synthed).toEqual(["One two three.", "Four five six."]);
    speaker.finish();
    await settle();
    expect(phone.got.at(-1)).toEqual({ t: "speaking", turnId: "t", index: 1 });
    mouth.stop();
    await settle();
    expect(mouth.has(() => true)).toBe(false);
    expect(speaker.played.map((p) => tts.textOf(p))).toEqual(["One two three.", "Four five six."]);
    mouth.say("u", 0, "After the stop.");
    await settle();
    expect(speaker.played.map((p) => tts.textOf(p)).at(-1)).toBe("After the stop.");
  });
});

describe("fix round 1", () => {
  test("a barge-in-cut unprompted reply stays cut after its turnEnd", async () => {
    const r = rig();
    r.speaker.auto = false;
    r.reply("agent-1", "agent", ["The build finished. "], false);
    await settle();
    expect(r.spoken()).toEqual(["The build finished."]);
    r.stt.texts.push("hang on");
    r.talk(100); // recording open, barge-in not yet
    r.agentSays({ t: "delta", turnId: "agent-1", block: 0, text: "Three tests failed. " });
    r.talk(500); // barge-in fires
    expect(r.speaker.stops).toBe(1);
    r.agentSays({ t: "turnEnd", turnId: "agent-1", ok: true });
    r.speaker.auto = true;
    r.pause();
    await settle();
    expect(r.spoken()).toEqual(["The build finished."]);
  });

  test("a throw while handling one utterance does not stop the next", async () => {
    const r = rig();
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    const send = r.phone.send.bind(r.phone);
    let thrown = false;
    r.phone.send = (m) => {
      if (m.t === "heard" && !thrown) { thrown = true; throw new Error("data channel closed"); }
      send(m);
    };
    await r.utter("first");
    await r.utter("second");
    quiet.mockRestore();
    expect(r.agent.of("turn").map((m) => m.text)).toEqual(["second"]);
    expect(r.phone.of("error").map((m) => m.text)).toEqual(["data channel closed"]);
  });

  test("stop silences an owner turn whose turnStart has not arrived yet", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "explain it" });
    r.conv.onPhone({ t: "said", text: "stop" });
    r.reply("o-1", "owner", ["This should not be spoken. Nor this."]);
    await settle();
    expect(r.spoken()).toEqual([]);
    expect(r.phone.of("sentence")).toHaveLength(2);
  });

  test("after a link-only drop, deltas of a locally closed turn are ignored until its turnEnd", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "go on" });
    r.reply("o-1", "owner", ["Before the drop it is spoken. "], false);
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready" });
    const deltas = r.phone.of("delta").length;
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "After the drop it is not. Nor this one. " });
    expect(r.phone.last("status")).toMatchObject({ thinking: false });
    r.agentSays({ t: "turnEnd", turnId: "o-1", ok: true });
    r.reply("agent-1", "agent", ["A later reply is spoken. "]);
    await settle();
    expect(r.phone.of("delta")).toHaveLength(deltas + 1);
    expect(r.spoken()).toEqual(["Before the drop it is spoken.", LINES.lost, LINES.back, "A later reply is spoken."]);
  });

  test("a crashed agent gets no turn: the voice says it isn't connected", async () => {
    const r = rig();
    r.agentSays({ t: "agent", state: "crashed" });
    r.conv.onPhone({ t: "said", text: "hello" });
    await settle();
    expect(r.agent.of("turn")).toEqual([]);
    expect(r.spoken()).toEqual([LINES.cantStart, LINES.notConnected]);
  });

  test("a decide that cannot be sent tells the phone and stays pending", () => {
    const r = rig();
    r.agentSays(APPROVAL);
    r.agent.up = false;
    r.conv.onPhone({ t: "decide", id: "req-1", allow: true });
    expect(r.phone.of("error")).toEqual([{ t: "error", text: "Not connected to the agent; your answer wasn't sent." }]);
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.of("approval").map((m) => m.id)).toEqual(["req-1"]);
  });

  test("onPhoneGone drops the half-recorded utterance; what needs the owner is said when the phone is back", async () => {
    const r = rig();
    r.talk(200);
    r.agentSays(APPROVAL);
    await settle();
    expect(r.spoken()).toEqual([]);
    r.conv.onPhoneGone();
    await settle();
    expect(r.spoken()).toEqual([]);
    r.conv.onPhoneJoined();
    await settle();
    expect(r.spoken()).toEqual([LINES.cutOff, LINES.needApproval]);
    expect(r.stt.calls).toBe(0);
  });
});

describe("fix round 2: reused turn ids after a drop", () => {
  test("a restarted agent's fresh agent-1 is spoken after a drop left the old agent-1 open", async () => {
    const r = rig();
    r.reply("agent-1", "agent", ["The old reply starts here. "], false);
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "restarting" }, { t: "agent", state: "ready" });
    r.reply("agent-1", "agent", ["The new reply is spoken. "]);
    await settle();
    expect(r.spoken()).toContain("The new reply is spoken.");
  });

  test("an id reused with a fresh turnStart and no state change is spoken", async () => {
    const r = rig();
    r.reply("agent-1", "agent", ["The old reply starts here. "], false);
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready" });
    r.agentSays({ t: "delta", turnId: "agent-1", block: 0, text: "Old tail is ignored. And more of it. " });
    r.reply("agent-1", "agent", ["The new reply is spoken. "]);
    await settle();
    expect(r.spoken()).toEqual(["The old reply starts here.", LINES.lost, LINES.back, "The new reply is spoken."]);
  });

  test("new conversation forgets closed ids", async () => {
    const r = rig();
    r.reply("agent-1", "agent", ["The old reply starts here. "], false);
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.conv.onPhone({ t: "said", text: "new conversation" });
    // no turnStart: only a cleared set lets this through
    r.agentSays({ t: "delta", turnId: "agent-1", block: 0, text: "After the reset it is spoken. " });
    await settle();
    expect(r.spoken()).toContain("After the reset it is spoken.");
  });
});

describe("final review fixes", () => {
  test("a voice that starts while the agent is crashed is not ready, says it can't start once, and shows why", async () => {
    const r = rig({ connected: false });
    const errs = spyOn(console, "error").mockImplementation(() => {});
    r.conv.onAgentConnection(true);
    expect(r.phone.last("status")!.agent).not.toBe("ready");
    // the buffered crash and the welcome's state: the same state twice
    r.agentSays({ t: "agent", state: "crashed", detail: "error: login expired" }, { t: "agent", state: "crashed", detail: "error: login expired" });
    await settle();
    const logged = errs.mock.calls.map((c) => c.join(" ")).join("\n");
    errs.mockRestore();
    expect(r.phone.last("status")).toMatchObject({ agent: "down" });
    expect(r.spoken()).toEqual([LINES.cantStart]);
    expect(r.phone.of("error")).toEqual([{ t: "error", text: "error: login expired" }]);
    expect(logged).toContain("error: login expired");
    r.conv.onPhone({ t: "said", text: "hello" });
    expect(r.agent.of("turn")).toEqual([]);
  });

  test("the link coming up is not ready: with no state from the agent the voice stays as before the link", async () => {
    const r = rig({ connected: false });
    r.conv.onAgentConnection(true);
    await settle();
    expect(r.phone.last("status")).toMatchObject({ agent: "restarting" });
    expect(r.spoken()).toEqual([]);
  });

  test("after a drop, the link coming back says nothing until the agent's state arrives", async () => {
    const r = rig();
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    await settle();
    expect(r.spoken()).toEqual([LINES.lost]);
    expect(r.phone.last("status")!.agent).not.toBe("ready");
    r.agentSays({ t: "agent", state: "ready" });
    await settle();
    expect(r.spoken()).toEqual([LINES.lost, LINES.back]);
    expect(r.phone.last("status")).toMatchObject({ agent: "ready" });
  });

  test("a fresh agent host after a drop (starting, then ready) is back once", async () => {
    const r = rig();
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "starting" }, { t: "agent", state: "ready" }, { t: "agent", state: "ready" });
    await settle();
    expect(r.spoken()).toEqual([LINES.lost, LINES.back]);
  });

  test("crashed to ready says the agent is back; restarting to ready does not", async () => {
    const r = rig();
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    r.agentSays({ t: "agent", state: "restarting" }, { t: "agent", state: "ready" });
    await settle();
    expect(r.spoken()).toEqual([LINES.restarting]);
    r.agentSays({ t: "agent", state: "crashed" }, { t: "agent", state: "ready" });
    await settle();
    quiet.mockRestore();
    expect(r.spoken()).toEqual([LINES.restarting, LINES.cantStart, LINES.back]);
  });

  test("a failure that ends several messages is said once", async () => {
    const r = rig();
    for (const text of ["hi", "and more"]) r.conv.onPhone({ t: "said", text });
    r.agentSays({ t: "turnStart", turnId: "o-1", origin: "owner" }, { t: "turnEnd", turnId: "o-1", ok: false, error: "overloaded" }, { t: "turnEnd", turnId: "o-2", ok: false });
    await settle();
    expect(r.spoken()).toEqual([LINES.turnFailed]);
    expect(r.phone.last("status")).toMatchObject({ thinking: false });
  });

  test("a failed turn that spoke nothing says so and the phone gets the error", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "hi" });
    r.agentSays({ t: "turnStart", turnId: "o-1", origin: "owner" }, { t: "turnEnd", turnId: "o-1", ok: false, error: "Invalid API key · Please run /login" });
    await settle();
    expect(r.spoken()).toEqual([LINES.turnFailed]);
    expect(LINES.turnFailed).toBe("That didn't go through. It's on your screen.");
    expect(r.phone.of("error")).toEqual([{ t: "error", text: "Invalid API key · Please run /login" }]);
    expect(r.phone.last("status")).toMatchObject({ thinking: false });
  });

  test("a failed turn that already spoke, or was stopped, adds nothing spoken", async () => {
    const r = rig();
    r.conv.onPhone({ t: "said", text: "tell me" });
    r.reply("o-1", "owner", ["Here is the first part. "], false);
    r.agentSays({ t: "turnEnd", turnId: "o-1", ok: false, error: "overloaded" });
    await settle();
    r.conv.onPhone({ t: "said", text: "again" });
    r.conv.onPhone({ t: "said", text: "stop" });
    r.agentSays({ t: "turnStart", turnId: "o-2", origin: "owner" }, { t: "turnEnd", turnId: "o-2", ok: false, error: "interrupted" });
    await settle();
    expect(r.spoken()).toEqual(["Here is the first part."]);
    expect(r.phone.of("error").map((m) => m.text)).toEqual(["overloaded", "interrupted"]);
  });

  test("a fresh agent host (starting) drops every pending approval without a word", async () => {
    const r = rig();
    r.agentSays({ ...APPROVAL, id: "a" }, { ...APPROVAL, id: "b" });
    await settle();
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.phone.got = [];
    r.agentSays({ t: "agent", state: "starting" });
    expect(r.phone.of("approvalDone")).toEqual([
      { t: "approvalDone", id: "a", allow: false, by: "timeout" },
      { t: "approvalDone", id: "b", allow: false, by: "timeout" },
    ]);
    r.agentSays({ t: "agent", state: "ready" });
    await settle();
    expect(r.spoken()).toEqual([LINES.needApproval, LINES.needApproval, LINES.lost, LINES.back]);
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.of("approval")).toEqual([]);
    r.conv.onPhone({ t: "decide", id: "a", allow: true });
    expect(r.agent.of("decide")).toEqual([]);
  });

  test("an approval expires on the voice side at its expiresAt (checked on access)", async () => {
    let clock = 0;
    const r = rig({ now: () => clock, approvalTimeoutMs: 1000 });
    r.agentSays(APPROVAL);
    clock = 999;
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.of("approvalDone")).toEqual([]);
    clock = 1000;
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.of("approval")).toEqual([]);
    expect(r.phone.of("approvalDone")).toEqual([{ t: "approvalDone", id: "req-1", allow: false, by: "timeout" }]);
    r.conv.onPhone({ t: "decide", id: "req-1", allow: true });
    expect(r.agent.of("decide")).toEqual([]);
    // the agent's own timeout arriving later is passed on but not spoken again
    r.agentSays({ t: "approvalDone", id: "req-1", allow: false, by: "timeout" });
    await settle();
    expect(r.spoken()).toEqual([LINES.needApproval]);
  });

  test("an approval expires on the voice side by its timer, with nothing else happening", async () => {
    const r = rig({ now: Date.now, approvalTimeoutMs: 30 });
    r.agentSays(APPROVAL);
    await Bun.sleep(80);
    expect(r.phone.of("approvalDone")).toEqual([{ t: "approvalDone", id: "req-1", allow: false, by: "timeout" }]);
  });
});

describe("9. phone settings and commands", () => {
  test("joining sends the settings in force after the status", () => {
    const r = rig();
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.got.map((m) => m.t)).toEqual(["status", "settings"]);
    expect(r.phone.last("settings")).toEqual({ t: "settings", verbosity: "normal", model: "sonnet", effort: "default" });
  });

  test("a verbosity applies to the next turn and sends nothing to the agent's link", async () => {
    const r = rig();
    r.conv.onPhone({ t: "settings", verbosity: "brief" });
    r.conv.onPhone({ t: "said", text: "hi" });
    expect(r.agent.of("turn")).toEqual([{ t: "turn", turnId: "o-1", text: "hi", verbosity: "brief" }]);
    expect(r.agent.of("settings")).toEqual([]);
    expect(r.phone.last("settings")?.verbosity).toBe("brief");
  });

  test("a verbosity is saved when it changes; one that cannot be saved still counts", () => {
    for (const backend of ["claude", "t3"] as const) {
      const saved: string[] = [];
      const r = rig({ saveVerbosity: (v) => {
        saved.push(v);
        if (v === "full") throw new Error("disk full");
      } });
      const errs = spyOn(console, "error").mockImplementation(() => {});
      r.agentSays({ t: "agent", state: "ready", backend });
      for (const verbosity of ["normal", "brief", "brief", "full"] as const) r.conv.onPhone({ t: "settings", verbosity });
      const logged = errs.mock.calls.map((c) => c.join(" "));
      errs.mockRestore();
      expect(saved).toEqual(["brief", "full"]);
      expect(r.phone.last("settings")?.verbosity).toBe("full");
      expect(logged).toEqual(["voice: the reply length couldn't be saved: disk full"]);
    }
  });

  test("a model change goes to the agent and its restart is not announced", async () => {
    const r = rig();
    r.conv.onPhone({ t: "settings", model: "opus" });
    expect(r.agent.of("settings")).toEqual([{ t: "settings", model: "opus" }]);
    expect(r.phone.last("settings")).toEqual({ t: "settings", verbosity: "normal", model: "opus", effort: "default" });
    r.agentSays({ t: "agent", state: "restarting" }, { t: "agent", state: "ready" });
    await settle();
    expect(r.spoken()).toEqual([]);
  });

  test("an unchanged model sends no link message but still answers", () => {
    const r = rig();
    r.conv.onPhone({ t: "settings", model: "sonnet" });
    expect(r.agent.of("settings")).toEqual([]);
    expect(r.phone.of("settings")).toHaveLength(1);
  });

  test("with the link down the change is refused and nothing changes", () => {
    const r = rig();
    r.agent.up = false;
    r.conv.onPhone({ t: "settings", effort: "high" });
    expect(r.phone.of("error")).toEqual([{ t: "error", text: SETTINGS_NOT_SENT }]);
    expect(r.phone.last("settings")?.effort).toBe("default");
  });

  test("a fresh agent host is brought to the settings in force", () => {
    const r = rig();
    r.conv.onPhone({ t: "settings", model: "opus" });
    r.agent.sent = [];
    r.agentSays({ t: "agent", state: "starting" });
    expect(r.agent.of("settings")).toEqual([{ t: "settings", model: "opus", effort: "default" }]);
  });

  test("a fresh agent host with the starting values gets nothing", () => {
    const r = rig();
    r.agentSays({ t: "agent", state: "starting" });
    expect(r.agent.of("settings")).toEqual([]);
  });

  test("the stop command stops the voice and interrupts, with no heard", async () => {
    const r = rig();
    r.speaker.auto = false;
    r.conv.onPhone({ t: "said", text: "Tell me a story" });
    r.phone.got = [];
    r.reply("o-1", "owner", ["Once upon a time there was a fox. "], false);
    await settle();
    r.conv.onPhone({ t: "command", name: "stop" });
    expect(r.speaker.stops).toBe(1);
    expect(r.agent.of("interrupt")).toHaveLength(1);
    expect(r.phone.of("heard")).toEqual([]);
  });

  test("the quiet command is a barge-in: the voice stops, the agent goes on", async () => {
    const r = rig();
    r.speaker.auto = false;
    r.conv.onPhone({ t: "said", text: "Tell me a story" });
    r.reply("o-1", "owner", ["Once upon a time there was a fox. "], false);
    await settle();
    r.conv.onPhone({ t: "command", name: "quiet" });
    expect(r.speaker.stops).toBe(1);
    expect(r.agent.of("interrupt")).toEqual([]);
    r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "The fox ran away. " }, { t: "turnEnd", turnId: "o-1", ok: true });
    await settle();
    expect(r.spoken()).toEqual(["Once upon a time there was a fox."]);
  });

  test("a log reaches the phone log", () => {
    const written: [string, string][] = [];
    const r = rig({ phoneLog: { write: (level, text) => void written.push([level, text]) } });
    r.conv.onPhone({ t: "log", level: "error", text: "x" });
    expect(written).toEqual([["error", "x"]]);
  });

  test("a log with no phone log is dropped", () => {
    const r = rig();
    r.conv.onPhone({ t: "log", level: "info", text: "x" });
  });
});

describe("milestone 3 final review fixes", () => {
  test("a decide for an id the voice no longer knows ends the card on the phone as timed out, and tells the agent nothing", async () => {
    const r = rig();
    r.phone.got = [];
    r.conv.onPhone({ t: "decide", id: "gone", allow: true });
    expect(r.agent.of("decide")).toEqual([]);
    expect(r.phone.got).toEqual([{ t: "approvalDone", id: "gone", allow: false, by: "timeout" }]);
    await settle();
    expect(r.spoken()).toEqual([]);
  });

  test("a pending id is still forwarded and ends nothing on the phone", () => {
    const r = rig();
    r.agentSays(APPROVAL);
    r.phone.got = [];
    r.conv.onPhone({ t: "decide", id: "req-1", allow: true });
    expect(r.agent.of("decide")).toEqual([{ t: "decide", id: "req-1", allow: true }]);
    expect(r.phone.of("approvalDone")).toEqual([]);
  });

  test("the restart a fresh host gets for the settings in force is not announced, even after its first ready", async () => {
    const r = rig();
    r.conv.onPhone({ t: "settings", model: "opus" });
    r.agentSays({ t: "agent", state: "restarting", model: "opus", effort: "default" }, { t: "agent", state: "ready", model: "opus", effort: "default" });
    await settle();
    r.agent.sent = [];
    // a fresh host: its buffered starting and ready come first, then the restart our re-send asked for
    r.agentSays({ t: "agent", state: "starting", model: "sonnet", effort: "default" });
    expect(r.agent.of("settings")).toEqual([{ t: "settings", model: "opus", effort: "default" }]);
    r.agentSays(
      { t: "agent", state: "ready", model: "sonnet", effort: "default" },
      { t: "agent", state: "restarting", model: "opus", effort: "default" },
      { t: "agent", state: "ready", model: "opus", effort: "default" },
    );
    await settle();
    expect(r.spoken()).toEqual([]);
  });

  test("a voice that restarted adopts the agent's model and effort and tells the phone", () => {
    const r = rig({ connected: false });
    r.conv.onAgentConnection(true);
    r.phone.got = [];
    r.agentSays({ t: "agent", state: "ready", model: "opus", effort: "high" });
    expect(r.phone.of("settings")).toEqual([{ t: "settings", verbosity: "normal", model: "opus", effort: "high" }]);
    expect(r.agent.of("settings")).toEqual([]);
    // the same values again: nothing new for the phone
    r.agentSays({ t: "agent", state: "ready", model: "opus", effort: "high" });
    expect(r.phone.of("settings")).toHaveLength(1);
    r.phone.got = [];
    r.conv.onPhone({ t: "hello", protocol: 1 });
    expect(r.phone.last("settings")).toEqual({ t: "settings", verbosity: "normal", model: "opus", effort: "high" });
  });

  test("a state with no model or effort (an older agent) changes nothing", () => {
    const r = rig();
    r.phone.got = [];
    r.agentSays({ t: "agent", state: "ready" });
    expect(r.phone.of("settings")).toEqual([]);
  });

  test("a fresh host's starting values are not adopted: the settings in force are re-sent", () => {
    const r = rig();
    r.conv.onPhone({ t: "settings", effort: "high" });
    r.agentSays({ t: "agent", state: "restarting", model: "sonnet", effort: "high" });
    r.agent.sent = [];
    r.phone.got = [];
    r.agentSays({ t: "agent", state: "starting", model: "sonnet", effort: "default" });
    expect(r.agent.of("settings")).toEqual([{ t: "settings", model: "sonnet", effort: "high" }]);
    // its ready from before the re-send arrived does not flip the phone back
    r.agentSays({ t: "agent", state: "ready", model: "sonnet", effort: "default" });
    expect(r.phone.of("settings")).toEqual([]);
    r.agentSays({ t: "agent", state: "restarting", model: "sonnet", effort: "high" }, { t: "agent", state: "ready", model: "sonnet", effort: "high" });
    expect(r.phone.of("settings")).toEqual([]);
  });

  test("a fresh host already on the settings in force gets nothing, whatever the voice's config says", () => {
    const r = rig();
    r.conv.onPhone({ t: "settings", model: "opus" });
    r.agentSays({ t: "agent", state: "restarting", model: "opus", effort: "default" });
    r.agent.sent = [];
    r.agentSays({ t: "agent", state: "starting", model: "opus", effort: "default" });
    expect(r.agent.of("settings")).toEqual([]);
  });
});

describe("the owner changed what the agent side runs on", () => {
  test("its restart is no news to them; one that nobody asked for still is", async () => {
    const r = rig();
    r.reply("agent-1", "agent", ["It was at work. "], false);
    r.conv.onAgentConnection(false, true);
    r.conv.onAgentConnection(true, true);
    r.agentSays({ t: "agent", state: "starting", backend: "claude" }, { t: "agent", state: "ready", backend: "claude" });
    await settle();
    expect(r.spoken()).toEqual(["It was at work."]);
    expect(r.phone.last("status")).toMatchObject({ agent: "ready", thinking: false });
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready", backend: "claude" });
    await settle();
    expect(r.spoken().slice(1)).toEqual([LINES.lost, LINES.back]);
  });

  test("a Claude of its own does not get the model of the session before it", () => {
    const r = rig({ connected: false });
    r.conv.onAgentConnection(true);
    r.agentSays({ t: "agent", state: "ready", backend: "t3", model: "gpt-5", effort: "high", mode: "auto" }, { t: "sessions", sessions: [], focus: null, projects: [], harnesses: [] });
    r.conv.onAgentConnection(false, true);
    r.conv.onAgentConnection(true, true);
    r.agent.sent = [];
    r.agentSays({ t: "agent", state: "starting", backend: "claude", model: "opus", effort: "default" }, { t: "agent", state: "ready", backend: "claude", model: "opus", effort: "default" });
    expect(r.agent.of("settings")).toEqual([]);
    expect(r.phone.last("settings")).toEqual({ t: "settings", verbosity: "normal", model: "opus", effort: "default" });
  });
});

describe("a sentence that cannot be spoken", () => {
  test("is told once, until one can be spoken again", async () => {
    const r = rig();
    const errs = spyOn(console, "error").mockImplementation(() => {});
    const { synth } = r.tts;
    const reply = async (n: number, works: boolean) => {
      r.tts.synth = works ? synth : () => Promise.reject(new Error("speech worker unavailable"));
      r.reply(`agent-${n}`, "agent", [`This is the first sentence of ${n}. `, `And this is the second of ${n}. `]);
      await settle();
    };
    await reply(1, false);
    await reply(2, false);
    const error = { t: "error", text: "could not speak: speech worker unavailable" } as const;
    expect(r.phone.of("error")).toEqual([error]);
    await reply(3, true);
    expect(r.spoken()).toEqual(["This is the first sentence of 3.", "And this is the second of 3."]);
    await reply(4, false);
    const logged = errs.mock.calls.map((c) => c.join(" "));
    errs.mockRestore();
    expect(r.phone.of("error")).toEqual([error, error]);
    expect(logged).toEqual([`voice: ${error.text}`, `voice: ${error.text}`]);
  });
});

describe("nothing the owner said is lost without a word", () => {
  const down = (r: ReturnType<typeof rig>) => {
    r.conv.onAgentConnection(false);
    r.agent.up = false;
  };

  test("with reading aloud off, what was not sent is on the screen, also with a single Claude", async () => {
    const r = rig();
    r.conv.onPhone({ t: "audio", on: false });
    down(r);
    await settle();
    r.phone.got = [];
    for (const text of ["Run the tests", "Continue"]) {
      r.conv.onPhone({ t: "said", text });
      await settle();
    }
    expect(r.phone.got).toEqual([
      { t: "heard", text: "Run the tests" }, { t: "narration", text: LINES.notConnected },
      { t: "heard", text: "Continue" }, { t: "narration", text: LINES.nothingWaiting },
    ]);
    expect(r.spoken()).toEqual([]);
  });

  test("words the agent side refuses after the link dropped are missed aloud, once", async () => {
    const r = await sessionRig({ list: [session("login", "Fix the login redirect")], focus: "login" });
    r.said("Run the tests");
    await settle(); // it has them
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    const refused = { t: "turnEnd", turnId: "o-1", ok: false, error: "its terminal didn't answer", refused: true } as const;
    r.agentSays({ t: "agent", state: "ready", backend: "t3" }, refused);
    expect((await r.news()).filter((l) => l === LINES.notSent)).toHaveLength(1);
    expect(r.phone.of("error")).toEqual([{ t: "error", text: "its terminal didn't answer" }]);
    // one that only ended is still what was closed at the drop
    r.said("And again");
    r.conv.onAgentConnection(false);
    r.conv.onAgentConnection(true);
    r.phone.got = [];
    r.agentSays({ t: "agent", state: "ready", backend: "t3" }, { t: "turnEnd", turnId: "o-2", ok: false, error: "interrupted" });
    expect(r.phone.of("error")).toEqual([]);
  });

  // both kinds of agent side
  const kinds: Record<string, () => Promise<ReturnType<typeof rig>>> = {
    alone: async () => rig(),
    "with sessions": () => sessionRig({ list: [session("login", "Fix the login redirect")], focus: "login" }),
  };
  for (const [kind, make] of Object.entries(kinds)) {
    /** The owner says this and taps Stop: in the pause that would end it, or while it is transcribed. */
    const tapped = async (text: string, when: "in the pause" | "while transcribing") => {
      const r = await make();
      const { transcribe } = r.stt;
      let done: (text: string) => void = () => {};
      const asked = new Promise<void>((yes) => {
        r.stt.transcribe = () => new Promise((resolve) => {
          done = resolve;
          yes();
        });
      });
      r.talk(600);
      r.feed(silence, when === "in the pause" ? 240 : 400);
      if (when === "while transcribing") await asked;
      r.conv.onPhone({ t: "command", name: "stop" });
      r.feed(silence, 400);
      await asked;
      done(text);
      r.stt.transcribe = transcribe;
      await settle();
      return r;
    };
    for (const when of ["in the pause", "while transcribing"] as const) {
      test(`${kind}: Stop tapped ${when} takes back what was just said, and says so`, async () => {
        const r = await tapped("Delete the old branches", when);
        expect(r.agent.sent).toEqual([{ t: "interrupt" }]);
        expect(r.phone.of("heard").map((m) => m.text)).toEqual(["Delete the old branches"]);
        expect(r.spoken().at(-1)).toBe(LINES.notSent);
        // what is said after the tap is for the agent
        await r.utter("List them");
        expect(r.agent.of("turn").map((m) => m.text)).toEqual(["List them"]);
      });
      test(`${kind}: Stop said and tapped ${when} is no lost turn`, async () => {
        const r = await tapped("Stop.", when);
        expect(r.agent.of("turn")).toEqual([]);
        expect(r.agent.of("interrupt").length).toBeGreaterThan(0);
        expect(r.spoken()).not.toContain(LINES.notSent);
      });
    }
    test(`${kind}: words that could not be transcribed are missed aloud`, async () => {
      const r = await make();
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      r.stt.transcribe = () => Promise.reject(new Error("speech worker exited (137)"));
      await r.utter("");
      quiet.mockRestore();
      expect(r.spoken().at(-1)).toBe(LINES.notSent);
      expect(r.phone.of("error")).toEqual([{ t: "error", text: "transcription failed: speech worker exited (137)" }]);
      expect(r.agent.sent).toEqual([]);
    });
    test(`${kind}: a Stop that does not reach the agent is no silent one, said or tapped`, async () => {
      const r = await make();
      down(r);
      await settle();
      for (const stop of [() => r.utter("Stop"), () => r.conv.onPhone({ t: "command", name: "stop" })]) {
        const before = r.spoken().length;
        await stop();
        await settle();
        expect(r.spoken().slice(before)).toEqual(["The agent isn't connected, so I couldn't stop it."]);
      }
    });
    test(`${kind}: words still being spoken when Stop is tapped are sent`, async () => {
      const r = await make();
      r.stt.texts.push("Delete the old branches");
      r.talk(400);
      r.conv.onPhone({ t: "command", name: "stop" });
      r.talk(400);
      r.pause();
      await settle();
      expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Delete the old branches"]);
    });
  }

  for (const [what, transcribed] of Object.entries({ "no words": () => Promise.resolve(""), "a failure": () => Promise.reject(new Error("too slow")) })) {
    test(`a reply that Stop silenced stays silent, when the owner's sound brings ${what}`, async () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      const r = await sessionRig({ list: [session("login", "Fix the login redirect")], focus: "login" });
      r.speaker.auto = false;
      r.said("Tell me a story");
      r.agentSays({ t: "turnStart", turnId: "o-1", origin: "owner", session: "login" }, { t: "delta", turnId: "o-1", block: 0, text: "Once upon a time there was a fox. " });
      await settle();
      r.stt.transcribe = transcribed;
      r.talk(600); // cuts the reply
      r.pause();
      r.conv.onPhone({ t: "command", name: "stop" });
      r.speaker.auto = true;
      await settle();
      r.agentSays({ t: "delta", turnId: "o-1", block: 0, text: "It ran into the woods. " });
      quiet.mockRestore();
      expect(await r.news()).not.toContain("It ran into the woods.");
    });
  }

  describe("the connection breaks in the middle of it", () => {
    const CUT_OFF = "The connection broke while you were talking, so I didn't get that.";
    let clock = 0;
    /** The owner talks on, the phone goes, and is back after this long. */
    const broken = async (o: { away?: number; before?: (r: ReturnType<typeof rig>) => void; talk?: (r: ReturnType<typeof rig>) => void } = {}) => {
      clock = 0;
      const r = rig({ now: () => clock, phrases: phrases("/nowhere/phrases.json") });
      o.before?.(r);
      (o.talk ?? ((r) => r.talk(2000)))(r);
      r.conv.onPhoneGone();
      r.conv.onPhoneGone(); // its microphone's track, and then the phone
      await settle();
      expect(r.spoken()).toEqual([]);
      clock += o.away ?? 20_000;
      r.phone.got = [];
      r.conv.onPhoneJoined();
      r.conv.onPhone({ t: "hello", protocol: 3 });
      await settle();
      return r;
    };

    test("they hear it once and see it once, when it is back", async () => {
      const r = await broken();
      expect(r.spoken()).toEqual([CUT_OFF]);
      expect(r.phone.of("narration")).toEqual([{ t: "narration", text: CUT_OFF }]);
      // the rest of what they were saying goes on as before
      await r.utter("Delete the rows in staging");
      expect(r.agent.of("turn").map((m) => m.text)).toEqual(["Delete the rows in staging"]);
      r.conv.onPhoneGone();
      r.conv.onPhoneJoined();
      await settle();
      expect(r.spoken()).toEqual([CUT_OFF]);
    });
    test("also when they had just finished, and with reading aloud off", async () => {
      const r = await broken({
        before: (r) => r.conv.onPhone({ t: "audio", on: false }),
        talk: (r) => { r.talk(600); r.feed(silence, 260); },
      });
      expect(r.phone.of("narration")).toEqual([{ t: "narration", text: CUT_OFF }]);
      expect(r.spoken()).toEqual([]);
    });
    test("not for a noise, for silence, for words in a try-out, or for an owner who left and is back much later", async () => {
      const cases: Parameters<typeof broken>[0][] = [
        { talk: (r) => { r.talk(100); r.feed(silence, 100); } },
        { talk: (r) => r.feed(() => tone(0.015), 2000) },
        { talk: (r) => r.feed(silence, 2000) },
        { before: (r) => r.conv.onPhone({ t: "listen", phrase: "Ship it" }) },
        { away: 3_600_000 },
      ];
      for (const c of cases) {
        const r = await broken(c);
        expect(r.spoken()).toEqual([]);
        expect(r.phone.of("narration")).toEqual([]);
      }
    });
  });
});
