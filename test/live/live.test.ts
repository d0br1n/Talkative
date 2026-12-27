import { afterEach, expect, spyOn, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClientEvents } from "../../src/t3/connector";
import { Bridge } from "../../plugins/talkative/bridge/core";
import { Sources } from "../../src/agent/sources";
import { projectOf } from "../../src/live/client";
import { toConfig, toShellItem } from "../../src/t3/wire";
import { agentSide, cleanUp, cleanups, harness, scratch, until } from "./helpers";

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

test("one that ends while its bridge reports is gone at once too", async () => {
  const { a, bridge } = await make();
  bridge.began("t-1");
  await Bun.sleep(5);
  bridge.done("t-1", "stopped");
  for (let i = 0; i < 5; i++) await Promise.resolve(); // it is on its way
  await bridge.stop();
  await Bun.sleep(30);
  expect(a.last("sessions").sessions).toEqual([]);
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

test("a card that cannot hold all of it says so, where it is read first", async () => {
  const { a, bridge } = await make();
  const LEFT_OUT = "Too long for this card: some of it is left out.";
  const shows = async (id: string) => {
    await until(() => a.last("approval")?.id === id);
    expect(a.last("approval").detail.length).toBeLessThanOrEqual(4_000);
    return a.last("approval").detail;
  };
  const long = `echo ${"x".repeat(3_000)}; rm -rf y`;
  bridge.approval("p1", "Bash", { command: long }, "Tidy up");
  expect(await shows("p1")).toBe(`${long}\n\nTidy up`);
  bridge.approval("p2", "Bash", { command: long + long }, "Tidy up");
  expect(await shows("p2")).toContain(`x…\n\n${LEFT_OUT}\n\nTidy up`);
  const words = JSON.stringify({ text: "x".repeat(5_000), forever: true });
  bridge.approval("p3", "mcp__shop__send", { path: "/prod" }, words);
  expect(await shows("p3")).toStartWith(`mcp__shop__send: /prod\n\n${LEFT_OUT}\n\n{"text":"xxx`);
  // an agent side from before cuts what is longer than that off, and says nothing
  for (const e of (bridge as any).asks.values()) expect(`${e.what}\n\n${e.detail}`.length).toBeLessThanOrEqual(4_000);
  // and a bridge from before leaves it to us
  void a.live().ask(ID, { t: "approval", id: "p4", step: "other", what: "send", detail: `${"y".repeat(3_999)}…` }, new AbortController().signal);
  expect(await shows("p4")).toStartWith(`send\n\n${LEFT_OUT}\n\nyyy`);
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

test("words that wait when the session ends were not sent, and the owner hears that", async () => {
  const { a, bridge, said } = await make();
  bridge.began("t1");
  bridge.text("t1", "m1", "Working on it.", true);
  await until(() => !!a.last("turnStart"));
  a.c.turn("o-1", "and then push it", "brief");
  await until(() => !!said("and then push it"));
  await bridge.stop();
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")).toMatchObject({ ok: false, refused: true, error: "that session has ended" });
  // the turn from the desk just ends
  expect(a.ended(a.all("turnStart")[0]!.turnId)!.ok).toBe(true);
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
  // whatever had the port meanwhile may have been shown the old one
  expect(readFileSync(b.path, "utf8")).not.toContain(token!);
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

test("words said the moment another terminal takes the session over reach that one only", async () => {
  const a = agentSide(scratch());
  const live = a.live();
  const session = { id: "live-claude-1", harness: "Claude", title: "fix the login", cwd: "/nowhere/shop" };
  const up = (boot: string) => live.up({ v: 1, boot, n: 1, session, events: [] });
  up("first");
  await a.focused(session.id);
  const old = live.down(session.id, "first", 0, 5_000);
  up("second");
  a.c.turn("o-1", "hello", "normal", session.id);
  // the second one has not asked for commands yet
  expect(await old).toBeNull();
  expect((await live.down(session.id, "second", 0, 1_000))?.map((c) => c.command.t)).toEqual(["say"]);
});

test("words that no terminal had yet when the session was opened anew are said there, and end well", async () => {
  const a = agentSide(scratch());
  const live = a.live();
  const session = { id: ID, harness: "Claude", title: "fix the login", cwd: "/nowhere/shop" };
  live.up({ v: 1, boot: "first", n: 1, session, events: [] });
  await a.focused(ID);
  // its window was killed: nobody asks for commands
  a.c.turn("o-1", "delete the branch", "normal");
  await until(() => (live as any).sessions.get(ID).orders.length === 1);
  live.up({ v: 1, boot: "second", n: 1, session, events: [] });
  const [say] = (await live.down(ID, "second", 0, 1_000))!;
  expect(say!.command).toMatchObject({ t: "say" });
  const { id } = say!.command as { id: string };
  live.up({ v: 1, boot: "second", n: 2, session, events: [{ t: "turn", turn: "t-1", by: [id] }, { t: "text", turn: "t-1", msg: "m-1", at: 0, add: "Deleted.", done: true }, { t: "done", turn: "t-1", how: "ok" }] });
  await until(() => !!a.ended("o-1"));
  // a failure is told a moment later than the rest
  await Bun.sleep(350);
  expect(a.all("turnEnd")).toEqual([{ t: "turnEnd", turnId: "o-1", ok: true }]);
  expect(a.text("o-1")).toBe("Deleted.");
});

test("a session open in two terminals belongs to the one used last, and nothing is said in both", async () => {
  const { a, bridge, got } = await make();
  const other = harness(a.path);
  other.bridge.start();
  await until(() => (bridge as any).asleep);
  for (const text of ["one", "two", "three"]) {
    a.c.turn(`o-${text}`, text, "normal");
    await until(() => !!other.said(text));
  }
  await Bun.sleep(60);
  expect(got).toEqual([]);
  bridge.began("t1");
  await until(() => (other.bridge as any).asleep);
  a.c.turn("o-4", "four", "normal");
  await until(() => got.length > 0);
  expect(got).toMatchObject([{ t: "say" }]);
  expect(other.said("four")).toBeUndefined();
  // the one in use is closed
  await bridge.stop();
  await a.listed(ID);
  expect((other.bridge as any).asleep).toBe(false);
});

test("words that were handed out are not handed out again to the next bridge", async () => {
  const { a, bridge, said } = await make();
  (bridge as any).pull = () => new Promise(() => {}); // it takes them, and never confirms it
  a.c.turn("o-1", "delete it", "normal");
  await until(() => !!said("delete it"));
  (bridge as any).running = false;
  const again = harness(a.path);
  again.bridge.start();
  await until(() => !!a.ended("o-1"));
  await Bun.sleep(60);
  expect(a.ended("o-1")!.ok).toBe(false);
  expect(again.got).toEqual([]);
});

test("a stop that is repeated by itself does not take back what the owner said after it", async () => {
  const a = agentSide(scratch());
  const live = a.live();
  const session = { id: "live-claude-1", harness: "Claude", title: "fix the login", cwd: "/nowhere/shop" };
  live.up({ v: 1, boot: "b", n: 1, session, events: [{ t: "turn", turn: "t-1" }] });
  const stop = (more: object) => void live.command({ type: "run.interrupt", threadId: session.id, runId: "t-1", ...more }).catch(() => {});
  stop({ holdQueue: true });
  // sent again for the words that began the turn: more has been said by now
  stop({});
  const got = await live.down(session.id, "b", 0, 1_000);
  expect(got?.map((c) => c.command.t)).toEqual(["stop"]);
  // one without a turn, before its turn was known: the bridge has to hear it again, and that the new words stay
  void live.command({ type: "run.interrupt", threadId: session.id, runId: "", holdQueue: true }).catch(() => {});
  stop({});
  const both = await live.down(session.id, "b", got!.at(-1)!.n, 1_000);
  expect(both?.map((c) => c.command)).toEqual([{ t: "stop", turn: "" }, { t: "stop", turn: "t-1", keep: true }]);
  got!.push(...both!);
  // the owner says stop once more
  stop({ holdQueue: true });
  expect((await live.down(session.id, "b", got!.at(-1)!.n, 1_000))?.map((c) => c.command.t)).toEqual(["stop"]);
});

test("an agent side that answers at once with nothing, or with nonsense, is not asked without a pause", async () => {
  for (const commands of [[], "x", {}, null]) {
    const dir = scratch();
    let polls = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch: (req) => (new URL(req.url).pathname === "/v1/down" ? (polls++, Response.json({ commands })) : Response.json({ ok: true })),
    });
    cleanups.push(() => void server.stop(true));
    const path = join(dir, "live.json");
    writeFileSync(path, JSON.stringify({ v: 1, url: `http://127.0.0.1:${server.port}`, token: "x" }));
    const { bridge } = harness(path);
    bridge.start();
    await until(() => polls > 0);
    await Bun.sleep(300);
    // the waits of these tests are 15 ms at most
    expect(polls).toBeLessThan(25);
  }
});

test("an approval stays open when the bridge starts over in the middle of a long turn", async () => {
  const { a, bridge, got } = await make();
  bridge.began("t1");
  for (let i = 0; i < 150; i++) for (const phase of ["start", "end"] as const) bridge.tool("t1", `x${i}`, phase, "bash", { command: `echo ${i}` });
  bridge.approval("p1", "Bash", { command: "touch a.txt" });
  await until(() => a.all("approval").length === 1);
  // one request got no answer
  const { boot } = bridge as any;
  (bridge as any).known = false;
  bridge.changed();
  await until(() => (bridge as any).boot !== boot && (bridge as any).n > 0);
  await Bun.sleep(100);
  expect(a.all("approvalDone")).toEqual([]);
  a.c.decide("p1", true);
  await until(() => got.some((c) => c.t === "decide"));
});

test("a long turn that is too much for one request is told in several after a restart", async () => {
  const { a, bridge } = await make();
  bridge.began("t1");
  for (let i = 0; i < 150; i++) for (const phase of ["start", "end"] as const) bridge.tool("t1", `x${i}`, phase, "bash", { command: `${i} ${"語".repeat(2_000)}` });
  bridge.text("t1", "m1", "Done with ");
  await until(() => a.text(a.last("turnStart")?.turnId ?? "") === "Done with ");
  const { turnId } = a.last("turnStart");
  a.server().stop();
  (a.live() as any).sessions.clear();
  a.server().start();
  bridge.text("t1", "m1", "all of it.", true);
  bridge.done("t1", "ok");
  await until(() => !!a.ended(turnId));
  expect(a.text(turnId)).toBe("Done with all of it.");
});

test("something this agent side does not know costs only itself: the rest of the turn is heard, and words arrive", async () => {
  const { a, bridge, said } = await make();
  await a.c.turn("o-1", "make it", "normal");
  await until(() => !!said("make it"));
  // as a newer plugin might say it
  const odd = (id: string) => (bridge as any).add({ t: "tool", turn: "t1", id, phase: "start", step: "paint", what: "x" });
  bridge.began("t1", [said("make it")!.id]);
  odd("c1");
  odd("c2");
  bridge.text("t1", "m1", "All ");
  odd("c3");
  bridge.text("t1", "m1", "done.", true);
  bridge.approval("p1", "Bash", { command: "make" });
  await until(() => a.all("approval").length === 1);
  expect(a.text("o-1")).toBe("All done.");
  a.c.turn("o-2", "and push it", "normal");
  await until(() => !!said("and push it"));
  // the same again in what it tells an agent side that starts anew
  a.stop();
  const b = agentSide(join(a.path, ".."), { saved: a.saves.at(-1) });
  await until(() => b.all("approval").length === 1);
  bridge.done("t1", "ok");
  await until(() => b.last("sessions").sessions[0]?.state !== "working");
});

test("a refused first batch still names all that is open", async () => {
  const { a, bridge } = await make();
  bridge.began("t1");
  for (const id of ["p1", "p2"]) bridge.approval(id, "Bash", { command: id });
  await until(() => a.all("approval").length === 2);
  (bridge as any).add({ t: "tool", turn: "t1", id: "c1", phase: "start", step: "paint", what: "x" });
  // as after a request that failed: it tells the same agent side everything once more
  const { boot } = bridge as any;
  (bridge as any).known = false;
  await until(() => (bridge as any).boot !== boot && (bridge as any).n > 0 && (bridge as any).out.length === 0);
  expect(a.all("approvalDone")).toEqual([]);
});

test("an agent side that refuses the session itself is asked again after a pause, not at once", async () => {
  let posts = 0;
  const waits: number[] = [];
  const bridge = new Bridge({
    hub: async () => JSON.stringify({ v: 1, url: "http://127.0.0.1:1", token: "x" }), http: async () => (posts++, { status: 400, text: "bad field mode" }),
    sleep: async (ms) => { waits.push(ms); await Bun.sleep(1); }, session: () => ({ id: ID, harness: "Claude", title: "", cwd: "/" }), act: () => {},
  });
  bridge.began("t1");
  for (let i = 0; i < 50; i++) bridge.text("t1", `m${i}`, "word", true);
  bridge.start();
  await until(() => posts > 3);
  await bridge.stop();
  expect(posts).toBeLessThanOrEqual(waits.length + 2);
});

test("stop takes back words that began no turn yet, however long they would wait", async () => {
  const { a, got, said } = await make();
  a.c.turn("o-1", "wait for it", "normal");
  a.c.interrupt();
  await until(() => got.some((c) => c.t === "stop"));
  expect(got.map((c) => c.t)).toEqual(["say", "stop"]);
  expect(said("wait for it")).toBeDefined();
});

test("an agent side that was away for long is found again before it says which sessions there are", async () => {
  const waits: number[] = [];
  const bridge = new Bridge({
    hub: async () => JSON.stringify({ v: 1, url: "http://127.0.0.1:1", token: "x" }), http: async () => { throw new Error("nobody there"); },
    sleep: async (ms) => { waits.push(ms); await Bun.sleep(0); }, session: () => ({ id: ID, harness: "Claude", title: "", cwd: "/" }), act: () => {},
  });
  bridge.start();
  await until(() => waits.length > 100);
  await bridge.stop();
  expect(Math.max(...waits)).toBe(2_000);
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

test("a session that comes back to the list does not announce its last reply again", async () => {
  const { a } = await make();
  const id = "live-pi-9";
  const [one, two] = [harness(a.path, { id }), harness(a.path, { id })];
  const heard = () => a.all("sessionEvent").map((e) => e.text);
  const works = (h: typeof one, turn: string, text: string) => {
    h.bridge.began(turn);
    h.bridge.text(turn, `m-${turn}`, text, true);
    h.bridge.done(turn, "ok");
  };
  one.bridge.start();
  // it is announced once the owner has been to it, and is elsewhere
  await a.focused(id);
  await a.focused(ID);
  works(one, "t1", "The old answer.");
  await until(() => heard().length === 1);
  two.bridge.start();
  await until(() => (one.bridge as any).asleep);
  works(two, "t2", "The new answer.");
  await until(() => heard().length === 2);
  // the first terminal has the session again
  await two.bridge.stop();
  await until(() => (one.bridge as any).n > 0 && !(one.bridge as any).asleep);
  await a.listed(id);
  works(one, "t3", "And another.");
  await until(() => heard().includes("And another."));
  expect(heard()).toEqual(["The old answer.", "The new answer.", "And another."]);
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
  expect(await status({ authorization: `Bearer ${token}` })).toBe(410); // another bridge's session
  expect(await status({ authorization: `Bearer ${token}` }, "/v1/down?id=live-x&wait=0")).toBe(409);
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
      send: async (...s) => void calls.push(s), refreshConfig: async () => {}, recheck: async () => void calls.push("recheck"),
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

  // where and with whom, chosen on the phone; and from a list that is out of date, with T3 Code away
  a.c.harnesses();
  expect(calls.at(-1)).toBe("recheck");
  await a.focused(ID);
  await a.c.newSession("n1", "shop", "Claude");
  expect(a.last("sessions")).toMatchObject({ focus: "n1" });
  await a.focused(ID);
  t3.onDown("unreachable", "closed");
  await a.c.newSession("n2", "shop", "Claude");
  expect(a.last("notice")).toEqual({ t: "notice", text: "T3 Code isn't connected.", refused: "n2" });
  expect(a.last("sessions")).toMatchObject({ focus: ID });
});

test("with T3 Code away, its requests are not read over and over", async () => {
  let t3!: ClientEvents;
  let reads = 0;
  const log = spyOn(console, "error").mockImplementation(() => {});
  let away = false;
  const pending = { runs: [], messages: [], items: [{ id: "i1", runId: "", type: "", status: "completed", providerTurnId: null, raw: { type: "approval_request", requestId: "r1", prompt: "ls" } }], requests: [{ id: "r1", kind: "command", status: "pending", decision: null }] };
  const a = agentSide(scratch(), {
    wrap: (e, live) => new Sources(e, { live, t3: (x) => ((t3 = x), {
      start() {}, stop() {}, watch: () => () => {}, launch: async () => {}, send: async () => {}, refreshConfig: async () => {}, recheck: async () => {},
      projection: async () => { reads++; if (away) throw new Error("closed"); return pending; }, command: async () => { throw new Error("closed"); },
    }) }),
  });
  t3.onShell(toShellItem({ kind: "snapshot", snapshot: { projects: [{ id: "p1", title: "shop" }], threads: [{ id: "billing", projectId: "p1", title: "billing", modelSelection: { instanceId: "claudeAgent", model: "m" }, status: "running", pendingRuntimeRequest: { id: "r1", kind: "command", createdAt: "2026-12-25T00:00:00Z" } }] } })!);
  t3.onUp();
  await until(() => a.out.some((m) => m.t === "sessions"));
  (a.c as any).approve("r1", (a.c as any).dir.threads.get("billing"), "command", pending.items[0]!.raw);
  away = true;
  t3.onDown("unreachable", "closed");
  log.mockClear();
  reads = 0;
  a.c.decide("r1", true);
  await Bun.sleep(80);
  expect(reads).toBeLessThan(2);
  expect(log).not.toHaveBeenCalled();
  expect(a.last("approval").id).toBe("r1");
});

test("a project is named after the nearest repository", () => {
  expect(projectOf("/home/me/shop/src/api", (d) => d === "/home/me/shop")).toBe("shop");
  expect(projectOf("/home/me/notes", () => false)).toBe("notes");
  expect(projectOf("/", () => false)).toBe("home");
  expect(projectOf("/home/me/notes/today", (d) => d === "/home/me", "/home/me")).toBe("today");
});

test("a harness that is left out hides its sessions, and they are back as they are by then", async () => {
  const a = agentSide(scratch());
  const [one, two] = [harness(a.path), harness(a.path, { id: "live-pi-9", harness: "Pi", title: "write the docs" })];
  one.bridge.start();
  two.bridge.start();
  await a.listed("live-pi-9");
  await a.focused(ID);
  const titles = () => a.last("sessions").sessions.map((s) => s.title).sort();
  one.bridge.began("t1");
  one.bridge.approval("p1", "Bash", { command: "rm x" });
  await until(() => a.last("sessions").sessions.some((s) => s.state === "needsApproval"));

  a.live().leaveOut(["claude"]);
  expect(titles()).toEqual(["write the docs"]);
  expect(a.last("sessions").focus).toBeNull();
  await until(() => a.last("approvalDone")?.id === "p1");
  // what goes on in it meanwhile is not told
  const quiet = a.out.length;
  one.bridge.over("p1", true);
  one.bridge.done("t1", "ok");
  one.bridge.began("t2");
  one.bridge.approval("p2", "Bash", { command: "rm y" });
  await Bun.sleep(40);
  expect(a.out.slice(quiet)).toEqual([]);

  a.live().leaveOut([]);
  await until(() => titles().length === 2);
  expect(a.last("sessions").sessions.find((s) => s.id === ID)).toMatchObject({ harness: "Claude", state: "needsApproval" });
  await until(() => a.last("approval")?.id === "p2");
  // words reach it again
  a.c.focus(ID);
  a.c.turn("o-1", "never mind", "brief");
  await until(() => !!one.said("never mind"));
});

test("a dialog of a harness that is left out is for the desk at once", async () => {
  const a = agentSide(scratch());
  const h = harness(a.path);
  h.bridge.start();
  await a.listed(ID);
  const ask = (id: string) => a.live().ask(ID, { t: "approval", id, step: "run", what: "rm x" }, new AbortController().signal);
  const waits = ask("p1");
  await until(() => a.last("approval")?.id === "p1");
  a.live().leaveOut(["claude"]);
  expect(await waits).toBeNull();
  expect(await ask("p2")).toBeNull();
  expect(a.live().knows(ID)).toBe(false);
  a.live().leaveOut([]);
  expect(a.live().knows(ID)).toBe(true);
  expect(a.last("approval").id).toBe("p1");
});
