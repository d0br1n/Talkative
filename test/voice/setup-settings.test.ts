import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { AgentToVoice, HarnessInfo, VoiceToAgent } from "../../src/shared/link";
import type { Connection, ToPhone } from "../../src/shared/phone";
import { connectionOf, SAYS, SetupSettings, type SetupOptions } from "../../src/voice/setup-settings";
import type { Engines } from "../../src/voice/speech-swap";

type Setup = Extract<ToPhone, { t: "setup" }>;
type FromAgent = Extract<AgentToVoice, { t: "setup" }>;

const CLAUDE: HarnessInfo = { id: "claude", name: "Claude Code", on: true, sessions: 1 };
let logs: string[];
beforeEach(() => {
  logs = [];
  for (const how of ["log", "error"] as const) spyOn(console, how).mockImplementation((...a) => void logs.push(a.join(" ")));
});
afterEach(() => {
  for (const how of ["log", "error"] as const) spyOn(console, how).mockRestore();
});

const until = async (cond: () => boolean) => {
  for (const end = Date.now() + 2_000; !cond(); await Bun.sleep(1)) if (Date.now() > end) throw new Error("timed out");
};

/** `loads`: what loading other engines does; it takes a moment. */
function rig(o: Partial<SetupOptions> & { loads?: (to: Partial<Engines>) => Promise<void>; agentIs?: "there" | "old" | "gone"; protocol?: number } = {}) {
  const phone: ToPhone[] = [];
  const agent: Extract<VoiceToAgent, { t: "setup" }>[] = [];
  const saved: Partial<Engines>[] = [];
  const order: string[] = [];
  const speech = {
    engines: { stt: "moonshine-base", tts: "piper-kristin" } as Engines,
    here: { stt: ["moonshine-base", "parakeet-tdt-0.6b"], tts: ["kokoro", "piper-kristin"] },
    installed: async () => speech.here,
    change: async (to: Partial<Engines>, save: () => void) => {
      order.push(`load ${Object.values(to)}`);
      await (o.loads ?? (() => Bun.sleep(5)))(to);
      save();
      speech.engines = { ...speech.engines, ...to };
      order.push(`use ${Object.values(to)}`);
    },
  };
  let linked = false;
  const setup = new SetupSettings({
    phone: { send: (m) => void phone.push(m) }, speech, saveSpeech: (to) => void saved.push(to), connection: { kind: "tailscale" },
    agent: { send: (m) => linked && (agent.push(m as never), true) }, version: () => ({ version: "0.5.0" }), agentMs: 60, agentQuietMs: 10, ...o,
  });
  const link = (up: boolean) => setup.agentLink((linked = up));
  const says = (over: Partial<FromAgent> = {}) => setup.fromAgent({ t: "setup", terminals: true, harnesses: [CLAUDE], ...over });
  if (o.agentIs !== "gone") link(true);
  if ((o.agentIs ?? "there") === "there") says();
  setup.joined();
  setup.hello(o.protocol ?? 3);
  const got = () => phone as Setup[];
  const answer = async (id: string) => {
    await until(() => got().some((m) => m.id === id));
    return got().findLast((m) => m.id === id)!;
  };
  /** Send it, and give the answer. */
  const change = (m: object, id = "1") => {
    setup.fromPhone({ t: "setup", id, ...m });
    return answer(id);
  };
  return { setup, got, agent, saved, order, speech, link, says, answer, change };
}

test("a phone that says hello gets what is in force, and the choices there are", async () => {
  const r = rig({ version: () => ({ version: "0.5.0", newer: "0.6.0" }) });
  await until(() => r.got().length === 2);
  expect(r.got()[1]).toEqual({
    t: "setup", voice: "piper-kristin", voices: [{ id: "kokoro", name: "Kokoro" }, { id: "piper-kristin", name: "Kristin" }],
    speech: "moonshine-base", speeches: [{ id: "moonshine-base", name: "Moonshine" }, { id: "parakeet-tdt-0.6b", name: "Parakeet" }],
    terminals: true, harnesses: [CLAUDE], connection: "tailscale", version: "0.5.0", newer: "0.6.0",
    notes: [{ what: "connection", text: SAYS.connection, locked: true }, { what: "unpair", text: SAYS.unpair, locked: true }],
  });
  // nothing new is not told again, and what is in use is offered even where nobody can say what there is
  r.says();
  expect(r.got()).toHaveLength(2);
  const dumb = rig();
  dumb.speech.installed = async () => { throw new Error("unknown op"); };
  await dumb.setup.look();
  expect(dumb.got()[0]!.voices).toEqual([{ id: "piper-kristin", name: "Kristin" }]);
  // a computer from before 0.8 speaks with the old voice until it is set up again, and says what that one is for
  const older = rig();
  Object.assign(older.speech.engines, { tts: "piper-medium" });
  await older.setup.look();
  older.setup.hello(3);
  expect(older.got().at(-1)!.voices).toContainEqual({ id: "piper-medium", name: "Lessac (research only)" });
});

test("a phone on protocol 1 or 2 never gets it, also one that comes after a newer phone", async () => {
  for (const protocol of [1, 2]) {
    const r = rig({ protocol });
    r.setup.fromPhone({ t: "setup", id: "1", voice: "kokoro" });
    r.says({ terminals: false });
    r.link(false);
    await Bun.sleep(20);
    expect(r.got()).toEqual([]);
    expect(r.order).toEqual([]);
  }
  const r = rig();
  await until(() => r.got().length === 2);
  r.setup.fromPhone({ t: "setup", id: "1", voice: "kokoro" });
  r.setup.joined(); // another phone, which has not said hello yet
  r.says({ terminals: false });
  await until(() => r.order.length === 2);
  r.setup.hello(2);
  r.says({ terminals: true });
  await Bun.sleep(10);
  expect(r.got()).toHaveLength(2);
});

test("another voice is loaded, saved and used, and the answer has it", async () => {
  const r = rig();
  expect(await r.change({ voice: "kokoro", speech: "moonshine-base" })).toMatchObject({ voice: "kokoro", speech: "moonshine-base" });
  expect((await r.answer("1")).error).toBeUndefined();
  expect(r.saved).toEqual([{ tts: "kokoro" }]);
  // the one in use costs nothing
  expect((await r.change({ voice: "kokoro" }, "2")).error).toBeUndefined();
  expect(r.order).toEqual(["load kokoro", "use kokoro"]);
});

test("a voice that does not start, or cannot be saved, leaves the old one and says why", async () => {
  const broken = rig({ loads: async () => { throw new Error("worker exited"); } });
  const m = await broken.change({ voice: "kokoro" });
  expect(m).toMatchObject({ voice: "piper-kristin" });
  expect(m.error).toStartWith("Kokoro didn't start on this computer, so it stays with Kristin.");
  expect(broken.saved).toEqual([]);
  const full = rig({ saveSpeech: () => { throw new Error("no space left"); } });
  expect(await full.change({ voice: "kokoro" })).toMatchObject({ voice: "piper-kristin", error: expect.stringContaining("couldn't be saved") });
  // and the next change is still made
  const again = rig({ loads: async (to) => { if (to.tts === "kokoro") throw new Error("no"); } });
  again.setup.fromPhone({ t: "setup", id: "1", voice: "kokoro" });
  expect(await again.change({ speech: "parakeet-tdt-0.6b" }, "2")).toMatchObject({ speech: "parakeet-tdt-0.6b", voice: "piper-kristin" });
  expect((await again.answer("1")).error).toBeDefined();
});

test("quick changes are made one after the other, and the last one holds", async () => {
  // the first takes longest
  const wait: Record<string, number> = { kokoro: 20, "piper-kristin": 1 };
  const r = rig({ loads: (to) => Bun.sleep(wait[to.tts!]!) });
  for (const [i, voice] of ["kokoro", "piper-kristin", "kokoro", "piper-kristin"].entries()) r.setup.fromPhone({ t: "setup", id: String(i), voice });
  expect(await r.answer("3")).toMatchObject({ voice: "piper-kristin" });
  expect(r.got().filter((m) => m.id).map((m) => [m.id, m.voice])).toEqual([["0", "kokoro"], ["1", "piper-kristin"], ["2", "kokoro"], ["3", "piper-kristin"]]);
  expect(r.saved.at(-1)).toEqual({ tts: "piper-kristin" });
  expect(r.order).toEqual(["load kokoro", "use kokoro", "load piper-kristin", "use piper-kristin", "load kokoro", "use kokoro", "load piper-kristin", "use piper-kristin"]);
});

test("a message that asks for more than the phone may set is refused as a whole, and what it held is not repeated", async () => {
  const r = rig();
  const SECRET = "s3cret-value";
  const never: object[] = [
    { bind: "0.0.0.0" }, { linkSecret: SECRET }, { python: "/tmp/x" }, { livekitUrl: SECRET }, { t3: { mode: "full-access" } }, { mode: "full" },
    { install: "kokoro" }, { harnesses: [{ id: "claude", on: false, port: 1 }] }, { harnesses: [{ id: "claude", on: false }, { on: true, off: [SECRET] }] }, { constructor: 1 },
  ];
  for (const [i, m] of never.entries()) {
    expect(await r.change({ voice: "kokoro", terminals: false, ...m }, `n${i}`)).toMatchObject({ voice: "piper-kristin", terminals: true, error: SAYS.notFromPhone });
  }
  // of another shape
  for (const [i, m] of [{ voice: 5 }, { terminals: "off" }, { harnesses: "claude" }, { harnesses: ["claude"] }, { harnesses: [null] }, { unpair: 1 }].entries()) {
    expect((await r.change({ speech: "parakeet-tdt-0.6b", ...m }, `s${i}`)).error).toBe(SAYS.notUnderstood);
  }
  // without a way to change it
  expect((await r.change({ connection: "relay" }, "c")).error).toBe(SAYS.connection);
  // not there
  expect((await r.change({ voice: SECRET }, "v")).error).toBe(SAYS.noVoice);
  expect((await r.change({ speech: "whisper-medium.en" }, "w")).error).toBe(SAYS.noSpeech);
  expect(r.order).toEqual([]);
  expect(r.agent).toEqual([]);
  expect(JSON.stringify([r.got(), logs])).not.toContain(SECRET);
});

test("what is the agent side's goes to it, and its answer to the phone", async () => {
  const r = rig();
  r.setup.fromPhone({ t: "setup", id: "1", harnesses: [{ id: "claude", on: false }], voice: "kokoro" });
  await until(() => r.agent.length === 1);
  expect(r.setup.restarting).toBe(false);
  expect(r.agent[0]).toEqual({ t: "setup", id: r.agent[0]!.id, harnesses: [{ id: "claude", on: false }] });
  // news that is no answer yet
  r.says({ harnesses: [{ ...CLAUDE, sessions: 2 }] });
  expect(r.got().at(-1)).toMatchObject({ harnesses: [{ sessions: 2 }] });
  expect(r.order).toEqual([]);
  r.says({ harnesses: [{ ...CLAUDE, on: false }], id: r.agent[0]!.id });
  expect(await r.answer("1")).toMatchObject({ harnesses: [{ id: "claude", on: false }], voice: "kokoro" });
  // it said no: nothing else of the message is done either
  r.setup.fromPhone({ t: "setup", id: "2", terminals: false, voice: "piper-kristin" });
  await until(() => r.agent.length === 2);
  r.says({ id: r.agent[1]!.id, error: "Nothing else to talk to." });
  expect(await r.answer("2")).toMatchObject({ terminals: true, voice: "kokoro", error: "Nothing else to talk to." });
  // a message that changes nothing has it look again
  r.setup.fromPhone({ t: "setup", id: "3" });
  await until(() => r.agent.length === 3);
  expect(r.agent[2]).toEqual({ t: "setup", id: r.agent[2]!.id });
  r.says({ id: r.agent[2]!.id });
  expect((await r.answer("3")).error).toBeUndefined();
});

test("the agent side goes away for its restart and answers when it is back", async () => {
  const r = rig();
  await until(() => r.got().length === 2);
  r.setup.fromPhone({ t: "setup", id: "1", terminals: false });
  await until(() => r.agent.length === 1);
  expect(r.setup.restarting).toBe(true);
  r.link(false);
  r.link(true);
  // the phone does not see it flicker
  expect(r.got()).toHaveLength(2);
  r.says({ terminals: false, harnesses: [], id: r.agent[0]!.id, note: "The phone talks to a Claude of its own." });
  const m = await r.answer("1");
  expect(m).toMatchObject({ terminals: false, harnesses: [] });
  expect(m.notes[0]).toEqual({ what: "terminals", text: "The phone talks to a Claude of its own.", locked: false });
  expect(r.setup.restarting).toBe(false);
});

test("an agent side that is away, silent or older leaves its part unknown, and says why", async () => {
  const gone = rig({ agentIs: "gone" });
  expect(await gone.change({ terminals: false })).toMatchObject({ error: SAYS.noAgent, harnesses: [], notes: [{ what: "terminals", text: SAYS.noAgent, locked: true }, {}, {}] });
  expect((await gone.answer("1")).terminals).toBeUndefined();
  // the voice's own can still be changed
  expect(await gone.change({ voice: "kokoro" }, "2")).toMatchObject({ voice: "kokoro" });

  const old = rig({ agentIs: "old" });
  await until(() => old.got().at(-1)?.notes[0]!.text === SAYS.oldAgent);
  expect((await old.change({ harnesses: [{ id: "claude", on: false }] })).error).toBe(SAYS.oldAgent);
  expect(old.agent).toEqual([]);

  const silent = rig();
  expect(await silent.change({ harnesses: [{ id: "claude", on: false }] })).toMatchObject({ error: SAYS.agentSilent, harnesses: [CLAUDE] });
  // it went away for a restart, and did not come back
  silent.setup.fromPhone({ t: "setup", id: "2", terminals: false });
  await until(() => silent.agent.length === 2);
  silent.link(false);
  expect(await silent.answer("2")).toMatchObject({ error: SAYS.noAgent });
  expect((await silent.answer("2")).terminals).toBeUndefined();
  expect(silent.setup.restarting).toBe(false);
});

test("unpairing is refused until there is a way, and goes alone", async () => {
  expect((await rig().change({ unpair: true })).error).toBe(SAYS.unpair);
  let done = 0;
  const r = rig({ connection: { kind: "relay", unpair: async () => void done++ } });
  expect((await r.change({ unpair: true, voice: "kokoro" })).error).toBe(SAYS.alone);
  expect(done).toBe(0);
  const m = await r.change({ unpair: true }, "2");
  expect(m).toMatchObject({ connection: "relay" });
  expect(m.error).toBeUndefined();
  expect(m.notes.map((n) => n.what)).not.toContain("unpair");
  expect(done).toBe(1);
  const fails = rig({ connection: { kind: "relay", unpair: async () => { throw new Error("no"); } } });
  expect((await fails.change({ unpair: true })).error).toBe(SAYS.failed);
});

test("how the phone reaches an address", () => {
  const all = { local: ["127.0.0.1", "127.0.1.1", "localhost", "::1"], tailscale: ["100.64.0.1", "100.101.102.103", "100.127.255.254", "pc.tail1.ts.net", "fd7a:115c:a1e0::1"], network: ["192.168.1.5", "100.63.0.1", "100.128.0.1", "10.0.0.1", "box.example.org"] };
  for (const [kind, binds] of Object.entries(all)) for (const b of binds) expect([b, connectionOf(b)]).toEqual([b, kind as never]);
});

test("the connection: the phone gets the ways there are, and what it asks for goes to whoever makes the change", async () => {
  const SECRET = "s3cret-value";
  const asked: unknown[] = [];
  let says: string | undefined;
  const connection = {
    kind: "tailscale" as Connection, ways: () => [{ id: "relay" as const, ready: false, text: "Type them." }],
    change: async (...a: unknown[]) => (asked.push(a), says),
  };
  const r = rig({ connection });
  const RELAY = { connection: "relay", relayAddress: "wss://a.livekit.cloud", relayKey: "APIkey", relaySecret: SECRET };
  const first = await r.change({}, "0");
  expect(first.ways).toEqual([{ id: "relay", ready: false, text: "Type them." }]);
  expect(first.notes.map((n) => n.what)).toEqual(["unpair"]);
  expect((await r.change(RELAY, "1")).error).toBeUndefined();
  expect((await r.change({ connection: "relay" }, "2")).error).toBeUndefined();
  says = "It does not answer.";
  expect((await r.change({ connection: "tailscale" }, "3")).error).toBe(says);
  expect(asked).toEqual([["1", "relay", { address: RELAY.relayAddress, apiKey: "APIkey", apiSecret: SECRET }], ["2", "relay", undefined], ["3", "tailscale", undefined]]);
  // half of it, or with something else
  expect((await r.change({ connection: "relay", relayKey: "k" }, "4")).error).toBe(SAYS.threeKeys);
  expect((await r.change({ ...RELAY, connection: "tailscale" }, "5")).error).toBe(SAYS.threeKeys);
  expect((await r.change({ relaySecret: SECRET }, "6")).error).toBe(SAYS.threeKeys);
  expect((await r.change({ ...RELAY, voice: "kokoro" }, "7")).error).toBe(SAYS.wayAlone);
  expect((await r.change({ connection: "bluetooth" }, "8")).error).toBe(SAYS.notUnderstood);
  expect((await r.change({ ...RELAY, unpair: true }, "9")).error).toBe(SAYS.alone);
  // keys never go over a network that anybody can read
  connection.kind = "network";
  const open = await r.change(RELAY, "10");
  expect([open.error, open.ways]).toEqual([SAYS.openNetwork, undefined]);
  expect(open.notes).toContainEqual({ what: "connection", text: SAYS.openNetwork, locked: true });
  expect(asked).toHaveLength(3);
  expect(JSON.stringify([r.got(), logs])).not.toContain(SECRET);
});
