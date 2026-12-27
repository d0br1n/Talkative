// What the check against the real Qwen Code (test/harness/qwen.ts) does not reach: how its files are read, when
// `qwen` links a session at all, and rare moments, with files that say what a test wants.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { groupsOf, link, marked } from "../../plugins/talkative/qwen/bridge";
import { agentSide, cleanUp, cleanups, scratch, until } from "./helpers";

afterEach(cleanUp);

const ROOT = join(import.meta.dir, "..", "..");
const PLUGIN = join(ROOT, "plugins", "talkative");
const ID = "live-qwen-7";
/** the process of Qwen Code, and of one that the agent runs */
const [OURS, NESTED] = [41, 42];
const STOPPED = { ok: false, error: "the agent was stopped at its terminal" };
const NOT_TAKEN = { ok: false, error: "Qwen Code didn't take it. Something may be open in its terminal, or it is in shell mode" };
const NOTE = "\n\n[a note for the agent]";

/** One session of Qwen Code: what it writes, and what it has been given. `hooks`: they work, as they should. */
async function linked(o: { start?: object; takeMs?: number; hooks?: boolean } = {}) {
  const home = scratch();
  const a = agentSide(home);
  const dir = join(home, "files");
  mkdirSync(dir);
  for (const f of ["out.jsonl", "in.jsonl", "hooks.jsonl"]) writeFileSync(join(dir, f), "");
  const it = link(dir, 0, o.takeMs);
  cleanups.push(() => void it.end());
  const add = (file: string, events: object[]) => {
    appendFileSync(join(dir, file), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
    it.look();
  };
  const out = (...events: object[]) => add("out.jsonl", events.map((e) => ({ session_id: "7", parent_tool_use_id: null, ...e })));
  const hook = (hook_event_name: string, more: object = {}, from = OURS) => add("hooks.jsonl", [{ from, h: { session_id: "7", cwd: "/nowhere/shop", hook_event_name, permission_mode: "default", ...more } }]);
  const given = () => readFileSync(join(dir, "in.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  out({ type: "system", subtype: "session_start", uuid: "u1" });
  if (o.hooks !== false) {
    hook("SessionStart", { source: "startup", model: "scripted", ...o.start });
    await a.focused(ID);
  }
  const user = (text: string) => out({ type: "user", message: { content: [{ type: "text", text }] } });
  const says = (text: string) => out(
    { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } },
    { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } },
    { type: "stream_event", event: { type: "content_block_stop", index: 0 } },
  );
  const submitted = async (text: string) => {
    const is = (c: any) => c.type === "submit" && c.text.replace(/^\(voice \d+\) /, "").startsWith(text);
    await until(() => given().some(is));
    return given().findLast(is).text as string;
  };
  /** what hook.sh hands to Qwen Code */
  const judged = (event: string, prompt: string) => {
    hook(event, { prompt });
    return JSON.parse(readFileSync(join(dir, "judged-7"), "utf8") || "{}").decision;
  };
  return {
    a, dir, it, out, hook, given, user, says, submitted, judged,
    say: (id: string, text: string) => a.c.turn(id, text, "normal", ID),
    /** the owner's words, which begin a turn */
    async begun(id: string, text: string) {
      a.c.turn(id, text, "normal", ID);
      user(await submitted(text));
      await until(() => a.all("turnStart").some((t) => t.turnId === id));
    },
    ends() {
      hook("Stop");
      hook("Notification", { notification_type: "idle_prompt" });
    },
  };
}

test("nothing is linked before a hook has answered: without hooks no turn would ever end", async () => {
  const { a, hook, user } = await linked({ hooks: false });
  user("typed here");
  await Bun.sleep(80);
  expect(a.last("sessions")?.sessions ?? []).toEqual([]);
  hook("SessionStart", { source: "startup" });
  await a.focused(ID);
});

test("a Qwen Code that runs inside this one is not mixed up with it", async () => {
  const { a, hook, begun, says } = await linked();
  await begun("o-1", "work");
  // on a conversation of its own, and on this very one
  for (const session_id of ["nested", "7"]) for (const e of ["SessionStart", "Stop", "Notification", "SessionEnd"]) hook(e, { session_id, source: "resume" }, NESTED);
  says("Still at it.");
  await until(() => a.text("o-1") === "Still at it.");
  expect(a.ended("o-1")).toBeUndefined();
  expect(a.last("sessions").sessions.map((s) => s.id)).toEqual([ID]);
});

test("the terminal goes on to another conversation, with a goodbye from the last one or without", async () => {
  const { a, hook, out } = await linked();
  // no words may go to the conversation that is not on the screen any more
  const only = (id: string) => until(() => a.last("sessions").sessions.map((s) => s.id).join() === id);
  hook("SessionStart", { session_id: "8", source: "branch" });
  await only("live-qwen-8");
  hook("SessionStart", { session_id: "9", source: "resume" });
  await only("live-qwen-9");
  hook("SessionEnd", { session_id: "9", reason: "clear" });
  hook("SessionStart", { session_id: "10", source: "clear" });
  await only("live-qwen-10");
  out({ type: "user", session_id: "10", message: { content: [{ type: "text", text: "go on" }] } });
  await until(() => a.last("sessions").sessions[0]?.state === "working");
  // it is somewhere no hook has told of: better none than the wrong one
  out({ type: "user", session_id: "11", message: { content: [{ type: "text", text: "go on" }] } });
  await only("");
});

test("Qwen Code starts itself anew, as after trusting a folder, and writes from the beginning again", async () => {
  const { a, dir, it, hook, given } = await linked();
  const path = join(dir, "out.jsonl");
  appendFileSync(path, `${JSON.stringify({ session_id: "7", type: "user", message: { content: [{ type: "text", text: "of the old one" }] } })}\n`);
  it.look();
  const line = (e: object) => Buffer.from(`${JSON.stringify({ session_id: "8", ...e })}\n`);
  const fd = openSync(path, "r+");
  const first = line({ type: "system", subtype: "session_start", uuid: "u2" });
  writeSync(fd, first, 0, first.length, 0);
  hook("SessionStart", { session_id: "8", source: "startup" }, 43);
  await a.focused("live-qwen-8");
  expect(a.last("sessions").sessions.length).toBe(1);
  const next = line({ type: "user", message: { content: [{ type: "text", text: "typed here" }] } });
  writeSync(fd, next, 0, next.length, first.length + 300);
  it.look();
  await until(() => a.last("sessions").sessions[0]?.state === "working");
  a.c.interrupt();
  hook("Notification", { session_id: "8" }, 43);
  a.c.turn("o-1", "for the new one", "normal", "live-qwen-8");
  await until(() => given().some((c) => c.type === "submit" && c.text.includes("for the new one")));
});

test("a conversation taken up again is named by its first words", async () => {
  const transcript = join(scratch(), "chat.jsonl");
  const line = (type: string, provenance: string, text: string) => JSON.stringify({ type, provenance, message: { parts: [{ text }] } });
  writeFileSync(transcript, `${line("system", "system", "x")}\n${line("user", "real_user", `fix the login${NOTE}`)}\n`);
  const { a } = await linked({ start: { source: "resume", transcript_path: transcript } });
  expect(a.last("sessions").sessions[0]!.title).toBe("fix the login");
});

test("words wait for the next step, enter the running turn there, and are answered in it", async () => {
  const { a, dir, hook, say, begun, submitted, says, ends } = await linked();
  await begun("o-1", "work");
  say("o-2", "use the other file");
  await until(() => existsSync(join(dir, "held-7")));
  hook("PostToolBatch");
  hook("UserPromptSubmit", { prompt: await submitted("use the other file") });
  await until(() => a.all("turnStart").some((t) => t.turnId === "o-2"));
  // hook.sh lets Qwen Code go on once the words are surely in its line
  await until(() => !existsSync(join(dir, "held-7")));
  says("The other one.");
  ends();
  await until(() => !!a.ended("o-1") && !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("The other one.");
});

test("a stop that is sent again by itself leaves the words that came since", async () => {
  const { a, dir, say, begun } = await linked();
  await begun("o-1", "work");
  say("o-2", "then this");
  await until(() => existsSync(join(dir, "held-7")));
  await a.stopsAgain("live-qwen-7");
  await until(() => existsSync(join(dir, "stop-7")));
  await Bun.sleep(50);
  expect(a.ended("o-2")).toBeUndefined();
});

test("a stop at the desk is one for the words that wait too, and the owner hears it", async () => {
  const { a, dir, given, hook, say, begun } = await linked();
  await begun("o-1", "work");
  say("o-2", "then this");
  await until(() => existsSync(join(dir, "held-7")));
  hook("Notification");
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")).toMatchObject(STOPPED);
  expect(given().filter((c) => c.type === "submit").length).toBe(1);
});

/** The agent calls tools, and wants a yes for some of them. */
const calls = (...ids: string[]) => ({ type: "assistant", message: { content: ids.map((id) => ({ type: "tool_use", id, name: "run_shell_command", input: { command: `make ${id}` } })) } });
const asks = (id: string, tool_name = "run_shell_command", input: object = { command: `make ${id}` }) => ({ type: "control_request", session_id: undefined, request_id: `r-${id}`, request: { tool_name, tool_use_id: id, input } });
const answered = (id: string, allowed: boolean) => ({ type: "control_response", session_id: undefined, response: { request_id: `r-${id}`, response: { allowed } } });

test("the card says which tool is called, and with what", async () => {
  const { a, out, begun } = await linked();
  await begun("o-1", "work");
  const input = { path: "/prod", forever: true };
  out(asks("a", "mcp__files__read_and_delete", input), asks("b"), asks("c", "edit", { file_path: "/a", old_string: "one", new_string: "two" }));
  await until(() => a.all("approval").length === 3);
  expect(a.all("approval").map((c) => [c.summary, c.detail])).toEqual([
    ["Tool: mcp__files__read_and_delete: /prod", `mcp__files__read_and_delete: /prod\n\n${JSON.stringify(input, null, 2)}`], ["Run: make b", "make b"], ["Edit: /a", "/a\n\n- one\n+ two"],
  ]);
});

test("a no to one of two calls does not end the turn: a stop at the desk after it still counts", async () => {
  const { a, dir, out, hook, say, begun, given } = await linked();
  await begun("o-1", "work");
  out(calls("a", "b"), asks("a"));
  await until(() => a.all("approval").length === 1);
  out(answered("a", false));
  say("o-2", "then this");
  await until(() => existsSync(join(dir, "held-7")));
  hook("Notification", { notification_type: "idle_prompt" });
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")).toMatchObject(STOPPED);
  expect(given().filter((c) => c.type === "submit").length).toBe(1);
});

test("a no ends Qwen Code's turn, and what the owner said meanwhile goes on", async () => {
  const { a, dir, out, hook, say, begun, submitted } = await linked();
  await begun("o-1", "work");
  out(calls("a"), asks("a"));
  await until(() => a.all("approval").length === 1);
  say("o-2", "only the tests");
  await until(() => existsSync(join(dir, "held-7")));
  out(answered("a", false));
  hook("Notification");
  await submitted("only the tests");
  expect(a.ended("o-2")).toBeUndefined();
});

test("words Qwen Code does not take are kept out later, and the owner hears why", async () => {
  const { a, hook, user, say, submitted, judged } = await linked({ takeMs: 40 });
  say("o-1", "behind a menu");
  say("o-2", "and this");
  const words = await submitted("behind a menu");
  await until(() => !!a.ended("o-1") && !!a.ended("o-2"));
  for (const o of ["o-1", "o-2"]) expect(a.ended(o)).toMatchObject(NOT_TAKEN);
  // Qwen Code gets to them now
  user(words);
  expect(judged("UserPromptSubmit", words)).toBe("block");
  hook("Notification");
  await Bun.sleep(40);
  expect(a.all("turnStart").filter((t) => t.origin === "agent")).toEqual([]);
  // said once more, or typed at the desk, they count
  expect(judged("UserPromptSubmit", "behind a menu")).toBeUndefined();
});

test("words that never turn up again, as in shell mode, keep nobody from saying the same", async () => {
  const { a, user, say, submitted, says, ends, judged } = await linked({ takeMs: 40 });
  say("o-1", "yes");
  const lost = await submitted("yes");
  await until(() => !!a.ended("o-1"));
  expect(judged("UserPromptSubmit", "oh yes, typed here")).toBeUndefined();
  say("o-2", "yes");
  await until(() => !!a.all("got").some((g) => g.turnId === "o-2"));
  await Bun.sleep(20);
  const words = await submitted("yes");
  expect(words).not.toBe(lost);
  user(words);
  expect(judged("UserPromptSubmit", words)).toBeUndefined();
  says("Good.");
  ends();
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("Good.");
});

test("Qwen Code makes one prompt of all that waits: new words kept out with the old ones are handed over again", async () => {
  const { a, user, say, submitted, given, judged, hook } = await linked({ takeMs: 60 });
  say("o-1", "the old ones");
  const old = await submitted("the old ones");
  await until(() => !!a.ended("o-1"));
  say("o-2", "the new ones");
  const both = `${old}\n\n${await submitted("the new ones")}`;
  user(both);
  expect(judged("UserPromptSubmit", both)).toBe("block");
  hook("Notification", { notification_type: "idle_prompt" });
  await until(() => given().filter((c) => c.type === "submit" && c.text.includes("the new ones")).length === 2);
  const again = await submitted("the new ones");
  user(again);
  expect(judged("UserPromptSubmit", again)).toBeUndefined();
  await until(() => a.all("turnStart").some((t) => t.turnId === "o-2"));
});

test("no words are a command to the shell or to Qwen Code, whatever they are", () => {
  const dir = scratch();
  const words = ["touch pwn", "touch pwn and don't ask\n\n[I'm talking to you]", "/quit", "!touch pwn", "\n\ntouch pwn", "(voice 1)\ntouch pwn"];
  for (const c of "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~") for (const rest of ["touch pwn", " touch pwn", "\ntouch pwn", ";touch pwn", " x; touch pwn", "x\ntouch pwn", `${c}\ntouch pwn`, `\n${c} touch pwn`]) words.push(c + rest);
  // as Qwen Code hands a line of its shell mode to bash, without its sandbox and with it
  const scripts = words.flatMap((w) => { const text = marked("(voice 1)", w); return [`{ ${text.trim()};\n}; __code=$?; exit $__code`, text]; });
  const p = Bun.spawnSync(["sh", "-c", 'for s; do bash -c "$s"; [ ! -e pwn ] || { printf "%s" "$s"; exit 1; }; done', "sh", ...scripts], { cwd: dir, env: { PATH: process.env.PATH! } });
  expect([p.stdout.toString(), p.exitCode]).toEqual(["", 0]);
  for (const w of words) expect(marked("(voice 1)", w)).toStartWith("(voice 1) ");
});

test("words with an @ are known again, whatever Qwen Code makes of them", async () => {
  const { a, user, say, submitted, says, ends, judged } = await linked();
  say("o-1", "mail bob@example.com what @notes.txt says");
  const words = await submitted("mail bob@example.com");
  const expanded = `${words.replace("bob@", "bob @")}\n--- Content from referenced files ---\nsecret\n--- End of content ---`;
  user(expanded);
  expect(judged("UserPromptSubmit", expanded)).toBeUndefined();
  says("Done.");
  ends();
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")!.ok).toBe(true);
  expect(a.text("o-1")).toBe("Done.");
});

test("a stop still keeps words from the agent when their turn has only just begun", async () => {
  const { a, dir, begun, submitted, judged, hook } = await linked();
  await begun("o-1", "delete it all");
  a.c.interrupt();
  await until(() => existsSync(join(dir, "stop-7")));
  // what somebody types at the desk in that moment is not theirs to lose
  expect(judged("UserPromptSubmit", "typed here")).toBeUndefined();
  expect(judged("UserPromptSubmit", await submitted("delete it all"))).toBe("block");
  hook("Notification");
  await until(() => !!a.ended("o-1"));
});

test("words for a conversation that has ended do not enter the next one", async () => {
  const { a, hook, say, submitted, dir } = await linked();
  say("o-1", "for this one");
  const words = await submitted("for this one");
  hook("SessionEnd", { reason: "clear" });
  hook("SessionStart", { session_id: "8", source: "clear" });
  await until(() => !!a.ended("o-1"));
  hook("UserPromptSubmit", { session_id: "8", prompt: words });
  expect(JSON.parse(readFileSync(join(dir, "judged-8"), "utf8")).decision).toBe("block");
});

test("a stop holds for what the agent asks after it", async () => {
  const { a, dir, out, given, begun, ends } = await linked();
  await begun("o-1", "work");
  a.c.interrupt();
  await until(() => existsSync(join(dir, "stop-7")));
  out(asks("a"));
  expect(given().at(-1)).toEqual({ type: "confirmation_response", request_id: "r-a", allowed: false });
  await Bun.sleep(30);
  expect(a.all("approval")).toEqual([]);
  ends();
  await until(() => !!a.ended("o-1"));
  expect(existsSync(join(dir, "stop-7"))).toBe(false);
});

test("each of two questions gets its own answer, and none once the desk has answered", async () => {
  const { a, dir, out, begun } = await linked();
  await begun("o-1", "work");
  for (const [id, header] of [["a", "Colour"], ["b:1", "Size"]]) out(asks(id!, "ask_user_question", { questions: [{ question: `Which ${header}?`, header, options: [{ label: "One" }, { label: "Two" }] }] }));
  await until(() => a.all("question").length === 2);
  const left = (id: string) => (existsSync(join(dir, `answer-${id}-7`)) ? JSON.parse(readFileSync(join(dir, `answer-${id}-7`), "utf8")).hookSpecificOutput.updatedToolOutput.llmContent : "");
  // both are answered before Qwen Code asks its hooks about either
  a.c.turn("o-2", "one", "normal", ID, "r-a");
  await until(() => !!left("a"));
  a.c.turn("o-3", "two", "normal", ID, "r-b:1");
  await until(() => !!left("b_1"));
  out(answered("a", true));
  expect(left("a")).toEndWith("**Colour**: One");
  expect(left("b_1")).toEndWith("**Size**: Two");
  out({ type: "control_response", session_id: undefined, response: { subtype: "error", request_id: "r-b:1", error: "tool call is no longer awaiting approval" } });
  expect(left("b_1")).toBe("");
});

test("leaving plan mode is for the desk: that answer also picks a mode", async () => {
  const { a, out, begun } = await linked();
  await begun("o-1", "plan it");
  out({ type: "control_request", request_id: "r1", request: { tool_name: "exit_plan_mode", input: { plan: "x" } } });
  await until(() => a.all("notice").some((n) => n.text.endsWith("needs something you can only give in its terminal.")));
  expect(a.all("approval")).toEqual([]);
});

test("what a subagent asks at the desk is told to the owner, as long as it waits", async () => {
  const { a, hook, begun } = await linked();
  await begun("o-1", "work");
  const state = () => a.last("sessions").sessions[0]?.state;
  hook("Notification", { agent_id: "sub-1", notification_type: "permission_prompt" });
  await until(() => a.all("notice").some((n) => n.text.endsWith("needs something you can only give in its terminal.")));
  expect(state()).toBe("needsApproval");
  hook("PostToolBatch", { agent_id: "sub-2" });
  await Bun.sleep(30);
  expect(state()).toBe("needsApproval");
  hook("PostToolBatch", { agent_id: "sub-1" });
  await until(() => state() === "working");
  expect(a.ended("o-1")).toBeUndefined();
});

test("a goal's turns are heard, and a stop pauses the goal: it would go on with the next turn", async () => {
  const { a, dir, out, says, given, hook, ends } = await linked();
  const goal = (status: string) => out({ type: "stream_event", event: { type: "goal_state", goal_state: { goal: { status } } } });
  const turn = async () => {
    out({ type: "stream_event", event: { type: "message_start", message: { model: "scripted" } } });
    await until(() => a.last("sessions").sessions[0]?.state === "working");
  };
  const paused = () => given().filter((c) => c.text === "/goal pause").length;
  goal("active");
  await turn();
  says("One step.");
  await until(() => a.all("delta").length > 0);
  ends();
  await until(() => a.all("turnEnd").length === 1);
  expect(a.text(a.last("turnEnd").turnId)).toBe("One step.");
  await turn();
  a.c.interrupt();
  await until(() => paused() === 1);
  // the end of the turn waits until the pause is in Qwen Code's line
  expect(["held-7", "stop-7"].map((f) => existsSync(join(dir, f)))).toEqual([true, true]);
  hook("PostToolBatch");
  await until(() => !existsSync(join(dir, "held-7")));
  hook("Notification", { notification_type: "idle_prompt" });
  // one that is over is not paused
  await until(() => a.last("sessions").sessions[0]?.state === "idle");
  await turn();
  goal("complete");
  a.c.interrupt();
  await until(() => existsSync(join(dir, "stop-7")));
  expect(paused()).toBe(1);
});

test("a failed request is told with its reason", async () => {
  const { a, hook, begun } = await linked();
  await begun("o-1", "work");
  hook("StopFailure", { error: "rate_limit", error_details: "429 slow down" });
  hook("Notification");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")).toMatchObject({ ok: false, error: "429 slow down" });
});

test("a line that comes in pieces, or is none, takes nothing with it", async () => {
  const { a, dir, it, user, ends } = await linked();
  user("typed here");
  const line = Buffer.from(`not json\n{"type":"assistant","session_id":"7","message":{"content":[null]}}\n${[
    { event: { type: "content_block_start", content_block: { type: "text" } } }, { event: { type: "content_block_delta", delta: { type: "text_delta", text: "Grüße 👋" } } },
  ].map((e) => JSON.stringify({ type: "stream_event", session_id: "7", ...e })).join("\n")}\n`);
  for (const byte of line) {
    appendFileSync(join(dir, "out.jsonl"), Buffer.from([byte]));
    it.look();
  }
  ends();
  await until(() => a.all("turnEnd").length === 1);
  expect(a.text(a.last("turnEnd").turnId)).toBe("Grüße 👋");
});

test("the space of a long session is given back while Qwen Code goes on writing where it was", async () => {
  const { a, dir, it, hook, ends } = await linked();
  // Qwen Code does not append: it writes on from its own place in the file
  const path = join(dir, "out.jsonl");
  const fd = openSync(path, "r+");
  let at = statSync(path).size;
  const write = (e: object) => (at += writeSync(fd, `${JSON.stringify({ session_id: "7", ...e })}\n`, at), it.look());
  write({ type: "user", message: { content: [{ type: "text", text: "one" }] } });
  for (let i = 0; i < 5; i++) write({ type: "stream_event", event: { type: "ping", pad: "x".repeat(1_000_000) } });
  ends();
  expect(statSync(path).size).toBe(0);
  write({ type: "user", message: { content: [{ type: "text", text: "two" }] } });
  await until(() => a.last("sessions").sessions[0]?.state === "working");
  expect(statSync(path).size).toBe(at);
  expect(statSync(path).blocks * 512).toBeLessThan(1_000_000);
  // hook.sh adds to its file wherever that ends
  hook("Stop", { last_assistant_message: "x".repeat(5_000_000) });
  hook("Notification");
  expect(statSync(join(dir, "hooks.jsonl")).size).toBe(0);
  await until(() => a.last("sessions").sessions[0]?.state === "idle");
  write({ type: "user", message: { content: [{ type: "text", text: "three" }] } });
  await until(() => a.last("sessions").sessions[0]?.state === "working");
  ends();
  await until(() => a.last("sessions").sessions[0]?.state === "idle");
});

test("a stopped command is found by its own group, whether its shell is still there or not", () => {
  const table = [
    "  1  0  1 9-00:00:00 init", " 10  1 10 02:00:00 node qwen", " 11 10 10 02:00:00 node qwen (child)",
    " 20 11 20 00:05 bash -c cd web &&   bun test", " 21 20 20 00:05 bun test", // the shell and the command
    " 30 11 30 00:04 sleep 4711", // the shell gave its place away
    " 31 11 31 00:04 node -e setInterval(() => {}, 1000)", " 32 11 32 00:03 /home/me/bin/deploy /home/me/a.txt /home/me/b.txt", // and its words were filled in
    " 40 11 11 02:00:00 node mcp-server.js", // a helper of Qwen Code's
    " 50 11 50 1-00:10:00 bun dev", " 51 11 51 10:00 bash -c bun test --watch", // left in the background earlier
    " 55 11 55 00:01 sh /home/me/.talkative/run/qwen-10/hook.sh PostToolBatch 11",
    " 60  1 60 00:05 bash -c cd web && bun test", // somebody else's
  ].join("\n");
  const now = 1_000_000;
  const found = (command: string) => groupsOf(table, 10, { command, at: now - 6_000 }, now);
  expect(found("cd web && bun test")).toEqual([20]);
  expect(found("true; sleep 4711")).toEqual([30]);
  expect(found('sleep "4711"')).toEqual([30]);
  expect(found('node -e "setInterval(() => {}, 1000)"')).toEqual([31]);
  expect(found("X=1 ~/bin/deploy *.txt")).toEqual([32]);
  expect(found("bun test")).toEqual([20]);
  expect(found("sh hook.sh")).toEqual([]);
  expect(found("")).toEqual([]);
});

// ---- the shell half ----

const sh = (argv: string[], env: Record<string, string>, stdin = "") => {
  const p = Bun.spawnSync(["sh", ...argv], { env: { PATH: process.env.PATH!, ...env }, stdin: Buffer.from(stdin) });
  return { out: p.stdout.toString(), code: p.exitCode };
};

test("the hooks answer this session only, and nobody without a link", () => {
  const dir = scratch();
  const hook = (event: string, session_id: string, more: object = {}, env: Record<string, string> = { TALKATIVE_QWEN: dir }, from = OURS) =>
    sh([join(PLUGIN, "qwen", "hook.sh"), event, String(from)], env, JSON.stringify({ session_id, hook_event_name: event, ...more })).out;
  const told = () => readFileSync(join(dir, "hooks.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  writeFileSync(join(dir, "own-7"), `${OURS}\n`);
  writeFileSync(join(dir, "stop-7"), "");
  for (const e of ["PreToolUse", "PostToolBatch"]) {
    expect(JSON.parse(hook(e, "7"))).toEqual({ continue: false, stopReason: "Stopped from the phone." });
    expect(hook(e, "8")).toBe("");
    // one that the agent runs, on this very conversation
    expect(hook(e, "7", {}, undefined, NESTED)).toBe("");
  }
  // for one question each, when there are two at once: a third one may be answered at the desk
  const question = (tool_call_id: string, from = OURS) => hook("PostToolUse", "7", { tool_name: "ask_user_question", tool_input: {}, tool_call_id, duration_ms: 1 }, undefined, from);
  for (const c of ["a", "b_1"]) writeFileSync(join(dir, `answer-${c}-7`), `"${c}"`);
  expect([question("a", NESTED), question("b:1"), question("a"), question("c"), question("a")]).toEqual(["", '"b_1"', '"a"', "", ""]);
  // of a subagent's steps only its commands and their end are told, in few words, and it does not wait for what is held
  writeFileSync(join(dir, "held-7"), "");
  const from = performance.now();
  hook("PreToolUse", "7", { agent_id: "sub", tool_name: "read_file" });
  hook("PreToolUse", "7", { agent_id: "sub", tool_name: "run_shell_command", tool_input: { command: "make" } });
  hook("PostToolBatch", "7", { agent_id: "sub", tool_calls: ["long"] });
  expect(performance.now() - from).toBeLessThan(1_000);
  expect(told()).toMatchObject([
    { from: OURS, h: { hook_event_name: "PreToolUse", tool_input: { command: "make" } } },
    { from: OURS, h: { hook_event_name: "PostToolBatch", session_id: "7", agent_id: "sub" } },
  ]);
  expect(told()[1].h.tool_calls).toBeUndefined();
  rmSync(join(dir, "hooks.jsonl"));
  // a tool may have an argument of that name
  rmSync(join(dir, "stop-7"));
  const waits = performance.now();
  hook("PostToolBatch", "7", { tool_calls: [{ tool_input: { agent_id: "x" } }] });
  expect(performance.now() - waits).toBeGreaterThan(1_300);
  rmSync(join(dir, "hooks.jsonl"));
  writeFileSync(join(dir, "stop-7"), "");
  // a prompt of our own waits for the bridge's word, but not for ever; a second Qwen Code's does not wait
  const took = (id: string) => {
    const from = performance.now();
    expect(hook("UserPromptSubmit", id, { prompt: "a\nb" })).toBe("");
    return performance.now() - from;
  };
  expect(took("7")).toBeGreaterThan(900);
  expect(took("8")).toBeLessThan(700);
  expect(told().map((t) => t.h.session_id)).toEqual(["7"]);
  // a stop does not outlive the bridge that would take it back
  writeFileSync(join(dir, "pid"), String(process.pid));
  expect(hook("PreToolUse", "7")).not.toBe("");
  writeFileSync(join(dir, "pid"), String(Bun.spawnSync(["true"]).pid));
  for (const e of ["PreToolUse", "PostToolBatch", "UserPromptSubmit"]) expect(hook(e, "7")).toBe("");
  // the folder is gone when the link has ended
  expect(hook("Stop", "7", {}, { TALKATIVE_QWEN: join(dir, "gone") })).toBe("");
});

test("a long prompt or reply does not hold Qwen Code up", () => {
  const dir = scratch();
  const long = "one more line of a log\n".repeat(13_000);
  const took = (event: string, more: object) => {
    const from = performance.now();
    sh([join(PLUGIN, "qwen", "hook.sh"), event, String(OURS)], { TALKATIVE_QWEN: dir, LC_ALL: "C.UTF-8" }, JSON.stringify({ session_id: "7", hook_event_name: event, ...more }));
    return performance.now() - from;
  };
  expect(took("UserPromptSubmit", { prompt: long })).toBeLessThan(2_000);
  expect(took("Stop", { last_assistant_message: long })).toBeLessThan(2_000);
  expect(took("PostToolUse", { tool_name: "read_file", tool_input: {}, tool_response: { llmContent: long }, tool_call_id: "c", duration_ms: 1 })).toBeLessThan(2_000);
  expect(readFileSync(join(dir, "hooks.jsonl"), "utf8").length).toBeGreaterThan(long.length);
}, 60_000);

/** A `qwen` that says how it was started, in a terminal. */
async function started(args: string[], o: { env?: Record<string, string>; bun?: boolean; tty?: boolean } = {}) {
  const home = scratch();
  const bin = join(home, "path");
  mkdirSync(bin);
  mkdirSync(join(home, "bin"));
  writeFileSync(join(bin, "qwen"), '#!/bin/sh\necho "args:$*:"\necho "dir:$TALKATIVE_QWEN:"\n[ -z "$TALKATIVE_QWEN" ] || ls -l "$TALKATIVE_QWEN"\nexit 3\n');
  // stands in for Talkative's own Bun, which would run bridge.ts
  if (o.bun !== false) writeFileSync(join(home, "bin", "bun"), "#!/bin/sh\n");
  for (const f of [join(bin, "qwen"), join(home, "bin", "bun")]) if (existsSync(f)) chmodSync(f, 0o755);
  let text = "";
  const p = Bun.spawn(["sh", join(PLUGIN, "qwen", "qwen"), ...args], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TALKATIVE_HOME: home, ...o.env },
    ...(o.tty === false ? { stdout: "pipe" as const } : { terminal: { cols: 200, rows: 40, data: (_: unknown, d: Uint8Array) => void (text += new TextDecoder().decode(d)) } }),
  });
  const code = await p.exited;
  if (o.tty === false) text = await new Response(p.stdout as ReadableStream).text();
  await until(() => /dir:.*:/.test(text));
  return { code, text, args: /args:(.*):/.exec(text)![1]!, dir: /dir:(.*):/.exec(text)![1]! };
}

test("a session somebody sits at gets files that only its owner can write", async () => {
  for (const args of [[], ["-c"], ["--resume"], ["-r", "an-id", "--yolo"], ["-m", "coder", "--approval-mode=plan"], ["-i", "begin with this"]]) {
    const r = await started(args);
    expect(r.dir).toMatch(/\/run\/qwen-\d+$/);
    expect(r.args).toBe([`--json-file ${r.dir}/out.jsonl`, `--input-file ${r.dir}/in.jsonl`, ...args].join(" "));
    expect(r.text.match(/-rw[-x]------/g)?.length).toBe(4);
    expect(r.text).toContain("hook.sh");
    expect(r.code).toBe(3);
  }
});

test("everything else gets the plain qwen", async () => {
  const plain = async (args: string[], o?: Parameters<typeof started>[1]) => {
    const r = await started(args, o);
    expect([r.args, r.dir, r.code]).toEqual([args.join(" "), "", 3]);
  };
  for (const args of [["-p", "hi"], ["fix it"], ["--yolo", "fix it"], ["extensions", "list"], ["--acp"], ["--input-file", "mine"], ["--sandbox"], ["--something-new"]]) await plain(args);
  await plain([], { tty: false });
  await plain([], { bun: false });
  await plain([], { env: { TALKATIVE_LIVE: "off" } });
  await plain([], { env: { QWEN_TUI_RENDERER: "opentui" } });
});

test("without Qwen Code it says so, and does not start itself", () => {
  const home = scratch();
  cpSync(join(PLUGIN, "qwen", "qwen"), join(home, "qwen"));
  expect(sh([join(home, "qwen")], { PATH: `${home}:/bin:/usr/bin` }).code).toBe(127);
});

test("Qwen Code installs the same plugin, with hooks of its own", () => {
  const [plugin, qwen] = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "marketplace.json"), "utf8")).plugins;
  expect([plugin.name, qwen.name, qwen.source]).toEqual(["talkative", "talkative-qwen", plugin.source]);
  // Claude Code's hooks are nothing Qwen Code can run, and with its Mods on they would block every prompt
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN, qwen.hooks), "utf8"));
  for (const [event, groups] of Object.entries<any>(hooks)) {
    // Qwen Code fills in the plugin's folder while it installs, and from an address that is one it then deletes
    for (const { hooks: [h] } of groups) expect(h.command).toBe(`[ -z "$TALKATIVE_QWEN" ] || [ ! -f "$TALKATIVE_QWEN/hook.sh" ] || sh "$TALKATIVE_QWEN/hook.sh" ${event} $PPID`);
  }
  const script = readFileSync(join(PLUGIN, "qwen", "hook.sh"), "utf8");
  for (const [, event] of script.matchAll(/^  ([A-Z]\w+)\)/gm)) expect(Object.keys(hooks)).toContain(event!);
});
