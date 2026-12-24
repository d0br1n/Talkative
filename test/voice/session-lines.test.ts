import { describe, expect, test } from "bun:test";
import type { SessionInfo } from "../../src/shared/link.js";
import { eventLine, listLines, questionText, spokenTitle, talkingTo, unmarked, whichLine } from "../../src/voice/session-lines.js";

const s = (o: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id: "a", title: "Fix the login redirect", project: "shop", harness: "Claude", state: "idle", followed: false, ...o });

describe("a spoken title", () => {
  test("plain words stay as they are", () => {
    expect(spokenTitle("Fix the login redirect")).toBe("Fix the login redirect");
  });
  test("code, paths, links and markdown go", () => {
    expect(spokenTitle("Run the shell command `sleep 14` in the ")).toBe("Run the shell command in the");
    expect(spokenTitle("Start a background shell command `sleep")).toBe("Start a background shell command");
    expect(spokenTitle("## **Fix** src/voice/ear.ts _now_:")).toBe("Fix now");
    expect(spokenTitle("Read [the docs](https://x.y/z) at https://x.y")).toBe("Read the docs at");
    expect(spokenTitle("Add --force to the script")).toBe("Add to the script");
  });
  test("at most eight words", () => {
    expect(spokenTitle("one two three four five six seven eight nine ten")).toBe("one two three four five six seven eight");
  });
  test("nothing sayable left is an untitled session", () => {
    for (const t of ["", "`rm -rf /`", "src/voice/ear.ts", "```\nx\n```", "***"]) expect(spokenTitle(t)).toBe("an untitled session");
  });
  test("control characters and line breaks do not get through", () => {
    expect(spokenTitle("Fix\u0007 the\nlogin\u202e page")).toBe("Fix the login page");
  });
});

test("who the owner is talking to, and what it is doing", () => {
  expect(talkingTo(s())).toBe("You're talking to Fix the login redirect, on Claude.");
  expect(talkingTo(s({ state: "working" }))).toBe("You're talking to Fix the login redirect, on Claude. It's working.");
  expect(talkingTo(s({ state: "needsApproval" }))).toBe("You're talking to Fix the login redirect, on Claude. It needs your approval.");
  expect(talkingTo(undefined)).toBe("You're talking to an untitled session.");
  expect(talkingTo(s({ title: "New session" }), true)).toBe("You're talking to a new session, on Claude, in shop.");
  expect(talkingTo(s({ harness: "", project: "" }), true)).toBe("You're talking to a new session.");
});

describe("a list", () => {
  const many = Array.from({ length: 7 }, (_, i) => s({ id: `${i}`, title: `Session ${i}`, state: i === 0 ? "needsAnswer" : "idle" }));
  test("numbered, five at most, then how many more", () => {
    expect(listLines(many)).toEqual([
      "One: Session 0, on Claude, in shop, has a question.",
      "Two: Session 1, on Claude, in shop.",
      "Three: Session 2, on Claude, in shop.",
      "Four: Session 3, on Claude, in shop.",
      "Five: Session 4, on Claude, in shop.",
      "And 2 more.",
    ]);
    expect(listLines(many.slice(0, 5))).toHaveLength(5);
  });
});

describe("what a session did", () => {
  test("the title, how it ended, and the first sentence", () => {
    expect(eventLine(s(), "finished", "All the tests pass now. I also tidied up.")).toBe("Fix the login redirect is done. All the tests pass now.");
    expect(eventLine(s(), "failed", "Usage limit reached")).toBe("Fix the login redirect failed. Usage limit reached");
    expect(eventLine(s(), "finished", "")).toBe("Fix the login redirect is done.");
    expect(eventLine(undefined, "finished", "")).toBe("A session is done.");
  });
  test("a first sentence is never code, and never says it is on the screen: it is not", () => {
    expect(eventLine(s(), "finished", "```sh\nbun test\n```\n**Everything** passes with `bun test` now. More.")).toBe(
      "Fix the login redirect is done. Everything passes with bun test now.",
    );
    expect(eventLine(s(), "finished", "```sh\nbun test\n```")).toBe("Fix the login redirect is done.");
  });
});

test("a question is its text, then its options", () => {
  expect(questionText("Which colour should it be?", ["Blue", "**Green**", "Red"])).toBe("Which colour should it be?\n\nThe options are Blue, Green, or Red.");
  expect(questionText("Shall I go on?", ["Yes", "No"])).toBe("Shall I go on?\n\nThe options are Yes, or No.");
  expect(questionText("What is it called?", [])).toBe("What is it called?");
});

test("unmarked keeps the words of inline code", () => {
  expect(unmarked("- Ran `bun test` in **shop**")).toBe("Ran bun test in shop");
});

test("which project or harness", () => {
  expect(whichLine("project", ["shop web", "shop api"], ["shop web", "shop api", "docs"])).toBe("Which project: shop web, or shop api?");
  expect(whichLine("harness", [], ["Claude", "Codex"])).toBe("I don't know that harness. I know Claude, and Codex.");
  expect(whichLine("project", [], [])).toBe("I don't know that project.");
});
