// The agent side with a real link and real bridges: what the owner sets on the phone, saved and in force.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentSide, type SideOptions } from "../../src/agent/side";
import { initConfig, loadConfig } from "../../src/config";
import type { AgentToVoice, VoiceToAgent } from "../../src/shared/link";
import { LinkServer } from "../../src/voice/link-server";
import { cleanUp, cleanups, harness, scratch, until } from "../live/helpers";
import { FakeT3 } from "../t3/fake-t3";

type Setup = Extract<AgentToVoice, { t: "setup" }>;
type Change = Omit<Extract<VoiceToAgent, { t: "setup" }>, "t" | "id">;

let home: string;
let logs: string[];
beforeEach(() => {
  home = scratch();
  logs = [];
  for (const how of ["log", "error"] as const) {
    const spy = spyOn(console, how).mockImplementation((...a) => void logs.push(a.join(" ")));
    cleanups.push(() => spy.mockRestore());
  }
  const set = (k: string, v: string) => {
    const was = process.env[k];
    process.env[k] = v;
    cleanups.push(() => { if (was === undefined) delete process.env[k]; else process.env[k] = was; });
  };
  // stands in for a Claude of its own
  const claude = join(home, "claude");
  writeFileSync(claude, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "../fixtures/fake-claude.ts")}" two-sentences "$@"\n`);
  chmodSync(claude, 0o755);
  set("TALKATIVE_CLAUDE", claude);
  set("CODEX_HOME", join(home, "codex"));
  set("CLAUDE_CONFIG_DIR", join(home, "claude-config"));
  set("XDG_CONFIG_HOME", join(home, "config"));
});
afterEach(cleanUp);

async function rig(o: { t3?: string } & SideOptions = {}) {
  const { t3, ...options } = o;
  const c = initConfig({ bind: "127.0.0.1", project: home, live: true });
  const got: AgentToVoice[] = [];
  const link = new LinkServer({ host: "127.0.0.1", port: 0, secret: c.linkSecret });
  link.onMessage((m) => got.push(m));
  await link.start();
  cleanups.push(() => link.stop());
  const raw = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
  raw.agent.voiceUrl = `ws://127.0.0.1:${link.port}`;
  raw.agent.live.port = 0;
  if (t3) raw.agent.t3 = { url: t3, mode: "auto" };
  writeFileSync(join(home, "config.json"), JSON.stringify(raw));
  const nowhere = { home, which: (n: string) => (n === process.env.TALKATIVE_CLAUDE ? n : null), exists: () => false };
  const side = new AgentSide(loadConfig(), { sys: nowhere, backoff: () => 10, ...options });
  cleanups.push(() => side.stop());
  side.start();
  const setups = () => got.filter((m): m is Setup => m.t === "setup");
  await until(() => setups().length > 0);
  let n = 0;
  const change = async (m: Change): Promise<Setup> => {
    const id = `c${++n}`;
    expect(link.send({ t: "setup", id, ...m })).toBe(true);
    await until(() => setups().some((s) => s.id === id));
    return setups().find((s) => s.id === id)!;
  };
  return { side, link, got, setups, change, titles: () => got.findLast((m) => m.t === "sessions")?.sessions.map((s) => s.title) };
}

test("it says what is in force on every welcome, and again when sessions come and go", async () => {
  const r = await rig();
  expect(r.setups()[0]).toEqual({ t: "setup", terminals: true, harnesses: [], note: `When these are off, the phone talks to a Claude of its own, in ${home}.` });
  const h = harness(join(home, "live.json"), { id: "live-opencode-1", harness: "OpenCode" });
  h.bridge.start();
  await until(() => r.setups().at(-1)!.harnesses.length === 1);
  expect(r.setups().at(-1)!.harnesses).toEqual([{ id: "opencode", name: "OpenCode", on: true, sessions: 1 }]);
  await h.bridge.stop();
  await until(() => r.setups().at(-1)!.harnesses.length === 0);
  // a voice that restarts is told again
  const { port } = r.link;
  r.link.stop();
  const next: AgentToVoice[] = [];
  const voice = new LinkServer({ host: "127.0.0.1", port, secret: loadConfig().linkSecret });
  cleanups.push(() => voice.stop());
  voice.onMessage((m) => next.push(m));
  await voice.start();
  await until(() => next.some((m) => m.t === "setup" && m.terminals));
});

test("a harness that is off is saved, not listed, and can be turned on again after a restart", async () => {
  const r = await rig();
  const bridges = [{ id: "live-claude-1", harness: "Claude", title: "one" }, { id: "live-pi-1", harness: "Pi", title: "two" }].map((s) => harness(join(home, "live.json"), s));
  for (const { bridge } of bridges) bridge.start();
  await until(() => r.titles()?.length === 2, 8_000);
  const off = await r.change({ harnesses: [{ id: "pi", on: false }] });
  expect(off.error).toBeUndefined();
  expect(off.harnesses).toEqual([{ id: "claude", name: "Claude", on: true, sessions: 1 }, { id: "pi", name: "Pi", on: false, sessions: 0 }]);
  await until(() => r.titles()?.join() === "one");
  expect(loadConfig().agent.live).toEqual({ port: 0, off: ["pi"] });
  await bridges[1]!.bridge.stop();

  r.side.stop();
  const again = new AgentSide(loadConfig(), { sys: { home, which: () => null, exists: () => false }, backoff: () => 10 });
  cleanups.push(() => again.stop());
  const before = r.setups().length;
  again.start();
  await until(() => r.setups().length > before);
  // nothing of it is there any more, and still it can be turned on
  expect(r.setups().at(-1)!.harnesses.find((h) => h.id === "pi")).toEqual({ id: "pi", name: "Pi", on: false, sessions: 0 });
  await r.change({ harnesses: [{ id: "pi", on: true }] });
  expect(loadConfig().agent.live).toEqual({ port: 0 });
});

test("sessions in terminals off: a Claude of its own takes over, and on again brings them back as they were set", async () => {
  const r = await rig();
  const { bridge } = harness(join(home, "live.json"));
  bridge.start();
  await until(() => r.titles()?.length === 1, 8_000);
  await r.change({ harnesses: [{ id: "claude", on: false }] });
  await r.change({ harnesses: [{ id: "claude", on: true }] });
  const off = await r.change({ terminals: false });
  expect(off).toMatchObject({ terminals: false, harnesses: [] });
  expect(off.note).toContain("a Claude of its own");
  expect(loadConfig().agent.live).toBeUndefined();
  await until(() => r.got.some((m) => m.t === "agent" && m.backend === "claude" && m.state === "ready"));
  r.link.send({ t: "turn", turnId: "o-1", text: "hello", verbosity: "brief" });
  await until(() => r.got.some((m) => m.t === "turnEnd" && m.turnId === "o-1" && m.ok));

  expect((await r.change({ harnesses: [{ id: "claude", on: false }] })).error).toBe("Sessions in terminals are off.");
  const from = r.got.length;
  expect(await r.change({ terminals: true })).toMatchObject({ terminals: true });
  expect(loadConfig().agent.live).toEqual({ port: 0 });
  // the bridge finds it by itself
  await until(() => r.got.slice(from).some((m) => m.t === "sessions" && m.sessions.length === 1), 8_000);
}, 20_000);

test("each Claude of its own has turn ids of its own", async () => {
  const claude = process.env.TALKATIVE_CLAUDE!;
  // it speaks without being asked
  writeFileSync(claude, readFileSync(claude, "utf8").replace("two-sentences", "unprompted"));
  const r = await rig();
  const ids = () => r.got.flatMap((m) => (m.t === "turnStart" ? [m.turnId] : []));
  for (const n of [1, 2]) {
    await r.change({ terminals: false });
    await until(() => ids().length === n);
    await r.change({ terminals: true });
  }
  for (const id of ids()) expect(id).toMatch(/^agent-.+-1$/);
  expect(new Set(ids()).size).toBe(2);
});

test("quick changes one after the other end in the last one", async () => {
  const r = await rig();
  await r.change({ terminals: false });
  await r.change({ terminals: true });
  await r.change({ terminals: false });
  const last = await r.change({ terminals: true, harnesses: [] });
  expect(last).toMatchObject({ terminals: true });
  await until(() => r.got.findLast((m) => m.t === "agent")?.backend === "t3");
  expect(loadConfig().agent.live).toEqual({ port: 0 });
}, 20_000);

test("what cannot be done changes nothing, and says why", async () => {
  const r = await rig({ sys: undefined });
  expect((await r.change({ harnesses: [{ id: "nope", on: false }] })).error).toBe("That harness isn't on the agent side's computer.");
  // it cannot be saved
  const config = readFileSync(join(home, "config.json"), "utf8");
  writeFileSync(join(home, "config.json"), "{");
  expect(await r.change({ terminals: false })).toMatchObject({ terminals: true, error: "That couldn't be saved on the agent side's computer, so nothing was changed." });
  writeFileSync(join(home, "config.json"), config);
  // nothing would be left to talk to
  process.env.TALKATIVE_CLAUDE = join(home, "none");
  expect(await r.change({ terminals: false })).toMatchObject({ terminals: true, fixed: true, error: expect.stringContaining("nothing else") });
  expect(readFileSync(join(home, "config.json"), "utf8")).toBe(config);
});

test("a host that does not start gives its place back, and the old settings hold", async () => {
  let broken = 0;
  const r = await rig({ onBroken: () => broken++ });
  // the new one is T3 Code's alone, at an address that is refused before anything starts
  const raw = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
  raw.agent.t3 = { url: "ftp://example.org", mode: "auto" };
  writeFileSync(join(home, "config.json"), JSON.stringify(raw));
  const m = await r.change({ terminals: false });
  expect(m).toMatchObject({ terminals: true, error: "The agent side couldn't start that way, so nothing was changed. Its log says why." });
  expect(loadConfig().agent.live).toEqual({ port: 0 });
  expect(existsSync(join(home, "live.json"))).toBe(true);
  expect(broken).toBe(0);
  expect(logs.join("\n")).toContain("could not start with sessions in terminals off");
});

test("with T3 Code too: its sessions and the focus stay when those in terminals go and come back", async () => {
  const t3 = new FakeT3();
  cleanups.push(() => t3.stop());
  t3.answers["server.getConfig"] = () => ({ providers: [{ instanceId: "claudeAgent", driver: "claudeAgent", displayName: "Claude", status: "ready" }] });
  const thread = { id: "billing", projectId: "p", title: "Billing", modelSelection: { instanceId: "claudeAgent", model: "m" }, status: "idle", updatedAt: new Date().toISOString() };
  t3.first["orchestration.subscribeShell"] = () => ({ kind: "snapshot", snapshot: { projects: [{ id: "p", title: "shop" }], threads: [thread] } });
  t3.first["orchestration.subscribeThread"] = () => ({ kind: "snapshot", projection: { runs: [], messages: [] } });
  writeFileSync(join(home, "t3-token"), "good\n", { mode: 0o600 });
  const r = await rig({ t3: t3.url, sys: { home, which: () => null, exists: () => false } });
  // no Claude Code is needed: there is T3 Code
  expect(r.setups()[0]).toEqual({ t: "setup", terminals: true, harnesses: [] });
  const { bridge } = harness(join(home, "live.json"));
  bridge.start();
  await until(() => r.titles()?.length === 2, 8_000);
  r.link.send({ t: "focus", id: "billing" });
  const now = () => r.got.findLast((m) => m.t === "sessions")!;
  await until(() => now().focus === "billing");

  expect((await r.change({ terminals: false })).error).toBeUndefined();
  await until(() => r.titles()?.join() === "Billing" && now().focus === "billing");
  expect(loadConfig().agent).toMatchObject({ t3: { url: t3.url } });
  await r.change({ terminals: true });
  await until(() => r.titles()?.length === 2 && now().focus === "billing", 8_000);
}, 20_000);
