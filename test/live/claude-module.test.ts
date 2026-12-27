// What the check against the real Claude Code (test/harness/claude.ts) does not reach: rare moments of its module, with a
// Claude Code that does what a test says.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { http, sleep } from "../../plugins/talkative/bridge/node";
import { register } from "../../plugins/talkative/claude/register";
import { agentSide, cleanUp, cleanups, scratch, until } from "./helpers";

afterEach(cleanUp);

const ID = "live-claude-abc";

/** Claude Code in one terminal. What it is given waits in `submitted`; `takes` is how it takes that in. */
function fakeClaude(takes: (text: string) => Promise<{ drop?: string } | void> = async () => {}) {
  const handlers = new Map<string, (($: any, e: any, next: (e: any) => any) => any)[]>();
  register(((event: string, ...rest: any[]) => handlers.set(event, [...(handlers.get(event) ?? []), rest.at(-1)])) as any);
  const [submitted, aborted, notes]: string[][] = [[], [], []];
  let session = "abc";
  const $ = {
    env: { get: async (name: string) => process.env[name] },
    fs: { read: async (path: string) => readFileSync(path, "utf8") },
    http: { fetch: (url: string, init: any) => http(url, init) },
    clock: { sleep, after: (ms: number, then: () => void) => void setTimeout(then, ms) },
    session: { id: async () => session, cwd: async () => "/nowhere/shop", messages: async () => [], append: async (o: any) => void notes.push(o.message.content[0].text) },
    prompt: { submit: (o: { text: string }) => (submitted.push(o.text), takes(o.text)) },
    turn: { abort: async (o: { turnId: string }) => void aborted.push(o.turnId) },
    tool: { call: async () => {} }, command: { register: async () => {} },
  };
  const emit = async (event: string, e: object = {}): Promise<void> => {
    for (const h of handlers.get(event) ?? []) await h($, e, async () => {});
  };
  // or it would find the next test's agent side: the module has one session, and keeps it
  cleanups.push(() => void emit("session.end", { reason: "exit" }));
  return {
    emit, submitted, aborted, notes,
    starts: (more: object = {}) => emit("session.start", { isInteractive: true, surface: "terminal", ...more }),
    clears: async (next: string) => {
      const over = emit("session.end", { reason: "clear" });
      session = next;
      await over;
    },
    begins: (turnId: string, text: string) => emit("turn.start", { turnId, text }),
    /** One step of a turn: what the model says, and how many commands it wants to run. */
    async step(turnId: string, text: string, commands = 0) {
      const toolUses = Array.from({ length: commands }, () => ({ name: "Bash", input: { command: "make" } }));
      const all = handlers.get("turn.step")![0]!($, { turnId, index: 0, model: "scripted" }, async function* () {
        yield { kind: "text", index: 0, text };
        yield { kind: "stop" };
        return { toolUses };
      });
      while (!(await all.next()).done);
    },
    commandEnds: () => emit("session.append", { message: { content: [{ type: "tool_result" }] } }),
    completes: (turnId: string, reason = "answer") => emit("turn.complete", { turnId, reason }),
  };
}

async function linked(takes?: Parameters<typeof fakeClaude>[0]) {
  const a = agentSide(scratch());
  const claude = fakeClaude(takes);
  await claude.starts();
  await a.focused(ID);
  const say = (id: string, text: string) => a.c.turn(id, text, "normal", ID);
  const given = async (text: string) => {
    await until(() => claude.submitted.some((s) => s.startsWith(text)));
    return claude.submitted.findLast((s) => s.startsWith(text))!;
  };
  return {
    a, claude, say, given,
    /** The owner's words begin a turn. */
    async begun(id: string, turnId: string, text: string) {
      const before = claude.submitted.length;
      say(id, text);
      await until(() => claude.submitted.length > before);
      await claude.begins(turnId, await given(text));
      await until(() => a.all("turnStart").some((t) => t.turnId === id));
    },
  };
}

test("only a session somebody sits at is linked", async () => {
  const a = agentSide(scratch());
  const claude = fakeClaude();
  await claude.starts({ isInteractive: false });
  await claude.starts({ surface: "sdk" });
  process.env.TALKATIVE_LIVE = "off";
  await claude.starts();
  await sleep(60);
  delete process.env.TALKATIVE_LIVE;
  expect(a.last("sessions")?.sessions ?? []).toEqual([]);
});

test("words from the phone begin a turn, and its reply and commands are told", async () => {
  const { a, claude, begun } = await linked();
  await begun("o-1", "t1", "run the tests");
  await claude.step("t1", "Let me see.", 1);
  await claude.commandEnds();
  await claude.completes("t1");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")!.ok).toBe(true);
  expect(a.text("o-1")).toBe("Let me see.");
  expect(a.all("tool").map((t) => t.summary)).toContain("Run: make");
  expect(a.last("sessions").sessions[0]).toMatchObject({ title: "run the tests", harness: "Claude", state: "idle" });
});

test("words for a running turn wait until its last command of this step has ended", async () => {
  const { a, claude, say, given, begun } = await linked();
  await begun("o-1", "t1", "run the tests");
  await claude.step("t1", "Both at once.", 2);
  say("o-2", "and the docs");
  await sleep(50);
  await claude.commandEnds();
  expect(claude.submitted).toHaveLength(1);
  await claude.commandEnds();
  await given("and the docs");
  await claude.step("t1", " The docs too.");
  await claude.completes("t1");
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")!.ok).toBe(true);
  expect(a.text("o-2")).toContain("The docs too.");
});

test("a stop ends the turn and takes back the words that wait, and the agent is told not to go on", async () => {
  const { a, claude, say, begun } = await linked();
  await begun("o-1", "t1", "delete the branch");
  await claude.step("t1", "Deleting.", 1);
  say("o-2", "and push it");
  await sleep(50);
  a.c.interrupt();
  await until(() => claude.notes.length === 1);
  expect(claude.aborted).toEqual(["t1"]);
  expect(claude.notes[0]).toStartWith('The user stopped this request: "delete the branch". Do not act on it');
  await claude.commandEnds();
  await claude.completes("t1", "aborted");
  await until(() => !!a.ended("o-1") && !!a.ended("o-2"));
  await sleep(60);
  expect(claude.submitted).toHaveLength(1);
});

test("words that were stopped on their way into a turn count when they are said again", async () => {
  let arrive = () => {};
  const { a, claude, say, given, begun } = await linked((text) => (text.startsWith("yes") && claude.submitted.length === 2 ? new Promise((resolve) => (arrive = resolve)) : Promise.resolve()));
  await begun("o-1", "t1", "run the tests");
  await claude.step("t1", "Running.", 1);
  say("o-2", "yes, go on");
  await sleep(50);
  await claude.commandEnds();
  await given("yes, go on");
  // the stop comes while Claude Code takes them in
  a.c.interrupt();
  await until(() => claude.aborted.length === 1);
  arrive();
  await claude.completes("t1", "aborted");
  await until(() => !!a.ended("o-2"));
  await begun("o-3", "t2", "yes, go on");
  await claude.step("t2", "Going on.");
  await claude.completes("t2");
  await until(() => !!a.ended("o-3"));
  expect(a.ended("o-3")!.ok).toBe(true);
  expect(a.text("o-3")).toBe("Going on.");
  expect(claude.aborted).toEqual(["t1"]);
});

test("words that Claude Code does not take are refused with its reason", async () => {
  const { a, say } = await linked(async () => ({ drop: "a hook has sent input since" }));
  say("o-1", "go on");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")!.error).toContain("until somebody types there");
});

test("after a clear the terminal goes on with another conversation, and words for the old one stay out of it", async () => {
  const { a, claude, say, begun } = await linked();
  await begun("o-1", "t1", "run the tests");
  say("o-2", "and the docs");
  await sleep(50);
  await claude.clears("def");
  await until(() => a.last("sessions").sessions.map((s) => s.id).join() === "live-claude-def");
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")!.ok).toBe(false);
  expect(claude.submitted).toEqual([expect.stringMatching(/^run the tests/)]);
});
