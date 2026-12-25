import { afterEach, expect, spyOn, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import type { ClientEvents } from "../../src/t3/connector";
import { Sources } from "../../src/agent/sources";
import { projectOf } from "../../src/live/client";
import { toConfig, toShellItem } from "../../src/t3/wire";
import { agentSide, cleanUp, harness, scratch, until } from "./helpers";

afterEach(cleanUp);
const ID = "live-claude-1";

async function make() {
  const a = agentSide(scratch());
  const h = harness(a.path);
  h.bridge.start();
  await a.focused(ID);
  return { a, ...h };
}

test("a session in a terminal is listed with its project and harness, and gone when it ends", async () => {
  const { a, bridge } = await make();
  expect(a.last("sessions")).toMatchObject({ focus: ID, projects: [], harnesses: [], sessions: [{ id: ID, title: "fix the login", project: "shop", harness: "Claude", state: "idle" }] });
  await bridge.stop();
  await until(() => a.last("sessions").sessions.length === 0);
  expect(a.last("sessions").focus).toBeNull();
});

test("the owner's words reach the session, and the reply comes back word by word as their turn", async () => {
  const { a, bridge, said } = await make();
  a.c.turn("o-1", "add a test", "brief");
  await until(() => !!said("add a test"));
  bridge.began("t1", [said("add a test")!.id]);
  for (const w of ["On ", "it."]) bridge.text("t1", "m1", w);
  bridge.tool("t1", "c1", "start", "Bash", { command: "bun test" });
  await until(() => a.text("o-1") === "On it.");
  expect(a.last("turnStart")).toMatchObject({ turnId: "o-1", origin: "owner", session: ID });
  await until(() => a.last("sessions").sessions[0]!.state === "working");
  bridge.text("t1", "m1", "", true);
  bridge.tool("t1", "c1", "end", "Bash", { command: "bun test" });
  bridge.text("t1", "m2", "Done.", true);
  bridge.done("t1", "ok");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")).toMatchObject({ ok: true });
  expect(a.all("tool").map((t) => [t.phase, t.summary])).toEqual([["start", "Run: bun test"], ["end", "Run: bun test"]]);
  expect(a.text("o-1")).toBe("On it.Done.");
  await until(() => a.last("sessions").sessions[0]!.state === "idle");
});

test("what is typed at the desk is spoken as the agent's own turn", async () => {
  const { a, bridge } = await make();
  bridge.began("t1");
  bridge.text("t1", "m1", "Hello desk.", true);
  bridge.done("t1", "ok");
  await until(() => !!a.last("turnEnd"));
  expect(a.last("turnStart")).toMatchObject({ origin: "agent" });
  expect(a.text(a.last("turnStart").turnId)).toBe("Hello desk.");
});

test("words sent while it works enter the running turn, and what follows answers them", async () => {
  const { a, bridge, said } = await make();
  a.c.turn("o-1", "first", "normal");
  await until(() => !!said("first"));
  bridge.began("t1", [said("first")!.id]);
  bridge.text("t1", "m1", "One.", true);
  await until(() => a.text("o-1") === "One.");
  a.c.turn("o-2", "second", "normal");
  await until(() => !!said("second"));
  bridge.took(said("second")!.id, "t1");
  bridge.text("t1", "m2", "Two.", true);
  bridge.done("t1", "ok");
  await until(() => !!a.ended("o-2"));
  expect([a.text("o-1"), a.text("o-2")]).toEqual(["One.", "Two."]);
});

test("stop ends the turn, and words that waited are taken back without a word of failure", async () => {
  const { a, bridge, got, said } = await make();
  a.c.turn("o-1", "first", "normal");
  await until(() => !!said("first"));
  bridge.began("t1", [said("first")!.id]);
  await until(() => a.all("turnStart").length === 1);
  a.c.turn("o-2", "waiting", "normal");
  await until(() => !!said("waiting"));
  a.c.interrupt();
  await until(() => got.some((c) => c.t === "stop" && c.turn === "t1"));
  bridge.unsaid(said("waiting")!.id);
  bridge.done("t1", "stopped");
  await until(() => !!a.ended("o-1") && !!a.ended("o-2"));
  expect([a.ended("o-1")!.ok, a.ended("o-2")!.ok]).toEqual([true, true]);
  expect(a.last("sessions").sessions[0]!.state).toBe("idle");
});

test("an approval waits on the phone, and the answer goes to the bridge", async () => {
  const { a, bridge, got } = await make();
  bridge.began("t1");
  bridge.approval("p1", "Bash", { command: "git push" }, "Push the branch");
  await until(() => !!a.last("approval"));
  expect(a.last("approval")).toMatchObject({ id: "p1", tool: "Run", summary: "Run: git push", session: "fix the login", waits: true });
  expect(a.last("approval").detail).toContain("Push the branch");
  expect(a.last("sessions").sessions[0]!.state).toBe("needsApproval");
  a.c.decide("p1", false);
  await until(() => got.some((c) => c.t === "decide"));
  expect(got.at(-1)).toMatchObject({ t: "decide", id: "p1", allow: false });
  bridge.over("p1", false);
  await until(() => !!a.last("approvalDone"));
  expect(a.last("approvalDone")).toMatchObject({ id: "p1", allow: false, by: "owner" });
});

test("an approval answered at the desk goes away on the phone", async () => {
  const { a, bridge, got } = await make();
  bridge.approval("p1", "Edit", { file_path: "/tmp/shop/a.ts" });
  await until(() => !!a.last("approval"));
  expect(a.last("approval").summary).toBe("Edit: /tmp/shop/a.ts");
  bridge.over("p1", true);
  await until(() => !!a.last("approvalDone"));
  expect(a.last("approvalDone")).toMatchObject({ id: "p1", allow: true, by: "owner" });
  a.c.decide("p1", false);
  await Bun.sleep(20);
  expect(got).toEqual([]);
});

test("a question is asked with its options, and answered by its own id", async () => {
  const { a, bridge, got } = await make();
  bridge.question("q1", [{ id: "Which colour?", text: "Which colour?", options: ["Red", "Blue"] }]);
  await until(() => !!a.last("question"));
  expect(a.last("question")).toMatchObject({ id: "q1", session: ID, options: ["Red", "Blue"] });
  a.c.turn("o-1", "blue please", "normal", ID, "q1");
  await until(() => got.some((c) => c.t === "answer"));
  expect(got.at(-1)).toMatchObject({ t: "answer", id: "q1", answers: { "Which colour?": "Blue" } });
});

test("what only the terminal can answer is told, not asked", async () => {
  const { a, bridge } = await make();
  bridge.desk("d1");
  await until(() => a.last("notice")?.text === "fix the login needs something you can only give in its terminal.");
  expect(a.last("sessions").sessions[0]!.state).toBe("needsApproval");
  expect(a.last("approval")).toBeUndefined();
  bridge.over("d1");
  await until(() => a.last("sessions").sessions[0]!.state === "idle");
});

test("words a session refuses are said to have failed, with the reason", async () => {
  const { a, bridge, said } = await make();
  a.c.turn("o-1", "hello", "normal");
  await until(() => !!said("hello"));
  bridge.unsaid(said("hello")!.id, "the session is being compacted");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")).toMatchObject({ ok: false, error: "the session is being compacted" });
});

test("words nobody picks up are refused, so that they are not said twice", async () => {
  const { a, bridge, got } = await make();
  // the bridge is stuck: it polls no more
  await (bridge as any).loop; (bridge as any).running = false;
  a.live().down(ID, (bridge as any).boot, 0, 0); // its open poll ends
  await Bun.sleep(20);
  a.c.turn("o-1", "hello", "normal");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")).toMatchObject({ ok: false, refused: true });
  expect(got).toEqual([]);
});

test("the agent side restarts mid-reply: the focus holds, the approval is back, and the reply goes on where it was", async () => {
  const dir = scratch();
  const a = agentSide(dir);
  const h = harness(a.path);
  h.bridge.start();
  await a.focused(ID);
  h.bridge.began("t1");
  h.bridge.text("t1", "m1", "The first half ");
  h.bridge.approval("p1", "Bash", { command: "ls" });
  await until(() => a.all("delta").length > 0);
  const token = readFileSync(a.path, "utf8").match(/"token":"([^"]+)"/)![1];
  a.stop();
  const b = agentSide(dir, { saved: a.saves.at(-1), settleMs: 150 });
  expect(readFileSync(b.path, "utf8")).toContain(token!);
  await until(() => b.last("sessions")?.focus === ID);
  await until(() => !!b.last("approval"));
  await Bun.sleep(5);
  h.bridge.text("t1", "m1", "and the second.", true);
  await until(() => b.all("delta").length > 0);
  expect(b.all("delta").map((d) => d.text).join("")).toBe("and the second.");
  h.bridge.done("t1", "ok");
  await until(() => !!b.last("turnEnd"));
  expect(b.all("turnStart")).toHaveLength(1);
});

test("a harness that restarts its bridge ends what the old one had open", async () => {
  const { a, bridge, said } = await make();
  bridge.began("t1");
  bridge.approval("p1", "Bash", { command: "ls" });
  await until(() => !!a.last("approval"));
  a.c.turn("o-1", "hello", "normal");
  await until(() => !!said("hello"));
  (bridge as any).running = false;
  const again = harness(a.path);
  again.bridge.start();
  await until(() => !!a.last("approvalDone") && !!a.ended("o-1"));
  expect(a.last("approvalDone")).toMatchObject({ id: "p1", by: "timeout" });
  expect(a.ended("o-1")).toMatchObject({ ok: false });
  expect(a.last("sessions").sessions[0]!.state).not.toBe("working");
});

test("a session out of focus is announced when it finishes, with its last words", async () => {
  const { a, bridge } = await make();
  const other = harness(a.path, { id: "live-codex-2", harness: "Codex", title: "search" });
  other.bridge.start();
  await a.focused("live-codex-2");
  await a.focused(ID);
  other.bridge.began("t1");
  other.bridge.text("t1", "m1", "All green.", true);
  other.bridge.done("t1", "ok");
  await until(() => !!a.last("sessionEvent"));
  expect(a.last("sessionEvent")).toMatchObject({ session: "live-codex-2", kind: "finished", text: "All green." });
  void bridge;
});

test("new sessions, models and modes are left to the terminal", async () => {
  const { a } = await make();
  a.c.settings(undefined, undefined, "auto");
  expect(a.last("notice").text).toBe("This session's mode is changed in its terminal.");
  a.c.settings("opus");
  expect(a.last("notice").text).toBe("This session's model is changed in its terminal.");
  a.c.newConversation();
  await until(() => a.last("notice").text === "New sessions start in your terminal.");
});

test("only a holder of the token gets in, never a web page, and the file is the owner's alone", async () => {
  const { a } = await make();
  const { url, token } = JSON.parse(readFileSync(a.path, "utf8"));
  expect(url).toStartWith("http://127.0.0.1:");
  expect(statSync(a.path).mode & 0o777).toBe(0o600);
  const status = async (headers: Record<string, string>, path = `/v1/down?id=${ID}&wait=0`) => (await fetch(url + path, { headers })).status;
  expect(await status({})).toBe(401);
  expect(await status({ authorization: "Bearer wrong" })).toBe(401);
  expect(await status({ authorization: `Bearer ${token}`, origin: "https://evil.example" })).toBe(403);
  expect(await status({ authorization: `Bearer ${token}` })).toBe(409); // another bridge's session
  expect(await status({ authorization: `Bearer ${token}` }, "/")).toBe(404);
  const up = (body: string) => fetch(`${url}/v1/up`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body }).then((r) => r.status);
  expect(await up("{oops")).toBe(400);
  expect(await up(JSON.stringify({ v: 1, boot: "b", n: 1, session: { id: "billing", harness: "x", title: "", cwd: "/" }, events: [] }))).toBe(400);
  expect(await up(JSON.stringify({ v: 9, boot: "b", n: 1, session: { id: "live-x", harness: "x", title: "", cwd: "/" }, events: [] }))).toBe(400);
  expect(await up(JSON.stringify({ v: 1, boot: "b", n: 1, session: { id: "live-x", harness: "x", title: "", cwd: "/" }, events: [{ t: "from-the-future" }] }))).toBe(200);
});

test("with T3 Code: one list and one focus, and T3 Code going away leaves the terminals alone", async () => {
  let t3!: ClientEvents;
  const calls: any[] = [];
  spyOn(console, "error").mockImplementation(() => {});
  const a = agentSide(scratch(), {
    saved: { focus: "billing", followed: ["billing"] },
    wrap: (e, live) => new Sources(e, { live, t3: (x) => ((t3 = x), {
      start() {}, stop() {}, watch: (_id, on) => (queueMicrotask(() => on({ kind: "snapshot", projection: { runs: [], messages: [], items: [], requests: [] } })), () => {}),
      projection: async () => ({ runs: [], messages: [], items: [], requests: [] }), command: async (c) => void calls.push(c), launch: async (l) => void calls.push(l),
      send: async (...s) => void calls.push(s), refreshConfig: async () => {},
    }) }),
  });
  const h = harness(a.path);
  h.bridge.start();
  await a.listed(ID);
  // T3 Code is slow to come up: its session keeps the focus it had
  expect(a.last("sessions").focus).toBeNull();
  t3.onConfig(toConfig({ providers: [{ instanceId: "claudeAgent", driver: "claudeAgent", displayName: "Claude", enabled: true, status: "ready", models: [{ slug: "m" }] }] }));
  t3.onShell(toShellItem({ kind: "snapshot", snapshot: { projects: [{ id: "p1", title: "shop" }], threads: [{ id: "billing", projectId: "p1", title: "billing", modelSelection: { instanceId: "claudeAgent", model: "m" }, status: "completed" }] } })!);
  t3.onUp();
  await until(() => a.last("sessions").focus === "billing");
  expect(a.last("sessions").sessions.map((s) => [s.id, s.harness, s.project]).sort()).toEqual([["billing", "Claude", "shop"], [ID, "Claude", "shop"]]);
  expect(a.last("sessions")).toMatchObject({ projects: ["shop"], harnesses: ["Claude"] });

  t3.onDown("unreachable", "closed");
  t3.onDown("unreachable", "closed");
  expect(a.all("notice").map((n) => n.text)).toEqual(["I can't reach T3 Code."]);
  a.c.turn("o-1", "hello", "normal", "billing");
  expect(a.ended("o-1")).toMatchObject({ ok: false, error: "T3 Code isn't connected", refused: true });
  await a.focused(ID);
  a.c.turn("o-2", "hello", "normal", ID);
  await until(() => !!h.said("hello"));
  expect(a.last("agent").state).toBe("ready");
  t3.onUp();
  expect(a.last("notice").text).toBe("T3 Code is back.");

  // a new session from a terminal's starts in T3 Code's project of the same name
  a.c.newConversation();
  await until(() => a.last("sessions").sessions[0]!.title === "New session");
  a.c.turn("o-3", "start over", "normal");
  await until(() => calls.some((c) => c.projectId === "p1"));
});

test("a project is named after the nearest repository", () => {
  expect(projectOf("/home/me/shop/src/api", (d) => d === "/home/me/shop")).toBe("shop");
  expect(projectOf("/home/me/notes", () => false)).toBe("notes");
  expect(projectOf("/", () => false)).toBe("home");
  expect(projectOf("/home/me/notes/today", (d) => d === "/home/me", "/home/me")).toBe("today");
});
