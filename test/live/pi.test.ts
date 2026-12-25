// What the check against the real Pi (test/harness/pi.ts) does not reach: rare moments, with a Pi that does what a test says.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import repository from "../../package.json";
import talkative, { type Context, type Pi } from "../../plugins/talkative/pi/index";
import { agentSide, cleanUp, cleanups, scratch, until } from "./helpers";

afterEach(cleanUp);

const ID = "live-pi-7";
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text: string, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason });

/** One session of Pi. `line`: the words in its own queue, which it moves to the input box when it stops. */
function fakePi(o: { mode?: string; branch?: { type: string; message?: ReturnType<typeof user> }[] } = {}) {
  const handlers = new Map<string, ((e: any, c: Context) => unknown)[]>();
  const [sent, line, notes]: string[][] = [[], [], []];
  let [idle, input, aborts] = [true, "", 0];
  let stop = new AbortController();
  const ctx: Context = {
    mode: o.mode ?? "tui", cwd: "/nowhere/shop", model: { id: "scripted" },
    sessionManager: { getSessionId: () => "7", getSessionName: () => undefined, getBranch: () => o.branch ?? [] },
    ui: { notify: (text) => notes.push(text), getEditorText: () => input, setEditorText: (text) => (input = text) },
    get signal() { return idle ? undefined : stop.signal; },
    isIdle: () => idle, hasPendingMessages: () => line.length > 0,
    abort: () => {
      aborts++;
      stop.abort();
      input = [...line.splice(0), input].filter(Boolean).join("\n\n");
    },
  };
  const api: Pi = {
    on: (event, h) => handlers.set(event, [...(handlers.get(event) ?? []), h]),
    registerCommand: () => {}, sendUserMessage: (text) => sent.push(text), exec: async () => ({ stdout: "", stderr: "", code: 0 }),
  };
  talkative(api);
  const emit = async (type: string, e: object = {}): Promise<any> => {
    let result: unknown;
    for (const h of handlers.get(type) ?? []) result = (await h({ type, ...e }, ctx)) ?? result;
    return result;
  };
  // or it would find the next test's agent side
  cleanups.push(() => void emit("session_shutdown", { reason: "quit" }));
  const enters = async (text: string) => {
    await emit("message_start", { message: user(text) });
    return await emit("message_end", { message: user(text) });
  };
  return {
    emit, enters, sent, line, ctx, aborts: () => aborts, input: () => input,
    async begins(prompt: string) {
      [idle, stop] = [false, new AbortController()];
      await emit("before_agent_start", { prompt });
      await emit("agent_start");
      return await enters(prompt);
    },
    async settles(aborted = false) {
      idle = true;
      await emit("agent_settled", { aborted });
    },
  };
}

async function linked(o?: Parameters<typeof fakePi>[0]) {
  const a = agentSide(scratch());
  const pi = fakePi(o);
  await pi.emit("session_start", { reason: "startup" });
  await a.focused(ID);
  const say = (id: string, text: string) => a.c.turn(id, text, "normal", ID);
  const begun = async (id: string, text: string) => {
    say(id, text);
    await until(() => pi.sent.some((s) => s.startsWith(text)));
    await pi.begins(pi.sent.at(-1)!);
    await until(() => a.all("turnStart").some((t) => t.turnId === id));
  };
  return { a, pi, say, begun };
}

test("only a session somebody sits at is linked", async () => {
  const a = agentSide(scratch());
  for (const mode of ["print", "json", "rpc"]) await fakePi({ mode }).emit("session_start");
  process.env.TALKATIVE_LIVE = "off";
  await fakePi().emit("session_start");
  delete process.env.TALKATIVE_LIVE;
  await Bun.sleep(60);
  expect(a.last("sessions")?.sessions ?? []).toEqual([]);
});

test("what Pi loads from the repository is there", () => {
  expect(repository.pi).toEqual({ extensions: ["./plugins/talkative/pi/index.ts"], skills: ["./plugins/talkative/skills"] });
  for (const path of Object.values(repository.pi).flat()) expect(existsSync(join(import.meta.dir, "..", "..", path))).toBe(true);
});

test("installed twice, it links the session once", async () => {
  const { a } = await linked();
  const twin = fakePi();
  await twin.emit("session_start", { reason: "startup" });
  await Bun.sleep(60);
  await twin.emit("session_shutdown", { reason: "quit" });
  await Bun.sleep(60);
  expect(a.last("sessions").sessions.map((s) => s.id)).toEqual([ID]);
});

test("a skill the owner called names the session by what they typed", async () => {
  const text = '<skill name="setup" location="/x/SKILL.md">\nReferences are relative to /x.\n\n# Set up\n</skill>\n\non my laptop';
  const { a } = await linked({ branch: [{ type: "model_change" }, { type: "message", message: user(text) }] });
  expect(a.last("sessions").sessions[0]!.title).toBe("/skill:setup");
});

test("a reply that comes whole is heard once, and so is one that also came in pieces", async () => {
  const { a, pi, begun } = await linked();
  await begun("o-1", "hello");
  await pi.emit("message_start", { message: assistant("") });
  await pi.emit("message_end", { message: assistant("All at once.") });
  await pi.emit("message_start", { message: assistant("") });
  for (const delta of ["In ", "pieces."]) await pi.emit("message_update", { assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta } });
  await pi.emit("message_update", { assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "In pieces." } });
  await pi.emit("message_end", { message: assistant("In pieces.") });
  await pi.settles();
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("All at once.In pieces.");
});

test("Pi tries again by itself: one turn, which fails with the last reason", async () => {
  const { a, pi, begun } = await linked();
  await begun("o-1", "hello");
  for (const errorMessage of ["busy", "still busy"]) {
    await pi.emit("agent_start");
    await pi.emit("message_end", { message: { ...assistant("", "error"), errorMessage } });
  }
  await pi.settles();
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")).toMatchObject({ ok: false, error: "still busy" });
  expect(a.all("turnStart").length).toBe(1);
});

test("a stop at the desk is one for the words that wait too, and the owner hears it", async () => {
  const { a, pi, say, begun } = await linked();
  await begun("o-1", "work");
  say("o-2", "then this");
  await Bun.sleep(30);
  pi.ctx.abort();
  // the step whose command was stopped ends like any other
  await pi.emit("turn_end", { outcome: "completed" });
  await pi.settles(true);
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")).toMatchObject({ ok: false, error: "the agent was stopped at its terminal" });
  await Bun.sleep(250);
  expect(pi.sent.length).toBe(1);
});

/** The words are handed to Pi between two steps, and the owner stops it before they are in. */
async function takenBack() {
  const w = await linked();
  await w.begun("o-1", "work");
  w.say("o-2", "then this");
  for (let i = 0; w.pi.sent.length < 2 && i < 200; i++) await Bun.sleep(5).then(() => w.pi.emit("turn_end", { outcome: "completed" }));
  return { ...w, words: w.pi.sent[1]!, stop: async () => (w.a.c.interrupt(), await until(() => w.pi.aborts() > 0)) };
}

test("words taken back on their way in are kept out", async () => {
  const { a, pi, words, stop } = await takenBack();
  await stop();
  expect(await pi.emit("input", { text: words, source: "extension" })).toEqual({ action: "handled" });
  // typed at the desk, or said once more, they count
  expect(await pi.emit("input", { text: words, source: "extension" })).toBeUndefined();
  await pi.settles(true);
  await until(() => !!a.ended("o-1") && !!a.ended("o-2"));
});

test("words taken back do not stay in the input box, and the desk's own do", async () => {
  const { pi, words, stop } = await takenBack();
  pi.line.push("typed at the desk", words);
  await stop();
  expect(pi.input()).toBe("typed at the desk");
});

test("words that come after the stop do not enter the next run", async () => {
  const { pi, words, stop } = await takenBack();
  await stop();
  pi.line.push(words);
  await pi.settles(true);
  expect([pi.line, pi.input()]).toEqual([[], ""]);
});

test("words that begin a run after the stop are stopped, and the model never reads them", async () => {
  const { pi, words, stop, say } = await takenBack();
  await stop();
  await pi.settles(true);
  const before = pi.aborts();
  const entered = await pi.begins(words);
  expect(pi.aborts()).toBe(before + 1);
  expect(JSON.stringify(entered)).not.toContain("then this");
  // what the owner said since the stop goes on
  say("o-3", "do that instead");
  await Bun.sleep(30);
  await pi.settles(true);
  await until(() => pi.sent.at(-1)!.startsWith("do that instead"));
});

test("a stop at the desk catches words on their way in", async () => {
  const { a, pi, words } = await takenBack();
  pi.ctx.abort();
  await pi.settles(true);
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")!.ok).toBe(false);
  expect(await pi.emit("input", { text: words, source: "extension" })).toEqual({ action: "handled" });
});

test("a reload keeps the session, and the end of Pi ends it", async () => {
  const { a, pi } = await linked();
  await pi.emit("session_shutdown", { reason: "reload" });
  const next = fakePi();
  await next.emit("session_start", { reason: "reload" });
  await Bun.sleep(60);
  expect(a.all("sessions").some((m, i, all) => i > 0 && all[i - 1]!.sessions.length > m.sessions.length)).toBe(false);
  await next.emit("session_shutdown", { reason: "quit" });
  await until(() => a.last("sessions").sessions.length === 0);
});
