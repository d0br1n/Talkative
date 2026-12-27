import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Room as LkRoom, RoomEvent } from "@livekit/rtc-node";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codePath, initConfig, loadConfig, pairedPath, pairRequestPath, setRelay, setRoom, setVerbosity, writeCode, writePaired, writeSecretFile } from "../../src/config";
import { loadRelay, newRelayPairing, relayPath, saveRelay } from "../../src/relay";
import { PhonePairing } from "../../src/shared/pair-exchange";
import { readRelayPairLink } from "../../src/shared/pair-link";
import type { FromPhone, ToPhone } from "../../src/shared/phone";
import { PhoneConnection, SAYS, type PhoneConnectionOptions, type Spec } from "../../src/voice/connection";
import { RelayPairings } from "../../src/voice/relay-pairings";
import type { Way, WayEvents } from "../../src/voice/way";

let home: string;
let relay: ReturnType<typeof Bun.serve>;
let answers: number;
beforeEach(() => {
  process.env.TALKATIVE_HOME = home = mkdtempSync(join(tmpdir(), "talkative-connection-"));
  answers = 200;
  relay = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (answers === 200 ? Response.json({ rooms: [] }) : new Response("no", { status: answers })) });
  for (const how of ["log", "error"] as const) spyOn(console, how).mockImplementation(() => {});
});
afterEach(() => {
  for (const how of ["log", "error"] as const) spyOn(console, how).mockRestore();
  relay.stop(true);
  delete process.env.TALKATIVE_HOME;
  rmSync(home, { recursive: true, force: true });
});
const until = async (cond: () => boolean) => {
  for (const end = Date.now() + 4_000; !cond(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
};
const keys = () => ({ address: `ws://127.0.0.1:${relay.port}`, apiKey: "APIkey", apiSecret: "sekret" });

class FakeWay implements Way {
  readonly sent: ToPhone[] = [];
  readonly did: string[] = [];
  constructor(readonly spec: Spec, readonly to: WayEvents) {}
  readonly speaker = { play: async () => {}, stop: () => {} };
  readonly phone = { send: (m: ToPhone) => void this.sent.push(m) };
  open = async () => void this.did.push("open");
  start = async () => void this.did.push("start");
  stop = async () => void this.did.push("stop");
  /** The phone comes by it. */
  comes(): void {
    this.to.joined();
    this.to.message({ t: "hello", protocol: 3 });
  }
}

/** `loading`: the speech models are not there yet, so it is open and not started. */
async function rig(o: Partial<PhoneConnectionOptions> = {}, loading = false) {
  if (!existsSync(join(home, "config.json"))) initConfig({ bind: "100.64.0.1", project: "/tmp" });
  const ways: FakeWay[] = [];
  const got: (string | FromPhone)[] = [];
  const sound: string[] = [];
  const c = new PhoneConnection({
    config: loadConfig(), keys: { apiKey: "own", apiSecret: "own-secret" }, moveMs: 150, lastWordMs: 20,
    events: { frame: () => got.push("frame"), message: (m) => got.push(m), joined: () => got.push("joined"), gone: () => got.push("gone"), lost: () => got.push("lost") },
    sound: { start: async () => (sound.push("start"), true), stop: async () => void sound.push("stop") },
    directBlocked: () => null, make: (spec, to) => (ways.push(new FakeWay(spec, to)), ways.at(-1)!), ...o,
  });
  await c.open();
  if (!loading) await c.start();
  return { c, ways, got, sound };
}
/** What it does every second, now. */
const look = (c: PhoneConnection) => (c as unknown as { look(): void }).look();
const HELLO = { t: "hello", protocol: 3 } as const;

test("from Tailscale to a relay: the old way stays until the phone has come by the new one", async () => {
  const { c, ways, got, sound } = await rig();
  writePaired(new Date());
  expect([c.kind, c.ways()]).toEqual(["tailscale", [{ id: "relay", ready: false, text: SAYS.keysNeeded }]]);
  expect(await c.change("0", "relay")).toBe(SAYS.keysNeeded);
  const change = c.change("7", "relay", keys());
  await until(() => ways[0]!.sent.length === 1);
  const move = ways[0]!.sent[0] as Extract<ToPhone, { t: "move" }>;
  expect(move).toMatchObject({ t: "move", id: "7", to: "relay", address: keys().address });
  // the API secret stays here; the pair key is new
  expect(JSON.stringify(move)).not.toContain("sekret");
  expect(Buffer.from(move.key!, "base64")).toHaveLength(32);
  // the old one still works, nothing is saved, and what comes by the new one waits
  ways[0]!.to.message({ t: "said", text: "still by the old one" });
  ways[1]!.to.frame(new Int16Array(1));
  expect([c.kind, loadConfig().voice.relay, loadRelay(), ways[0]!.did]).toEqual(["tailscale", undefined, null, ["open", "start"]]);
  ways[1]!.comes();
  ways[1]!.to.message({ t: "said", text: "by the new one" });
  expect(await change).toBeUndefined();
  expect(got).toEqual([{ t: "said", text: "still by the old one" }, "gone", "joined", HELLO, { t: "said", text: "by the new one" }]);
  expect([c.kind, loadConfig().voice.relay, sound]).toEqual(["relay", true, ["stop"]]);
  expect(loadRelay()).toEqual({ ...keys(), pairing: { room: move.room, key: move.key! } });
  expect(ways[0]!.did).toEqual(["open", "start", "stop"]);
  c.phone.send({ t: "narration", text: "x" });
  expect(ways[1]!.sent).toHaveLength(1);
  // the old one has nothing more to say
  ways[0]!.to.gone();
  ways[0]!.to.lost();
  expect(got).toHaveLength(5);
  // and back: the keys stay for the next time, the pairing by the relay does not
  const back = c.change("8", "tailscale");
  await until(() => ways[1]!.sent.length === 2);
  expect(ways[1]!.sent[1]).toMatchObject({ t: "move", to: "tailscale", address: "ws://100.64.0.1:7880", room: "talkative" });
  expect(ways[1]!.sent[1]).not.toHaveProperty("key");
  ways[2]!.comes();
  expect(await back).toBeUndefined();
  expect([c.kind, loadConfig().voice.relay, loadRelay(), sound]).toEqual(["tailscale", undefined, keys(), ["stop", "start"]]);
  expect(ways[2]!.did).toEqual(["start", "open"]);
  expect(c.ways()).toEqual([{ id: "relay", ready: true }]);
  await c.stop();
});

test("a phone that does not come leaves everything as it was", async () => {
  const { c, ways, got, sound } = await rig();
  // in the room, but gone again before it said a word
  const change = c.change("1", "relay", keys());
  await until(() => ways.length === 2);
  ways[1]!.to.joined();
  ways[1]!.to.gone();
  expect(await change).toBe(SAYS.noShow);
  expect([c.kind, got, loadRelay(), loadConfig().voice.relay, sound]).toEqual(["tailscale", [], null, undefined, []]);
  expect([ways[0]!.did, ways[1]!.did]).toEqual([["open", "start"], ["start", "stop"]]);
  await c.stop();
});

test("why not: wrong keys, no answer, the same way, no Tailscale, no sound server", async () => {
  const { c, ways } = await rig();
  answers = 401;
  expect(await c.change("1", "relay", keys())).toContain("doesn't accept");
  answers = 500;
  expect(await c.change("1", "relay", keys())).toContain("doesn't answer");
  expect(await c.change("1", "relay", { ...keys(), address: "http://x" })).toContain("must look like");
  expect(await c.change("1", "tailscale")).toBe(SAYS.sameWay);
  expect(ways).toHaveLength(1);
  await c.stop();
  saveRelay({ ...keys(), pairing: newRelayPairing() });
  setRelay(true);
  const by = await rig({ directBlocked: () => SAYS.tailscaleOff });
  expect(by.c.ways()).toEqual([{ id: "tailscale", ready: false, text: SAYS.tailscaleOff }]);
  expect(await by.c.change("1", "tailscale")).toBe(SAYS.tailscaleOff);
  await by.c.stop();
  const mute = await rig({ sound: { start: async () => false, stop: async () => {} } });
  expect(await mute.c.change("1", "tailscale")).toBe(SAYS.noSound);
  await mute.c.stop();
});

test("what cannot be saved, or was changed at the computer meanwhile, does not count", async () => {
  const { c, ways } = await rig();
  const change = c.change("1", "relay", keys());
  await until(() => ways.length === 2);
  // `talkative unpair` in a terminal: moving on would pair the phone again
  setRoom("talkative-other");
  ways[1]!.comes();
  expect(await change).toBe(SAYS.meanwhile);
  expect([c.kind, loadRelay()]).toEqual(["tailscale", null]);
  // and then that is done: another room, for another phone
  await until(() => ways.length === 3);
  expect(ways[2]!.spec).toEqual({ kind: "direct", room: "talkative-other" });
  await until(() => ways[2]!.did.length === 2);
  const again = c.change("2", "relay", keys());
  await until(() => ways.length === 4);
  const config = readFileSync(join(home, "config.json"), "utf8");
  const save = spyOn(JSON, "stringify").mockImplementation(() => { throw new Error("disk full"); });
  ways[3]!.to.message(HELLO);
  const said = await again;
  save.mockRestore();
  expect(said).toBe(SAYS.notSaved);
  expect([c.kind, readFileSync(join(home, "config.json"), "utf8")]).toEqual(["tailscale", config]);
  await c.stop();
});

test("unpairing: saved at once, the answer still goes out, and what the phone has opens an empty room", async () => {
  const first = await rig();
  writePaired(new Date());
  await first.c.unpair();
  const { room } = loadConfig().voice;
  expect(room).toMatch(/^talkative-[0-9a-f]{16}$/);
  expect(readFileSync(pairedPath(), "utf8")).toBe("");
  first.c.phone.send({ t: "narration", text: "the answer" });
  expect(first.ways[0]!.sent).toHaveLength(1);
  await until(() => first.ways[1]?.did.length === 2);
  expect([first.ways[0]!.did, first.ways[1]!.spec, first.got]).toEqual([["open", "start", "stop"], { kind: "direct", room }, ["gone"]]);
  await first.c.stop();

  saveRelay({ ...keys(), pairing: newRelayPairing() });
  setRelay(true);
  const { c, ways } = await rig();
  await c.unpair();
  expect(loadRelay()).toEqual(keys());
  await until(() => ways[1]?.did.length === 2);
  expect(ways[1]!.spec).toEqual({ kind: "relay", relay: keys(), pairing: undefined });
  // nothing is taken for a change at the computer
  await Bun.sleep(1_100);
  expect(ways).toHaveLength(2);
  await c.stop();
});

test("`talkative unpair` and new keys for the relay are seen while it runs, and the phone is told", async () => {
  const pairing = newRelayPairing();
  saveRelay({ ...keys(), pairing });
  initConfig({ bind: "127.0.0.1", project: "/tmp", relay: true });
  const { c, ways } = await rig();
  expect(ways[0]!.spec).toEqual({ kind: "relay", relay: keys(), pairing });
  saveRelay({ ...keys(), pairing: undefined });
  await until(() => ways.length === 2);
  expect(ways[0]!.sent).toEqual([{ t: "error", text: SAYS.unpaired }]);
  expect(ways[1]!.spec).toEqual({ kind: "relay", relay: keys() });
  // another setting changes nothing
  writeFileSync(join(home, "config.json"), readFileSync(join(home, "config.json"), "utf8").replace("piper-kristin", "kokoro"));
  await Bun.sleep(1_100);
  expect(ways).toHaveLength(2);
  await c.stop();
});

test("a file that is broken for a while, as when it is edited by hand, does not cut the phone off", async () => {
  const pairing = newRelayPairing();
  saveRelay({ ...keys(), pairing });
  for (const byRelay of [false, true]) {
    initConfig({ bind: "127.0.0.1", project: "/tmp", force: true, relay: byRelay });
    const { c, ways } = await rig();
    const files = [join(home, "config.json"), relayPath()].map((path) => [path, readFileSync(path, "utf8")] as const);
    for (const [path, text] of files) writeSecretFile(path, text.slice(0, 40));
    look(c);
    expect(ways[0]!.sent).toEqual([]);
    for (const [path, text] of files) writeSecretFile(path, text);
    look(c);
    expect(ways[0]!.sent).toEqual([]);
    // what is really changed is seen after that
    if (byRelay) saveRelay(keys());
    else setRoom("talkative-other");
    look(c);
    expect(ways[0]!.sent).toEqual([{ t: "error", text: SAYS.unpaired }]);
    await c.stop();
  }
});

test("a relay without keys waits for them, and a request for a code from before is dropped", async () => {
  initConfig({ bind: "127.0.0.1", project: "/tmp", relay: true });
  writeFileSync(pairRequestPath(), "");
  const { c, ways } = await rig();
  expect([c.kind, ways[0]!.spec, existsSync(pairRequestPath())]).toEqual(["relay", { kind: "relay" }, false]);
  await c.stop();
});

test("a code asked for while the speech models still load is not lost, and neither is a phone that pairs then", async () => {
  saveRelay(keys());
  initConfig({ bind: "127.0.0.1", project: "/tmp", relay: true });
  const { c, ways } = await rig({}, true);
  writeFileSync(pairRequestPath(), "");
  // this relay has no room to wait in, and saying so is as far as it gets
  const said = spyOn(console, "error").mock.calls;
  await until(() => said.some(([m]) => String(m).includes("no pairing code")));
  expect(existsSync(pairRequestPath())).toBe(false);
  const pairing = newRelayPairing();
  saveRelay({ ...keys(), pairing });
  await until(() => ways[1]?.did.length === 1);
  expect(ways[1]!.spec).toEqual({ kind: "relay", relay: keys(), pairing });
  // nobody could be heard before the models are there
  expect([ways[0]!.did, ways[1]!.did]).toEqual([["open", "stop"], ["open"]]);
  await c.start();
  expect(ways.map((w) => w.did)).toEqual([["open", "stop"], ["open", "start"]]);
  await c.stop();
});

test("what the voice side itself saves meanwhile does not stop a move", async () => {
  const { c, ways } = await rig();
  const change = c.change("1", "relay", keys());
  await until(() => ways[0]!.sent.length === 1);
  setVerbosity("brief");
  ways[1]!.comes();
  expect(await change).toBeUndefined();
  expect([c.kind, loadConfig().voice.verbosity]).toEqual(["relay", "brief"]);
  await c.stop();
});

test("a code asked for in the same second as other keys were typed is made with those", async () => {
  saveRelay(keys());
  initConfig({ bind: "127.0.0.1", project: "/tmp", relay: true });
  const by: unknown[] = [];
  const offer = spyOn(RelayPairings.prototype, "offer").mockImplementation(async (r) => void by.push(r.apiKey));
  try {
    const { c, ways } = await rig();
    saveRelay({ ...keys(), apiKey: "another" });
    writeFileSync(pairRequestPath(), "");
    look(c);
    await until(() => ways.length === 2);
    look(c);
    expect(by).toEqual(["another"]);
    await c.stop();
  } finally {
    offer.mockRestore();
  }
});

test("a code that is still open ends when other keys are typed, or the phone is unpaired, on the computer", async () => {
  const stop = spyOn(RelayPairings.prototype, "stop");
  try {
    for (const next of [{ ...keys(), apiKey: "another" }, keys()]) {
      saveRelay({ ...keys(), pairing: newRelayPairing() });
      initConfig({ bind: "127.0.0.1", project: "/tmp", relay: true, force: true });
      const { c } = await rig();
      stop.mockClear();
      look(c);
      expect(stop).not.toHaveBeenCalled();
      saveRelay(next);
      look(c);
      expect(stop).toHaveBeenCalledTimes(1);
      await c.stop();
    }
  } finally {
    stop.mockRestore();
  }
});

test("a code of the relay's that is still open ends when the phone comes another way", async () => {
  saveRelay({ ...keys(), pairing: newRelayPairing() });
  initConfig({ bind: "127.0.0.1", project: "/tmp", relay: true });
  const code = () => readFileSync(codePath(), "utf8").trim();
  // the room where the relay's code pairs, without a relay
  const rooms: LkRoom[] = [];
  const answers: Uint8Array[] = [];
  const connect = spyOn(LkRoom.prototype, "connect").mockImplementation(async function (this: LkRoom) {
    rooms.push(Object.assign(this, { localParticipant: { publishData: async (p: Uint8Array) => void answers.push(p) } }) as unknown as LkRoom);
  });
  const disconnect = spyOn(LkRoom.prototype, "disconnect").mockImplementation(async () => {});
  // what waits for minutes, for as long as it does
  const minutes = new Map<unknown, () => void>();
  const [set, clear] = [setTimeout, clearTimeout];
  const waits = spyOn(globalThis, "setTimeout").mockImplementation(((what: () => void, ms: number) => {
    const t = set(what, ms);
    if (ms > 60_000) minutes.set(t, what);
    return t;
  }) as typeof setTimeout);
  const ends = spyOn(globalThis, "clearTimeout").mockImplementation((t) => (minutes.delete(t), clear(t as Timer)));
  try {
    const { c, ways } = await rig();
    writeFileSync(pairRequestPath(), "");
    look(c);
    await until(() => minutes.size === 2);
    const phone = new PhonePairing({ secret: readRelayPairLink(code())!.secret });
    const change = c.change("1", "tailscale");
    await until(() => ways[0]!.sent.length === 1);
    ways[1]!.open = async () => void writeCode("amber wire lantern");
    ways[1]!.comes();
    expect(await change).toBeUndefined();
    expect(code()).toBe("amber wire lantern");
    // five minutes later
    for (const lapse of minutes.values()) lapse();
    expect(code()).toBe("amber wire lantern");
    // and somebody scans the old one, with their last words for the pairing already on the way
    for (let said = phone.say(); said; said = answers.length ? (phone.receive(answers.shift()!).reply ?? null) : null) rooms[0]!.emit(RoomEvent.DataReceived, said);
    expect([c.kind, ways.length, loadRelay()]).toEqual(["local", 2, keys()]);
    await c.stop();
  } finally {
    for (const spy of [connect, disconnect, waits, ends]) spy.mockRestore();
  }
});
