import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { newRelayPairing } from "../../src/relay";
import { LOOK_MS, RelayWay } from "../../src/voice/relay-way";
import type { WayEvents } from "../../src/voice/way";

const nothing: WayEvents = { frame() {}, message() {}, joined() {}, gone() {}, lost() {} };
let logs: string[];
let asked: number;
let status: number;
let relay: ReturnType<typeof Bun.serve>;
beforeEach(() => {
  logs = [];
  asked = 0;
  status = 200;
  relay = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (asked++, status === 200 ? Response.json({ participants: [] }) : new Response("no", { status })) });
  for (const how of ["log", "error"] as const) spyOn(console, how).mockImplementation((...a) => void logs.push(a.join(" ")));
});
afterEach(() => {
  for (const how of ["log", "error"] as const) spyOn(console, how).mockRestore();
  relay.stop(true);
});
const keys = () => ({ address: `ws://127.0.0.1:${relay.port}`, apiKey: "APIkey", apiSecret: "sekret" });

test("it asks again and again for the paired phone, and never when there is none", async () => {
  const none = new RelayWay({ relay: keys(), lookMs: 5 }, nothing);
  await none.start();
  await Bun.sleep(40);
  expect(asked).toBe(0);
  await none.stop();
  const way = new RelayWay({ relay: keys(), pairing: newRelayPairing(), lookMs: 5 }, nothing);
  await way.start();
  await Bun.sleep(100);
  expect(asked).toBeGreaterThan(5);
  await way.stop();
  const after = asked;
  await Bun.sleep(30);
  expect(asked).toBe(after);
  expect(logs).toEqual([]);
  expect(86_400_000 / LOOK_MS).toBe(28_800);
});

test("a relay that does not answer is asked less often, told of once, and does not stop the voice side", async () => {
  status = 401;
  const way = new RelayWay({ relay: keys(), pairing: newRelayPairing(), lookMs: 5 }, nothing);
  await way.start();
  await Bun.sleep(150);
  expect(asked).toBeLessThan(7);
  expect(logs).toEqual([expect.stringContaining("doesn't accept")]);
  status = 200;
  for (const end = Date.now() + 2_000; logs.length < 2 && Date.now() < end; ) await Bun.sleep(5);
  expect(logs[1]).toContain("answers again");
  expect(logs.join()).not.toMatch(/sekret|APIkey|127\.0\.0\.1/);
  await way.stop();
});

test("what is said while the phone is not there takes its time, and can be stopped", async () => {
  const way = new RelayWay({ relay: keys(), pairing: newRelayPairing() }, nothing);
  const began = performance.now();
  await way.speaker.play(new Int16Array(48 * 60));
  expect(performance.now() - began).toBeGreaterThan(50);
  const long = way.speaker.play(new Int16Array(48 * 60_000));
  way.speaker.stop();
  await long;
  way.phone.send({ t: "narration", text: "to nobody" });
  await way.stop();
});
