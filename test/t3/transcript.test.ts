import { expect, test } from "bun:test";
import type { AgentToVoice } from "../../src/shared/link";
import { Transcript } from "../../src/t3/transcript";
import type { ThreadItem } from "../../src/t3/wire";
import { recording } from "./fixtures";

function make(lastError = "") {
  const out: AgentToVoice[] = [];
  let n = 0;
  const t = new Transcript({ session: "s1", emit: (m) => out.push(m), agentTurnId: () => `agent-${++n}`, lastError: () => lastError, limboMs: 20 });
  const feed = (i: ThreadItem) => {
    if (i.kind === "snapshot") t.snapshot(i.projection);
    else if (i.kind === "run") t.run(i.run);
    else if (i.kind === "message") t.message(i.message);
    else if (i.kind === "item") t.item(i.item);
  };
  const said = (turnId: string) => out.flatMap((m) => (m.t === "delta" && m.turnId === turnId ? [m.text] : [])).join("");
  const ends = () => out.flatMap((m) => (m.t === "turnEnd" ? [[m.turnId, m.ok]] : []));
  return { t, out, feed, said, ends };
}

/** Feed a recording, telling the transcript of the client's own messages as the connector does. */
function play(name: string, turns: string[]) {
  const m = make();
  const left = [...turns];
  for (const r of recording(name)) {
    if (r.payload?.type === "message.dispatch") m.t.expect(r.payload.messageId, left.shift()!);
    if (r.thread) m.feed(r.thread);
  }
  return m;
}

const run = (id: string, status: string, userMessageId = "") => ({ id, status, userMessageId });
const msg = (id: string, runId: string, text: string, streaming = true, role = "assistant") => ({ id, runId, text, streaming, role });

test("joining an idle session says nothing old, then each of the owner's turns once", () => {
  const { out, said, ends } = play("focus", ["o-1", "o-2"]);
  expect(out[0]).toMatchObject({ t: "turnStart", turnId: "o-1", origin: "owner", session: "s1" });
  expect(said("o-1")).toBe("Red, yellow and blue.");
  expect(said("o-2")).toStartWith("Rivers are the restless threads");
  // T3 Code completes every run twice
  expect(ends()).toEqual([["o-1", true], ["o-2", true]]);
  const blocks = out.filter((m) => m.t === "blockStart" || m.t === "blockEnd").map((m) => m.t);
  expect(blocks).toEqual(["blockStart", "blockEnd", "blockStart", "blockEnd"]);
});

test("joining mid-run speaks only what comes after", () => {
  const { t, out, feed, said } = make();
  const first = recording("focus-midrun").find((r) => r.thread)!.thread!;
  feed(first);
  expect(out).toEqual([]);
  const live = first.kind === "snapshot" ? first.projection.messages.at(-1)! : null;
  t.message({ ...live!, text: `${live!.text}And then the sea.\n\n` });
  expect(said("agent-1")).toBe("And then the sea.\n\n");
});

test("words sent into a running run take over the rest of it", () => {
  const { out, said, ends } = play("steer", ["o-1"]);
  expect(said("o-1")).toStartWith("Two plus two is four.");
  expect(ends()).toEqual([["agent-1", true], ["o-1", true]]);
  expect(out.filter((m) => m.t === "tool")).toContainEqual({ t: "tool", turnId: "agent-1", phase: "start", name: "Run", summary: "Run: sleep 14" });
});

test("background work that wakes the agent is a turn of its own", () => {
  const { said, ends } = play("background", []);
  expect(said("agent-1")).toStartWith("The background command has started.");
  expect(said("agent-2")).toStartWith("The background command has finished.");
  expect(ends()).toEqual([["agent-1", true], ["agent-2", true]]);
});

test("T3 Code's own steps are not narrated", () => {
  const { out } = play("decline", []);
  expect(out.filter((m) => m.t === "tool").map((m) => (m as any).summary)).not.toContain("Run: Preparing workspace");
});

test("a message rewritten behind what was said goes on in a new block, without the common start", () => {
  const { t, out, said } = make();
  t.snapshot({ runs: [], messages: [], items: [], requests: [] });
  t.run(run("r", "running"));
  t.message(msg("m", "r", "One. Two."));
  t.message(msg("m", "r", "One. Three."));
  expect(said("agent-1")).toBe("One. Two.Three.");
  expect(out.filter((m) => m.t === "blockStart").map((m: any) => m.block)).toEqual([0, 1]);
});

test("a dropped connection repeats nothing and ends the turn that finished meanwhile", () => {
  const { t, said, ends } = make();
  t.snapshot({ runs: [], messages: [], items: [], requests: [] });
  t.expect("u1", "o-1");
  t.run(run("r1", "running", "u1"));
  t.message(msg("m1", "r1", "First.\n\n"));
  t.snapshot({
    runs: [run("r1", "completed", "u1"), run("r2", "completed", "x"), run("r3", "running", "y")],
    messages: [msg("m1", "r1", "First.\n\nSecond.", false), msg("m2", "r2", "Missed at the desk.", false), msg("m3", "r3", "Now.\n\n")],
    items: [], requests: [],
  });
  expect(said("o-1")).toBe("First.\n\nSecond.");
  expect(ends()).toEqual([["o-1", true]]);
  expect(said("agent-1")).toBe("Now.\n\n");
});

test("a message sent just before a drop still gets its turn from the snapshot", () => {
  const { t, said, ends } = make();
  t.snapshot({ runs: [], messages: [], items: [], requests: [] });
  t.expect("u1", "o-1");
  t.snapshot({
    runs: [run("r1", "completed", "u1")],
    messages: [msg("u1", "r1", "hi", false, "user"), msg("m1", "r1", "Hello.", false)], items: [], requests: [],
  });
  expect(said("o-1")).toBe("Hello.");
  expect(ends()).toEqual([["o-1", true]]);
});

test("a launch whose run already answered is spoken from the first snapshot", () => {
  const { t, said, ends } = make();
  t.expect("u1", "o-1");
  t.snapshot({
    runs: [run("r1", "completed", "u1")],
    messages: [msg("u1", "r1", "hi", false, "user"), msg("m1", "r1", "Hello.", false)], items: [], requests: [],
  });
  expect(said("o-1")).toBe("Hello.");
  expect(ends()).toEqual([["o-1", true]]);
});

test("a failed run says why, even one that had no turn", () => {
  const { t, out } = make("usage limit reached");
  t.snapshot({ runs: [], messages: [], items: [], requests: [] });
  t.run(run("r", "running"));
  t.run(run("r", "failed"));
  expect(out).toEqual([
    { t: "turnStart", turnId: "agent-1", origin: "agent", session: "s1" },
    { t: "turnEnd", turnId: "agent-1", ok: false, error: "usage limit reached" },
  ]);
});

test("knows the live run and the owner's own queued ones", () => {
  const { t } = make();
  t.snapshot({ runs: [run("r0", "completed")], messages: [], items: [], requests: [] });
  t.run(run("r1", "running"));
  t.expect("u2", "o-2");
  t.run(run("r2", "queued", "u2"));
  t.run(run("r3", "queued", "typed-at-the-desk"));
  expect(t.liveRun()).toBe("r1");
  expect(t.queuedRuns()).toEqual(["r2"]);
  t.run(run("r1", "interrupted"));
  expect(t.liveRun()).toBeNull();
});

test("closing ends every open turn, and one whose run never came", () => {
  const { t, ends } = make();
  t.snapshot({ runs: [], messages: [], items: [], requests: [] });
  t.expect("u1", "o-1");
  t.run(run("r1", "running", "u1"));
  t.expect("u2", "o-2");
  t.close();
  expect(ends()).toEqual([["o-2", true], ["o-1", true]]);
});

test("a refused message fails its turn", () => {
  const { t, out } = make();
  t.expect("u1", "o-1");
  t.refused("u1", "no such\nthread");
  expect(out.at(-1)).toEqual({ t: "turnEnd", turnId: "o-1", ok: false, error: "no such thread", refused: true });
});

test("after a drop, what a run wrote is spoken even when a later run waits or has begun", () => {
  for (const later of ["queued", "running"]) {
    const { t, said, ends } = make();
    t.snapshot({ runs: [], messages: [], items: [], requests: [] });
    t.expect("u1", "o-1");
    t.run(run("r1", "running", "u1"));
    t.message(msg("m1", "r1", "Looking.", false));
    t.snapshot({
      runs: [run("r1", later === "queued" ? "running" : "completed", "u1"), run("r2", later, "u2")],
      messages: [msg("m1", "r1", "Looking.", false), msg("m2", "r1", "Forty two.", false)], items: [], requests: [],
    });
    expect(said("o-1")).toBe("Looking.Forty two.");
    expect(ends()).toEqual(later === "queued" ? [] : [["o-1", true]]);
  }
});

test("a queued message that T3 Code then steers into the live run keeps its turn", async () => {
  const { t, out, said, ends } = make();
  t.snapshot({ runs: [], messages: [], items: [], requests: [] });
  t.expect("u1", "o-1");
  t.run(run("r1", "starting", "u1"));
  t.expect("u2", "o-2");
  t.run(run("r2", "queued", "u2"));
  t.run(run("r2", "cancelled", "u2"));
  t.message(msg("u2", "r1", "two", false, "user"));
  t.message(msg("m1", "r1", "Answer to two.", false));
  expect(said("o-2")).toBe("Answer to two.");
  await Bun.sleep(30);
  expect(ends()).toEqual([["o-1", true]]);
  t.run(run("r1", "completed", "u1"));
  expect(ends()).toEqual([["o-1", true], ["o-2", true]]);
  expect(out.filter((m) => m.t === "turnStart").length).toBe(2);
});

test("a queued message that was only cancelled ends its turn", async () => {
  const { t, ends } = make();
  t.snapshot({ runs: [], messages: [], items: [], requests: [] });
  t.expect("u2", "o-2");
  t.run(run("r2", "queued", "u2"));
  t.run(run("r2", "cancelled", "u2"));
  expect(ends()).toEqual([]);
  await Bun.sleep(30);
  expect(ends()).toEqual([["o-2", true]]);
});
