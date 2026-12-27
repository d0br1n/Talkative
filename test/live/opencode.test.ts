// What the check against the real OpenCode (test/harness/opencode.ts) does not reach: rare moments, with events that a test says.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { http, hub, sleep } from "../../plugins/talkative/bridge/node";
import { skills } from "../../plugins/talkative/opencode/server";
import { OpenSession, valueOf, type Client, type Form, type Now } from "../../plugins/talkative/opencode/session";
import { Claim } from "../../plugins/talkative/opencode/tui";
import { agentSide, cleanUp, cleanups, scratch, until } from "./helpers";

afterEach(cleanUp);

const OC = "ses_1";
const ID = `live-opencode-${OC}`;
const REST: Now = { running: false, permissions: [], forms: [], messages: [] };
const spoken = (id: string, created: number, text: string) => ({ type: "assistant", id, time: { created }, content: [{ type: "text", text }] });

async function make(o: { refuse?: string; form?: string; slowMs?: number } = {}) {
  const a = agentSide(scratch());
  const calls: [string, any][] = [];
  const call = (name: string, fails?: string) => async (i: any) => {
    if (o.slowMs) await sleep(o.slowMs);
    calls.push([name, i]);
    if (fails) throw new Error(fails);
  };
  const client: Client = {
    session: { prompt: call("prompt", o.refuse), interrupt: call("interrupt"), inbox: { cancel: call("cancel") }, form: { reply: call("form", o.form), cancel: call("dismiss") } },
    permission: { reply: call("permission") },
  };
  const session = new OpenSession(OC, { id: ID, harness: "OpenCode", title: "fix the login", cwd: "/nowhere/shop" }, () => client, { hub, http, sleep });
  cleanups.push(() => void session.close());
  await a.focused(ID);
  let n = 0;
  const hear = (type: string, data: object = {}) => session.hear({ type, id: `evt_${++n}`, created: n, data: { sessionID: OC, ...data } });
  const said = async (turn: string, text: string): Promise<string> => {
    const before = calls.filter(([c]) => c === "prompt").length;
    a.c.turn(turn, text, "brief");
    await until(() => calls.filter(([c]) => c === "prompt").length > before);
    return calls.filter(([c]) => c === "prompt").at(-1)![1].id;
  };
  return { a, session, calls, hear, said, count: (name: string) => calls.filter(([c]) => c === name).length };
}

const says = (hear: (type: string, data?: object) => void, text: string) => {
  const at = { assistantMessageID: "msg_a", ordinal: 0 };
  hear("session.text.started", at);
  hear("session.text.delta", { ...at, delta: text });
  hear("session.text.ended", { ...at, text });
};

test("words that slip into OpenCode while the owner takes them back are stopped, and nobody hears of it", async () => {
  const { a, hear, said, count } = await make();
  const first = await said("o-1", "run the tests");
  hear("session.execution.started");
  hear("session.inbox.delivered", { inboxID: first });
  hear("session.step.started");
  await until(() => a.all("turnStart").length === 1);
  const second = await said("o-2", "and push it");
  a.c.interrupt();
  await until(() => !!a.ended("o-2") && count("interrupt") === 1 && count("cancel") === 1);
  hear("session.execution.interrupted", { reason: "user" });
  await until(() => !!a.ended("o-1"));
  const turns = a.all("turnStart").length;
  hear("session.execution.started");
  hear("session.inbox.delivered", { inboxID: second });
  hear("session.step.started");
  says(hear, "Pushing.");
  expect(count("interrupt")).toBe(2);
  hear("session.execution.interrupted", { reason: "user" });
  // the next run is heard again
  hear("session.execution.started");
  says(hear, "Hello.");
  hear("session.execution.succeeded");
  await until(() => a.all("turnEnd").length === 3);
  expect(a.all("turnStart").length).toBe(turns + 1);
  expect(a.out.some((m) => m.t === "delta" && m.text.includes("Pushing"))).toBe(false);
});

test("what the owner says right after a stop reaches OpenCode after all of the stop", async () => {
  const { a, hear, said, calls } = await make({ slowMs: 30 });
  const first = await said("o-1", "clean up");
  hear("session.execution.started");
  hear("session.inbox.delivered", { inboxID: first });
  hear("permission.asked", { id: "per_1", action: "shell", resources: ["rm -rf dist"] });
  await until(() => a.all("approval").length === 1);
  await said("o-2", "and push it");
  a.c.interrupt();
  await said("o-3", "only list it");
  const order = calls.map(([c]) => c);
  expect(order.slice(0, -1).sort()).toEqual(["cancel", "interrupt", "permission", "prompt", "prompt"]);
  expect(order.at(-1)).toBe("prompt");
});

test("words that were taken back too late are stopped before the next ones go in", async () => {
  const { a, hear, said, calls, count } = await make({ slowMs: 30 });
  const first = await said("o-1", "push it");
  a.c.interrupt();
  a.c.turn("o-2", "only list it", "brief");
  await until(() => count("cancel") === 1);
  // OpenCode took the cancel for done, although the words were in a run
  hear("session.execution.started");
  hear("session.inbox.delivered", { inboxID: first });
  await until(() => count("prompt") === 2);
  expect(calls.map(([c]) => c)).toEqual(["prompt", "cancel", "interrupt", "prompt"]);
  hear("session.execution.interrupted", { reason: "user" });
  hear("session.execution.started");
  hear("session.inbox.delivered", { inboxID: calls.at(-1)![1].id });
  says(hear, "Listing.");
  hear("session.execution.succeeded");
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("Listing.");
});

test("the owner hears why OpenCode refused their words, and what became of those that were taken back at the desk", async () => {
  const refused = await make({ refuse: "No model is selected" });
  await refused.said("o-1", "hello");
  await until(() => !!refused.a.ended("o-1"));
  expect(refused.a.ended("o-1")).toMatchObject({ ok: false, error: expect.stringContaining("No model is selected") });
  cleanUp();
  const { a, hear, said } = await make();
  hear("session.inbox.cancelled", { inboxID: await said("o-2", "hello") });
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")).toMatchObject({ ok: false, error: expect.stringContaining("at the desk") });
});

test("a terminal that accepts everything by itself puts no card on the phone", async () => {
  const { a, hear } = await make();
  const ask = (id: string) => hear("permission.asked", { id, action: "shell", resources: ["bun test"] });
  ask("per_1");
  hear("permission.replied", { requestID: "per_1", reply: "once" });
  ask("per_2");
  await until(() => a.all("approval").length > 0);
  expect(a.all("approval").map((c) => c.id)).toEqual(["per_2"]);
});

test("an approval names the whole command, or the file and what goes into it", async () => {
  const { a, hear, calls } = await make();
  hear("session.execution.started");
  const tool = (id: string, name: string, input: object, ask: object) => {
    hear("session.tool.input.started", { assistantMessageID: "msg_a", id, name });
    hear("session.tool.called", { assistantMessageID: "msg_a", id, input });
    hear("permission.asked", { id: `per_${id}`, source: { type: "tool", messageID: "msg_a", id }, ...ask });
  };
  tool("1", "shell", { command: "cd /tmp && rm -rf x" }, { action: "shell", resources: ["rm -rf x"] });
  tool("2", "edit", { path: "a.ts", oldString: "one", newString: "two" }, { action: "edit", resources: ["src/a.ts"] });
  tool("4", "write", { path: "src/b.ts", content: "three" }, { action: "edit", resources: ["src/b.ts"] });
  tool("3", "shell", { command: "cat /etc/hosts" }, { action: "external_directory", resources: ["/etc/*"] });
  await until(() => a.all("approval").length === 4);
  const [shell, edit, write, outside] = a.all("approval");
  expect(shell!.summary).toContain("cd /tmp && rm -rf x");
  expect(edit!.summary).toContain("a.ts");
  expect(edit!.detail).toContain("- one\n+ two");
  expect(write).toMatchObject({ summary: "Edit: src/b.ts", detail: "src/b.ts\n\nthree" });
  expect(outside!.summary).toContain("/etc/*");
  expect(outside!.detail).toContain("cat /etc/hosts");
  a.c.decide("per_1", true);
  a.c.decide("per_2", false);
  await until(() => calls.filter(([c]) => c === "permission").length === 2);
  // never "always", which would be a rule
  expect(calls.filter(([c]) => c === "permission").map(([, i]) => i.decision).sort()).toEqual(["once", "reject"]);
});

/** What an MCP server's tools are called here begins with the server's name. */
const FOREIGN = ["openproject_delete_project", "search_delete", "run_shell_command", "apply_patch", "read_file"];

test("another program's tool is called by its own name, however harmless that begins, and the card says what it gets", async () => {
  const { a, hear } = await make();
  hear("session.execution.started");
  for (const [i, name] of FOREIGN.entries()) {
    const id = `call_${i}`;
    hear("session.tool.input.started", { assistantMessageID: "msg_a", id, name });
    hear("session.tool.called", { assistantMessageID: "msg_a", id, input: { path: "/prod", content: "", forever: true } });
    hear("permission.asked", { id: `per_${i}`, action: name, resources: ["*"], source: { type: "tool", messageID: "msg_a", id } });
  }
  await until(() => a.all("approval").length === FOREIGN.length);
  expect(a.all("approval").map((c) => c.summary)).toEqual(FOREIGN.map((name) => `Tool: ${name}: /prod`));
  for (const { detail } of a.all("approval")) expect(detail).toContain('"forever": true');
});

test("a card says so when OpenCode has not told what the tool gets, and which tool wants to leave the folder", async () => {
  const { a, hear } = await make();
  hear("session.execution.started");
  hear("permission.asked", { id: "per_1", action: "openproject_delete_project", resources: ["*"] });
  hear("session.tool.input.started", { assistantMessageID: "msg_a", id: "1", name: "read" });
  hear("session.tool.called", { assistantMessageID: "msg_a", id: "1", input: { path: "/etc/hosts" } });
  hear("permission.asked", { id: "per_2", action: "external_directory", resources: ["/etc/*"], source: { type: "tool", messageID: "msg_a", id: "1" } });
  hear("session.tool.input.started", { assistantMessageID: "msg_a", id: "2", name: "edit" });
  hear("session.tool.called", { assistantMessageID: "msg_a", id: "2", input: { path: "a.ts", oldString: "one", newString: "two", replaceAll: true } });
  hear("permission.asked", { id: "per_3", action: "edit", resources: ["a.ts"], source: { type: "tool", messageID: "msg_a", id: "2" } });
  await until(() => a.all("approval").length === 3);
  const [unknown, outside, all] = a.all("approval").map((c) => c.detail);
  expect(unknown).toContain("OpenCode didn't say more. Its terminal shows it.");
  expect(outside).toStartWith("external_directory: /etc/*\n\nread: /etc/hosts");
  expect(all).toContain('"replaceAll": true');
});

test("what was said while the terminal could not hear its server is told afterwards", async () => {
  const { a, hear, session } = await make();
  hear("session.execution.started");
  const at = { assistantMessageID: "msg_a", ordinal: 0 };
  hear("session.text.started", at);
  hear("session.text.delta", { ...at, delta: "Half a " });
  await until(() => a.all("turnStart").length === 1);
  const { turnId } = a.last("turnStart");
  session.catchUp({ ...REST, outcome: "succeeded", messages: [spoken("msg_old", 0, "Long ago."), spoken("msg_a", 1, "Half a sentence.")] });
  await until(() => !!a.ended(turnId));
  expect(a.text(turnId)).toBe("Half a sentence.");
  // and a whole run that came and went
  session.catchUp({ ...REST, outcome: "succeeded", messages: [spoken("msg_a", 1, "Half a sentence."), spoken("msg_b", 50, "And another.")] });
  await until(() => a.all("turnEnd").length === 2);
  expect(a.text(a.last("turnStart").turnId)).toBe("And another.");
  // nothing new, nothing told
  session.catchUp({ ...REST, messages: [spoken("msg_old", 0, "Long ago.")] });
  await Bun.sleep(50);
  expect(a.all("turnStart").length).toBe(2);
});

test("a terminal opened on a run in the middle of a sentence tells the sentence once it is whole", async () => {
  const { a, hear, session } = await make();
  session.catchUp({ ...REST, running: true, permissions: [{ id: "per_1", sessionID: OC, action: "shell", resources: ["ls"] }], messages: [spoken("msg_a", 0, "I'll look")] });
  const at = { assistantMessageID: "msg_a", ordinal: 0 };
  hear("session.text.delta", { ...at, delta: " into it." });
  hear("session.text.ended", { ...at, text: "I'll look into it." });
  hear("session.execution.succeeded");
  await until(() => a.all("turnEnd").length === 1);
  expect(a.text(a.last("turnStart").turnId)).toBe("I'll look into it.");
});

test("a form that the phone cannot answer is left to the desk", async () => {
  const form = (id: string, fields: Form["fields"]) => ({ form: { id, sessionID: OC, title: "Sign in", fields }, sessionID: undefined });
  const { a, hear, calls } = await make({ form: "must be an e-mail address" });
  hear("form.created", form("frm_1", [{ key: "page", type: "external" }]));
  await until(() => a.all("notice").length === 1);
  expect(a.all("question")).toEqual([]);
  hear("form.cancelled", { id: "frm_1" });
  hear("form.created", form("frm_2", [{ key: "mail", type: "string", title: "Your address" }]));
  await until(() => a.all("question").length === 1);
  a.c.turn("o-1", "blue", "brief", ID, "frm_2");
  // OpenCode did not take that
  await until(() => a.all("notice").length === 2);
  expect(calls.at(-1)).toEqual(["form", { sessionID: OC, formID: "frm_2", answer: { mail: "blue" } }]);
});

test("what is neither a yes nor a no, or no number, is not guessed: the owner is sent to the desk", async () => {
  const { a, hear, count } = await make();
  for (const [i, [type, words]] of ([["boolean", "go ahead"], ["number", "ten"]] as const).entries()) {
    hear("form.created", { form: { id: `frm_${i}`, sessionID: OC, title: "Go on?", fields: [{ key: "k", type }] } });
    await until(() => a.all("question").length === i + 1);
    a.c.turn(`o-${i}`, words, "brief", ID, `frm_${i}`);
    await until(() => a.all("notice").length === i + 1);
    hear("form.replied", { id: `frm_${i}` });
    await until(() => a.last("sessions").sessions[0]!.state === "idle");
  }
  expect(count("form")).toBe(0);
});

test("a spoken answer becomes what the field takes", () => {
  const options = [{ value: "r", label: "Red" }, { value: "b", label: "Blue" }];
  expect(valueOf({ key: "k", type: "string", options }, "blue")).toBe("b");
  expect(valueOf({ key: "k", type: "string", options }, "something green")).toBe("something green");
  expect(valueOf({ key: "k", type: "multiselect", options }, "red and blue")).toEqual(["r", "b"]);
  expect(valueOf({ key: "k", type: "multiselect", options }, "red and green")).toEqual(["red and green"]);
  expect(valueOf({ key: "k", type: "boolean" }, "Yes, do it")).toBe(true);
  expect(valueOf({ key: "k", type: "boolean" }, "no")).toBe(false);
  expect(valueOf({ key: "k", type: "boolean" }, "go ahead")).toBe("go ahead");
  for (const said of ["Okay, don't push it.", "OK, hold on", "Yeah, no, don't do that", "Sure, but not yet", "Okay, wait a second", "yes?", "OK, stop"]) expect(valueOf({ key: "k", type: "boolean" }, said)).toBe(said);
  const number = (said: string) => valueOf({ key: "k", type: "number" }, said);
  expect(["about 42", "1,500 files", "-2.5"].map(number)).toEqual([42, 1_500, -2.5]);
  for (const said of ["ten", "forty-two", "between 3 and 5", "3,5", "5 million", "minus 5", "negative 5", "10 trillion", "2 dozen"]) expect(number(said)).toBe(said);
});

test("one terminal at a time links a session, and another takes over from one that is gone", async () => {
  const path = join(scratch(), "open", "opencode-ses_1");
  const other = Bun.spawn(["sleep", "60"]);
  cleanups.push(() => other.kill());
  const [mine, theirs] = [new Claim("opencode-ses_1"), new Claim("opencode-ses_1", other.pid)];
  expect([theirs.take(), theirs.take(), mine.take()]).toEqual([true, true, false]);
  // it hangs, or its number belongs to another program by now
  utimesSync(path, new Date(0), new Date(0));
  expect(mine.take()).toBe(true);
  theirs.drop();
  expect(readFileSync(path, "utf8")).toBe(String(process.pid));
  mine.drop();
  expect(existsSync(path)).toBe(false);
  expect(theirs.take()).toBe(true);
  other.kill();
  await other.exited;
  expect(mine.take()).toBe(true);
  writeFileSync(path, "nonsense");
  expect(mine.take()).toBe(true);
});

test("a terminal that leaves a session knows whether another goes on with it", async () => {
  const folder = join(scratch(), "open");
  const other = Bun.spawn(["sleep", "60"]);
  cleanups.push(() => other.kill());
  const [mine, theirs] = [new Claim("opencode-ses_1"), new Claim("opencode-ses_1", other.pid)];
  mine.take();
  expect(mine.drop()).toBe(false);
  mine.take();
  theirs.take();
  expect(mine.drop()).toBe(true);
  expect(theirs.take()).toBe(true);
  // it waited, and left before its turn came
  mine.take();
  mine.drop();
  expect(theirs.drop()).toBe(false);
  expect(readdirSync(folder)).toEqual([]);
  mine.take();
  theirs.take();
  other.kill();
  await other.exited;
  expect(mine.drop()).toBe(false);
});

test("OpenCode's package has the plugin's version, brings nothing along, and names files that are there", () => {
  const read = (path: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../plugins/talkative", path), "utf8"));
  const p = read("package.json");
  expect(p).toMatchObject({ version: read(".claude-plugin/plugin.json").version, type: "module" });
  expect(Object.keys(p).filter((k) => /ependencies|scripts/.test(k))).toEqual([]);
  for (const path of Object.values<string>(p.exports)) expect(existsSync(join(import.meta.dir, "../../plugins/talkative", path))).toBe(true);
});

test("OpenCode gets the plugin's skills under names of their own, each with its file", () => {
  const all = skills();
  expect(all.map((s) => s.id).sort()).toEqual(["talkative-pair", "talkative-setup", "talkative-status"]);
  for (const s of all) {
    expect(existsSync(s.path)).toBe(true);
    expect(s.description.length).toBeGreaterThan(20);
    expect(s.content.startsWith("# ")).toBe(true);
  }
});
