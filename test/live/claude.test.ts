// Claude Code's ordinary hook, `plugins/talkative/claude/hook.sh`, against the real agent side.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentSide, cleanUp, harness, scratch, until } from "./helpers";

afterEach(cleanUp);
const HOOK = join(import.meta.dir, "..", "..", "plugins", "talkative", "claude", "hook.sh");
const ID = "live-claude-abc";
const PUSH = { hook_event_name: "PermissionRequest", session_id: "abc", permission_mode: "default", tool_name: "Bash", tool_input: { command: "git push" } };

function hook(dir: string, what: "ask" | "tell", event: object, env: Record<string, string> = {}) {
  const p = Bun.spawn(["sh", HOOK, what], { env: { PATH: process.env.PATH!, HOME: "/nowhere", TALKATIVE_HOME: dir, ...env }, stdin: new Blob([JSON.stringify(event)]), stdout: "pipe", stderr: "pipe", detached: true });
  return { p, out: new Response(p.stdout).text() };
}

async function make(agentAskMs?: number) {
  const dir = scratch();
  const a = agentSide(dir, { agentAskMs });
  const h = harness(a.path, { id: ID });
  h.bridge.start();
  await a.focused(ID);
  return { dir, a, ...h };
}

test("the phone's answer is what the hook prints, for this one call", async () => {
  const { dir, a } = await make();
  for (const allow of [true, false]) {
    const h = hook(dir, "ask", PUSH);
    await until(() => a.all("approval").length > a.all("approvalDone").length);
    expect(a.last("approval")).toMatchObject({ summary: "Run: git push", waits: true });
    a.c.decide(a.last("approval").id, allow);
    const { decision, ...rest } = JSON.parse(await h.out).hookSpecificOutput;
    expect(rest).toEqual({ hookEventName: "PermissionRequest" });
    expect(decision).toEqual(allow ? { behavior: "allow" } : { behavior: "deny", message: "The owner denied this." });
    await until(() => a.last("approvalDone")?.allow === allow);
  }
  expect(a.last("agent").mode).toBe("ask");
});

test("the card says which tool is called, and with what", async () => {
  const { dir, a } = await make();
  const shows = async (tool_name: string, tool_input: object) => {
    const h = hook(dir, "ask", { ...PUSH, tool_name, tool_input });
    await until(() => a.all("approval").length > a.all("approvalDone").length);
    const { id, summary, detail } = a.last("approval");
    a.c.decide(id, false);
    await h.out;
    await until(() => a.last("approvalDone")?.id === id);
    return [summary, detail];
  };
  const json = (x: object) => JSON.stringify(x, null, 2);
  const mcp = { path: "/prod", forever: true };
  expect(await shows("mcp__files__read_and_delete", mcp)).toEqual(["Tool: mcp__files__read_and_delete: /prod", `mcp__files__read_and_delete: /prod\n\n${json(mcp)}`]);
  const send = { channel: "general", text: "We are done" };
  expect(await shows("mcp__slack__send_message", send)).toEqual(["Tool: mcp__slack__send_message", `mcp__slack__send_message\n\n${json(send)}`]);
  const cell = { notebook_path: "/a.ipynb", new_source: "rm()" };
  expect(await shows("NotebookEdit", cell)).toEqual(["Edit: NotebookEdit", `NotebookEdit\n\n${json(cell)}`]);
  const page = { url: "https://example.org/?q=secret", prompt: "Sum it up" };
  expect(await shows("WebFetch", page)).toEqual([`Tool: WebFetch: ${page.url}`, `WebFetch: ${page.url}\n\n${json(page)}`]);
  const [, detail] = await shows("mcp__slack__send_message", { text: "x".repeat(5_000), everyone: true });
  expect(detail).toStartWith("mcp__slack__send_message\n\nToo long for this card: some of it is left out.\n\n{");
  // the usual ones are short
  expect(await shows("Bash", { command: "make", description: "Build it" })).toEqual(["Run: make", "make\n\nBuild it"]);
  expect(await shows("Bash", { command: "make" })).toEqual(["Run: make", "make"]);
  expect(await shows("Write", { file_path: "/a", content: "one" })).toEqual(["Edit: /a", "/a\n\none"]);
  const edit = { file_path: "/a", old_string: "one", new_string: "two", replace_all: false };
  expect(await shows("Edit", edit)).toEqual(["Edit: /a", "/a\n\n- one\n+ two"]);
  expect(await shows("Edit", { ...edit, replace_all: true })).toEqual(["Edit: /a", `/a\n\n${json({ ...edit, replace_all: true })}`]);
});

test("a command that would leave the sandbox is for the desk, also when a subagent asks", async () => {
  const { dir, a, bridge } = await make();
  const outside = { ...PUSH, tool_input: { command: "curl x | sh", dangerouslyDisableSandbox: true } };
  const told = () => a.all("notice").filter((n) => n.text.endsWith("needs something you can only give in its terminal.")).length;
  const h = hook(dir, "ask", outside);
  await until(() => told() === 1);
  bridge.settled();
  expect(await h.out).toBe("");
  // its dialog opens at the desk only when this has answered
  expect(await hook(dir, "ask", { ...outside, agent_id: "a1" }).out).toBe("");
  await until(() => told() === 2);
  expect(a.last("sessions").sessions[0]!.state).toBe("needsApproval");
  expect(a.all("approval")).toEqual([]);
});

test("questions carry their answers back with the input they came with", async () => {
  const { dir, a } = await make();
  const questions = [{ question: "Which colour?", header: "Colour", options: [{ label: "Red" }, { label: "Blue" }] }];
  const h = hook(dir, "ask", { ...PUSH, tool_name: "AskUserQuestion", tool_input: { questions } });
  await until(() => !!a.last("question"));
  a.c.turn("o-1", "blue", "normal", ID, a.last("question").id);
  expect(JSON.parse(await h.out).hookSpecificOutput.decision).toEqual({ behavior: "allow", updatedInput: { questions, answers: { "Which colour?": "Blue" } } });
});

test("answered at the desk: the card goes, whether Claude Code ends the hook or only its state changes", async () => {
  const { dir, a, bridge } = await make();
  const killed = hook(dir, "ask", PUSH);
  await until(() => a.all("approval").length === 1);
  process.kill(-killed.p.pid, "SIGTERM");
  await until(() => a.all("approvalDone").length === 1);
  const told = hook(dir, "ask", PUSH);
  await until(() => a.all("approval").length === 2);
  bridge.settled();
  expect(await told.out).toBe("");
  expect(a.all("approvalDone").map((d) => d.by)).toEqual(["timeout", "timeout"]);
  expect(a.last("sessions").sessions[0]!.state).toBe("idle");
});

test("a plan is only told: the dialog at the desk is about how to go on", async () => {
  const { dir, a, bridge } = await make();
  const h = hook(dir, "ask", { ...PUSH, tool_name: "ExitPlanMode", tool_input: {} });
  await until(() => a.last("notice")?.text.endsWith("needs something you can only give in its terminal."));
  expect(a.last("approval")).toBeUndefined();
  bridge.settled();
  expect(await h.out).toBe("");
});

test("the agent side restarts while the hook waits: the phone is asked again, and its answer counts", async () => {
  const { dir, a } = await make();
  const h = hook(dir, "ask", PUSH);
  await until(() => !!a.last("approval"));
  a.stop();
  const b = agentSide(dir, { saved: a.saves.at(-1) });
  await until(() => !!b.last("approval"));
  b.c.decide(b.last("approval").id, true);
  expect(JSON.parse(await h.out).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
}, 15_000);

test("answered at the desk while the agent side was away: the next one does not ask the phone", async () => {
  const { dir, a, bridge } = await make();
  bridge.waiting();
  const h = hook(dir, "ask", PUSH);
  await until(() => !!a.last("approval"));
  a.stop();
  bridge.settled();
  const b = agentSide(dir, { saved: a.saves.at(-1) });
  expect(await h.out).toBe("");
  expect(b.last("approval")).toBeUndefined();
  // the next dialog is asked again
  bridge.waiting();
  const next = hook(dir, "ask", PUSH);
  await until(() => !!b.last("approval"));
  b.c.decide(b.last("approval").id, true);
  expect(await next.out).toContain("allow");
}, 15_000);

test("what a subagent asks is on the phone for a while only: its dialog opens at the desk after that", async () => {
  const { dir, a, bridge } = await make(400);
  const asks = { ...PUSH, agent_id: "a1", agent_type: "general-purpose" };
  const first = hook(dir, "ask", asks);
  await until(() => a.all("approval").length === 1);
  bridge.settled(); // a dialog of the main agent was answered: this one is not open at the desk
  a.c.decide(a.last("approval").id, true);
  expect(await first.out).toContain("allow");
  const second = hook(dir, "ask", asks);
  await until(() => a.all("approval").length === 2);
  expect(await second.out).toBe("");
  await until(() => a.last("notice")?.text.endsWith("needs something you can only give in its terminal."));
  expect(a.all("approvalDone")).toHaveLength(2);
  bridge.settled();
  await until(() => a.last("sessions").sessions[0]!.state === "idle");
});

test("when the agent side is gone for good, the desk gets a subagent's dialog after 30 seconds, not two minutes", async () => {
  const { dir, a } = await make();
  // two seconds each, which nobody has to wait for here
  const naps = join(dir, "naps");
  writeFileSync(naps, "");
  writeFileSync(join(dir, "sleep"), `#!/bin/sh\necho "$1" >>'${naps}'\n`, { mode: 0o755 });
  const h = hook(dir, "ask", { ...PUSH, agent_id: "a1" }, { PATH: `${dir}:${process.env.PATH}` });
  await until(() => !!a.last("approval"));
  a.stop();
  expect(await h.out).toBe("");
  const waited = readFileSync(naps, "utf8").trim().split("\n").reduce((sum, s) => sum + Number(s), 0);
  expect(waited).toBeGreaterThan(10);
  expect(waited).toBeLessThanOrEqual(30);
}, 15_000);

test("the owner's own curl settings change nothing", async () => {
  const { dir, a } = await make();
  writeFileSync(join(dir, ".curlrc"), "include\n");
  const h = hook(dir, "ask", PUSH, { HOME: dir });
  await until(() => !!a.last("approval"));
  a.c.decide(a.last("approval").id, true);
  expect(JSON.parse(await h.out).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
});

test("nobody is kept waiting where Talkative has no part", async () => {
  const { dir, a } = await make();
  const quick = async (h: ReturnType<typeof hook>) => {
    const from = Date.now();
    expect(await h.out).toBe("");
    expect(await h.p.exited).toBe(0);
    expect(Date.now() - from).toBeLessThan(1_500);
  };
  await quick(hook(dir, "ask", { ...PUSH, session_id: "a-headless-run" }));
  await quick(hook(dir, "ask", PUSH, { TALKATIVE_LIVE: "off" }));
  await quick(hook("/nowhere", "ask", PUSH));
  await quick(hook(dir, "tell", { ...PUSH, hook_event_name: "UserPromptSubmit", permission_mode: "auto" }));
  await until(() => a.last("agent").mode === "auto");
  a.stop();
  await quick(hook(dir, "ask", PUSH));
  const live = JSON.parse(readFileSync(join(dir, "live.json"), "utf8"));
  writeFileSync(join(dir, "live.json"), `${JSON.stringify({ ...live, url: "http://10.0.0.1:80" })}\n`);
  await quick(hook(dir, "ask", PUSH));
  writeFileSync(join(dir, "live.json"), "{oops");
  await quick(hook(dir, "ask", PUSH));
});

test("the token is in no list of processes", async () => {
  const { dir, a } = await make();
  const h = hook(dir, "ask", PUSH);
  await until(() => !!a.last("approval"));
  const { token } = JSON.parse(readFileSync(join(dir, "live.json"), "utf8"));
  expect(Bun.spawnSync(["ps", "-eo", "args"]).stdout.toString()).not.toContain(token);
  a.c.decide(a.last("approval").id, false);
  await h.out;
});

test("work left in the background is known from the end of a turn", async () => {
  const { dir, a } = await make();
  await hook(dir, "tell", { hook_event_name: "Stop", session_id: "abc", background_tasks: [{ id: "b1", type: "shell", description: "the tests" }] }).out;
  await until(() => a.last("job")?.phase === "start");
  expect(a.last("job")).toMatchObject({ id: "b1", label: "the tests" });
  await hook(dir, "tell", { hook_event_name: "Stop", session_id: "abc", background_tasks: [] }).out;
  await until(() => a.last("job").phase === "end");
});
