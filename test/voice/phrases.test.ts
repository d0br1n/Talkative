import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionInfo } from "../../src/shared/link.js";
import { encodePhone, MAX_PHONE_MESSAGE_BYTES, type Phrase } from "../../src/shared/phone.js";
import { COMMANDS, matchCommand } from "../../src/voice/commands.js";
import { Phrases, SAYS } from "../../src/voice/phrases.js";
import { FIXED, matchSessionCommand } from "../../src/voice/session-commands.js";
import { Sessions, words } from "../../src/voice/sessions.js";
import { phrases, say } from "./harness.js";

let dir: string;
let path: string;
let logs: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "talkative-phrases-"));
  path = join(dir, "phrases.json");
  logs = [];
  spyOn(console, "error").mockImplementation((...a) => void logs.push(a.join(" ")));
});
afterEach(() => {
  spyOn(console, "error").mockRestore();
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

const having = (...own: Phrase[]) => phrases(path, ...own);
const stored = (at = path): Phrase[] => JSON.parse(readFileSync(at, "utf8")).phrases;
const SHIP = say("Ship it", "Run the tests, then push.");
/** Whether this is said to be the command, with only that one there. */
const runs = (phrase: string, said: string) => {
  const p = new Phrases(join(dir, "one.json"));
  expect(p.save(say(phrase, "x", { id: "one" }))).toBeUndefined();
  return p.match(said) !== undefined;
};

describe("the same words", () => {
  test("case, accents, punctuation, number words and spaces do not count", () => {
    for (const said of ["ship it", "Ship it.", "SHIP, IT!", "  shíp   it ", "shipit"]) expect(runs("Ship it", said)).toBe(true);
    expect(runs("Stand up", "standup")).toBe(true);
    expect(runs("Standup", "Stand-up.")).toBe(true);
    expect(runs("Plan two", "plan 2")).toBe(true);
    expect(runs("Café time", "cafe time")).toBe(true);
  });
  test("said several times, also when the last one breaks off", () => {
    const all = ["Run the tests run the tests", "Run the tests. Run the tests. Run the tests.", "run the tests run the tests run the", "Run the tests, run"];
    for (const said of all) {
      expect(runs("Run the tests", said)).toBe(true);
    }
    expect(runs("Stand up", "standup standup stand")).toBe(true);
  });
  test("nothing else: no other letter, no word more or less", () => {
    const all = ["skip it", "chip it", "ship", "ship it now", "please ship it", "ship it all", "it", "ship it ship them", "it ship it", "", "…"];
    for (const said of all) {
      expect(runs("Ship it", said)).toBe(false);
    }
    // a word that begins like the phrase, and ends like its beginning, is another word
    expect(runs("Ship", "ships")).toBe(false);
    expect(runs("Stand up", "stand ups")).toBe(false);
    expect(runs("Status", "status")).toBe(true);
  });
  test("what was learnt counts like the phrase", () => {
    const p = having({ ...SHIP, heard: ["Chip it."] });
    expect(p.match("chip it chip it")?.id).toBe(SHIP.id);
    expect(p.match("chop it")).toBeUndefined();
  });
});

describe("keeping one", () => {
  test("only what a command of its kind has, tidied", () => {
    const p = having();
    const all = {
      text: " Go on.\n\nThen stop. ", project: " shop ", harness: "Codex", session: "s1", title: "The site", extra: 1, t: "savePhrase", request: "r",
    };
    expect(p.save({ ...all, id: "a", phrase: "  Ship \n it ", heard: ["Chip  it. "], does: "say" })).toBeUndefined();
    expect(p.save({ ...all, id: "b", phrase: "Work mode", heard: [], does: "new" })).toBeUndefined();
    expect(p.save({ ...all, id: "c", phrase: "Start fresh", heard: [], does: "new", project: "", harness: " " })).toBeUndefined();
    expect(p.save({ ...all, id: "d", phrase: "Back to the site", heard: [], does: "switch" })).toBeUndefined();
    const kept: Phrase[] = [
      { id: "a", phrase: "Ship it", heard: ["Chip it."], does: "say", text: "Go on.\n\nThen stop." },
      { id: "b", phrase: "Work mode", heard: [], does: "new", project: "shop", harness: "Codex" },
      { id: "c", phrase: "Start fresh", heard: [], does: "new" },
      { id: "d", phrase: "Back to the site", heard: [], does: "switch", session: "s1", title: "The site" },
    ];
    expect(p.own).toEqual(kept);
    expect(stored()).toEqual(kept);
    expect(new Phrases(path).own).toEqual(kept);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
  test("half an emoji is no text", () => {
    const p = having(say("Ship it", `Go 🎉`.slice(0, -1)));
    expect(p.own[0]!.text).toBe("Go \uFFFD");
  });
  test("the same id again changes it, in its place, and it may keep its own words", () => {
    const p = having(SHIP, say("Work mode", "x"));
    expect(p.save({ ...SHIP, heard: ["chip it"], text: "Push." })).toBeUndefined();
    expect(p.save({ ...SHIP, heard: ["chip it"], text: "Push." })).toBeUndefined();
    expect(p.own.map((o) => [o.phrase, o.text])).toEqual([["Ship it", "Push."], ["Work mode", "x"]]);
  });
  test("what is not a command at all", () => {
    const p = having();
    for (const bad of [null, "x", {}]) expect(p.save(bad)).toBe(SAYS.notUnderstood);
    for (const bad of [{ id: 5 }, { id: " " }, { does: "decide" }, { heard: "chip it" }, { heard: [1] }, { heard: undefined }, { text: 1 }]) {
      expect(p.save({ ...SHIP, ...bad })).toBe(SAYS.notUnderstood);
    }
    expect(p.save({ ...SHIP, text: undefined })).toBe(SAYS.noText);
    expect(p.save({ ...SHIP, text: " \n" })).toBe(SAYS.noText);
    expect(p.save({ ...SHIP, does: "switch" })).toBe(SAYS.noSession);
    expect(p.own).toEqual([]);
    expect(existsSync(path)).toBe(false);
  });
  test("dropping one, also twice", () => {
    const p = having(SHIP, say("Work mode", "x"));
    expect(p.drop(SHIP.id)).toBeUndefined();
    expect(p.drop(SHIP.id)).toBeUndefined();
    expect(p.drop(undefined)).toBe(SAYS.notUnderstood);
    expect(stored().map((o) => o.phrase)).toEqual(["Work mode"]);
    expect(p.match("ship it")).toBeUndefined();
  });
});

describe("what cannot be a phrase", () => {
  /** Said of the phrase, and the same of what is heard for one that is fine. */
  const refused = (text: string, why: string) => {
    const p = having();
    expect([text, p.save(say(text, "x"))]).toEqual([text, why]);
    expect([text, p.save({ ...SHIP, heard: ["chip it", text] })]).toEqual([text, why]);
    expect(p.own).toEqual([]);
  };
  test("no words, or too many", () => {
    for (const text of ["", "  ", "…!", "🎉"]) refused(text, SAYS.noWords);
    refused("one more time go over all of my changes", SAYS.tooLong);
    refused(`review ${"x".repeat(54)}`, SAYS.tooLong);
    const p = having();
    expect(p.save(say("go over all of my changes with me", "x"))).toBeUndefined();
    expect(p.save(say(`review ${"x".repeat(53)}`, "x"))).toBeUndefined();
  });
  test("a fixed command, a whole session command, and what a weak stop is heard as", () => {
    for (const text of [...COMMANDS, ...FIXED.keys(), "Stop.", "AUDIO-OFF!", "What's running?", "stop stop", "audiooff"]) {
      refused(text, SAYS.builtIn(text));
    }
    refused("Top.", SAYS.mishearing("Top"));
    // the commands take every letter they do not know for a space
    for (const text of ["Stop é", "ñ audio, off"]) refused(text, SAYS.builtIn(text));
  });
  test("an opening of a session command, also a misheard one", () => {
    for (const [text, opening] of [
      ["Switch to the site", "switch to"], ["switch, to it", "switch to"], ["Talk to me", "talk to"], ["New session please", "new session"],
      ["Tell me more", "tell"], ["ask again", "ask"], ["Twitch to work", "twitch to"], ["which to pick", "which to"], ["witch to pick", "witch to"],
    ] as const) refused(text, SAYS.opening(opening));
    // inside, or as part of a longer word, it opens nothing
    const p = having();
    for (const text of ["Quick switch to work", "Which tools", "Talk today", "Task list", "Asking price", "Teller"]) {
      expect([text, p.save(say(text, "x"))]).toEqual([text, undefined]);
    }
  });
  test("only ordinary answers and numbers", () => {
    const all = ["yes", "Ok, do it.", "number two", "approve", "No, don't.", "the second one", "42", "go ahead", "yes yes yes", "Let's do that", "deny it",
      "Alright", "All right.", "Nevermind", "Goodbye", "Of course", "Sounds good", "Got it", "Absolutely", "Hold on"];
    for (const text of all) {
      refused(text, SAYS.ordinary(text));
    }
    const p = having();
    for (const text of ["Do the review", "Good morning", "Go deeper", "Plan two", "Next", "Done", "Skip"]) expect([text, p.save(say(text, "x"))]).toEqual([text, undefined]);
  });
  test("the same words as another one, and what is heard for it", () => {
    const p = having({ ...SHIP, heard: ["chip it"] });
    for (const text of ["ship it", "Shipit!", "Ship it ship it", "chip it", "Chip it, chip"]) {
      expect([text, p.save(say(text, "x", { id: "other" }))]).toEqual([text, SAYS.taken(text, "Ship it")]);
      expect(p.save(say("Work mode", "x", { heard: [text] }))).toBe(SAYS.taken(text, "Ship it"));
    }
    expect(p.save(say("Go go", "x", { id: "go go" }))).toBe(SAYS.ordinary("Go go"));
    expect(p.save(say("Deploy deploy", "x"))).toBeUndefined();
    expect(p.save(say("Deploy", "x"))).toBe(SAYS.taken("Deploy", "Deploy deploy"));
    expect(p.own).toHaveLength(2);
  });
  test("the reasons are sentences for the owner", () => {
    expect(SAYS.builtIn("Stop.")).toBe("“Stop” is built in.");
    expect(SAYS.taken("ship it!", "Ship it")).toBe("You have “Ship it” already.");
    expect(SAYS.taken("chip it", "Ship it")).toBe("“chip it” is heard as “Ship it”, which you have already.");
    expect(SAYS.longText).toBe("The text for the agent can have 2,000 characters at most.");
  });
});

describe("how much there can be", () => {
  test("of what is heard, five that are not the phrase or each other", () => {
    const p = having();
    const heard = ["chip it", "Chip it.", "ship it ship it", "shippet", "sip it", "chip it chip it", "tip it", "jip it"];
    expect(p.save({ ...SHIP, heard })).toBeUndefined();
    expect(p.own[0]!.heard).toEqual(["chip it", "shippet", "sip it", "tip it", "jip it"]);
    expect(p.save({ ...SHIP, heard: [...heard, "zip it"] })).toBe(SAYS.tooManyHeard);
  });
  test("of text, 2,000 characters", () => {
    const p = having();
    expect(p.save(say("Ship it", "é".repeat(2000)))).toBeUndefined();
    expect(p.save(say("Ship it", "x".repeat(2001)))).toBe(SAYS.longText);
    expect(p.own[0]!.text).toHaveLength(2000);
  });
  test("fifty of them", () => {
    const p = having(...Array.from({ length: 50 }, (_, i) => say(`Plan ${i}`, "x")));
    expect(p.save(SHIP)).toBe(SAYS.tooMany);
    expect(p.save(say("Plan 7", "y"))).toBeUndefined();
    p.drop("say Plan 7");
    expect(p.save(SHIP)).toBeUndefined();
  });
  test("together, what one message carries: with what is built in and an answer", () => {
    const p = having();
    // a line break and a quote are two bytes each on the way
    const text = "\"\n".repeat(1000);
    let n = 0;
    while (p.save(say(`Plan ${n}`, text)) === undefined) n++;
    expect(p.save(say(`Plan ${n}`, text))).toBe(SAYS.noRoom);
    expect(n).toBeGreaterThan(8);
    expect(p.save(say(`Plan ${n}`, "short"))).toBeUndefined();
    const m = encodePhone({ t: "phrases", own: [...p.own], builtIn: p.builtIn(true), request: crypto.randomUUID(), error: SAYS.noRoom });
    expect(Buffer.byteLength(m)).toBeLessThan(MAX_PHONE_MESSAGE_BYTES);
  });
  test("a longer title of a session does not make it more than that", () => {
    const back: Phrase = { id: "back", phrase: "Back to it", heard: [], does: "switch", session: "s", title: "New session" };
    const p = having(back);
    let n = 0;
    while (p.save(say(`Plan ${n}`, "x".repeat(2000))) === undefined) n++;
    const titled = (title: string) => p.retitle([{ id: "s", title } as SessionInfo]);
    expect(titled("x".repeat(3000))).toBe(false);
    expect(p.own[0]).toEqual(back);
    expect(titled("Fix it")).toBe(true);
    expect(stored()[0]).toEqual({ ...back, title: "Fix it" });
  });
});

describe("the file", () => {
  const BROKEN = () => join(dir, "phrases.broken.json");
  test("none is an empty list, and nothing is written for it", () => {
    expect(new Phrases(path).own).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
    expect(logs).toEqual([]);
  });
  test("is in the home directory when nothing else is said", () => {
    process.env.TALKATIVE_HOME = dir;
    try {
      expect(new Phrases().save(SHIP)).toBeUndefined();
    } finally {
      delete process.env.TALKATIVE_HOME;
    }
    expect(stored()).toEqual([SHIP]);
  });
  test("one that is no such file is kept aside, and a new one begins", () => {
    for (const text of ["{ \"phrases\": [ secret plan", "[]", "null", "{\"phrases\":{\"secret plan\":1}}", ""]) {
      logs = [];
      writeFileSync(path, text);
      const p = new Phrases(path);
      expect(p.own).toEqual([]);
      expect(readFileSync(BROKEN(), "utf8")).toBe(text);
      expect(statSync(BROKEN()).mode & 0o777).toBe(0o600);
      expect(logs).toHaveLength(1);
      expect(logs[0]).not.toContain("secret");
      expect(p.save(SHIP)).toBeUndefined();
      expect(new Phrases(path).own).toEqual([SHIP]);
      expect(readFileSync(BROKEN(), "utf8")).toBe(text);
    }
  });
  test("entries that are not valid are left out, and the others stay in use", () => {
    const work = say("Work mode", "x");
    const list = [
      SHIP, { ...SHIP, id: "b", phrase: "Secret stop", does: "run" }, say("Stop", "secret"), "secret", null,
      say("Ship it", "secret", { id: "twin" }), say("Another one", "secret", { id: SHIP.id }), work,
    ];
    const text = JSON.stringify({ phrases: list });
    writeFileSync(path, text);
    const p = new Phrases(path);
    expect(p.own).toEqual([SHIP, work]);
    expect(readFileSync(BROKEN(), "utf8")).toBe(text);
    expect(logs).toEqual([expect.stringContaining("6 of the 8 voice commands")]);
    expect(logs.join()).not.toMatch(/secret/i);
    // it is put right, so the next start has nothing to say, and the copy stays
    logs = [];
    expect(new Phrases(path).own).toEqual([SHIP, work]);
    expect(logs).toEqual([]);
    expect(readFileSync(BROKEN(), "utf8")).toBe(text);
  });
  test("one that cannot even be read is put aside too", () => {
    mkdirSync(path);
    const p = new Phrases(path);
    expect(p.own).toEqual([]);
    expect(statSync(BROKEN()).isDirectory()).toBe(true);
    expect(p.save(SHIP)).toBeUndefined();
  });
  test("a failed write changes nothing, and says so", () => {
    const p = having(SHIP);
    chmodSync(dir, 0o500);
    expect(p.save(say("Work mode", "secret"))).toBe(SAYS.notSaved);
    expect(p.save({ ...SHIP, text: "secret" })).toBe(SAYS.notSaved);
    expect(p.drop(SHIP.id)).toBe(SAYS.notSaved);
    expect(p.own).toEqual([SHIP]);
    expect(logs).toHaveLength(3);
    expect(logs.join()).not.toContain("secret");
    chmodSync(dir, 0o700);
    expect(stored()).toEqual([SHIP]);
    expect(p.save(say("Work mode", "x"))).toBeUndefined();
  });
});

describe("trying one out", () => {
  const tried = (text: string, phrase = "Ship it", id?: string, p = having(say("Work mode", "x"))) => {
    const { t: _, phrase: of, ...rest } = p.tryOut(text, phrase, id);
    expect(of).toBe(phrase);
    return rest;
  };
  test("whether it would run, and what was heard when it would not", () => {
    expect(tried("Ship it.")).toEqual({ text: "Ship it.", fits: true });
    expect(tried("ship it ship it ship it ship it ship it")).toEqual({ text: "ship it ship it ship it ship it ship it", fits: true });
    expect(tried("Chip it.")).toEqual({ text: "Chip it.", fits: false });
    // a short clip that came back more than once is learnt once
    expect(tried("Chip it. Chip it. Chip")).toEqual({ text: "chip it", fits: false });
    expect(tried("knock knock", "Knock knock")).toEqual({ text: "knock knock", fits: true });
    expect(tried("")).toEqual({ text: "", fits: false });
    expect(tried("…")).toEqual({ text: "", fits: false });
  });
  test("why it cannot be one", () => {
    expect(tried("Stop.")).toEqual({ text: "Stop.", fits: false, problem: SAYS.builtIn("Stop") });
    expect(tried("Yes.", "Yes")).toEqual({ text: "Yes.", fits: false, problem: SAYS.ordinary("Yes") });
    expect(tried("work mode")).toEqual({ text: "work mode", fits: false, problem: SAYS.taken("work mode", "Work mode") });
    const long = "please go over all of the changes I made";
    expect(tried(long)).toEqual({ text: long, fits: false, problem: SAYS.tooLong });
    expect(tried(long, long)).toEqual({ text: long, fits: false, problem: SAYS.tooLong });
  });
  test("one being changed: its own words are no other's, and what it learnt counts while the phrase is the same", () => {
    const p = having({ ...SHIP, heard: ["chip it"] });
    expect(tried("ship it", "Ship it", SHIP.id, p).fits).toBe(true);
    expect(tried("chip it", "ship it!", SHIP.id, p)).toEqual({ text: "chip it", fits: true });
    expect(tried("chip it", "Send it", SHIP.id, p)).toEqual({ text: "chip it", fits: false });
    expect(tried("chip it", "Chip it", undefined, p).problem).toBe(SAYS.taken("chip it", "Ship it"));
  });
  test("what was heard more than once also runs when it is heard once", () => {
    const p = having();
    const { text } = p.tryOut("Chip it chip it chip", "Ship it");
    expect(p.save({ ...SHIP, heard: [text] })).toBeUndefined();
    expect(p.own[0]!.heard).toEqual(["chip it"]);
    for (const text of ["Chip it.", "chip it chip it"]) expect(p.match(text)?.id).toBe(SHIP.id);
  });
  test("a repetition is told from words that begin and end alike", () => {
    for (const [heard, phrase, learnt] of [
      ["Check the check.", "Check the checks", "Check the check."], ["Stab by stab.", "Step by step", "Stab by stab."],
      ["Text the text. Text the text.", "Test the test", "text the text"], ["Chip it chip", "Ship it", "chip it"],
      ["Make a poll. Make a poll.", "Make a pull request", "make a poll"],
    ] as const) {
      const p = having();
      expect(p.tryOut(heard, phrase)).toMatchObject({ text: learnt, fits: false });
      expect(p.save(say(phrase, "x", { heard: [learnt] }))).toBeUndefined();
      expect(p.match(heard)?.phrase).toBe(phrase);
    }
  });
  test("a phrase that cannot be kept says so, whatever is heard", () => {
    expect(tried("Guess.", "Yes")).toEqual({ text: "Guess.", fits: false, problem: SAYS.ordinary("Yes") });
    expect(tried("Audio of.", "Audio off")).toEqual({ text: "Audio of.", fits: false, problem: SAYS.builtIn("Audio off") });
    expect(tried("Work load.", "Work mode")).toEqual({ text: "Work load.", fits: false, problem: SAYS.taken("Work mode", "Work mode") });
  });
  test("a slash command of the harness is typed as it is", () => {
    const p = having(say("Review", "x"));
    expect(p.match("review")?.phrase).toBe("Review");
    for (const text of ["/review", " /Review"]) expect(p.match(text)).toBeUndefined();
  });
  test("what is said to fit does run once it is kept", () => {
    const p = having();
    for (const [phrase, text] of [["Ship it", "shipit ship"], ["Stand up", "Stand-up stand-up"], ["Plan two", "plan 2"]] as const) {
      expect(p.tryOut(text, phrase).fits).toBe(true);
      expect(p.save(say(phrase, "x"))).toBeUndefined();
      expect(p.match(text)?.phrase).toBe(phrase);
    }
  });
});

const s = (id: string, title: string, project = "shop", harness = "Claude"): SessionInfo =>
  ({ id, title, project, harness, state: "idle", followed: false });
function mirror(list: SessionInfo[], projects: string[], harnesses: string[]): Sessions {
  const m = new Sessions();
  m.update({ t: "sessions", sessions: list, focus: null, projects, harnesses });
  m.listed(list);
  return m;
}
const MIRRORS = [
  mirror(
    [s("a", "Fix the login redirect"), s("b", "Write release notes", "docs", "Codex"), s("c", "Off to stop")], ["shop", "docs"], ["Claude", "Codex"],
  ),
  mirror([s("a", "Ship it"), s("b", "Café"), s("c", "Me")], ["Play with Fire"], ["OpenCode"]),
  mirror([], [], []),
];

describe("what is built in", () => {
  /** One way to say each: a phrase that is not here fails the test. */
  const EXAMPLES: Record<string, string> = {
    "Stop": "Stop.", "What's running": "What's running?", "Who am I talking to": "Who am I talking to?", "Switch to …": "Switch to release notes.",
    "Tell … to …": "Tell release notes to add a heading.", "New session": "New session.", "New conversation": "New conversation.",
    "Audio off": "Audio off.", "Audio on": "Audio on.", "Continue": "Continue.",
  };
  /** What the matchers make of each phrase of the list. */
  const does = (sessions: boolean) => new Phrases(path).builtIn(sessions).map(({ phrase }) => {
    const said = EXAMPLES[phrase]!;
    return matchCommand(said) ?? (sessions ? matchSessionCommand(said, MIRRORS[0]!)?.do : undefined);
  });
  test("everything listed is understood, and says in a line what it does", () => {
    expect(does(true)).toEqual(["stop", "list", "who", "focus", "focus", "new", "audio off", "audio on", "continue"]);
    expect(does(false)).toEqual(["stop", "new conversation", "audio off", "audio on", "continue"]);
    for (const { does } of [true, false].flatMap((on) => new Phrases(path).builtIn(on))) expect(does).toMatch(/^[A-Z].{10,85}\.$/);
  });
  test("what the new session line says can follow, can", () => {
    expect(matchSessionCommand("New session in docs with Codex", MIRRORS[0]!)).toEqual({ do: "new", project: "docs", harness: "Codex" });
    expect(matchSessionCommand("Switch to number two", MIRRORS[0]!)).toEqual({ do: "focus", id: "b" });
  });
  test("nothing fixed is missing from it", () => {
    // with sessions a new conversation is a new session, and is listed as that
    expect(COMMANDS.filter((c) => !does(false).includes(c))).toEqual([]);
    expect(COMMANDS.filter((c) => !does(true).includes(c))).toEqual(["new conversation"]);
    expect([...FIXED.values()].filter((what) => !does(true).includes(what))).toEqual([]);
  });
});

/** Mulberry32: the same words in every run. */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, of: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]! };
}

test("nothing the built-in commands take can be kept, or is ever taken for one of the owner's", () => {
  const r = random(20261226);
  const starts = [
    ...COMMANDS, ...FIXED.keys(), "top", "switch to", "talk to", "twitch to", "which to", "witch to", "new session", "new session in", "new session with",
    "tell", "ask",
  ];
  const rest = [
    "", "", "ship it", "café", "release notes", "number two", "2", "the me session", "docs", "codex", "off to stop", "to", "to wait", "x", "session",
    "play with fire", "open code", "please",
  ];
  const marks = [" ", " ", " ", "  ", ", ", ". ", "-", "_", "'", "’", "é", " é ", "ñ", "ß", " 東京 ", "™", "\u0301", "", "🎉"];
  const own = having();
  let [taken, near] = [0, 0];
  for (let i = 0; i < 8000; i++) {
    const said = `${r.of(starts)} ${r.of(rest)} ${r.of(rest)}`.trim().split(/\s+/);
    // said with other marks between, before and after the words, and here and there a capital
    let text = r.chance(0.2) ? r.of(marks) : "";
    for (const [n, w] of said.entries()) text += (n ? (r.chance(0.85) ? " " : r.of(marks)) : "") + (r.chance(0.2) ? w.toUpperCase() : w);
    if (r.chance(0.3)) text += r.of(marks);
    if (!matchCommand(text) && !MIRRORS.some((m) => matchSessionCommand(text, m))) continue;
    taken++;
    const why = own.save(say(text, "x", { id: "it" })) ?? "";
    expect([text, why]).toEqual([text, expect.stringMatching(/./)]);
    expect(own.save({ ...SHIP, id: "it", phrase: "Something else", heard: [text] })).toBeDefined();
    // the same letters with the spaces elsewhere may be kept, and still are not what was said here
    const letters = words(text).join("");
    const cut = 1 + Math.floor(letters.length * (i % 7) / 7);
    if (own.save(say(`${letters.slice(0, cut)} ${letters.slice(cut)}`, "x", { id: "it" }))) continue;
    near++;
    expect([text, own.match(text)]).toEqual([text, undefined]);
    own.drop("it");
  }
  expect(taken).toBeGreaterThan(1000);
  expect(near).toBeGreaterThan(200);
});
