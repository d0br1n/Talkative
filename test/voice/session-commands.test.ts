import { describe, expect, test } from "bun:test";
import type { SessionInfo } from "../../src/shared/link.js";
import { choose, matchSessionCommand } from "../../src/voice/session-commands.js";
import { Sessions } from "../../src/voice/sessions.js";

const s = (id: string, title: string, project = "shop", harness = "Claude"): SessionInfo =>
  ({ id, title, project, harness, state: "idle", followed: false });

const LIST = [
  s("login", "Fix the login redirect"), s("notes", "Write release notes", "docs", "Codex"), s("tests", "Fix flaky checkout tests"),
  s("bun", "Migrate to Bun", "tools"),
];
function mirror() {
  const m = new Sessions();
  m.update({
    t: "sessions", sessions: LIST, focus: "login",
    projects: ["shop web", "shop api", "docs", "Play with Fire"], harnesses: ["Claude", "Codex"],
  });
  return m;
}
const match = (said: string, m = mirror()) => matchSessionCommand(said, m);

describe("the list and who", () => {
  test("whole utterances only", () => {
    for (const said of ["What's running?", "list sessions", "Which sessions?", "Who needs me?"]) expect(match(said)).toEqual({ do: "list" });
    for (const said of ["Who am I talking to?", "Which session is this?"]) expect(match(said)).toEqual({ do: "who" });
    for (const said of ["what's running in CI", "please list sessions of the user", "who needs me to review", "constructor"]) expect(match(said)).toBeNull();
  });
});

describe("switch to, talk to", () => {
  test("a misheard switch counts only when a session's name follows", () => {
    expect(match("Twitch to release notes.")).toEqual({ do: "focus", id: "notes" });
    expect(match("Which to release notes?")).toEqual({ do: "focus", id: "notes" });
    for (const said of ["Which to choose?", "twitch to the left", "which tests failed", "Which to write?", "which to fix"]) expect(match(said)).toBeNull();
  });
  test("one match", () => {
    expect(match("Switch to the login session.")).toEqual({ do: "focus", id: "login" });
    expect(match("talk to codex")).toEqual({ do: "focus", id: "notes" });
    expect(match("switch to the release notes session in docs please")).toEqual({ do: "focus", id: "notes" });
  });
  test("several matches are for the owner to settle", () => {
    expect(match("switch to fix")).toEqual({ do: "choose", among: [LIST[0]!, LIST[2]!] });
  });
  test("no match: up to four words after the verb is a name nobody has", () => {
    expect(match("switch to billing")).toEqual({ do: "unknown" });
    expect(match("switch to the staging branch now")).toEqual({ do: "unknown" });
    expect(match("switch to")).toEqual({ do: "unknown" });
  });
  test("no match and five words or more: an instruction for the agent", () => {
    expect(match("switch to the staging branch and rerun the tests")).toBeNull();
    expect(match("talk to the user about the bug")).toBeNull();
  });
  test("a number from the last list spoken", () => {
    const m = mirror();
    expect(match("switch to number two", m)).toEqual({ do: "unknown" });
    m.listed([LIST[2]!, LIST[1]!]);
    expect(match("switch to number two", m)).toEqual({ do: "focus", id: "notes" });
    expect(match("talk to 1", m)).toEqual({ do: "focus", id: "tests" });
  });
  test("must start the utterance", () => {
    expect(match("then switch to codex")).toBeNull();
    expect(match("two")).toBeNull();
  });
});

describe("tell, ask", () => {
  test("an exact and unique name gets the rest, as it was said", () => {
    expect(match("Tell the login session to run the tests, then push.")).toEqual({ do: "focus", id: "login", then: "run the tests, then push." });
    expect(match("ask release notes to add a Heading")).toEqual({ do: "focus", id: "notes", then: "add a Heading" });
  });
  test("one word of a longer title, a project or a harness is no name there", () => {
    for (const said of ["Tell the login to wait", "tell checkout to add the menu to the page header", "ask Codex to review it", "tell docs to wait"]) expect(match(said)).toBeNull();
  });
  test("a name several have is for the owner to settle, and the words are kept", () => {
    const m = mirror();
    const twins = [s("a", "Billing"), s("b", "Billing")];
    m.update({ t: "sessions", sessions: twins, focus: null, projects: [], harnesses: [] });
    expect(match("tell billing to run the tests", m)).toEqual({ do: "choose", among: twins, then: "run the tests" });
  });
  test("a small error, several matches or none is an ordinary turn", () => {
    expect(match("tell the logan session to run the tests")).toBeNull();
    expect(match("tell fix to run the tests")).toBeNull();
    expect(match("ask the user to confirm")).toBeNull();
    expect(match("tell me to stop when it breaks")).toBeNull();
    expect(match("tell login about it")).toBeNull();
    expect(match("tell login to")).toBeNull();
  });
  test("a name may hold a `to` of its own", () => {
    expect(match("tell migrate to bun to run the tests")).toEqual({ do: "focus", id: "bun", then: "run the tests" });
    expect(match("tell release notes to ask login to wait")).toEqual({ do: "focus", id: "notes", then: "ask login to wait" });
    // the words of the title, but not its name
    expect(match("tell bun to migrate to the new version")).toBeNull();
    expect(match("tell the bun session to migrate to the new version")).toEqual({ do: "focus", id: "bun", then: "migrate to the new version" });
  });
  test("a number only when it is said as one", () => {
    const m = mirror();
    m.listed(LIST);
    expect(match("tell number two to add a heading", m)).toEqual({ do: "focus", id: "notes", then: "add a heading" });
    expect(match("ask two to three people", m)).toBeNull();
  });
});

describe("new session", () => {
  test("alone, in a project, with a harness, both ways round", () => {
    expect(match("New session.")).toEqual({ do: "new" });
    expect(match("new session in docs")).toEqual({ do: "new", project: "docs" });
    expect(match("new session with codex")).toEqual({ do: "new", harness: "Codex" });
    expect(match("new session in the shop api project with codex")).toEqual({ do: "new", project: "shop api", harness: "Codex" });
    expect(match("new session with claude in docs")).toEqual({ do: "new", project: "docs", harness: "Claude" });
  });
  test("a project's own `with` is part of its name", () => {
    expect(match("new session in play with fire")).toEqual({ do: "new", project: "Play with Fire" });
    expect(match("new session in play with fire with codex")).toEqual({ do: "new", project: "Play with Fire", harness: "Codex" });
  });
  test("several or none: said so, never guessed", () => {
    expect(match("new session in shop")).toEqual({ do: "which", kind: "project", names: ["shop web", "shop api"], place: { project: "shop" } });
    expect(match("new session in billing")).toEqual({ do: "which", kind: "project", names: [], place: { project: "billing" } });
    expect(match("new session in docs with gemini")).toEqual({ do: "which", kind: "harness", names: [], place: { project: "docs", harness: "gemini" } });
    expect(match("new session in the billing project with codex")).toMatchObject({ do: "which", kind: "project", names: [] });
  });
  test("a project whose name begins another's is taken when it is the whole name", () => {
    const m = mirror();
    m.projects = ["shop", "shop api"];
    expect(match("new session in shop", m)).toEqual({ do: "new", project: "shop" });
    expect(match("new session in the shop project", m)).toEqual({ do: "new", project: "shop" });
    expect(match("new session in shop api", m)).toEqual({ do: "new", project: "shop api" });
  });
  test("anything else after it is for the agent", () => {
    expect(match("new session tokens should expire sooner")).toBeNull();
    expect(match("New session in the browser drops the cookie, please fix that")).toBeNull();
    expect(match("new session with no cookie gives a 500")).toBeNull();
  });
});

describe("answering which one", () => {
  const among = [LIST[2]!, LIST[0]!, LIST[1]!];
  test("a session: its number among those offered, or a name that fits one of them", () => {
    expect(choose("Number two.", { among }, mirror())).toEqual({ do: "focus", id: "login" });
    expect(choose("three", { among, then: "run it" }, mirror())).toEqual({ do: "focus", id: "notes", then: "run it" });
    expect(choose("the flaky one, checkout", { among }, mirror())).toBeNull();
    expect(choose("checkout tests", { among }, mirror())).toEqual({ do: "focus", id: "tests" });
    for (const said of ["four", "fix", "bun", "run the tests"]) expect(choose(said, { among }, mirror())).toBeNull();
  });
  test("a project or harness: the other one that was said stays", () => {
    const c = { kind: "project", names: ["shop web", "shop api"], place: { project: "shop", harness: "codex" } } as const;
    expect(choose("shop api", c, mirror())).toEqual({ do: "new", project: "shop api", harness: "Codex" });
    expect(choose("web", c, mirror())).toEqual({ do: "new", project: "shop web", harness: "Codex" });
    expect(choose("shop", c, mirror())).toBeNull();
    expect(choose("docs", c, mirror())).toBeNull();
  });
});
