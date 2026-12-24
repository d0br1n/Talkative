// The connector with its real client and link, between a scripted T3 Code and a voice's end of the link.
import { afterEach, expect, test } from "bun:test";
import { connectAgent, LinkClient } from "../../src/agent/link-client";
import type { AgentToVoice } from "../../src/shared/link";
import { T3Client } from "../../src/t3/client";
import { Connector } from "../../src/t3/connector";
import { LinkServer } from "../../src/voice/link-server";
import { until } from "../agent/helpers";
import { FakeT3 } from "./fake-t3";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); });

async function make() {
  const t3 = new FakeT3();
  const thread = {
    id: "billing", projectId: "p", title: "Billing", modelSelection: { instanceId: "claudeAgent", model: "m" }, status: "running",
    activityRunStatus: "running", updatedAt: "2026-12-24T10:00:00Z",
  };
  let projection: any = { runs: [], messages: [] };
  t3.answers["server.getConfig"] = () => ({ providers: [{ instanceId: "claudeAgent", driver: "claudeAgent", displayName: "Claude", status: "ready" }] });
  t3.first["orchestration.subscribeShell"] = () => ({ kind: "snapshot", snapshot: { projects: [{ id: "p", title: "shop" }], threads: [thread] } });
  t3.first["orchestration.subscribeThread"] = () => ({ kind: "snapshot", projection });
  const got: AgentToVoice[] = [];
  let voice = new LinkServer({ host: "127.0.0.1", port: 0, secret: "s" });
  const listen = async () => { voice.onMessage((m) => got.push(m)); await voice.start(); };
  await listen();
  const { port } = voice;
  let link!: LinkClient;
  const connector = new Connector({
    client: (e) => new T3Client({ url: t3.url, token: () => "good", backoff: () => 5, ...e }), emit: (m) => link.send(m),
    mode: "auto", saved: { focus: "billing", followed: ["billing"] }, save: () => {}, settleMs: 5, stopWaitMs: 5,
  });
  link = new LinkClient({ url: `ws://127.0.0.1:${port}`, secret: "s", onMessage: () => {}, onState: () => {}, backoff: () => 5 });
  connectAgent(connector, link);
  connector.start();
  link.start();
  cleanups.push(() => t3.stop(), () => voice.stop(), () => connector.stop(), () => link.stop());
  await until(() => got.some((m) => m.t === "sessions" && m.focus === "billing"));
  return {
    t3, got, send: (m: any) => voice.send(m),
    set projection(p: any) { projection = p; },
    drop: () => voice.stop(),
    back: async () => { voice = new LinkServer({ host: "127.0.0.1", port, secret: "s" }); await listen(); },
    texts: () => got.flatMap((m) => (m.t === "delta" ? [m.text] : [])),
  };
}

test("a mode chosen on the phone reaches T3 Code, and the voice hears that it has", async () => {
  const x = await make();
  const listed = (o: object) => x.t3.push("orchestration.subscribeShell", {
    kind: "thread.updated", location: "active",
    thread: { id: "billing", projectId: "p", title: "Billing", modelSelection: { instanceId: "claudeAgent", model: "m" }, updatedAt: "2026-12-24T10:00:01Z", ...o },
  });
  listed({ status: "completed", activityRunStatus: null, runtimeMode: "auto" });
  await until(() => x.got.some((m) => m.t === "agent" && m.mode === "auto"));
  x.send({ t: "settings", mode: "ask", id: "ask-1" });
  await until(() => x.got.some((m) => m.t === "got" && m.turnId === "ask-1"));
  await until(() => x.got.some((m) => m.t === "agent" && m.mode === "ask"));
  expect(x.t3.sent("orchestration.dispatchCommand").map((c) => [c.type, c.threadId, c.runtimeMode])).toEqual([["thread.runtime-mode.set", "billing", "auto-accept-edits"]]);
});

test("ask, chosen while a launch is cut off, is how the session starts when the launch is sent again", async () => {
  const x = await make();
  x.t3.push("orchestration.subscribeShell", {
    kind: "thread.updated", location: "active",
    thread: { id: "billing", projectId: "p", title: "Billing", modelSelection: { instanceId: "claudeAgent", model: "m" }, updatedAt: "2026-12-24T10:00:01Z", status: "completed", activityRunStatus: null, runtimeMode: "auto" },
  });
  await until(() => x.got.some((m) => m.t === "agent" && m.mode === "auto"));
  const id = crypto.randomUUID();
  x.send({ t: "newSession", id });
  await until(() => x.got.some((m) => m.t === "sessions" && m.focus === id));
  x.t3.mute.add("orchestration.launchThread");
  x.send({ t: "turn", turnId: "o-1", text: "go", verbosity: "normal", session: id });
  await until(() => x.t3.sent("orchestration.launchThread").length === 1);
  x.send({ t: "settings", mode: "ask" });
  await until(() => x.got.some((m) => m.t === "agent" && m.nextMode === "ask"));
  x.t3.mute.clear();
  x.t3.drop();
  await until(() => x.t3.sent("orchestration.launchThread").length === 2);
  const [a, b] = x.t3.sent("orchestration.launchThread");
  expect([a.runtimeMode, b.runtimeMode, a.commandId === b.commandId]).toEqual(["auto", "auto-accept-edits", true]);
});

test("a reply that came while the voice was away is said when it is back, in its own turn, once", async () => {
  const x = await make();
  await until(() => x.t3.sent("orchestration.subscribeThread").length > 0);
  await Bun.sleep(20);
  x.send({ t: "turn", turnId: "o-1", text: "run the tests", verbosity: "normal", session: "billing" });
  await until(() => x.t3.sent("orchestration.dispatchCommand").length > 0);
  const { messageId } = x.t3.sent("orchestration.dispatchCommand")[0];
  const run = { id: "r1", status: "running", userMessageId: messageId };
  x.t3.push("orchestration.subscribeThread", { kind: "event", event: { type: "run.created", payload: run } });
  await until(() => x.got.some((m) => m.t === "turnStart"));
  x.drop();
  await Bun.sleep(20);
  const reply = { id: "m", role: "assistant", runId: "r1", text: "Two tests fail.", streaming: false };
  x.t3.push("orchestration.subscribeThread", { kind: "event", event: { type: "message.updated", payload: reply } });
  x.t3.push("orchestration.subscribeThread", { kind: "event", event: { type: "run.updated", payload: { ...run, status: "completed" } } });
  x.projection = { runs: [{ ...run, status: "completed" }], messages: [{ id: messageId, role: "user", runId: "r1", text: "run the tests" }, reply] };
  await Bun.sleep(20);
  expect(x.texts()).toEqual([]);
  const from = x.got.length;
  await x.back();
  await until(() => x.got.slice(from).some((m) => m.t === "turnEnd"));
  await Bun.sleep(20);
  expect(x.got.slice(from).filter((m) => "turnId" in m).map((m) => [m.t, (m as any).turnId])).toEqual([
    ["turnStart", "o-1"], ["blockStart", "o-1"], ["delta", "o-1"], ["blockEnd", "o-1"], ["turnEnd", "o-1"]]);
  expect(x.texts()).toEqual(["Two tests fail."]);
});

test("T3 Code restarting is told, and the session goes on", async () => {
  const x = await make();
  x.t3.drop();
  await until(() => x.got.some((m) => m.t === "agent" && m.state === "unreachable"));
  await until(() => x.got.filter((m) => m.t === "agent" && m.state === "ready").length > 1);
  await until(() => x.t3.sent("orchestration.subscribeThread").length > 1);
  expect(x.got.filter((m) => m.t === "sessions").at(-1)).toMatchObject({ focus: "billing" });
});
