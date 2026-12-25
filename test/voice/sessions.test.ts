import { describe, expect, test } from "bun:test";
import type { SessionInfo } from "../../src/shared/link.js";
import { named, numberIn, Sessions, words } from "../../src/voice/sessions.js";

const s = (id: string, title: string, project = "shop", harness = "Claude"): SessionInfo =>
  ({ id, title, project, harness, state: "idle", followed: false });

function mirror(list: SessionInfo[], focus: string | null = null) {
  const m = new Sessions();
  m.update({ t: "sessions", sessions: list, focus, projects: [], harnesses: [] });
  return m;
}
const ids = (list: SessionInfo[]) => list.map((x) => x.id);

describe("words", () => {
  test("lowercase, no punctuation, apostrophes closed up, accents off", () => {
    expect(words("What's running?")).toEqual(["whats", "running"]);
    expect(words("Café-menu, v2")).toEqual(["cafe", "menu", "v2"]);
  });
  test("number words become digits", () => {
    expect(words("phase two")).toEqual(["phase", "2"]);
    expect(words("twenty-two and thirty")).toEqual(["22", "and", "30"]);
    expect(words("the constructor")).toEqual(["the", "constructor"]);
  });
});

describe("numberIn", () => {
  test("the ways to say a number, up to thirty", () => {
    for (const [said, n] of [["two", 2], ["number two", 2], ["2", 2], ["session number two please", 2], ["twenty one", 21], ["thirty", 30]] as const) {
      expect(numberIn(said)).toBe(n);
    }
  });
  test("anything else is a name", () => {
    for (const said of ["phase two", "zero", "thirty one", "number", "", "two three"]) expect(numberIn(said)).toBeNull();
  });
});

describe("matching a name", () => {
  const list = [s("a", "Fix the login redirect"), s("b", "Write release notes", "docs", "Codex"), s("c", "Fix flaky checkout tests")];
  const find = (name: string) => ids(mirror(list).find(name));

  test("every spoken word is in the title, project or harness", () => {
    expect(find("login redirect")).toEqual(["a"]);
    expect(find("release notes in docs")).toEqual(["b"]);
    expect(find("codex")).toEqual(["b"]);
    expect(find("login on codex")).toEqual([]);
  });
  test("filler is ignored, and is no name by itself", () => {
    expect(find("the login session, please")).toEqual(["a"]);
    expect(find("the session")).toEqual([]);
    expect(find("")).toEqual([]);
  });
  test("several match: all of them, never the closest", () => {
    expect(find("fix")).toEqual(["a", "c"]);
    expect(find("shop")).toEqual(["a", "c"]);
  });
  test("one wrong, missing or extra letter is forgiven in words of five letters or more", () => {
    expect(find("logan redirect")).toEqual(["a"]);
    expect(find("redirects")).toEqual(["a"]);
    expect(find("chekout")).toEqual(["c"]);
    expect(find("fax")).toEqual([]); // three letters
    expect(find("note")).toEqual([]); // four letters
    expect(find("checkers")).toEqual([]);
  });
  test("a small error that fits two sessions names both", () => {
    const m = mirror([s("a", "Update tests now"), s("b", "Update texts now")]);
    expect(ids(m.find("update tests"))).toEqual(["a", "b"]);
  });
  test("the whole name of exactly one is that one", () => {
    const m = mirror([s("a", "Update tests"), s("b", "Update tests again"), s("c", "Update texts")]);
    expect(ids(m.find("update tests"))).toEqual(["a"]);
    expect(ids(mirror([s("a", "Billing"), s("b", "Billing")]).find("billing"))).toEqual(["a", "b"]);
  });
  test("numbers are never forgiven", () => {
    expect(ids(mirror([s("a", "Issue 12345")]).find("issue 12346"))).toEqual([]);
  });
  test("a pronoun alone names nothing, whatever a title says", () => {
    const m = mirror([s("a", "Use your ask-user-question tool to ask me")]);
    expect(ids(m.find("me"))).toEqual([]);
    expect(ids(m.find("it"))).toEqual([]);
    expect(ids(m.find("ask me"))).toEqual(["a"]);
  });
  test("a compound name is found as one word or two", () => {
    const m = mirror([s("a", "Say hello", "shop", "OpenCode")]);
    expect(ids(m.find("open code"))).toEqual(["a"]);
    expect(ids(m.find("opencode"))).toEqual(["a"]);
  });
  test("plain names match by the same rules", () => {
    const projects = ["shop web", "shop api", "Talkative"];
    expect(named("talkative", projects, (p) => p)).toEqual(["Talkative"]);
    expect(named("shop", projects, (p) => p)).toEqual(["shop web", "shop api"]);
    expect(named("docs", projects, (p) => p)).toEqual([]);
  });
});

describe("a strict name", () => {
  const list = [s("a", "Fix the login redirect"), s("b", "Billing"), s("c", "Migrate to Bun", "shop", "Codex"), s("d", "Add user avatars")];
  const strict = (name: string) => ids(mirror(list).strict(name));
  test("the whole title, two words of it in a row, or one before session", () => {
    expect(strict("billing")).toEqual(["b"]);
    expect(strict("the login redirect")).toEqual(["a"]);
    expect(strict("fix login")).toEqual(["a"]);
    expect(strict("migrate to bun")).toEqual(["c"]);
    expect(strict("the login session please")).toEqual(["a"]);
  });
  test("not one word of many, words out of order, a project, a harness or an error", () => {
    for (const name of ["login", "the user", "redirect login", "bun to migrate", "shop", "codex", "the codex session", "bilking", "the session", "it", ""]) {
      expect(strict(name)).toEqual([]);
    }
  });
  test("a number only when it is said as one", () => {
    const m = mirror(list);
    m.listed(list);
    expect(ids(m.strict("number two"))).toEqual(["b"]);
    expect(m.strict("two")).toEqual([]);
  });
});

describe("numbers", () => {
  const [a, b, c] = [s("a", "One thing"), s("b", "Another thing"), s("c", "A third")];

  test("refer to the last list spoken, not to the order now", () => {
    const m = mirror([a, b, c]);
    m.listed([a, b, c]);
    m.update({ t: "sessions", sessions: [c, b, a], focus: null, projects: [], harnesses: [] });
    expect(ids(m.find("number one"))).toEqual(["a"]);
    expect(ids(m.find("three"))).toEqual(["c"]);
  });
  test("mean nothing before a list was spoken, past its end, or for a session that left", () => {
    const m = mirror([a, b]);
    expect(m.find("two")).toEqual([]);
    m.listed([a, b]);
    expect(m.find("three")).toEqual([]);
    m.update({ t: "sessions", sessions: [a], focus: null, projects: [], harnesses: [] });
    expect(m.find("two")).toEqual([]);
  });
});

test("the focused session", () => {
  const m = mirror([s("a", "One"), s("b", "Two")], "b");
  expect(m.focused?.id).toBe("b");
  expect(mirror([s("a", "One")]).focused).toBeUndefined();
});
