// What the check against the real Codex (test/harness/codex.ts) cannot bring about: a stand-in for its daemon.
import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { atDesk, Codex, modeOf } from "../../src/live/codex";
import type { AgentToVoice } from "../../src/shared/link";
import { openConnector, type LiveSide } from "../../src/t3/setup";
import { agentSide, cleanUp, cleanups, scratch, until } from "./helpers";

afterEach(cleanUp);

const THREAD = { id: "t-1", cwd: "/tmp/shop", name: "fix the login", preview: "", model: "gpt", status: { type: "idle" }, source: "vscode", threadSource: "user", parentThreadId: null, ephemeral: false };
type Thread = typeof THREAD | Record<string, unknown>;

/** What a method gives when the daemon hangs. */
const NOTHING = Symbol();

/** `answers`: what a method gives, instead of what the daemon usually does. */
function daemon(home: string, o: { threads?: Thread[]; answers?: Record<string, (params: any) => unknown> } = {}) {
  const threads = new Map((o.threads ?? [THREAD]).map((t: any) => [t.id, structuredClone(t)]));
  const got: { method: string; params: any }[] = [];
  const answered: any[] = [];
  const clients = new Set<any>();
  let turn: any = null;
  const usual: Record<string, (p: any) => unknown> = {
    initialize: () => ({ userAgent: "x" }),
    "thread/loaded/list": () => ({ data: [...threads.keys()] }),
    "thread/read": (p) => ({ thread: threads.get(p.threadId) }),
    "thread/turns/list": () => ({ data: [{ id: "old", status: "completed", items: [] }] }),
    "thread/resume": (p) => ({ thread: threads.get(p.threadId), model: "gpt", approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: { type: "workspaceWrite" }, initialTurnsPage: { data: turn ? [turn] : [] } }),
    "turn/start": () => ({ turn: { id: "turn-1" } }),
    "thread/backgroundTerminals/list": () => ({ data: [] }),
  };
  const path = join(home, "real.sock");
  const link = join(home, "app-server-control", "app-server-control.sock");
  mkdirSync(join(home, "app-server-control"), { recursive: true });
  const server = Bun.serve({
    unix: path,
    fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      open: (ws) => void clients.add(ws),
      close: (ws) => void clients.delete(ws),
      message(ws, m) {
        const { id, method, params, result } = JSON.parse(String(m));
        if (!method) return void answered.push({ id, result });
        got.push({ method, params });
        if (id === undefined) return;
        try {
          const result = (o.answers?.[method] ?? usual[method] ?? (() => ({})))(params);
          if (result !== NOTHING) ws.send(JSON.stringify({ id, result }));
        } catch (e) {
          ws.send(JSON.stringify({ id, error: { code: -32600, message: (e as Error).message, data: (e as any).data } }));
        }
      },
    },
  });
  symlinkSync(path, link);
  const send = (message: object) => { for (const ws of clients) ws.send(JSON.stringify(message)); };
  const say = (method: string, params: object) => send({ method, params: { threadId: "t-1", ...params } });
  const stop = () => {
    void server.stop(true);
    rmSync(path, { force: true });
    rmSync(link, { force: true });
  };
  cleanups.push(stop);
  return {
    got, answered, threads, say, stop,
    ask: (id: number, method: string, params: object) => send({ id, method, params: { threadId: "t-1", turnId: "turn-1", ...params } }),
    /** the agent works: with what the turn holds so far */
    work(items: object[] = [], id = "turn-1") {
      turn = { id, status: "inProgress", items };
      threads.get("t-1").status = { type: "active" };
      say("thread/status/changed", { status: { type: "active", activeFlags: [] } });
    },
    rest(status = "completed", id = "turn-1") {
      turn = { id, status, items: [] };
      threads.get("t-1").status = { type: "idle" };
      say("thread/status/changed", { status: { type: "idle" } });
      say("turn/completed", { turn });
    },
    calls: (method: string) => got.filter((g) => g.method === method).map((g) => g.params),
  };
}

const ID = "live-codex-t-1";
/** The voice opens a turn that the owner did not ask for once something is said in it. */
const SPOKEN = [{ type: "agentMessage", id: "m0", text: "On it.", completedAtMs: 1 }];
const words = (clientId: string) => ({ type: "userMessage", id: `u-${clientId}`, clientId, content: [{ type: "text", text: "hi" }], completedAtMs: 1 });

function join_(home: string, o: { others?: () => number | null; callMs?: number } = {}) {
  const a = agentSide(home);
  const codex = new Codex({ client: a.live(), home, lookMs: 20, graceMs: 80, callMs: o.callMs, others: o.others ?? (() => null) });
  codex.start();
  cleanups.push(() => codex.stop());
  return { a, codex };
}

async function make(o: Parameters<typeof daemon>[1] = {}) {
  const home = scratch();
  const d = daemon(home, o);
  const { a } = join_(home);
  await a.focused(ID);
  return { home, d, a };
}

test("only threads that a person has open in a terminal", () => {
  expect(atDesk(THREAD)).toBe(true);
  for (const other of [
    { threadSource: null }, { threadSource: "thread_title" }, { threadSource: "subagent", parentThreadId: "t-0", source: { subAgent: {} } },
    { source: "exec" }, { ephemeral: true }, { canAcceptDirectInput: false },
  ]) expect(atDesk({ ...THREAD, ...other })).toBe(false);
});

test("what it may do unasked", () => {
  expect(modeOf("on-request", "user", "workspaceWrite")).toBe("ask");
  expect(modeOf("on-request", "auto_review", "workspaceWrite")).toBe("auto");
  expect(modeOf("never", "user", "workspaceWrite")).toBe("auto");
  expect(modeOf("never", "user", "dangerFullAccess")).toBe("full");
  expect(modeOf({ granular: {} }, "user", "workspaceWrite")).toBe("ask");
});

test("without a daemon nothing is said, and one that comes later is joined", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const home = scratch();
  const { a } = join_(home);
  await Bun.sleep(80);
  expect(log).not.toHaveBeenCalled();
  daemon(home);
  await a.listed(ID);
  log.mockRestore();
});

test("a socket that a dead daemon left behind is no news", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const home = scratch();
  mkdirSync(join(home, "app-server-control"));
  writeFileSync(join(home, "app-server-control", "app-server-control.sock"), "");
  const { a } = join_(home);
  await Bun.sleep(100);
  rmSync(join(home, "app-server-control"), { recursive: true });
  daemon(home);
  await a.listed(ID);
  expect(log).not.toHaveBeenCalled();
  log.mockRestore();
});

test("a Codex that speaks otherwise is named once in the log and left alone", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const home = scratch();
  const d = daemon(home, { answers: { "thread/loaded/list": () => ({ threads: [] }) } });
  const { a } = join_(home);
  await Bun.sleep(150);
  expect(log).toHaveBeenCalledTimes(1);
  expect(String(log.mock.calls[0])).toContain("version of Codex isn't supported");
  expect(d.calls("initialize").length).toBe(1);
  expect(a.last("sessions")?.sessions ?? []).toEqual([]);
  log.mockRestore();
});

test("one that is shutting down is not taken for that", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  let down = true;
  const home = scratch();
  daemon(home, { answers: { "thread/loaded/list": () => {
    if (down) throw Object.assign(new Error("bye"), { data: { reason: "serverShuttingDown" } });
    return { data: ["t-1"] };
  } } });
  const { a } = join_(home);
  await Bun.sleep(50);
  down = false;
  await a.listed(ID);
  expect(log).not.toHaveBeenCalled();
  log.mockRestore();
});

test("a thread is joined while its agent works, and only then", async () => {
  const { d, a } = await make();
  expect(d.calls("thread/resume")).toEqual([]);
  d.work([words("desk"), { type: "agentMessage", id: "m1", text: "So far", completedAtMs: null }]);
  await until(() => a.all("turnStart").length === 1);
  d.say("item/agentMessage/delta", { turnId: "turn-1", itemId: "m1", delta: ", so good." });
  d.say("item/completed", { turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "So far, so good." } });
  d.rest();
  await until(() => a.all("turnEnd").length === 1);
  expect(a.text(a.last("turnStart").turnId)).toBe("So far, so good.");
  await until(() => d.calls("thread/unsubscribe").length === 1);
  // what comes late belongs to no turn
  d.say("item/completed", { turnId: "turn-1", item: { type: "agentMessage", id: "m2", text: "late" } });
  await Bun.sleep(30);
  expect(a.all("turnStart").length).toBe(1);
});

test("the last turn from before is no news", async () => {
  const { d, a } = await make();
  d.work([], "old");
  await until(() => d.calls("thread/resume").length === 1);
  await Bun.sleep(30);
  expect(a.all("turnStart")).toEqual([]);
});

test("words sent as the turn ends begin the next one", async () => {
  const { d, a } = await make({ answers: { "turn/steer": () => { throw new Error("no active turn to steer"); } } });
  d.work([words("desk"), ...SPOKEN]);
  await until(() => a.all("turnStart").length === 1);
  a.c.turn("o-1", "and this", "normal");
  await until(() => d.calls("turn/start").length === 1);
  const [sent] = d.calls("turn/start");
  expect(sent.clientUserMessageId).toBe(d.calls("turn/steer")[0].clientUserMessageId);
  expect(Object.keys(sent).sort()).toEqual(["clientUserMessageId", "input", "threadId"]); // no change to the session
});

test("words taken back while they begin a turn are stopped, not heard as somebody else's", async () => {
  const { d, a } = await make();
  a.c.turn("o-1", "do it", "normal");
  await until(() => d.calls("turn/start").length === 1);
  const id = d.calls("turn/start")[0].clientUserMessageId;
  void a.live().command({ type: "run.interrupt", threadId: ID, runId: "none", holdQueue: true });
  await until(() => !!a.ended("o-1"));
  d.work([words(id)]);
  await until(() => d.calls("turn/interrupt").length > 0);
  expect(d.calls("turn/interrupt")[0]).toEqual({ threadId: "t-1", turnId: "turn-1" });
  expect(a.all("turnStart").filter((t) => t.origin === "agent")).toEqual([]);
});

test("nor when Codex has the turn before the words, and the first interrupt comes too early for it", async () => {
  for (const known of [true, false]) {
    let early = true;
    const { d, a } = await make({ answers: {
      "turn/start": () => (known ? { turn: { id: "turn-1" } } : NOTHING),
      "turn/interrupt": () => { if (early) throw new Error("no active turn to interrupt"); return {}; },
    } });
    a.c.turn("o-1", "do it", "normal");
    await until(() => d.calls("turn/start").length === 1);
    void a.live().command({ type: "run.interrupt", threadId: ID, runId: "none", holdQueue: true });
    await until(() => !!a.ended("o-1") && (!known || d.calls("turn/interrupt").length === 1));
    early = false;
    const before = d.calls("turn/interrupt").length;
    d.work([]);
    await until(() => d.calls("thread/resume").length === 1);
    d.say("item/started", { turnId: "turn-1", item: words(d.calls("turn/start")[0].clientUserMessageId) });
    await until(() => d.calls("turn/interrupt").length > before);
    cleanUp();
  }
});

test("nor does taking them back end what the turn before left running", async () => {
  const { d, a } = await make({
    threads: [THREAD, { ...THREAD, id: "t-2", parentThreadId: "t-1", sessionId: "t-1", threadSource: "subagent", source: { subAgent: {} } }],
    answers: {
      "thread/turns/list": (p) => ({ data: [{ id: `turn-of-${p.threadId}`, status: p.threadId === "t-2" ? "inProgress" : "completed", items: [] }] }),
      "thread/backgroundTerminals/list": () => ({ data: [{ itemId: "server", processId: "3", command: "bun dev" }] }),
      "turn/start": () => ({ turn: { id: "turn-2" } }),
    },
  });
  await until(() => d.calls("thread/read").some((p) => p.threadId === "t-2"));
  d.work([words("desk"), ...SPOKEN, { type: "commandExecution", id: "server", command: "bun dev", commandActions: [], status: "inProgress" }]);
  await until(() => a.all("tool").length > 0);
  d.rest();
  await until(() => a.all("turnEnd").length === 1);
  a.c.turn("o-1", "do it", "normal");
  await until(() => d.calls("turn/start").length === 1);
  void a.live().command({ type: "run.interrupt", threadId: ID, runId: "none", holdQueue: true });
  await until(() => !!a.ended("o-1"));
  d.work([words(d.calls("turn/start")[0].clientUserMessageId)], "turn-2");
  await until(() => d.calls("turn/interrupt").length > 1);
  await Bun.sleep(700); // it looks for commands twice
  expect(d.calls("thread/backgroundTerminals/terminate")).toEqual([]);
  expect(d.calls("turn/interrupt").every((p) => p.turnId === "turn-2")).toBe(true);
});

test("words that a hung Codex gets to later are stopped: the owner heard that they failed", async () => {
  const home = scratch();
  const d = daemon(home, { answers: { "turn/start": () => NOTHING } });
  const { a } = join_(home, { callMs: 60 });
  await a.focused(ID);
  a.c.turn("o-1", "do it", "normal");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")).toMatchObject({ ok: false, error: "Codex didn't answer" });
  d.work([words(d.calls("turn/start")[0].clientUserMessageId), ...SPOKEN]);
  await until(() => d.calls("turn/interrupt").length > 0);
  expect(a.all("turnStart").filter((t) => t.origin === "agent")).toEqual([]);
});

test("one that hangs from the start keeps no socket of ours", async () => {
  const home = scratch();
  mkdirSync(join(home, "app-server-control"));
  let came = 0, open = 0;
  const key = (d: unknown) => /sec-websocket-key: (\S+)/i.exec(String(d))![1];
  const server = createServer((s) => {
    came++;
    open++;
    s.on("error", () => {}).on("close", () => void open--);
    s.once("data", (d) => s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(`${key(d)}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`));
  });
  server.listen(join(home, "app-server-control", "app-server-control.sock"));
  cleanups.push(() => void server.close());
  join_(home, { callMs: 30 });
  await until(() => came > 2);
  await until(() => open < 2);
});

test("stop ends this turn's command, not one that ran before, and pauses a goal", async () => {
  const { d, a } = await make({ answers: {
    "thread/backgroundTerminals/list": () => ({ data: [{ itemId: "mine", processId: "7", command: "bun test" }, { itemId: "older", processId: "3", command: "bun dev" }] }),
    "thread/goal/get": () => ({ goal: { status: "active" } }),
  } });
  d.work([words("desk"), { type: "commandExecution", id: "mine", command: "/bin/bash -lc 'bun test'", commandActions: [], status: "inProgress" }]);
  await until(() => a.all("tool").length === 1);
  expect(a.last("tool").summary).toBe("Run: bun test");
  a.c.interrupt();
  await until(() => d.calls("thread/backgroundTerminals/terminate").length > 0);
  expect(new Set(d.calls("thread/backgroundTerminals/terminate").map((p) => p.processId))).toEqual(new Set(["7"]));
  expect(d.calls("thread/goal/set")).toEqual([{ threadId: "t-1", status: "paused" }]);
});

test("stop reaches the subagents at work, and no other session's", async () => {
  const sub = (id: string, of: string) => ({ ...THREAD, id, parentThreadId: of, sessionId: of, threadSource: "subagent", source: { subAgent: {} } });
  const { d, a } = await make({
    threads: [THREAD, { ...THREAD, id: "t-9", name: "the other" }, sub("busy", "t-1"), sub("done", "t-1"), sub("theirs", "t-9")],
    answers: {
      "thread/turns/list": (p) => ({ data: [{ id: `turn-${p.threadId}`, status: p.threadId === "busy" || p.threadId === "theirs" ? "inProgress" : "completed", items: [] }] }),
      "thread/backgroundTerminals/list": (p) => ({ data: [{ itemId: "x", processId: `of-${p.threadId}`, command: "sleep 9" }] }),
    },
  });
  await until(() => ["busy", "done", "theirs"].every((id) => d.calls("thread/read").some((p) => p.threadId === id)));
  d.work([words("desk"), ...SPOKEN]);
  await until(() => a.all("turnStart").length === 1);
  a.c.interrupt();
  await until(() => d.calls("thread/backgroundTerminals/terminate").length > 1);
  expect(d.calls("turn/interrupt")).toEqual([{ threadId: "t-1", turnId: "turn-1" }, { threadId: "busy", turnId: "turn-busy" }]);
  expect(new Set(d.calls("thread/backgroundTerminals/terminate").map((p) => p.processId))).toEqual(new Set(["of-busy"]));
});

test("an approval is for this once; what the phone cannot show is left to the desk without an answer", async () => {
  const { d, a } = await make();
  d.work([words("desk"), ...SPOKEN]);
  await until(() => a.all("turnStart").length === 1);
  d.ask(1, "item/permissions/requestApproval", { itemId: "x", permissions: {} });
  d.ask(2, "mcpServer/elicitation/request", { message: "?" });
  d.ask(3, "item/tool/call", { tool: "x" });
  d.ask(4, "item/tool/requestUserInput", { questions: [{ id: "q", question: "Password?", isSecret: true }] });
  d.ask(5, "item/fileChange/requestApproval", { itemId: "unknown" });
  d.ask(7, "item/commandExecution/requestApproval", { itemId: "c", command: "make", additionalPermissions: { network: {} } });
  d.ask(8, "item/commandExecution/requestApproval", { itemId: "c", kind: "writeStdin", command: "make" });
  d.ask(6, "item/commandExecution/requestApproval", { itemId: "c", command: "git push", availableDecisions: ["accept", "acceptForSession", "cancel"] });
  await until(() => a.all("approval").length === 1);
  a.c.decide(a.last("approval").id, false);
  await until(() => d.answered.length === 1);
  expect(d.answered).toEqual([{ id: 6, result: { decision: "decline" } }]);
  expect(a.all("question")).toEqual([]);
});

test("a card shows the whole command, not the short form Codex has for one that seems only to read", async () => {
  const { d, a } = await make();
  d.ask(1, "item/commandExecution/requestApproval", { itemId: "c", command: "/bin/bash -lc 'cat a.txt | tee b.txt'", commandActions: [{ type: "read", command: "cat a.txt", name: "a.txt", path: "a.txt" }] });
  await until(() => a.all("approval").length === 1);
  expect(a.last("approval").summary).toBe("Run: cat a.txt | tee b.txt");
  d.ask(2, "item/commandExecution/requestApproval", { itemId: "c", command: `/bin/bash -lc "echo it's"`, commandActions: [{ type: "unknown", command: "echo it's" }] });
  await until(() => a.all("approval").length === 2);
  expect(a.last("approval").summary).toBe("Run: echo it's");
});

test("whether an MCP server's tool may run is asked at the desk: the question does not say what the tool gets", async () => {
  for (const question of ["mcp_tool_call_approval_1", "codex-mcp-conversation-grant-1"]) {
    const { d, a } = await make();
    const options = [{ label: "Allow" }, { label: "Cancel" }];
    d.ask(1, "item/tool/requestUserInput", { itemId: "m", questions: [{ id: question, question: 'Allow the opensearch MCP server to run tool "wipe"?', options }] });
    await until(() => a.all("notice").some((n) => n.text.endsWith("needs something you can only give in its terminal.")));
    expect(a.all("question")).toEqual([]);
    cleanUp();
  }
});

test("a card for a long command says that some of it is left out", async () => {
  const { d, a } = await make();
  d.ask(1, "item/commandExecution/requestApproval", { itemId: "c", command: `echo ${"x".repeat(5_000)}; rm -rf y`, reason: "Tidy up" });
  await until(() => a.all("approval").length === 1);
  expect(a.last("approval").detail).toContain("x…\n\nToo long for this card: some of it is left out.\n\nTidy up");
});

test("the owner hears when only the terminal can go on", async () => {
  for (const [method, params] of [
    ["item/permissions/requestApproval", { itemId: "x", permissions: {} }],
    ["mcpServer/elicitation/request", { message: "?" }],
    ["item/tool/requestUserInput", { questions: [{ id: "q", question: "Password?", isSecret: true }] }],
    ["item/fileChange/requestApproval", { itemId: "unknown" }],
    ["item/commandExecution/requestApproval", { itemId: "c", command: "make", additionalPermissions: { network: {} } }],
  ] as const) {
    const { d, a } = await make();
    d.work([words("desk"), ...SPOKEN]);
    await until(() => a.all("turnStart").length === 1);
    d.ask(1, method, params);
    await until(() => a.all("notice").some((n) => n.text.endsWith("needs something you can only give in its terminal.")));
    expect(a.last("sessions").sessions[0]!.state).toBe("needsApproval");
    d.say("serverRequest/resolved", { requestId: 1 });
    await until(() => a.last("sessions").sessions[0]!.state === "working");
    expect(d.answered).toEqual([]);
    cleanUp();
  }
});

test("one that only the terminal can answer does not hide an approval, in a session the owner isn't in", async () => {
  const { d, a } = await make({ threads: [THREAD, { ...THREAD, id: "t-2", name: "the other" }] });
  await a.listed("live-codex-t-2");
  d.ask(1, "mcpServer/elicitation/request", { threadId: "t-2", message: "?" });
  await until(() => a.all("notice").length === 1);
  d.ask(2, "item/commandExecution/requestApproval", { threadId: "t-2", itemId: "c", command: "git push" });
  await until(() => a.all("approval").length === 1);
  expect(a.last("approval").summary).toContain("git push");
});

test("a subagent's approval is its parent's session's", async () => {
  const { d, a } = await make({ threads: [THREAD, { ...THREAD, id: "t-2", parentThreadId: "t-1", sessionId: "t-1", threadSource: "subagent", source: { subAgent: {} } }] });
  d.ask(1, "item/commandExecution/requestApproval", { threadId: "t-2", itemId: "c", command: "touch a" });
  await until(() => a.all("approval").length === 1);
  a.c.decide(a.last("approval").id, true);
  await until(() => d.answered.length === 1);
  d.say("serverRequest/resolved", { threadId: "t-2", requestId: 1 });
  await until(() => a.all("approvalDone").length === 1);
  expect(a.last("sessions").sessions.map((s) => s.id)).toEqual([ID]);
});

test("a daemon that restarts keeps its sessions, and a turn cut off by that ends", async () => {
  let others = 1;
  const home = scratch();
  const d = daemon(home);
  const { a } = join_(home, { others: () => others });
  await a.focused(ID);
  d.work([words("desk"), ...SPOKEN]);
  await until(() => a.all("turnStart").length === 1);
  d.ask(1, "item/commandExecution/requestApproval", { itemId: "c", command: "touch a" });
  await until(() => a.all("approval").length === 1);
  d.say("thread/closed", {});
  d.stop();
  await until(() => a.all("approvalDone").length === 1);
  others = 0; // it has its threads before its terminals are back
  const next = daemon(home, { answers: { "thread/resume": () => ({ thread: THREAD, initialTurnsPage: { data: [{ id: "turn-1", status: "interrupted", items: [] }] } }) } });
  await until(() => a.all("turnEnd").length === 1);
  await until(() => next.calls("thread/unsubscribe").length === 1);
  await Bun.sleep(40);
  others = 1;
  await Bun.sleep(120);
  expect(a.last("sessions")).toMatchObject({ focus: ID, sessions: [{ id: ID, state: "idle" }] });
});

test("it leaves the list with its terminal, or when the daemon does not come back", async () => {
  let others = 1;
  const home = scratch();
  const d = daemon(home);
  const { a } = join_(home, { others: () => others });
  await a.listed(ID);
  others = 0;
  await until(() => a.last("sessions").sessions.length === 0);
  // another terminal opens while this one's session is still loaded
  others = 1;
  await Bun.sleep(80);
  expect(a.last("sessions").sessions).toEqual([]);
  // somebody opened it again, and works in it
  d.work([words("desk")]);
  await a.listed(ID);
  d.rest();
  d.stop();
  await until(() => a.last("sessions").sessions.length === 0);
});

test("Codex turned off is left alone, and joined again once it is on", async () => {
  const home = scratch();
  const d = daemon(home);
  // a terminal is connected too: with nobody there, no session is open
  const terminal = new WebSocket(`ws+unix://${join(home, "real.sock")}`);
  cleanups.push(() => terminal.close());
  const was = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  cleanups.push(() => { if (was === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = was; });
  const out: AgentToVoice[] = [];
  let live!: LiveSide;
  let opened = 0;
  const c = openConnector({ live: { port: 0, off: ["codex"] } }, {
    tokenPath: "", statePath: join(home, "state"), livePath: join(home, "live.json"), emit: (m) => out.push(m), onLive: (l) => (live = l), onOpen: () => opened++,
  });
  cleanups.push(() => c.stop());
  c.start();
  await Bun.sleep(100);
  expect(d.got).toEqual([]);
  const listed = () => out.findLast((m) => m.t === "sessions")?.sessions.map((s) => s.id);

  live.leaveOut([]);
  await until(() => listed()?.join() === ID, 8_000);
  expect(live.open()).toEqual([{ id: "codex", name: "Codex" }]);
  expect(opened).toBe(1);
  live.leaveOut(["codex"]);
  expect(listed()).toEqual([]);
  expect(live.open()).toEqual([]);
  const calls = d.got.length;
  await Bun.sleep(2_200); // it would have looked again by now
  expect(d.got).toHaveLength(calls);
  live.leaveOut([]);
  await until(() => listed()?.join() === ID, 8_000);
  expect(live.unknown("codex")).toBe(false);
}, 20_000);
