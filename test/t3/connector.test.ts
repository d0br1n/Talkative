import { afterEach, expect, test } from "bun:test";
import type { AgentToVoice } from "../../src/shared/link";
import { Connector, type Client, type Saved } from "../../src/t3/connector";
import type { T3Down } from "../../src/t3/client";
import { RpcLostError } from "../../src/t3/rpc";
import { toConfig, toProjection, toShellItem, toThreadItem, type ThreadItem } from "../../src/t3/wire";
import { until } from "../agent/helpers";
import { rig } from "../voice/harness";

const CONFIG = toConfig({
  providers: [
    { instanceId: "claudeAgent", driver: "claudeAgent", displayName: "Claude", enabled: true, status: "ready", models: [
      { slug: "claude-opus-5-6", aliases: ["opus"] }, { slug: "claude-sonnet-5-6", aliases: ["sonnet"] }] },
    { instanceId: "codex", driver: "codex", displayName: "Codex", enabled: true, status: "ready", models: [{ slug: "gpt-6", aliases: [] }] },
    { instanceId: "pi", driver: "pi", displayName: "Pi", enabled: true, status: "error", models: [] },
  ],
  settings: {},
});
const shell = (id: string, o: any = {}) => ({
  id, projectId: "p1", title: id, providerInstanceId: "claudeAgent", modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-5-6" },
  lineage: { relationshipToParent: null }, status: "completed", activityRunStatus: null, settledOverride: null, pendingRuntimeRequest: null, updatedAt: "2026-12-24T10:00:00Z", ...o,
});

const stops: Connector[] = [];
afterEach(() => { for (const c of stops.splice(0)) c.stop(); });

function make(o: { threads?: any[]; projects?: any[]; saved?: Saved } = {}) {
  const out: AgentToVoice[] = [];
  const saves: Saved[] = [];
  const watches = new Map<string, (i: ThreadItem) => void>();
  const projections = new Map<string, any>();
  const reads: string[] = [];
  const calls: { what: string; args: any }[] = [];
  let cb!: { onUp(): void; onDown(w: T3Down, d: string): void; onConfig(c: any): void; onShell(i: any): void };
  let fail: string | Error | null = null;
  const failOnly = new Set<string>();
  let launchGate: Promise<void> | null = null;
  let refresh: () => Promise<void> = async () => {};
  const act = async (what: string, args: any) => {
    calls.push({ what, args });
    if (fail && (!failOnly.size || failOnly.has(what))) throw fail instanceof Error ? fail : new Error(fail);
  };
  const client: Client = {
    start() {}, stop() {}, refreshConfig: () => refresh(), recheck: () => act("recheck", null),
    watch: (id, on) => { watches.set(id, on); return () => { watches.delete(id); }; },
    projection: async (id) => {
      reads.push(id);
      const p = projections.get(id);
      if (p instanceof Error) throw p;
      return toProjection((p instanceof Promise ? await p : p) ?? {});
    },
    command: (c) => act(String(c.type), c),
    launch: async (a) => { await act("launch", a); await launchGate; },
    send: (threadId, messageId, text) => act("send", { threadId, messageId, text }),
  };
  const c = new Connector({
    client: (x) => { cb = x; return client; }, emit: (m) => out.push(m), mode: "auto-accept-edits",
    saved: o.saved ?? { focus: null, followed: [] }, save: (s) => saves.push(s), settleMs: 5, stopWaitMs: 5, refreshMs: 60,
  });
  stops.push(c);
  c.start();
  c.resend(); // a voice is there
  cb.onConfig(CONFIG);
  const snapshot = (threads: any[]) => cb.onShell(toShellItem({ kind: "snapshot", snapshot: { projects: o.projects ?? [{ id: "p1", title: "shop" }], threads } }));
  snapshot(o.threads ?? [shell("billing"), shell("search", { modelSelection: { instanceId: "codex", model: "gpt-6" } })]);
  cb.onUp();
  return {
    c, out, saves, watches, projections, reads, calls, cb, snapshot, failOnly,
    set fail(v: string | Error | null) { fail = v; },
    set launchGate(v: Promise<void> | null) { launchGate = v; },
    set refresh(v: () => Promise<void>) { refresh = v; },
    update: (t: any) => cb.onShell(toShellItem({ kind: "thread.updated", location: "active", thread: t })),
    event: (id: string, type: string, payload: any) => watches.get(id)?.(toThreadItem({ kind: "event", event: { type, payload } })!),
    empty: (id: string) => watches.get(id)?.({ kind: "snapshot", projection: toProjection({}) }),
    last: <T extends AgentToVoice["t"]>(t: T) => out.filter((m) => m.t === t).at(-1) as Extract<AgentToVoice, { t: T }>,
    all: (t: string) => out.filter((m) => m.t === t),
    did: (what: string) => calls.filter((x) => x.what === what).map((x) => x.args),
  };
}

const approvalIn = (id: string, extra: any = {}) => ({
  runtimeRequests: [{ id, kind: "command", status: "pending" }],
  turnItems: [{ id: `i-${id}`, type: "approval_request", requestId: id, requestKind: "command", prompt: "git push", ...extra }],
});
const pending = (id: string, kind = "command", o: any = {}) => ({ status: "running", activityRunStatus: "running", pendingRuntimeRequest: { id, kind, ...o } });

test("lists the sessions and picks none by itself: words with no focus go nowhere", () => {
  const x = make();
  expect(x.last("sessions")).toMatchObject({ focus: null, projects: ["shop"], harnesses: ["Claude", "Codex"] });
  expect(x.last("sessions").sessions.map((s) => [s.title, s.harness, s.state])).toEqual([["billing", "Claude", "idle"], ["search", "Codex", "idle"]]);
  x.c.turn("o-1", "hello", "normal");
  expect(x.calls).toEqual([]);
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-1", ok: false });
});

test("subagents, archived, settled and snoozed threads are not sessions; what needs the owner comes first", () => {
  const x = make({ threads: [
    shell("idle"), shell("work", { status: "running", activityRunStatus: "running" }), shell("sub", { lineage: { relationshipToParent: "subagent" } }),
    shell("old", { settledOverride: "settled" }), shell("gone", { archivedAt: "2026-12-01T00:00:00Z" }), shell("later", { snoozedUntil: "2999-01-01T00:00:00Z" }),
    shell("ask", pending("r")), shell("bg", { pendingBackgroundTasks: [{ taskId: "b", description: "tests" }] }),
  ] });
  expect(x.last("sessions").sessions.map((s) => [s.id, s.state])).toEqual([["ask", "needsApproval"], ["work", "working"], ["bg", "working"], ["idle", "idle"]]);
});

test("a turn goes to the focused session with the spoken style after the owner's words, and is remembered", () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "add a test", "brief");
  expect(x.did("send")[0].threadId).toBe("billing");
  expect(x.did("send")[0].text).toStartWith("add a test\n\n[");
  expect(x.saves.at(-1)).toEqual({ focus: "billing", followed: ["billing"] });
  expect(x.last("agent")).toMatchObject({ state: "ready", backend: "t3", model: "sonnet", effort: "default" });
});

test("moving on ends the old session's turn, stops its stream and leaves its agent alone", () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "go", "normal");
  const { messageId } = x.did("send")[0];
  x.event("billing", "run.created", { id: "r1", status: "running", userMessageId: messageId });
  x.c.focus("search");
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-1", ok: true });
  expect([...x.watches.keys()]).toEqual(["search"]);
  expect(x.did("run.interrupt")).toEqual([]);
  expect(x.last("sessions").focus).toBe("search");
});

test("an unknown session is not focused, and the list says so again", () => {
  const x = make();
  x.c.focus("billing");
  const before = x.all("sessions").length;
  x.c.focus("nope");
  expect(x.all("sessions").length).toBe(before + 1);
  expect(x.last("sessions").focus).toBe("billing");
});

test("the focus is restored after a restart, and dropped when the thread was archived", () => {
  expect(make({ saved: { focus: "billing", followed: ["billing"] } }).last("sessions").focus).toBe("billing");
  const x = make({ saved: { focus: "gone", followed: ["gone"] } });
  expect(x.last("sessions").focus).toBeNull();
  const y = make();
  y.c.focus("billing");
  y.update(shell("billing", { archivedAt: "2026-12-24T11:00:00Z" }));
  expect(y.last("sessions").focus).toBeNull();
  y.c.turn("o-1", "hello", "normal");
  expect(y.calls).toEqual([]);
});

test("a followed session that is not focused is announced once when all its work is over", async () => {
  const x = make({ saved: { focus: "search", followed: ["billing", "search"] } });
  x.projections.set("billing", { messages: [{ id: "a", role: "assistant", text: "All green." }, { id: "b", role: "user", text: "ok" }] });
  x.update(shell("billing", { status: "running", activityRunStatus: "running" }));
  x.update(shell("billing", { pendingBackgroundTasks: [{ taskId: "b", description: "tests" }] }));
  await Bun.sleep(15);
  expect(x.all("sessionEvent")).toEqual([]);
  x.update(shell("billing"));
  x.update(shell("billing"));
  await until(() => x.all("sessionEvent").length > 0);
  await Bun.sleep(15);
  expect(x.all("sessionEvent")).toMatchObject([{ session: "billing", kind: "finished", text: "All green." }]);
});

test("no announcement for the focused session, one never talked to, or one the owner stopped", async () => {
  const x = make({ saved: { focus: "search", followed: ["search", "stopped"] }, threads: [shell("billing"), shell("search"), shell("stopped")] });
  for (const id of ["billing", "search", "stopped"]) {
    x.update(shell(id, { status: "running", activityRunStatus: "running" }));
    x.update(shell(id, id === "stopped" ? { status: "interrupted", latestRunStopRequested: true } : {}));
  }
  await Bun.sleep(25);
  expect(x.all("sessionEvent")).toEqual([]);
});

test("a run that fails while the connection was down is announced after it", async () => {
  const x = make({ saved: { focus: "search", followed: ["billing", "search"] } });
  x.update(shell("billing", { status: "running", activityRunStatus: "running" }));
  x.cb.onDown("unreachable", "closed");
  expect(x.last("agent").state).toBe("unreachable");
  x.snapshot([shell("billing", { status: "failed", lastError: "usage limit reached" }), shell("search")]);
  x.cb.onUp();
  expect(x.last("agent").state).toBe("ready");
  await until(() => x.all("sessionEvent").length > 0);
  expect(x.last("sessionEvent")).toMatchObject({ kind: "failed", text: "usage limit reached" });
});

test("an approval in any session reaches the phone with its session, and only a decision answers it", async () => {
  const x = make();
  x.c.focus("search");
  x.projections.set("billing", approvalIn("r1", { reason: "to publish" }));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  expect(x.last("approval")).toEqual({ t: "approval", id: "r1", tool: "Run", summary: "Run: git push", detail: "git push\n\nto publish", session: "billing", waits: true });
  x.update(shell("billing", { ...pending("r1"), updatedAt: "2026-12-24T10:01:00Z" }));
  await Bun.sleep(5);
  expect(x.all("approval").length).toBe(1);
  expect(x.did("runtime-request.respond")).toEqual([]);
  x.c.decide("unknown", true);
  x.c.decide("r1", false);
  await until(() => x.all("approvalDone").length > 0);
  expect(x.did("runtime-request.respond")).toEqual([{ type: "runtime-request.respond", threadId: "billing", requestId: "r1", decision: "decline" }]);
  expect(x.all("approvalDone")).toEqual([{ t: "approvalDone", id: "r1", allow: false, by: "owner" }]);
});

test("an approval given at the desk takes the card away, with what was decided", async () => {
  const x = make();
  x.projections.set("billing", approvalIn("r1"));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  x.projections.set("billing", { runtimeRequests: [{ id: "r1", kind: "command", status: "resolved", decision: "accept" }] });
  x.update(shell("billing", { status: "running", activityRunStatus: "running" }));
  await until(() => x.all("approvalDone").length > 0);
  expect(x.last("approvalDone")).toMatchObject({ id: "r1", allow: true });
  expect(x.calls).toEqual([]);
});

test("a decision T3 Code did not take leaves the card, and says so", async () => {
  const x = make();
  x.projections.set("billing", approvalIn("r1"));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  x.fail = "gone";
  x.c.decide("r1", true);
  await until(() => x.all("notice").length > 0);
  expect(x.all("approval").length).toBe(2);
  expect(x.all("approvalDone")).toEqual([]);
});

test("words to a session that waits for an approval are sent, decide nothing, and are said to wait", async () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.projections.set("billing", approvalIn("r1"));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  x.c.turn("o-1", "yes do it", "normal");
  expect(x.calls.map((c) => c.what)).toEqual(["send"]);
  expect(x.last("notice").text).toContain("approval");
});

const QUESTIONS = {
  runtimeRequests: [{ id: "q1", kind: "user_input", status: "pending" }],
  turnItems: [{ id: "i", type: "user_input_request", requestId: "q1", questions: [
    { id: "Which colour?", question: "Which colour?", options: [{ label: "Blue" }, { label: "Green" }] }, { id: "Why?", question: "Why?", options: [] }] }],
};

test("questions are asked one at a time, and the owner's words answer them together", async () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.projections.set("billing", QUESTIONS);
  x.update(shell("billing", pending("q1", "user_input")));
  await until(() => x.all("question").length > 0);
  expect(x.last("question")).toEqual({ t: "question", id: "q1", session: "billing", text: "Which colour?", options: ["Blue", "Green"] });
  x.c.turn("o-1", "Green, please.", "normal", "billing", "q1");
  expect(x.last("question")).toMatchObject({ text: "Why?" });
  expect(x.calls).toEqual([]);
  x.c.turn("o-2", "It matches the logo.", "normal", "billing", "q1");
  expect(x.did("runtime-request.respond")).toEqual([
    { type: "runtime-request.respond", threadId: "billing", requestId: "q1", answers: { "Which colour?": "Green", "Why?": "It matches the logo." } }]);
  expect(x.did("send")).toEqual([]);
  expect(x.all("questionDone").length).toBe(1);
});

test("words to another session never answer a question", async () => {
  const x = make();
  x.c.focus("search");
  x.empty("search");
  x.projections.set("billing", QUESTIONS);
  x.update(shell("billing", pending("q1", "user_input")));
  await until(() => x.all("question").length > 0);
  x.c.turn("o-1", "Green", "normal");
  expect(x.calls.map((c) => [c.what, c.args.threadId])).toEqual([["send", "search"]]);
});

test("a new session starts with the next words, on the focused session's project and harness", async () => {
  const x = make();
  x.c.focus("search");
  x.c.newConversation();
  await until(() => x.last("sessions").sessions[0]!.title === "New session");
  const { focus, sessions } = x.last("sessions");
  expect(sessions[0]).toMatchObject({ id: focus, project: "shop", harness: "Codex" });
  expect(x.calls).toEqual([]);
  x.c.turn("o-1", "Speed up the index", "normal");
  await until(() => x.watches.has(focus!));
  expect(x.did("launch")[0]).toMatchObject({ threadId: focus, projectId: "p1", mode: "auto-accept-edits", model: { instanceId: "codex", model: "gpt-6" }, title: "Speed up the index" });
  // T3 Code lists it later, under the same id
  expect(x.last("sessions").focus).toBe(focus);
  x.update(shell(focus!, { title: "Index speed" }));
  expect(x.last("sessions")).toMatchObject({ focus });
  expect(x.last("sessions").sessions.filter((s) => s.id === focus).map((s) => s.title)).toEqual(["Index speed"]);
});

test("words said while the session is being made follow it there", async () => {
  const x = make();
  x.c.focus("search");
  x.c.newConversation();
  await until(() => x.last("sessions").sessions[0]!.title === "New session");
  let open!: () => void;
  x.launchGate = new Promise((r) => (open = r));
  x.c.turn("o-1", "one", "normal");
  x.c.turn("o-2", "two", "normal");
  expect(x.calls.map((c) => c.what)).toEqual(["launch"]);
  open();
  await until(() => x.did("send").length === 1);
  expect(x.did("send")[0]).toMatchObject({ threadId: x.last("sessions").focus });
});

test("a launch that fails says why, and the next words try again", async () => {
  const x = make();
  x.c.focus("search");
  await x.c.newSession("n1", undefined, "Claude");
  x.fail = "disk full";
  x.c.turn("o-1", "one", "normal");
  await until(() => x.all("turnEnd").length > 0);
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-1", ok: false, error: "disk full" });
  x.fail = null;
  x.c.turn("o-2", "two", "normal");
  await until(() => x.did("launch").length === 2);
  expect(x.did("launch")[1].model.instanceId).toBe("claudeAgent");
});

test("a new session is not guessed: several projects are asked about, a harness must be ready", async () => {
  const x = make({ projects: [{ id: "p1", title: "shop" }, { id: "p2", title: "blog" }] });
  await x.c.newSession(crypto.randomUUID());
  expect(x.last("notice").text).toContain("Which project?");
  await x.c.newSession("n2", "blog", "Pi");
  expect(x.last("notice")).toEqual({ t: "notice", text: "Pi isn't ready in T3 Code.", refused: "n2" });
  expect(x.last("sessions").focus).toBeNull();
  await x.c.newSession("n3", "blog", "Codex");
  expect(x.last("sessions").focus).toBe("n3");
  expect(x.last("sessions").sessions[0]).toMatchObject({ project: "blog", harness: "Codex" });
});

test("two projects of one title are named by the folders they are in, and each can be chosen", async () => {
  const x = make({ projects: [
    { id: "p1", title: "shop", workspaceRoot: "/home/owner/work/shop" }, { id: "p2", title: "shop", workspaceRoot: "/home/owner/old/shop" },
    { id: "p3", title: "blog", workspaceRoot: "/home/owner/blog" }, { id: "p4", title: "blog", workspaceRoot: "/srv/blog", archivedAt: "2026-12-01T00:00:00Z" },
  ] });
  expect(x.last("sessions").projects).toEqual(["shop in work", "shop in old", "blog"]);
  expect(x.last("sessions").sessions[0]!.project).toBe("shop in work");
  await x.c.newSession("n1", "shop in old", "Claude");
  expect(x.last("sessions").sessions[0]).toMatchObject({ id: "n1", project: "shop in old" });
  x.c.turn("o-1", "hello", "normal", "n1");
  expect(x.did("launch")[0].projectId).toBe("p2");
});

test("as much of where they are as it takes tells projects of one title apart", async () => {
  const names = (...roots: string[]) => make({ projects: roots.map((workspaceRoot, i) => ({ id: `p${i + 1}`, title: "api", workspaceRoot })) }).last("sessions").projects;
  expect(names("/w/shop/packages/api", "/w/blog/packages/api", "/srv/api")).toEqual(["api in shop/packages", "api in blog/packages", "api in srv"]);
  expect(names("C:\\work\\api", "C:\\old\\api")).toEqual(["api in work", "api in old"]);
  expect(names("/w/one", "/w/two")).toEqual(["api in /w/one", "api in /w/two"]);
  expect(names("/w/api")).toEqual(["api"]);
  // without folders there is one name for both: then it is the one the owner is in
  const x = make({ projects: [{ id: "p2", title: "shop" }, { id: "p1", title: "shop" }] });
  x.c.focus("billing");
  await x.c.newSession("n1", "shop", "Claude");
  x.c.turn("o-1", "hello", "normal", "n1");
  expect(x.did("launch")[0].projectId).toBe("p1");
});

test("a harness that is not ready is asked for once more, and only then waited for", async () => {
  const x = make();
  let asked = 0;
  x.refresh = async () => void asked++;
  await x.c.newSession("n1", "shop", "Codex");
  expect(asked).toBe(0);
  x.refresh = async () => { asked++; x.cb.onConfig({ ...CONFIG, providers: CONFIG.providers.map((p) => ({ ...p, ready: true, models: [{ slug: "m", aliases: [], isDefault: false }] })) }); };
  await x.c.newSession("n2", "shop", "Pi");
  expect(asked).toBe(1);
  expect(x.last("sessions")).toMatchObject({ focus: "n2" });
  expect(x.did("recheck")).toEqual([]);
});

test("while it waits for that, the owner goes back, T3 Code goes away, or no answer comes", async () => {
  const waiting = async (meanwhile: (x: ReturnType<typeof make>) => void) => {
    const x = make();
    x.c.focus("billing");
    let answer!: () => void;
    x.refresh = () => new Promise((r) => (answer = r));
    const made = x.c.newSession("n1", "shop", "Pi");
    meanwhile(x);
    if (!x.all("notice").length) queueMicrotask(answer);
    await made;
    return x;
  };
  const back = await waiting((x) => x.c.focus("billing"));
  expect([back.last("sessions").focus, back.all("notice")]).toEqual(["billing", []]);
  const gone = await waiting((x) => x.cb.onDown("unreachable", "closed"));
  expect(gone.all("notice")).toContainEqual({ t: "notice", text: expect.stringContaining("T3 Code"), refused: "n1" });
  gone.cb.onUp();
  expect(gone.last("sessions").focus).toBe("billing");
  const x = make();
  x.refresh = () => new Promise(() => {});
  await x.c.newSession("n1", "shop", "Pi");
  expect(x.last("notice")).toEqual({ t: "notice", text: "Pi isn't ready in T3 Code.", refused: "n1" });
});

test("with no agent ready T3 Code is asked to look, whichever way the owner asked for a session", async () => {
  const x = make({ projects: [{ id: "p1", title: "shop" }, { id: "p2", title: "blog" }] });
  x.cb.onConfig({ ...CONFIG, providers: CONFIG.providers.map((p) => ({ ...p, ready: false })) });
  x.c.newConversation();
  expect(x.did("recheck")).toHaveLength(1);
  x.c.harnesses();
  expect(x.did("recheck")).toHaveLength(2);
});

test("a new session with another harness and project than the focused one gets a model that harness has", async () => {
  const x = make({ projects: [{ id: "p1", title: "shop" }, { id: "p2", title: "blog" }] });
  x.c.focus("billing");
  await x.c.newSession("n1", "blog", "Codex");
  x.c.turn("o-1", "hello", "normal", "n1");
  expect(x.did("launch")[0]).toMatchObject({ projectId: "p2", model: { instanceId: "codex", model: "gpt-6" } });
});

test("another harness gets the model the owner last used it with, else T3 Code's default for it, else its first", async () => {
  const codex = (...models: any[]) => ({ ...CONFIG, providers: toConfig({ providers: [
    { instanceId: "claudeAgent", driver: "claudeAgent", displayName: "Claude", status: "ready", models: [{ slug: "claude-opus-5-6" }] },
    { instanceId: "codex", driver: "codex", displayName: "Codex", status: "ready", models },
  ] }).providers });
  const started = async (threads: any[], ...models: any[]) => {
    const x = make({ threads: [shell("billing"), ...threads] });
    x.cb.onConfig(codex(...models));
    x.c.focus("billing");
    await x.c.newSession("n1", "shop", "Codex");
    x.c.turn("o-1", "hello", "normal", "n1");
    return x.did("launch")[0].model;
  };
  const used = (id: string, model: string, at: string, o: any = {}) => shell(id, { modelSelection: { instanceId: "codex", model, options: [{ id: "effort", value: "high" }] }, updatedAt: at, ...o });
  const models = [{ slug: "free" }, { slug: "best", isDefault: true }, { slug: "mine" }, { slug: "old" }];
  expect(await started([], { slug: "free" }, { slug: "other" })).toEqual({ instanceId: "codex", model: "free" });
  expect(await started([], ...models)).toEqual({ instanceId: "codex", model: "best" });
  // the latest is one that is gone, and an agent's own does not count
  const threads = [
    used("a", "old", "2026-12-20T10:00:00Z"), used("b", "mine", "2026-12-22T10:00:00Z", { settledOverride: "settled" }), used("c", "gone", "2026-12-24T10:00:00Z"),
    used("d", "free", "2026-12-25T10:00:00Z", { lineage: { relationshipToParent: "subagent" } }),
  ];
  expect(await started(threads, ...models)).toEqual({ instanceId: "codex", model: "mine", options: [{ id: "effort", value: "high" }] });
});

test("a harness that gets ready later is told, and can be chosen", async () => {
  const x = make();
  x.cb.onConfig({ ...CONFIG, providers: CONFIG.providers.map((p) => (p.instanceId === "pi" ? { ...p, ready: true, models: [{ slug: "pi-1", aliases: [], isDefault: false }] } : p)) });
  expect(x.last("sessions").harnesses).toEqual(["Claude", "Codex", "Pi"]);
  await x.c.newSession("n1", "shop", "Pi");
  expect(x.last("sessions").sessions[0]).toMatchObject({ id: "n1", harness: "Pi" });
});

test("stop cancels the owner's queued words, then interrupts and holds the queue", async () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "one", "normal");
  x.c.turn("o-2", "two", "normal");
  const [a, b] = x.did("send");
  x.event("billing", "run.created", { id: "r1", status: "running", userMessageId: a.messageId });
  x.event("billing", "run.created", { id: "r2", status: "queued", userMessageId: b.messageId });
  x.c.interrupt();
  await until(() => x.did("run.interrupt").length > 0);
  expect(x.calls.slice(2).map((c) => [c.what, c.args.runId, c.args.holdQueue])).toEqual([["queued-run.cancel", "r2", undefined], ["run.interrupt", "r1", true]]);
});

test("model and effort change the focused Claude session, and only that", async () => {
  const x = make();
  x.c.focus("billing");
  x.c.settings("opus", "high");
  await until(() => x.last("agent").model === "opus");
  expect(x.did("thread.model-selection.set")[0]).toMatchObject({ threadId: "billing", modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-6", options: [{ id: "effort", value: "high" }] } });
  expect(x.last("agent").effort).toBe("high");
  x.c.focus("search");
  x.c.settings("opus");
  expect(x.did("thread.model-selection.set").length).toBe(1);
  expect(x.last("notice").text).toContain("Claude");
  expect(x.last("agent").model).toBe("gpt-6");
});

const SET = "thread.runtime-mode.set";
const RUNNING = { status: "running", activityRunStatus: "running" };
const ACTIVE = "Thread billing has an active turn. Stop the current turn to change the runtime mode.";

test("the mode of the focused session is told, as the app shows it", () => {
  const x = make({ threads: [
    shell("a", { runtimeMode: "approval-required" }), shell("b", { runtimeMode: "auto-accept-edits" }), shell("c", { runtimeMode: "auto" }),
    shell("d", { runtimeMode: "full-access" }), shell("e", { runtimeMode: "read-only" }),
  ] });
  expect(["a", "b", "c", "d", "e"].map((id) => { x.c.focus(id); return x.last("agent").mode; })).toEqual(["ask", "ask", "auto", "full", undefined]);
  x.update(shell("e", { runtimeMode: "auto" })); // changed in T3 Code
  expect(x.last("agent").mode).toBe("auto");
  expect(x.did(SET)).toEqual([]);
});

test("auto mode is set on the focused session alone, and back to the mode sessions are started in", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "full-access" }), shell("search", { runtimeMode: "auto-accept-edits" })] });
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "auto");
  await until(() => x.last("agent").mode === "auto");
  x.c.settings(undefined, undefined, "ask");
  await until(() => x.last("agent").mode === "ask");
  expect(x.did(SET)).toEqual([{ type: SET, threadId: "billing", runtimeMode: "auto" }, { type: SET, threadId: "billing", runtimeMode: "auto-accept-edits" }]);
  expect(x.did("thread.model-selection.set")).toEqual([]);
  expect(x.all("notice")).toEqual([]);
});

test("a mode chosen while the agent works waits for its end, wherever the owner is by then", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits", ...RUNNING }), shell("search", { runtimeMode: "auto-accept-edits" })] });
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "auto");
  expect(x.last("agent")).toMatchObject({ mode: "ask", nextMode: "auto" });
  x.c.focus("search");
  expect(x.last("agent")).toMatchObject({ mode: "ask" });
  expect(x.last("agent").nextMode).toBeUndefined();
  x.update(shell("billing", { runtimeMode: "auto-accept-edits", ...RUNNING, title: "still" }));
  expect(x.did(SET)).toEqual([]);
  x.update(shell("billing", { runtimeMode: "auto-accept-edits" }));
  expect(x.did(SET)).toEqual([{ type: SET, threadId: "billing", runtimeMode: "auto" }]);
  await Bun.sleep(1);
  x.c.focus("billing");
  expect(x.last("agent").mode).toBe("auto");
  expect(x.last("agent").nextMode).toBeUndefined();
});

test("an auto taken back before the agent is done is never sent", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits", ...RUNNING })] });
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "auto");
  x.c.settings(undefined, undefined, "ask");
  expect(x.last("agent").mode).toBe("ask");
  expect(x.last("agent").nextMode).toBeUndefined();
  x.update(shell("billing", { runtimeMode: "auto-accept-edits" }));
  expect(x.did(SET).map((c) => c.runtimeMode)).toEqual(["auto-accept-edits"]);
  await Bun.sleep(1);
  x.update(shell("billing", { runtimeMode: "auto-accept-edits", title: "later" }));
  expect(x.did(SET).length).toBe(1);
});

test("ask, chosen while auto is on its way to T3 Code, wins", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits" })] });
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "auto");
  x.c.settings(undefined, undefined, "ask");
  await until(() => x.did(SET).length === 2);
  await Bun.sleep(1);
  expect(x.did(SET).map((c) => c.runtimeMode)).toEqual(["auto", "auto-accept-edits"]);
  expect(x.last("agent").mode).toBe("ask");
});

test("a turn T3 Code knew of first keeps the mode waiting; any other refusal is told and dropped", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits" })] });
  x.c.focus("billing");
  x.fail = ACTIVE;
  x.c.settings(undefined, undefined, "auto");
  await until(() => x.last("agent").nextMode === "auto");
  expect(x.all("notice")).toEqual([]);
  x.fail = "your organization limits threads to Supervised";
  x.update(shell("billing", { runtimeMode: "auto-accept-edits" }));
  await until(() => x.all("notice").length > 0);
  expect(x.last("notice").text).toContain("limits threads");
  await Bun.sleep(1);
  expect(x.last("agent")).toMatchObject({ mode: "ask" });
  expect(x.last("agent").nextMode).toBeUndefined();
  x.update(shell("billing", { runtimeMode: "auto-accept-edits" }));
  expect(x.did(SET).length).toBe(2);
});

test("a mode whose answer was lost is asked for again after the reconnect", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits" })] });
  x.c.focus("billing");
  x.fail = new RpcLostError("closed");
  x.c.settings(undefined, undefined, "auto");
  await Bun.sleep(1);
  x.cb.onDown("unreachable", "closed");
  x.fail = null;
  x.cb.onUp();
  await until(() => x.last("agent").mode === "auto");
  expect(x.did(SET).length).toBe(2);
});

test("ask, chosen while a launch fails, is how the session starts when it is tried again", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto" })] });
  x.c.focus("billing");
  await x.c.newSession("n1");
  x.fail = "disk full";
  x.c.turn("o-1", "go", "normal");
  x.c.settings(undefined, undefined, "ask");
  await until(() => x.all("turnEnd").length > 0);
  x.fail = null;
  x.c.turn("o-2", "go", "normal");
  expect(x.did("launch").map((l) => l.mode)).toEqual(["auto", "auto-accept-edits"]);
});

test("a mode is not promised without T3 Code, without a session, or to an agent that has none", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits" })] });
  x.c.settings(undefined, undefined, "auto");
  expect(x.last("notice").text).toBe("Pick a session first.");
  x.c.focus("billing");
  x.cb.onConfig({ ...CONFIG, providers: CONFIG.providers.map((p) => ({ ...p, modes: ["approval-required", "full-access"] })) });
  x.c.settings(undefined, undefined, "auto");
  expect(x.last("notice").text).toBe("Claude has no auto mode in T3 Code.");
  x.cb.onConfig(CONFIG);
  x.cb.onDown("unreachable", "closed");
  x.c.settings(undefined, undefined, "auto");
  expect(x.last("notice").text).toContain("isn't connected");
  x.cb.onUp();
  await Bun.sleep(1);
  expect(x.did(SET)).toEqual([]);
});

test("a new session takes the mode of the one it is started from, but never full access", async () => {
  for (const [from, mode] of [["auto", "auto"], ["approval-required", "auto-accept-edits"], ["full-access", "auto-accept-edits"], [undefined, "auto-accept-edits"]]) {
    const x = make({ threads: [shell("billing", { runtimeMode: from })] });
    x.c.focus("billing");
    await x.c.newSession("n1");
    expect(x.last("agent").mode).toBe(mode === "auto" ? "auto" : "ask");
    x.c.turn("o-1", "go", "normal");
    expect(x.did("launch")[0].mode).toBe(mode);
  }
});

test("another agent does not get more than it has, or than the owner gave it", async () => {
  for (const [from, modes, mode] of [["auto", ["approval-required", "auto-accept-edits"], "auto-accept-edits"], ["auto", null, "auto"], ["full-access", null, "auto-accept-edits"]] as const) {
    const x = make({ threads: [shell("billing", { runtimeMode: from })] });
    x.cb.onConfig({ ...CONFIG, providers: CONFIG.providers.map((p) => (p.instanceId === "codex" ? { ...p, modes: modes && [...modes] } : p)) });
    x.c.focus("billing");
    await x.c.newSession("n1", "shop", "Codex");
    x.c.turn("o-1", "go", "normal", "n1");
    expect(x.did("launch")[0]).toMatchObject({ mode, model: { instanceId: "codex" } });
  }
});

test("a session about to be made starts in the mode chosen for it", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits" })] });
  x.c.focus("billing");
  await x.c.newSession("n1");
  x.c.settings(undefined, undefined, "auto");
  expect(x.last("agent")).toMatchObject({ mode: "auto" });
  x.c.turn("o-1", "go", "normal");
  expect(x.did("launch")[0].mode).toBe("auto");
  await until(() => x.watches.has("n1"));
  x.update(shell("n1", { runtimeMode: "auto" }));
  expect(x.did(SET)).toEqual([]);
});

test("a mode chosen while the session is being made does not count until its first work is over", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits" })] });
  x.c.focus("billing");
  await x.c.newSession("n1");
  let open!: () => void;
  x.launchGate = new Promise((r) => (open = r));
  x.c.turn("o-1", "go", "normal");
  x.c.settings(undefined, undefined, "auto");
  expect(x.last("agent")).toMatchObject({ mode: "ask", nextMode: "auto" });
  open();
  await until(() => x.watches.has("n1"));
  x.update(shell("billing", { runtimeMode: "auto-accept-edits" })); // T3 Code lists the new one later
  expect(x.last("agent")).toMatchObject({ model: "sonnet", mode: "ask", nextMode: "auto" });
  x.update(shell("n1", { runtimeMode: "auto-accept-edits", ...RUNNING }));
  expect(x.did(SET)).toEqual([]);
  x.update(shell("n1", { runtimeMode: "auto-accept-edits" }));
  await until(() => x.last("agent").mode === "auto");
  expect(x.did(SET)).toEqual([{ type: SET, threadId: "n1", runtimeMode: "auto" }]);
});

test("a launch that failed is tried again in the mode chosen last", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "auto-accept-edits" })] });
  x.c.focus("billing");
  await x.c.newSession("n1");
  x.fail = "disk full";
  x.c.turn("o-1", "go", "normal");
  x.c.settings(undefined, undefined, "auto");
  await until(() => x.all("turnEnd").length > 0);
  x.fail = null;
  x.c.settings(undefined, undefined, "ask");
  x.c.turn("o-2", "go", "normal");
  expect(x.did("launch").map((l) => l.mode)).toEqual(["auto-accept-edits", "auto-accept-edits"]);
  await until(() => x.watches.has("n1"));
  x.update(shell("n1", { runtimeMode: "auto-accept-edits" }));
  expect(x.did(SET)).toEqual([]);
});

const AUTO = { runtimeMode: "auto" };
const ASK = { runtimeMode: "auto-accept-edits" };
const later = () => Bun.sleep(1);

test("ask, chosen while T3 Code is away, takes back the auto that waited", async () => {
  const x = make({ threads: [shell("billing", { ...ASK, ...RUNNING })] });
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "auto");
  x.cb.onDown("unreachable", "closed");
  x.c.settings(undefined, undefined, "ask");
  expect(x.last("agent")).toMatchObject({ state: "unreachable", mode: "ask" });
  expect(x.last("agent").nextMode).toBeUndefined();
  expect(x.last("notice").text).toContain("ask you again");
  x.c.settings(undefined, undefined, "auto"); // refused: the ask stays
  x.snapshot([shell("billing", ASK)]);
  x.cb.onUp();
  await later();
  expect(x.did(SET).map((c) => c.runtimeMode)).toEqual(["auto-accept-edits"]);
  expect(x.last("agent").mode).toBe("ask");
});

test("ask, chosen while an auto may or may not have reached T3 Code, wins after the reconnect", async () => {
  const x = make({ threads: [shell("billing", ASK)] });
  x.c.focus("billing");
  x.fail = new RpcLostError("closed");
  x.c.settings(undefined, undefined, "auto");
  await later();
  x.cb.onDown("unreachable", "closed");
  x.c.settings(undefined, undefined, "ask");
  x.fail = null;
  x.snapshot([shell("billing", AUTO)]); // it had
  x.cb.onUp();
  await until(() => x.last("agent").mode === "ask");
  expect(x.did(SET).map((c) => c.runtimeMode)).toEqual(["auto", "auto-accept-edits"]);
});

test("ask, chosen while T3 Code is away, is how a session about to be made starts", async () => {
  const x = make({ threads: [shell("billing", AUTO)] });
  x.c.focus("billing");
  await x.c.newSession("n1");
  x.cb.onDown("unreachable", "closed");
  x.c.settings(undefined, undefined, "ask");
  x.cb.onUp();
  x.c.turn("o-1", "go", "normal");
  expect(x.did("launch")[0].mode).toBe("auto-accept-edits");
});

test("work left in the background holds a mode back like a turn does", async () => {
  const x = make({ threads: [shell("billing", { ...AUTO, ...RUNNING })] });
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "ask");
  x.fail = "The current session is still running background agents or commands, and this change would end them. Wait for them to finish, or press Stop, then try again.";
  const background = { pendingBackgroundTasks: [{ taskId: "b", description: "dev server" }] };
  x.update(shell("billing", { ...AUTO, ...background }));
  await later();
  expect(x.last("agent")).toMatchObject({ mode: "auto", nextMode: "ask" });
  expect(x.all("notice")).toEqual([]);
  x.fail = null;
  x.update(shell("billing", AUTO));
  await until(() => x.last("agent").mode === "ask");
});

test("a choice that T3 Code has taken does not undo what is chosen there after it", async () => {
  const x = make({ threads: [shell("billing", { ...AUTO, ...RUNNING })] });
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "ask");
  x.c.settings(undefined, undefined, "auto"); // as it is
  x.update(shell("billing", { runtimeMode: "approval-required", ...RUNNING }));
  expect(x.last("agent")).toMatchObject({ mode: "ask" });
  expect(x.last("agent").nextMode).toBeUndefined();
  x.update(shell("billing", { runtimeMode: "approval-required" }));
  await later();
  expect(x.did(SET)).toEqual([]);
});

test("ask, chosen for a session being made, holds when the owner has moved on before T3 Code lists it", async () => {
  const x = make({ threads: [shell("billing", AUTO), shell("search", ASK)] });
  x.c.focus("billing");
  await x.c.newSession("n1");
  let open!: () => void;
  x.launchGate = new Promise((r) => (open = r));
  x.c.turn("o-1", "go", "normal");
  x.c.settings(undefined, undefined, "ask");
  x.c.focus("search");
  open();
  await later();
  x.update(shell("search", { ...ASK, title: "another change" }));
  x.update(shell("n1", { ...AUTO, ...RUNNING }));
  x.update(shell("n1", AUTO));
  expect(x.did(SET)).toEqual([{ type: SET, threadId: "n1", runtimeMode: "auto-accept-edits" }]);
});

test("a restart of the agent side forgets an auto that waited, but never an ask", async () => {
  for (const [had, choice, mode] of [[AUTO, "ask", "ask"], [ASK, "auto", "ask"]] as const) {
    const x = make({ threads: [shell("billing", { ...had, ...RUNNING })] });
    x.c.focus("billing");
    x.c.settings(undefined, undefined, choice);
    const y = make({ saved: x.saves.at(-1)!, threads: [shell("billing", { ...had, ...RUNNING })] });
    expect(y.last("agent").nextMode).toBe(choice === "ask" ? "ask" : undefined);
    y.update(shell("billing", had));
    await later();
    expect(y.last("agent").mode).toBe(mode);
    expect(y.saves.at(-1)?.asks).toBeUndefined();
  }
});

test("an auto that waits is forgotten when the voice is gone, for the owner may take it back now; an ask is not", async () => {
  const x = make({ threads: [shell("billing", { ...ASK, ...RUNNING }), shell("search", { ...AUTO, ...RUNNING })] });
  x.c.focus("search");
  x.c.settings(undefined, undefined, "ask");
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "auto");
  x.c.linkDown();
  x.update(shell("billing", ASK));
  x.update(shell("search", AUTO));
  await later();
  expect(x.did(SET).map((c) => [c.threadId, c.runtimeMode])).toEqual([["search", "auto-accept-edits"]]);
  expect(x.c.resend()[0]).toMatchObject({ t: "agent", mode: "ask" });
  expect((x.c.resend()[0] as any).nextMode).toBeUndefined();
  x.update(shell("billing", { ...ASK, title: "later" }));
  await later();
  expect(x.did(SET).length).toBe(1);
  expect(x.last("agent").mode).toBe("ask");
});

test("ask is sent even to a session that seems to ask: an earlier auto may still be on its way", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "approval-required" })] });
  x.c.focus("billing");
  x.fail = new RpcLostError("no answer");
  x.c.settings(undefined, undefined, "auto");
  await until(() => x.last("agent").nextMode === "auto");
  x.fail = null;
  x.c.settings(undefined, undefined, "ask");
  await later();
  // its own way of asking, which is stricter than ours
  expect(x.did(SET).map((c) => c.runtimeMode)).toEqual(["auto", "approval-required"]);
  expect(x.saves.at(-1)?.asks).toBeUndefined();
  x.update(shell("billing", { runtimeMode: "approval-required" }));
  await later();
  expect(x.did(SET).length).toBe(2);
});

test("a definite no after an unanswered auto ends it: nothing is asked for in circles", async () => {
  const x = make({ threads: [shell("billing", { runtimeMode: "approval-required" })] });
  x.c.focus("billing");
  x.fail = new RpcLostError("no answer");
  x.c.settings(undefined, undefined, "auto");
  await until(() => x.last("agent").nextMode === "auto");
  x.fail = "limits threads";
  x.c.settings(undefined, undefined, "ask");
  await later();
  expect(x.did(SET).length).toBe(2);
  expect(x.last("agent").nextMode).toBeUndefined();
});

test("ask holds for a session that is archived and comes back", async () => {
  const x = make({ threads: [shell("billing", { ...AUTO, ...RUNNING })] });
  x.c.focus("billing");
  x.c.settings(undefined, undefined, "ask");
  x.cb.onShell({ kind: "threadGone", id: "billing" });
  x.update(shell("billing", AUTO));
  expect(x.did(SET).map((c) => c.runtimeMode)).toEqual(["auto-accept-edits"]);
});

test("after a failed launch the phone is told the mode the next words start in", async () => {
  const x = make({ threads: [shell("billing", ASK)] });
  x.c.focus("billing");
  await x.c.newSession("n1");
  x.fail = "disk full";
  x.c.turn("o-1", "go", "normal");
  x.c.settings(undefined, undefined, "auto");
  await until(() => x.all("turnEnd").length > 0);
  expect(x.last("agent")).toMatchObject({ mode: "auto" });
  expect(x.last("agent").nextMode).toBeUndefined();
});

test("a mode for a session that is only a draft does not cost the saved focus", async () => {
  const x = make({ threads: [shell("billing", AUTO)] });
  x.c.focus("billing");
  await x.c.newSession("n1");
  x.c.settings(undefined, undefined, "ask");
  const saved = x.saves.at(-1)!;
  expect(saved).toEqual({ focus: "billing", followed: ["billing"] });
  expect(make({ saved, threads: [shell("billing", AUTO)] }).last("sessions").focus).toBe("billing");
});

test("a voice that connects late gets the state, the sessions and all that waits", async () => {
  const x = make();
  x.projections.set("billing", approvalIn("r1"));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  expect(x.c.resend().map((m) => m.t)).toEqual(["agent", "sessions", "approval"]);
});

test("the phone still shows the jobs that run when the voice has lost the link and has it again", () => {
  const x = make({ threads: [shell("billing", { pendingBackgroundTasks: [{ taskId: "b", description: "dev\nserver" }] })], saved: { focus: "billing", followed: ["billing"] } });
  const r = rig();
  for (const m of x.out) r.conv.onAgent(m);
  expect(r.phone.last("status")?.jobs).toBe(1);
  r.conv.onAgentConnection(false);
  x.c.linkDown();
  expect(r.phone.last("status")?.jobs).toBe(0);
  r.conv.onAgentConnection(true);
  for (const m of x.c.resend()) r.conv.onAgent(m);
  expect(r.phone.last("status")?.jobs).toBe(1);
  expect(x.c.resend()).toContainEqual({ t: "job", phase: "start", id: "b", label: "dev server" });
});

test("a request only T3 Code can take is said once", async () => {
  const x = make();
  // the shell makes it from a step of the thread: it is not among the thread's requests
  x.projections.set("billing", { turnItems: [{ id: "s", type: "secret_request" }] });
  x.update(shell("billing", pending("s", "user_input", { userOnly: true })));
  await until(() => x.all("notice").length > 0);
  x.update(shell("billing", pending("s", "user_input", { userOnly: true })));
  await Bun.sleep(5);
  expect(x.all("notice").length).toBe(1);
  expect(x.all("question")).toEqual([]);
});

test("words meant for a session the owner has left are refused, not sent to the new one", () => {
  const x = make();
  x.c.focus("billing");
  x.c.focus("search");
  x.c.turn("o-1", "delete it", "normal", "billing");
  expect(x.calls).toEqual([]);
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-1", ok: false });
  x.c.turn("o-2", "hello", "normal", "search");
  expect(x.did("send").length).toBe(1);
});

test("tasks from a linked machine and workflow steps are not sessions", () => {
  const x = make({ threads: [shell("mine"), shell("handed", { delegatedFrom: { threadId: "x" } }), shell("step", { workflowRun: { id: "w" } })] });
  expect(x.last("sessions").sessions.map((s) => s.id)).toEqual(["mine"]);
});

/** A focused session with a run of the owner's going, and one question open in it. */
async function asking() {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "go", "normal", "billing");
  x.event("billing", "run.created", { id: "r1", status: "running", userMessageId: x.did("send")[0].messageId });
  x.projections.set("billing", { ...QUESTIONS, turnItems: [{ ...QUESTIONS.turnItems[0], questions: [QUESTIONS.turnItems[0]!.questions[0]] }] });
  x.update(shell("billing", pending("q1", "user_input")));
  await until(() => x.all("question").length > 0);
  return x;
}

test("what the agent says after an answer belongs to the answer's turn, which ends with the run", async () => {
  const x = await asking();
  x.c.turn("o-2", "Green", "normal", "billing", "q1");
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-1", ok: true });
  x.event("billing", "message.updated", { id: "m", role: "assistant", runId: "r1", text: "You picked green.", streaming: false });
  expect(x.last("delta")).toMatchObject({ turnId: "o-2", text: "You picked green." });
  x.event("billing", "run.updated", { id: "r1", status: "completed" });
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-2", ok: true });
});

test("words said before the question was heard are not its answer", async () => {
  const x = await asking();
  x.c.turn("o-2", "Green", "normal", "billing");
  expect(x.did("runtime-request.respond")).toEqual([]);
  expect(x.did("send").length).toBe(2);
});

test("a secret behind which a question waits does not hide the question", async () => {
  const x = make();
  x.c.focus("billing");
  x.projections.set("billing", QUESTIONS);
  x.update(shell("billing", pending("secret", "user_input", { userOnly: true })));
  await until(() => x.all("question").length > 0);
  expect(x.all("notice").length).toBe(1);
});

test("a request that nobody decided is over, not denied by the owner", async () => {
  const x = make();
  x.projections.set("billing", approvalIn("r1"));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  x.projections.set("billing", { runtimeRequests: [{ id: "r1", kind: "command", status: "cancelled" }] });
  x.update(shell("billing"));
  await until(() => x.all("approvalDone").length > 0);
  expect(x.last("approvalDone")).toEqual({ t: "approvalDone", id: "r1", allow: false, by: "timeout" });
});

/** A new session whose launch is held open. */
async function launching() {
  const x = make();
  x.c.focus("search");
  await x.c.newSession(crypto.randomUUID());
  let open!: () => void;
  x.launchGate = new Promise((r) => (open = r));
  const id = x.last("sessions").focus!;
  x.c.turn("o-1", "one", "normal", id);
  return { x, open, id };
}

test("words parked for a session being made never go to the one the owner switched to", async () => {
  const { x, open, id } = await launching();
  x.c.turn("o-2", "then delete everything in it", "normal");
  x.c.focus("search");
  expect(x.all("turnEnd").map((m: any) => [m.turnId, m.ok])).toContainEqual(["o-2", true]);
  open();
  await until(() => x.did("send").length > 0);
  expect(x.did("send").map((s) => s.threadId)).toEqual([id]);
  expect(x.last("sessions").focus).toBe("search");
});

test("stop while a session is being made stops it as soon as it runs, and drops what was said after", async () => {
  const { x, open, id } = await launching();
  x.c.turn("o-2", "and more", "normal", id);
  x.c.interrupt();
  open();
  await until(() => x.watches.has(id));
  x.projections.set(id, { runs: [{ id: "r1", status: "running", userMessageId: x.did("launch")[0].messageId }] });
  await until(() => x.did("run.interrupt").length > 0);
  expect(x.did("run.interrupt")).toMatchObject([{ threadId: id, runId: "r1" }]);
  expect(x.did("send")).toEqual([]);
});

test("a turn with no session after a launch whose session is gone is refused, and the process goes on", async () => {
  const { x, open, id } = await launching();
  open();
  await until(() => x.watches.has(id));
  x.update(shell(id));
  x.update(shell(id, { archivedAt: "2026-12-24T11:00:00Z" }));
  x.c.turn("o-9", "hello", "normal");
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-9", ok: false });
  await Bun.sleep(5);
});

test("a launch whose answer was lost is taken up when T3 Code lists the session, not made again", async () => {
  const x = make();
  x.c.focus("search");
  await x.c.newSession(crypto.randomUUID());
  const id = x.last("sessions").focus!;
  x.fail = new RpcLostError("closed");
  x.c.turn("o-1", "one", "normal", id);
  await until(() => x.all("turnEnd").length > 0);
  x.fail = null;
  x.cb.onDown("unreachable", "closed");
  x.snapshot([shell("search"), shell(id, { status: "running", activityRunStatus: "running" })]);
  x.cb.onUp();
  expect(x.watches.has(id)).toBe(true);
  x.watches.get(id)!({ kind: "snapshot", projection: toProjection({
    runs: [{ id: "r1", status: "running", userMessageId: x.did("launch")[0].messageId }], messages: [{ id: "m", role: "assistant", runId: "r1", text: "On it.\n\n", streaming: true }] }) });
  expect(x.last("delta").text).toBe("On it.\n\n");
  x.c.turn("o-2", "two", "normal", id);
  expect(x.did("launch").length).toBe(1);
  expect(x.did("send").at(-1).threadId).toBe(id);
});

test("a reconnect during a launch neither loses the focus nor follows the session twice", async () => {
  for (const listed of [false, true]) {
    const { x, open, id } = await launching();
    x.cb.onDown("unreachable", "closed");
    x.snapshot([shell("search"), ...(listed ? [shell(id)] : [])]);
    x.cb.onUp();
    expect(x.last("sessions").focus).toBe(id);
    expect(x.watches.has(id)).toBe(false);
    open();
    await until(() => x.watches.has(id));
    expect(x.last("sessions").focus).toBe(id);
  }
});

test("stop goes on when a queued message can no longer be cancelled", async () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "one", "normal");
  x.event("billing", "run.created", { id: "r1", status: "running", userMessageId: "desk" });
  x.event("billing", "run.created", { id: "r2", status: "queued", userMessageId: x.did("send")[0].messageId });
  x.fail = "Run r2 is not queued";
  x.failOnly.add("queued-run.cancel");
  x.c.interrupt();
  await until(() => x.did("run.interrupt").length > 0);
  expect(x.all("notice")).toEqual([]);
});

test("stop catches a message that is still on its way", async () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "deploy it", "normal");
  x.c.interrupt();
  x.c.focus("search"); // and the owner goes on elsewhere
  await Bun.sleep(1);
  expect(x.did("run.interrupt")).toEqual([]);
  x.projections.set("billing", { runs: [{ id: "r1", status: "running", userMessageId: x.did("send")[0].messageId }] });
  await until(() => x.did("run.interrupt").length > 0);
  expect(x.did("run.interrupt")).toMatchObject([{ threadId: "billing", runId: "r1", holdQueue: true }]);
});

test("words that did not reach a session the owner has left are reported", async () => {
  const x = make();
  x.c.focus("billing");
  x.fail = "thread is archived";
  x.c.turn("o-1", "deploy it", "normal");
  x.c.focus("search");
  await until(() => x.all("notice").length > 0);
  expect(x.last("notice").text).toBe("What you said to billing didn't arrive: thread is archived");
});

test("a voice that connected while T3 Code was away gets the list when it is back", () => {
  const x = make();
  x.cb.onDown("unreachable", "closed");
  expect(x.c.resend().map((m) => m.t)).toEqual(["agent"]);
  const before = x.all("sessions").length;
  x.cb.onUp();
  expect(x.all("sessions").length).toBeGreaterThan(before);
});

test("a snoozed session that asks for something after the snooze is awake", () => {
  const snooze = { snoozedAt: "2026-12-24T09:00:00Z", snoozedUntil: "2999-01-01T00:00:00Z" };
  const x = make({ threads: [
    shell("asks", { ...snooze, ...pending("r", "command", { createdAt: "2026-12-24T10:00:00Z" }) }),
    shell("asked", { ...snooze, ...pending("s", "command", { createdAt: "2026-12-24T08:00:00Z" }) }),
    shell("failed", { ...snooze, status: "failed", latestRunCompletedAt: "2026-12-24T10:00:00Z" }), shell("asleep", snooze),
  ] });
  expect(x.last("sessions").sessions.map((s) => s.id).sort()).toEqual(["asks", "failed"]);
});

test("a switch made while a new session is being looked up wins", async () => {
  const x = make();
  const made = x.c.newSession("n4", "shop", "Claude");
  x.c.focus("search");
  await made;
  expect(x.last("sessions").focus).toBe("search");
});

test("what was heard in full before leaving is not announced again; what failed after leaving is", async () => {
  const x = make({ saved: { focus: "billing", followed: ["billing"] } });
  const work = { status: "running", activityRunStatus: "running" };
  x.update(shell("billing", work));
  x.empty("billing");
  x.event("billing", "run.created", { id: "r1", status: "running" });
  x.event("billing", "run.updated", { id: "r1", status: "completed" });
  x.update(shell("billing"));
  x.c.focus("search");
  await Bun.sleep(15);
  expect(x.all("sessionEvent")).toEqual([]);

  const y = make({ threads: [shell("billing", work), shell("search")] });
  y.c.focus("billing");
  y.c.focus("search");
  y.update(shell("billing", { status: "failed", lastError: "boom" }));
  await until(() => y.all("sessionEvent").length > 0);
  expect(y.last("sessionEvent")).toMatchObject({ kind: "failed", text: "boom" });
});

test("two logins of one harness can be told apart", () => {
  const x = make();
  const claude = CONFIG.providers[0]!;
  x.cb.onConfig({ ...CONFIG, providers: [claude, { ...claude, instanceId: "claude-work" }] });
  x.update(shell("billing", { modelSelection: { instanceId: "claude-work", model: "claude-opus-5-6" } }));
  expect(x.last("sessions").harnesses).toEqual(["Claude claudeAgent", "Claude claude work"]);
  expect(x.last("sessions").sessions.find((s) => s.id === "billing")!.harness).toBe("Claude claude work");
});

test("a text cut for the phone never ends in half an emoji", async () => {
  const x = make();
  x.projections.set("billing", approvalIn("r1", { prompt: `${"a".repeat(113)}\u{1F389}${"b".repeat(5000)}` }));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  const { summary, detail } = x.last("approval");
  expect([summary.isWellFormed(), detail.isWellFormed()]).toEqual([true, true]);
  // first, and with as much of the command as fits
  expect(detail).toStartWith("Too long for this card: some of it is left out.\n\naaa");
  expect(detail.length).toBeGreaterThan(3900);
  expect(detail.length).toBeLessThanOrEqual(4000);
});

const RUN = { id: "r1", status: "running" };
const said = (x: ReturnType<typeof make>) => x.out.flatMap((m) => (m.t === "delta" ? [m.text] : []));

test("stop cancels words that T3 Code queued, wherever they turn up", async () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "then deploy it", "normal");
  x.projections.set("billing", { runs: [RUN, { id: "r2", status: "queued", userMessageId: x.did("send")[0].messageId }] });
  x.c.interrupt();
  await until(() => x.did("queued-run.cancel").length > 0);
  expect(x.did("queued-run.cancel")).toMatchObject([{ threadId: "billing", runId: "r2" }]);
  expect(x.all("notice")).toEqual([]);
});

test("stop works before the session's snapshot has come", async () => {
  const x = make({ threads: [shell("billing", pending("x", "command", {})), shell("search")] });
  x.projections.set("billing", { runs: [RUN] });
  x.c.focus("billing");
  x.c.interrupt();
  await until(() => x.did("run.interrupt").length > 0);
  expect(x.did("run.interrupt")).toMatchObject([{ runId: "r1" }]);
});

test("stop and leave while a session is being made: it is stopped, and later words still count", async () => {
  const { x, open, id } = await launching();
  x.c.turn("o-2", "and the backups too", "normal", id);
  x.c.interrupt();
  x.c.turn("o-3", "only list them instead", "normal", id);
  x.projections.set(id, { runs: [{ id: "r1", status: "running", userMessageId: x.did("launch")[0].messageId }] });
  x.c.focus("search");
  open();
  await until(() => x.did("send").length > 0);
  expect(x.did("run.interrupt")).toMatchObject([{ threadId: id, runId: "r1" }]);
  expect(x.did("send").map((m) => [m.threadId, m.text.split("\n")[0]])).toEqual([[id, "only list them instead"]]);
});

test("away and back while a session is being made: one stream, and its reply has a turn that is not the old one", async () => {
  const { x, open, id } = await launching();
  x.update(shell(id, { status: "running", activityRunStatus: "running" }));
  x.c.focus("search");
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-1", ok: true });
  x.c.focus(id);
  expect(x.last("sessions").focus).toBe(id);
  open();
  await until(() => x.watches.has(id));
  x.watches.get(id)!({ kind: "snapshot", projection: toProjection({
    runs: [{ id: "r1", status: "completed", userMessageId: x.did("launch")[0].messageId }], messages: [{ id: "m", role: "assistant", runId: "r1", text: "Done.", streaming: false }] }) });
  expect(x.last("delta")).toMatchObject({ turnId: "agent-1", text: "Done." });
  expect(x.last("turnEnd")).toMatchObject({ turnId: "agent-1" });
});

test("a session left while it was being made is announced when it is done", async () => {
  const { x, open, id } = await launching();
  x.projections.set(id, { messages: [{ id: "m", role: "assistant", text: "All set." }] });
  x.update(shell(id, { title: "Index" }));
  x.c.focus("search");
  open();
  await until(() => x.all("sessionEvent").length > 0);
  expect(x.last("sessionEvent")).toMatchObject({ session: id, kind: "finished", text: "All set." });
});

test("words T3 Code took before the connection broke are not called lost; those it never got are", async () => {
  for (const arrived of [true, false]) {
    const x = make();
    x.c.focus("billing");
    x.empty("billing");
    x.fail = new RpcLostError("closed");
    x.c.turn("o-1", "delete the old logs", "normal");
    await Bun.sleep(1);
    expect(x.all("turnEnd")).toEqual([]);
    const { messageId } = x.did("send")[0];
    x.watches.get("billing")!({ kind: "snapshot", projection: toProjection(arrived
      ? { runs: [{ ...RUN, userMessageId: messageId }], messages: [{ id: messageId, role: "user", runId: "r1", text: "delete" }] } : {}) });
    expect(x.all("turnEnd").map((m: any) => m.refused)).toEqual(arrived ? [] : [true]);
    expect(x.all("notice")).toEqual([]);
  }
});

test("a link drop loses no reply: open turns are opened again, and what was said meanwhile follows", async () => {
  const x = make();
  await Bun.sleep(1); // the first welcome is over
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "run the tests", "normal");
  const { messageId } = x.did("send")[0];
  x.event("billing", "run.created", { ...RUN, userMessageId: messageId });
  x.c.linkDown();
  x.event("billing", "message.updated", { id: "m", role: "assistant", runId: "r1", text: "Two tests fail.", streaming: false });
  expect(said(x)).toEqual([]);
  const starts = x.all("turnStart").length;
  x.c.resend();
  await Bun.sleep(1);
  expect(x.all("turnStart").slice(starts)).toEqual([{ t: "turnStart", turnId: "o-1", origin: "owner", session: "billing" }]);
  x.watches.get("billing")!({ kind: "snapshot", projection: toProjection({
    runs: [{ id: "r1", status: "completed", userMessageId: messageId }], messages: [{ id: "m", role: "assistant", runId: "r1", text: "Two tests fail.", streaming: false }] }) });
  expect(said(x)).toEqual(["Two tests fail."]);
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-1", ok: true });
});

test("a session that finished just before the owner came says its last words; one heard before does not repeat them", () => {
  const ended = { runs: [{ id: "r1", status: "completed" }], messages: [{ id: "m", role: "assistant", runId: "r1", text: "All green.", streaming: false }] };
  const x = make({ saved: { focus: "search", followed: ["billing", "search"] } });
  x.update(shell("billing", { status: "running", activityRunStatus: "running" }));
  x.update(shell("billing"));
  x.c.focus("billing");
  x.watches.get("billing")!({ kind: "snapshot", projection: toProjection(ended) });
  expect(said(x)).toEqual(["All green."]);
  // background work goes on, but its last reply was heard
  x.update(shell("billing", { pendingBackgroundTasks: [{ taskId: "b", description: "tests" }] }));
  x.c.focus("search");
  x.c.focus("billing");
  x.watches.get("billing")!({ kind: "snapshot", projection: toProjection(ended) });
  expect(said(x)).toEqual(["All green."]);
});

test("a login of a harness can be chosen by the name the owner was given", async () => {
  const x = make();
  const claude = CONFIG.providers[0]!;
  x.cb.onConfig({ ...CONFIG, providers: [claude, { ...claude, instanceId: "claude-work" }] });
  await x.c.newSession("n1", "shop", "Claude claude work");
  x.c.turn("o-1", "hello", "normal", "n1");
  expect(x.did("launch")[0].model.instanceId).toBe("claude-work");
});

test("an answer T3 Code could not get asks its question again", async () => {
  const x = await asking();
  const asked = x.all("question").length;
  x.cb.onDown("unreachable", "closed");
  x.c.turn("o-2", "Green", "normal", "billing", "q1");
  expect(x.last("turnEnd")).toMatchObject({ turnId: "o-2", refused: true });
  expect(x.all("question").length).toBe(asked + 1);
  expect(x.did("runtime-request.respond")).toEqual([]);
});

test("news whose text could not be read waits for the reconnect", async () => {
  const x = make({ saved: { focus: "search", followed: ["billing", "search"] } });
  const read = x.projections;
  x.update(shell("billing", { status: "running", activityRunStatus: "running" }));
  read.set("billing", new RpcLostError("closed"));
  x.update(shell("billing"));
  await Bun.sleep(20);
  expect(x.all("sessionEvent")).toEqual([]);
  x.cb.onDown("unreachable", "closed");
  read.set("billing", { messages: [{ id: "m", role: "assistant", text: "The migration failed." }] });
  x.cb.onUp();
  await until(() => x.all("sessionEvent").length > 0);
  expect(x.last("sessionEvent")).toMatchObject({ text: "The migration failed." });
});

const snap = (x: ReturnType<typeof make>, id: string, p: any) => x.watches.get(id)!({ kind: "snapshot", projection: toProjection(p) });
const DONE = { runs: [{ id: "r1", status: "completed" }], messages: [{ id: "m", role: "assistant", runId: "r1", text: "All green.", streaming: false }] };
const WORK = { status: "running", activityRunStatus: "running", latestRunId: "r1" };

test("every turn is confirmed at once, whatever becomes of it", () => {
  const x = make();
  x.c.turn("o-1", "hello", "normal", "nowhere");
  expect(x.out.filter((m) => "turnId" in m).map((m) => m.t)).toEqual(["got", "turnStart", "turnEnd"]);
});

test("what the voice did not confirm before a drop is sent again, and nothing else", async () => {
  const x = make();
  x.c.focus("billing");
  await Bun.sleep(1);
  x.empty("billing");
  x.event("billing", "run.created", RUN);
  x.event("billing", "message.updated", { id: "m1", role: "assistant", runId: "r1", text: "First.", streaming: false });
  x.c.got("agent-1/0");
  x.event("billing", "message.updated", { id: "m2", role: "assistant", runId: "r1", text: "Second.", streaming: false });
  x.event("billing", "run.updated", { id: "r1", status: "completed" });
  x.c.linkDown();
  x.c.resend();
  await Bun.sleep(1);
  snap(x, "billing", { runs: [{ id: "r1", status: "completed" }], messages: [
    { id: "m1", role: "assistant", runId: "r1", text: "First.", streaming: false }, { id: "m2", role: "assistant", runId: "r1", text: "Second.", streaming: false }] });
  expect(said(x)).toEqual(["First.", "Second.", "Second."]);
  expect(x.last("turnEnd")).toMatchObject({ turnId: "agent-2", ok: true });
});

test("an announcement is sent on every welcome until the voice has it", async () => {
  const x = make({ saved: { focus: "search", followed: ["billing", "search"] } });
  x.update(shell("billing", WORK));
  x.update(shell("billing"));
  await until(() => x.all("sessionEvent").length > 0);
  const { id } = x.last("sessionEvent");
  const again = () => x.c.resend().filter((m) => m.t === "sessionEvent").map((m) => m.id);
  expect(again()).toEqual([id]);
  x.c.got(`event/${id}`);
  expect(again()).toEqual([]);
});

test("the list names every request still open, so that a voice can end the others", async () => {
  const x = make();
  x.projections.set("billing", approvalIn("r1"));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  expect(x.c.resend().find((m) => m.t === "sessions")).toMatchObject({ waiting: ["r1"] });
});

test("an approval settled while its thread could not be read goes away after the reconnect", async () => {
  const x = make();
  x.projections.set("billing", approvalIn("r1"));
  x.update(shell("billing", pending("r1")));
  await until(() => x.all("approval").length > 0);
  x.projections.set("billing", new RpcLostError("closed"));
  x.update(shell("billing"));
  await Bun.sleep(1);
  x.cb.onDown("unreachable", "closed");
  x.projections.set("billing", { runtimeRequests: [{ id: "r1", kind: "command", status: "resolved", decision: "accept" }] });
  x.cb.onUp();
  await until(() => x.all("approvalDone").length > 0);
  expect(x.last("approvalDone")).toMatchObject({ id: "r1", allow: true });
});

test("a session's requests that cannot be read are tried again only while the session is there", async () => {
  const none = shell("search");
  for (const over of ["the session is gone", "the connector is stopped"]) {
    const x = make();
    x.projections.set("billing", new Error("not found"));
    x.update(shell("billing", pending("r1")));
    await until(() => x.reads.length >= 3);
    if (over === "the session is gone") x.snapshot([none]);
    else x.c.stop();
    const { length } = x.reads;
    await Bun.sleep(40);
    expect([over, x.reads.length]).toEqual([over, length]);
  }
});

test("requests that changed again while they were read are not read once more for a session that is gone", async () => {
  const x = make();
  let answer!: (p: object) => void;
  x.projections.set("billing", new Promise((ok) => (answer = ok)));
  x.update(shell("billing", pending("r1")));
  x.update(shell("billing", pending("r2")));
  expect(x.reads).toEqual(["billing"]);
  x.snapshot([]);
  answer({});
  await Bun.sleep(40);
  expect(x.reads).toEqual(["billing"]);
});

test("a short look at a session that just ended does not swallow its news", async () => {
  const x = make({ saved: { focus: "search", followed: ["billing", "search"] } });
  x.projections.set("billing", DONE);
  x.update(shell("billing", WORK));
  x.update(shell("billing", { latestRunId: "r1" }));
  x.c.focus("billing");
  x.c.focus("search");
  await until(() => x.all("sessionEvent").length > 0);
  expect(x.last("sessionEvent")).toMatchObject({ session: "billing", text: "All green." });
});

test("a reply heard to its end is neither announced nor said again, however late T3 Code's list is", async () => {
  const x = make();
  x.update(shell("billing", WORK));
  x.c.focus("billing");
  x.empty("billing");
  x.event("billing", "run.created", RUN);
  x.event("billing", "message.updated", { id: "m", role: "assistant", runId: "r1", text: "All green.", streaming: false });
  x.event("billing", "run.updated", { id: "r1", status: "completed" });
  x.c.focus("search");
  x.update(shell("billing", WORK)); // the list is behind
  x.c.focus("billing");
  snap(x, "billing", DONE);
  x.c.focus("search");
  x.update(shell("billing", { latestRunId: "r1" }));
  await Bun.sleep(20);
  expect(said(x)).toEqual(["All green."]);
  expect(x.all("sessionEvent")).toEqual([]);
});

test("a session that failed just before the owner came says that it failed", () => {
  const x = make({ saved: { focus: "search", followed: ["billing", "search"] } });
  x.update(shell("billing", WORK));
  x.update(shell("billing", { status: "failed", lastError: "usage limit reached", latestRunId: "r1" }));
  x.c.focus("billing");
  snap(x, "billing", { runs: [{ id: "r1", status: "failed" }], messages: [{ id: "m", role: "assistant", runId: "r1", text: "I am starting.", streaming: false }] });
  expect(said(x)).toEqual(["I am starting."]);
  expect(x.last("turnEnd")).toMatchObject({ ok: false, error: "usage limit reached" });
});

test("a queued run that T3 Code cancelled is not the last one", () => {
  const x = make({ saved: { focus: "search", followed: ["billing", "search"] } });
  x.update(shell("billing", WORK));
  x.update(shell("billing", { latestRunId: "r1" }));
  x.c.focus("billing");
  snap(x, "billing", { ...DONE, runs: [...DONE.runs, { id: "r2", status: "cancelled" }] });
  expect(said(x)).toEqual(["All green."]);
});

test("a stop that comes late does not hold back what the owner said after it", async () => {
  const x = make();
  x.c.focus("billing");
  x.empty("billing");
  x.c.turn("o-1", "deploy it", "normal");
  x.c.interrupt();
  x.c.turn("o-2", "only build it", "normal");
  await Bun.sleep(1);
  x.projections.set("billing", { runs: [{ ...RUN, userMessageId: x.did("send")[0].messageId }] });
  await until(() => x.did("run.interrupt").length > 0);
  expect(x.did("run.interrupt")[0].holdQueue).toBeUndefined();
});
