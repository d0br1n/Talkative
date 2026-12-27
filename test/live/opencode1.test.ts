// What the check against the real OpenCode 1 (test/harness/opencode1.ts) does not reach: rare moments, with a terminal that does what a test says.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import repository from "../../package.json";
import plugin from "../../plugins/talkative/package.json";
import server, { skills, type Config } from "../../plugins/talkative/opencode/server";
import tui, { Working } from "../../plugins/talkative/opencode/tui";
import { newId, type Api } from "../../plugins/talkative/opencode/v1";
import { agentSide, cleanUp, cleanups, scratch, until } from "./helpers";

afterEach(cleanUp);

const S = "ses_1";
const ID = `live-opencode-${S}`;

/** One terminal of OpenCode 1. What the owner says from the phone is in its conversation at once; the rest a test says. */
async function make(o: { refuse?: string; before?: { agent: string; model: object }; url?: string } = {}) {
  const a = agentSide(scratch());
  const handlers = new Map<string, ((e: any) => void)[]>();
  const messages: any[] = o.before ? [{ id: "msg_0", sessionID: S, role: "user", time: { created: 1 }, ...o.before }] : [];
  const parts = new Map<string, any[]>();
  const calls: [string, any][] = [];
  const answers: (() => void)[] = [];
  const questions: any[] = [];
  let [clock, disposed, busy] = [10, async () => {}, false];

  const tell = (type: string, properties: object) => handlers.get(type)?.forEach((h) => h({ id: `evt_${++clock}`, type, properties }));
  const message = (m: any) => {
    const i = messages.findIndex((x) => x.id === m.id);
    const info = { sessionID: S, time: { created: ++clock }, ...messages[i], ...m };
    if (i < 0) messages.push(info);
    else messages[i] = info;
    tell("message.updated", { sessionID: S, info });
  };
  const part = (messageID: string, p: any) => {
    const all = parts.get(messageID) ?? [];
    parts.set(messageID, [...all.filter((x) => x.id !== p.id), p]);
    tell("message.part.updated", { sessionID: S, part: { messageID, sessionID: S, ...p } });
  };
  const status = (type: string) => {
    busy = type !== "idle";
    tell("session.status", { sessionID: S, status: { type } });
  };
  const call = (name: string, answer: (i: any) => object = () => ({})) => async (i: any) => {
    calls.push([name, i]);
    return { data: true, ...answer(i) };
  };
  const api: Api = {
    client: {
      session: {
        async prompt(i) {
          calls.push(["prompt", i]);
          if (o.refuse) return { error: { name: "UnknownError", data: { message: o.refuse } } };
          message({ id: i.messageID, role: "user", agent: i.agent, model: i.model });
          part(i.messageID, { id: newId("prt"), ...i.parts[0]! });
          await new Promise<void>((resolve) => answers.push(resolve));
          return {};
        },
        abort: call("abort"),
        deleteMessage: call("delete", ({ messageID }) => {
          if (busy) return { error: { name: "BusyError" }, response: { status: 400 } };
          messages.splice(messages.findIndex((m) => m.id === messageID), 1);
          tell("message.removed", { sessionID: S, messageID });
          return {};
        }),
        status: async () => ({ data: (busy ? { [S]: { type: "busy" } } : {}) as Record<string, { type: string }> }),
        messages: async () => ({ data: messages.map((info) => ({ info, parts: (parts.get(info.id) ?? []).map((p) => ({ messageID: info.id, sessionID: S, ...p })) })) }),
      },
      part: { delete: call("part.delete"), update: call("mark") },
      permission: { reply: call("permission") },
      question: { reply: call("question"), reject: call("reject") },
      client: { getConfig: () => ({ baseUrl: o.url ?? "http://opencode.internal" }) },
    },
    event: { on: (type, h) => (handlers.set(type, [...(handlers.get(type) ?? []), h]), () => {}) },
    state: {
      session: {
        get: (id) => (id === S ? { id, title: "New session - 2026-12-25T14:25:31.213Z", directory: "/nowhere/shop" } : undefined),
        status: () => ({ type: "idle" }), messages: () => messages, permission: () => [], question: () => questions,
      },
      part: (id) => parts.get(id) ?? [],
    },
    route: { current: { name: "session", params: { sessionID: S } } },
    renderer: { isDestroyed: false, height: 24 },
    keymap: { registerLayer: (l) => calls.push(["layer", l]) },
    theme: { current: { backgroundPanel: "" } },
    ui: { DialogAlert: (x) => x, dialog: { replace() {}, setSize() {} } },
    lifecycle: { onDispose: (end) => (disposed = end) },
  };
  await tui.tui(api);
  cleanups.push(() => void disposed());
  await a.focused(ID);
  const count = (name: string) => calls.filter(([c]) => c === name).length;
  const last = (name: string) => calls.filter(([c]) => c === name).at(-1)?.[1];
  return {
    a, api, tell, message, part, status, calls, answers, questions, count, last, disposed: () => disposed(),
    /** The owner says it; resolves with the message it became. */
    async said(turn: string, text: string): Promise<string> {
      const before = count("prompt");
      a.c.turn(turn, text, "brief");
      await until(() => count("prompt") > before);
      return last("prompt").messageID;
    },
    /** The agent says something and is done with that message. */
    speaks(id: string, parentID: string, text: string, more: object = {}) {
      message({ id, role: "assistant", parentID, ...more });
      part(id, { id: `prt_${id}`, type: "text", text: "" });
      tell("message.part.delta", { sessionID: S, messageID: id, partID: `prt_${id}`, field: "text", delta: text });
      part(id, { id: `prt_${id}`, type: "text", text, time: { end: ++clock } });
      message({ id, time: { created: clock, completed: ++clock } });
    },
  };
}

test("ids are in the order in which they were made, in the form OpenCode gives its own", () => {
  const ids = [newId("msg", 1_798_208_731_245), newId("msg", 1_798_208_731_245), newId("msg", 1_798_208_731_246)];
  expect(ids[0]).toMatch(/^msg_2ad97b86d001[0-9a-f]{14}$/);
  expect([...ids].sort()).toEqual(ids);
});

test("another program's tool is called by its own name, and OpenCode's own by what it does", async () => {
  const { a, tell, part, status, message } = await make();
  status("busy");
  message({ id: "msg_a", role: "assistant" });
  const ask = (id: string, tool: string, input: object, permission: string, patterns: string[]) => {
    part("msg_a", { id: `prt_${id}`, type: "tool", tool, callID: id, state: { status: "running", input } });
    tell("permission.asked", { id: `per_${id}`, sessionID: S, permission, patterns, tool: { messageID: "msg_a", callID: id } });
  };
  ask("1", "opentofu_destroy", { path: "/prod", forever: true }, "opentofu_destroy", ["*"]);
  ask("2", "bash", { command: "cd /tmp && rm -rf x" }, "bash", ["rm -rf x"]);
  await until(() => a.all("approval").length === 2);
  expect(a.all("approval").map((c) => c.summary)).toEqual(["Tool: opentofu_destroy: /prod", "Run: cd /tmp && rm -rf x"]);
  expect(a.all("approval")[0]!.detail).toContain('"forever": true');
});

test("words that OpenCode left lying at the end of a run are said once more, and answered once", async () => {
  const { a, status, speaks, said, answers, count, last } = await make();
  const first = await said("o-1", "hello");
  status("busy");
  speaks("msg_a", first, "Hi.");
  const second = await said("o-2", "and this");
  // the run was past its last look at the conversation
  status("idle");
  answers.splice(0).forEach((f) => f());
  await until(() => count("prompt") === 3);
  expect(last("delete")).toMatchObject({ messageID: second });
  const { messageID, parts } = last("prompt");
  expect(parts[0].text).toStartWith("and this");
  status("busy");
  speaks("msg_b", messageID, "That too.");
  status("idle");
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("That too.");
  expect(a.ended("o-2")!.ok).toBe(true);
});

test("words whose run the terminal did not hear are not said again: what came of them is told", async () => {
  const { a, said, answers, message, part, count } = await make();
  const first = await said("o-1", "push it");
  // it says nothing of a session that it does not call busy
  message({ id: "msg_a", role: "assistant", parentID: first, time: { created: 90, completed: 91 } });
  part("msg_a", { id: "prt_a", type: "text", text: "Pushed.", time: { end: 91 } });
  answers.splice(0).forEach((f) => f());
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("Pushed.");
  expect(count("prompt")).toBe(1);
});

test("words that a new run takes up while it is looked at whether they lie there are left to it", async () => {
  const { a, api, said, answers, status, speaks, count } = await make();
  const first = await said("o-1", "hello");
  status("busy");
  speaks("msg_a", first, "Hi.");
  const second = await said("o-2", "and this");
  status("idle");
  const { messages } = api.client.session;
  let looked = 0;
  api.client.session.messages = async (o) => {
    const then = await messages(o);
    looked++;
    await Bun.sleep(150);
    return then;
  };
  answers.splice(0).forEach((f) => f());
  await until(() => looked === 1);
  status("busy");
  speaks("msg_b", second, "That too.");
  await Bun.sleep(400);
  expect(a.ended("o-2")).toBeUndefined();
  status("idle");
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("That too.");
  expect([count("prompt"), count("delete"), count("part.delete")]).toEqual([2, 0, 0]);
});

test("a stop that comes before the news of the run counts, and what is said after it is for the next one", async () => {
  const { a, said, status, speaks, message, calls, count } = await make();
  const first = await said("o-1", "push it");
  status("busy");
  a.c.interrupt();
  a.c.turn("o-2", "only list it", "brief");
  await until(() => count("abort") === 1);
  message({ id: "msg_a", role: "assistant", parentID: first, error: { name: "MessageAbortedError" }, time: { created: 1, completed: 2 } });
  status("idle");
  await until(() => count("prompt") === 2);
  // nothing had come of it: it is out of the conversation before the next words are in
  expect(calls.map(([c]) => c).filter((c) => /prompt|abort|^delete/.test(c)).slice(0, 4)).toEqual(["prompt", "abort", "delete", "prompt"]);
  status("busy");
  speaks("msg_b", calls.findLast(([c]) => c === "prompt")![1].messageID, "Listing.");
  status("idle");
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("Listing.");
  expect(a.text("o-1")).toBe("");
});

test("what is said after a stop waits until the stopped words are gone, also when OpenCode never completes its message", async () => {
  const { a, api, said, status, speaks, message, calls, count } = await make();
  const first = await said("o-1", "push it");
  // the run has begun, and this terminal has not heard it yet
  const { deleteMessage } = api.client.session;
  let refused = 0;
  api.client.session.deleteMessage = async () => (refused++, { error: { name: "BusyError" }, response: { status: 400 } });
  a.c.interrupt();
  a.c.turn("o-2", "only list it", "brief");
  await until(() => refused > 0);
  api.client.session.deleteMessage = deleteMessage;
  status("busy");
  await until(() => count("abort") === 1);
  // 1.14.49 rests, and leaves the message as it was
  message({ id: "msg_a", role: "assistant", parentID: first });
  status("idle");
  await until(() => count("prompt") === 2);
  expect(api.state.session.messages(S).map((m) => m.id)).not.toContain(first);
  status("busy");
  speaks("msg_b", calls.findLast(([c]) => c === "prompt")![1].messageID, "Listing.");
  status("idle");
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("Listing.");
});

test("a run that begins while the end of the one before is awaited is one of its own", async () => {
  const { a, said, status, speaks, message } = await make();
  const first = await said("o-1", "hello");
  status("busy");
  message({ id: "msg_a", role: "assistant", parentID: first });
  // stopped at the desk, where somebody types on at once
  status("idle");
  message({ id: "msg_2", role: "user" });
  status("busy");
  message({ id: "msg_b", role: "assistant", parentID: "msg_2" });
  await until(() => !!a.ended("o-1"));
  // longer than the end is awaited
  await Bun.sleep(1_200);
  speaks("msg_b", "msg_2", "Typed on.");
  await until(() => a.all("turnStart").length === 2);
  status("idle");
  const { turnId } = a.last("turnStart");
  await until(() => !!a.ended(turnId));
  expect(a.text(turnId)).toBe("Typed on.");
});

test("a second stop takes back what was said since the first, however soon it comes", async () => {
  const { a, api, said, status, speaks, count } = await make();
  const first = await said("o-1", "push it");
  status("busy");
  speaks("msg_a", first, "Pushing.");
  await until(() => a.text("o-1") === "Pushing.");
  let through = () => {};
  api.client.session.abort = () => new Promise((resolve) => (through = () => resolve({})));
  a.c.interrupt();
  a.c.turn("o-2", "delete it", "brief");
  a.c.interrupt();
  await until(() => !!a.ended("o-2"));
  through();
  status("idle");
  await until(() => !!a.ended("o-1"));
  await Bun.sleep(500);
  expect(count("prompt")).toBe(1);
  // the agent is told once that it was stopped
  expect(count("mark")).toBe(1);
});

test("a stop while such words are being said once more keeps them from the agent", async () => {
  const { a, status, speaks, said, answers, count, last, tell } = await make();
  const first = await said("o-1", "hello");
  status("busy");
  speaks("msg_a", first, "Hi.");
  const second = await said("o-2", "push it");
  status("idle");
  await until(() => !!a.ended("o-1"));
  a.c.interrupt();
  answers.splice(0).forEach((f) => f());
  await until(() => !!a.ended("o-2") && count("delete") > 0);
  await Bun.sleep(500);
  expect(count("prompt")).toBe(2);
  expect(last("delete")).toMatchObject({ messageID: second });
  tell("session.idle", { sessionID: S });
});

test("the phone's words go to the agent and the model that are in use", async () => {
  const model = { providerID: "check", modelID: "scripted", variant: "high" };
  const { said, last } = await make({ before: { agent: "plan", model } });
  await said("o-1", "hello");
  expect(last("prompt")).toMatchObject({ agent: "plan", model: { providerID: "check", modelID: "scripted" }, variant: "high" });
});

test("the owner hears why OpenCode refused their words, and why a run failed", async () => {
  const refused = await make({ refuse: "Agent not found" });
  await refused.said("o-1", "hello");
  await until(() => !!refused.a.ended("o-1"));
  expect(refused.a.ended("o-1")).toMatchObject({ ok: false, error: expect.stringContaining("Agent not found") });
  cleanUp();
  const { a, said, status, message, tell } = await make();
  const first = await said("o-2", "hello");
  status("busy");
  message({ id: "msg_a", role: "assistant", parentID: first });
  const error = { name: "APIError", data: { message: "You are out of credit" } };
  tell("session.error", { sessionID: S, error });
  // it says so before it has put its message in order
  status("idle");
  message({ id: "msg_a", error, time: { created: 1, completed: 2 } });
  status("idle");
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")).toMatchObject({ ok: false, error: expect.stringContaining("out of credit") });
  expect(a.all("turnStart").length).toBe(1);
});

test("what OpenCode writes to sum up a long conversation is not read out", async () => {
  const { a, said, status, speaks } = await make();
  const first = await said("o-1", "go on");
  status("busy");
  speaks("msg_a", first, "The user wants everything.", { summary: true });
  speaks("msg_b", "msg_continue", "Going on.");
  status("idle");
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("Going on.");
});

test("each of several questions gets its own answer, and the ones without get none", async () => {
  const { a, tell, questions, last, count } = await make();
  const options = ["Red", "Blue"].map((label) => ({ label }));
  const asked = { id: "que_1", sessionID: S, questions: [{ question: "Which colour?", options }, { question: "Which ones?", options, multiple: true }] };
  questions.push(asked);
  tell("question.asked", asked);
  await until(() => a.all("question").length === 1);
  a.c.turn("o-1", "blue", "brief", ID, "que_1");
  await until(() => count("question") === 1 || a.all("question").length === 2);
  if (!count("question")) a.c.turn("o-2", "red and blue", "brief", ID, a.last("question").id);
  await until(() => count("question") === 1);
  expect(last("question")).toMatchObject({ requestID: "que_1" });
  expect(last("question").answers[0]).toEqual(["Blue"]);
  expect(last("question").answers.length).toBe(2);
});

test("a run that ended while the terminal had lost its server is told to its end", async () => {
  const { a, said, status, message, part, api, tell } = await make({ url: "http://127.0.0.1:4096" });
  const first = await said("o-1", "hello");
  status("busy");
  message({ id: "msg_a", role: "assistant", parentID: first });
  part("msg_a", { id: "prt_a", type: "text", text: "" });
  tell("message.part.delta", { sessionID: S, messageID: "msg_a", partID: "prt_a", field: "text", delta: "Half a " });
  await until(() => a.text("o-1") === "Half a ");
  api.client.session.status = async () => ({ data: {} });
  api.client.session.messages = async () => ({
    data: [{ info: { id: "msg_a", sessionID: S, role: "assistant", parentID: first, time: { created: 1, completed: 2 } }, parts: [{ id: "prt_a", messageID: "msg_a", sessionID: S, type: "text", text: "Half a sentence.", time: { end: 2 } }] }],
  });
  tell("server.connected", {});
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("Half a sentence.");
});

test("pieces that were missed while the terminal had lost its server come once, and in their place", async () => {
  const { a, said, status, message, part, tell } = await make({ url: "http://127.0.0.1:4096" });
  const first = await said("o-1", "hello");
  status("busy");
  message({ id: "msg_a", role: "assistant", parentID: first });
  part("msg_a", { id: "prt_a", type: "text", text: "" });
  const piece = (delta: string) => tell("message.part.delta", { sessionID: S, messageID: "msg_a", partID: "prt_a", field: "text", delta });
  piece("One ");
  await until(() => a.text("o-1") === "One ");
  // "two " is lost
  tell("server.connected", {});
  piece("three ");
  part("msg_a", { id: "prt_a", type: "text", text: "One two three four.", time: { end: 20 } });
  message({ id: "msg_a", time: { created: 10, completed: 21 } });
  status("idle");
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("One two three four.");
});

test("where OpenCode does not tell that its server was lost, the end of a reply is still said once", async () => {
  const { a, said, status, message, part, tell } = await make({ url: "http://127.0.0.1:4096" });
  const first = await said("o-1", "hello");
  status("busy");
  message({ id: "msg_a", role: "assistant", parentID: first });
  part("msg_a", { id: "prt_a", type: "text", text: "" });
  for (const delta of ["One ", "four ", "five."]) tell("message.part.delta", { sessionID: S, messageID: "msg_a", partID: "prt_a", field: "text", delta });
  part("msg_a", { id: "prt_a", type: "text", text: "One two three four five.", time: { end: 20 } });
  message({ id: "msg_a", time: { created: 10, completed: 21 } });
  status("idle");
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("One four five.");
});

test("a run that began while the server was lost is told from its first word", async () => {
  const { a, api, tell, calls } = await make({ url: "http://127.0.0.1:4096" });
  let id = "";
  const text = { id: "prt_a", messageID: "msg_a", sessionID: S, type: "text", text: "" };
  api.client.session.prompt = async (i) => {
    calls.push(["prompt", i]);
    id = i.messageID;
    throw new Error("ECONNRESET");
  };
  api.client.session.status = async () => ({ data: { [S]: { type: "busy" } } });
  api.client.session.messages = async () => ({ data: [
    { info: { id, sessionID: S, role: "user", time: { created: 10 } }, parts: [] },
    { info: { id: "msg_a", sessionID: S, role: "assistant", parentID: id, time: { created: 11 } }, parts: [text] },
  ] });
  a.c.turn("o-1", "hello", "brief");
  await until(() => !!id);
  tell("server.connected", {});
  await Bun.sleep(100);
  // what came before is lost
  tell("message.part.delta", { sessionID: S, messageID: "msg_a", partID: "prt_a", field: "text", delta: "three." });
  tell("message.part.updated", { sessionID: S, part: { ...text, text: "One two three.", time: { end: 20 } } });
  tell("message.updated", { sessionID: S, info: { id: "msg_a", sessionID: S, role: "assistant", parentID: id, time: { created: 11, completed: 21 } } });
  tell("session.status", { sessionID: S, status: { type: "idle" } });
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("One two three.");
  expect(a.ended("o-1")!.ok).toBe(true);
  expect(a.all("turnStart").length).toBe(1);
});

test("a text that is met in the middle is told whole at its end", async () => {
  const { a, said, status, message, part, tell } = await make();
  const first = await said("o-1", "hello");
  status("busy");
  message({ id: "msg_a", role: "assistant", parentID: first });
  part("msg_a", { id: "prt_a", type: "text", text: "One " });
  tell("message.part.delta", { sessionID: S, messageID: "msg_a", partID: "prt_a", field: "text", delta: "two " });
  part("msg_a", { id: "prt_a", type: "text", text: "One two three.", time: { end: 20 } });
  message({ id: "msg_a", time: { created: 10, completed: 21 } });
  status("idle");
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("One two three.");
});

test("words that had arrived when the connection broke are not called refused, and not said again", async () => {
  const { a, api, count, calls } = await make({ url: "http://127.0.0.1:4096" });
  let there: any[] = [];
  api.client.session.prompt = async (i) => {
    calls.push(["prompt", i]);
    there = [
      { info: { id: i.messageID, sessionID: S, role: "user", time: { created: 10 } }, parts: [] },
      { info: { id: "msg_a", sessionID: S, role: "assistant", parentID: i.messageID, time: { created: 11, completed: 12 } }, parts: [{ id: "prt_a", messageID: "msg_a", sessionID: S, type: "text", text: "Pushed.", time: { end: 12 } }] },
    ];
    throw new Error("ECONNRESET");
  };
  api.client.session.messages = async () => ({ data: there });
  a.c.turn("o-1", "push it", "brief");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")!.ok).toBe(true);
  expect(a.text("o-1")).toBe("Pushed.");
  // and the next words are not kept waiting by these
  a.c.turn("o-2", "and this", "brief");
  await until(() => count("prompt") === 2);
});

test("a terminal that only opens a session waits for the one that works in it, if that is still there", () => {
  const dir = scratch();
  // process 1 is always there, and no process has the last one
  const [mine, other, dead] = [new Working("opencode-x"), new Working("opencode-x", 1), new Working("opencode-x", 2 ** 30)];
  other.is(true);
  // no file, and no folder, where Talkative is not set up
  expect(existsSync(join(dir, "open"))).toBe(false);
  other.is(false);
  writeFileSync(join(dir, "live.json"), "{}");
  expect(mine.take()).toBe(true);
  other.is(true);
  expect(mine.take()).toBe(false);
  // somebody types here
  mine.is(true);
  expect(mine.take()).toBe(true);
  mine.is(false);
  other.is(false);
  expect(mine.take()).toBe(true);
  dead.is(true);
  expect(mine.take()).toBe(true);
});

test("the phone hears at once that the terminal was closed, and nothing brings it back", async () => {
  const { a, api, disposed } = await make({ url: "http://127.0.0.1:4096" });
  // the answer to these words comes after the end
  let broke!: () => void;
  let looked = false;
  api.client.session.prompt = () => new Promise((_, no) => (broke = () => no(new Error("ECONNRESET"))));
  api.client.session.messages = async () => {
    looked = true;
    return { data: [] };
  };
  a.c.turn("o-1", "push it", "brief");
  await until(() => !!broke);
  await disposed();
  await until(() => !a.last("sessions").sessions.length);
  broke();
  await until(() => looked);
  await Bun.sleep(400);
  expect(a.last("sessions").sessions).toEqual([]);
});

test("both versions find the same files, from the repository and from the plugin's folder", () => {
  const root = join(import.meta.dir, "../..");
  for (const [name, path] of Object.entries(plugin.exports)) {
    const there = repository.exports[name as keyof typeof plugin.exports];
    expect(join(root, there)).toBe(join(root, "plugins/talkative", path));
    expect(existsSync(join(root, there))).toBe(true);
  }
  // with one of these version 1 would want to build the repository before it installs it, and fail
  expect(Object.keys(repository.scripts).filter((k) => /^(prepare|prepack|build|preinstall|install|postinstall)$/.test(k))).toEqual([]);
  // version 1 refuses a file that offers both halves
  expect(Object.keys(server).sort()).toEqual(["id", "server", "setup"]);
  expect(Object.keys(tui).sort()).toEqual(["id", "setup", "tui"]);
});

test("a file that the owner's computer leaves among the skills does not cost them", () => {
  const dir = scratch();
  mkdirSync(join(dir, "one"));
  writeFileSync(join(dir, "one", "SKILL.md"), "---\nname: one\ndescription: The first\n---\n\n# One\n");
  writeFileSync(join(dir, ".DS_Store"), "");
  mkdirSync(join(dir, "empty"));
  expect(skills(dir).map((s) => s.id)).toEqual(["one"]);
});

test("version 1 gets the skills and the commands, and keeps what the owner has set", async () => {
  const config: Config = { skills: { paths: ["/mine"] }, command: { "talkative-status": { template: "my own" } } };
  await (await server.server()).config(config);
  expect(config.skills!.paths!.length).toBe(2);
  expect(existsSync(join(config.skills!.paths![1]!, "talkative-pair", "SKILL.md"))).toBe(true);
  expect(config.command!["talkative-status"]!.template).toBe("my own");
  const { template } = config.command!["talkative-setup"]!;
  expect(template).toStartWith("Set up Talkative on this computer.\n\n# Set up Talkative");
  expect(template).toMatch(/Base directory for this skill: \/.*talkative-setup$/);
  // a skill that is called as a command: it would run what stands after such a mark, and put in what follows such a sign
  for (const s of skills()) expect(s.content).not.toMatch(/!`|\$\d|\$ARGUMENTS/);
});
