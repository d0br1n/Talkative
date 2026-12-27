// What the check against the real Pi (test/harness/pi.ts) does not reach: rare moments, with a Pi that does what a test says.
import { afterEach, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, writeFileSync } from "node:fs";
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
  /** what Pi goes on with for each of `sent`, once other extensions let it */
  const taking: ((f: () => unknown) => any)[] = [];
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
    registerCommand: () => {}, sendUserMessage: (text) => { sent.push(text); taking.push(AsyncLocalStorage.snapshot()); }, exec: async () => ({ stdout: "", stderr: "", code: 0 }),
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
    emit, enters, sent, line, ctx, aborts: () => aborts, input: () => input, types: (text: string) => (input = text),
    /** The words of `sent` reach the extensions' input handlers, as `text` if one has rewritten them. */
    arrives: (n: number, text = sent[n]!): Promise<any> => taking[n]!(() => emit("input", { text, source: "extension" })),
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

test("only what Pi itself brings is a command or an edit: another extension's tool is not told as one", async () => {
  const { a, pi, begun } = await linked();
  await begun("o-1", "hello");
  for (const [toolCallId, toolName] of [["1", "run_payroll"], ["2", "create_invoice"], ["3", "bash"]]) await pi.emit("tool_execution_start", { toolCallId, toolName, args: { command: "make" } });
  await until(() => a.all("tool").length > 0);
  expect(a.all("tool").map((t) => t.summary)).toEqual(["Run: make"]);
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

test("a stop that is sent again by itself leaves the words that came since", async () => {
  const { a, pi, say, begun } = await linked();
  await begun("o-1", "work");
  say("o-2", "then this");
  await Bun.sleep(30);
  await a.stopsAgain(ID);
  await pi.settles(true);
  await until(() => pi.sent.length === 2);
  expect(pi.sent[1]!.startsWith("then this")).toBe(true);
  expect(a.ended("o-2")).toBeUndefined();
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
  const { a, pi, words, say, stop } = await takenBack();
  await stop();
  expect(await pi.arrives(1)).toEqual({ action: "handled" });
  await pi.settles(true);
  await until(() => !!a.ended("o-1") && !!a.ended("o-2"));
  // typed at the desk, or said once more, they count
  expect(await pi.emit("input", { text: words, source: "interactive" })).toBeUndefined();
  say("o-3", "then this");
  await until(() => pi.sent.length === 3);
  expect(await pi.arrives(2)).toBeUndefined();
  expect(await pi.begins(words)).toBeUndefined();
  await until(() => a.all("turnStart").some((t) => t.turnId === "o-3"));
});

test("words that another extension rewrote are known again", async () => {
  const { a, pi, stop } = await takenBack();
  expect(await pi.arrives(1, "[10:32] THEN THIS")).toBeUndefined();
  pi.line.push("[10:32] THEN THIS");
  await stop();
  expect(pi.input()).toBe("");
  expect(JSON.stringify(await pi.enters("[10:32] THEN THIS"))).toContain("took this message back");
  await pi.settles(true);
  await until(() => !!a.ended("o-2"));
});

test("words that Pi had already taken out of its line at the stop are kept out of the conversation", async () => {
  const { pi, words, stop } = await takenBack();
  pi.line.push(words);
  await stop();
  expect(pi.input()).toBe("");
  expect(JSON.stringify(await pi.enters(words))).not.toContain("then this");
  // and only they
  expect(await pi.enters("typed at the desk")).toBeUndefined();
});

test("words that end like some that were taken back are not taken for them", async () => {
  const { a, pi, say, stop } = await takenBack();
  await stop();
  await pi.settles(true);
  say("o-3", "and then this"); // it ends in "then this", with all that follows
  await until(() => pi.sent.length === 3);
  const before = pi.aborts();
  expect(await pi.arrives(2)).toBeUndefined();
  expect(await pi.begins(pi.sent[2]!)).toBeUndefined();
  expect(pi.aborts()).toBe(before);
  await until(() => a.all("turnStart").some((t) => t.turnId === "o-3"));
});

test("what a run began with does not hold back the words after it", async () => {
  const { a, pi, begun, say } = await linked();
  await begun("o-1", "work");
  expect(await pi.arrives(0)).toBeUndefined();
  a.c.interrupt();
  await until(() => pi.aborts() > 0);
  await pi.settles(true);
  say("o-2", "go on");
  await until(() => pi.sent.length === 2);
  // Pi was still telling its extensions of the end: it goes on from there, not from where the words were given
  expect(await pi.arrives(0, pi.sent[1])).toBeUndefined();
  expect(await pi.begins(pi.sent[1]!)).toBeUndefined();
  await until(() => a.all("turnStart").some((t) => t.turnId === "o-2"));
});

test("a stop at the desk takes them out of the input box, and leaves what was typed there", async () => {
  const { a, pi, words } = await takenBack();
  pi.types("half a sentence");
  pi.line.push(words);
  pi.ctx.abort();
  expect(pi.input()).toContain("then this");
  expect(JSON.stringify(await pi.enters(words))).not.toContain("then this");
  await pi.settles(true);
  expect(pi.input()).toBe("half a sentence");
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")).toMatchObject({ ok: false, error: "the agent was stopped at its terminal" });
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
  const { a, pi } = await takenBack();
  pi.ctx.abort();
  await pi.settles(true);
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")!.ok).toBe(false);
  expect(await pi.arrives(1)).toEqual({ action: "handled" });
});

test("words on their way in when the session is left enter nothing after it", async () => {
  for (const reason of ["new", "reload"]) {
    const { a, pi, say } = await linked();
    say("o-1", "hello");
    await until(() => pi.sent.length === 1);
    await pi.emit("session_shutdown", { reason });
    if (reason === "reload") await fakePi().emit("session_start", { reason });
    await until(() => !!a.ended("o-1"));
    if (reason === "reload") expect(a.ended("o-1")).toMatchObject({ ok: false, error: "the session's terminal restarted" });
    expect(await pi.arrives(0)).toEqual({ action: "handled" });
    cleanUp();
  }
});

test("a command without words is not handed to Pi, which would show an error for it", async () => {
  let polls = 0;
  const side = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: (req) => (req.method === "POST" ? Response.json({ ok: true }) : ++polls === 1 ? Response.json({ commands: [{ n: 1, t: "say" }, { n: 2, t: "nothing" }] }) : new Promise<Response>(() => {})),
  });
  cleanups.push(() => void side.stop(true));
  writeFileSync(join(scratch(), "live.json"), JSON.stringify({ v: 1, url: `http://127.0.0.1:${side.port}`, token: "x" }));
  const pi = fakePi();
  await pi.emit("session_start", { reason: "startup" });
  await until(() => polls > 1);
  await Bun.sleep(30);
  expect(pi.sent.length).toBe(0); // [undefined] would equal []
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
