import { expect, test } from "bun:test";
import type { PairingRun } from "../../scripts/sealed-fixtures";
import { ComputerPairing, PhonePairing, type Grant } from "../../src/shared/pair-exchange";
import { newPairKey } from "../../src/shared/sealed";
import samples from "../../ios/TalkativeCore/Tests/TalkativeCoreTests/Fixtures/sealed.json";

const bytes = (s: string) => Buffer.from(s, "base64");
const base64 = (b: Uint8Array | null | undefined) => (b ? Buffer.from(b).toString("base64") : null);
const secret = new Uint8Array(16).fill(7);
const grant: Grant = { address: "wss://talkative-ab12cd34.livekit.cloud", room: "r", token: "t", key: newPairKey() };

for (const run of samples.pairing as PairingRun[]) {
  test(`sample: ${run.name}`, () => {
    let now = 0;
    const own = { phone: bytes(run.own.phone), computer: bytes(run.own.computer) };
    const phone = new PhonePairing({ secret: bytes(run.secret), own: own.phone });
    const expected = { ...run.grant, key: bytes(run.grant.key) };
    const computer = new ComputerPairing({ secret: bytes(run.secret), own: own.computer, grant: expected, expires: run.expires, now: () => now });
    for (const s of run.steps) {
      if (s.do === "say") {
        expect(base64(phone.say())).toBe(s.packet);
        continue;
      }
      if (s.now) now = s.now;
      const r: { reply?: Uint8Array; grant?: Grant; paired?: true; refused?: true } = (s.at === "phone" ? phone : computer).receive(bytes(s.packet!));
      expect({ reply: base64(r.reply), result: r.grant ? "grant" : r.paired ? "paired" : r.refused ? "refused" : null }).toEqual({ reply: s.reply!, result: s.result! });
      if (r.grant) expect({ ...r.grant, key: base64(r.grant.key) }).toEqual({ ...run.grant });
      if (s.refused) expect([r.reply, r.grant, r.paired]).toEqual([undefined, undefined, undefined]);
    }
  });
}

test("with keys of their own, both come to the same grant, and no two pairings look alike", () => {
  const once = () => {
    const [phone, computer] = [new PhonePairing({ secret }), new ComputerPairing({ secret, grant, expires: Date.now() + 1000 })];
    const packets = [phone.say()!];
    expect(computer.usable).toBe(true);
    packets.push(computer.receive(packets[0]!).reply!);
    expect(computer.usable).toBe(false);
    const got = phone.receive(packets[1]!);
    expect(Buffer.from(got.grant!.key).equals(Buffer.from(grant.key))).toBe(true);
    const end = computer.receive(got.reply!);
    expect(end.paired).toBe(true);
    expect(phone.receive(end.reply!).paired).toBe(true);
    return packets.map(base64);
  };
  const [a, b] = [once(), once()];
  expect(a[0]).not.toBe(b[0]);
  expect(a[1]).not.toBe(b[1]);
});

test("nothing that goes over the relay shows the secret or the pair key", () => {
  const [phone, computer] = [new PhonePairing({ secret }), new ComputerPairing({ secret, grant, expires: Date.now() + 1000 })];
  const hello = phone.say()!;
  const reply = computer.receive(hello).reply!;
  const all = Buffer.concat([hello, reply, phone.receive(reply).reply!]);
  for (const hidden of [secret, grant.key, Buffer.from(grant.address), Buffer.from(Buffer.from(grant.key).toString("base64"))]) expect(all.includes(hidden)).toBe(false);
});

test("whoever changes any byte on the way gets nothing", () => {
  const good = new PhonePairing({ secret });
  const hello = good.say()!;
  for (let at = 0; at < hello.length; at++) {
    const p = Buffer.from(hello);
    p[at]! ^= 128;
    expect(new ComputerPairing({ secret, grant, expires: Date.now() + 1000 }).receive(p).reply).toBeUndefined();
  }
  const own = new Uint8Array(32).fill(9);
  const reply = new ComputerPairing({ secret, grant, expires: Date.now() + 1000 }).receive(new PhonePairing({ secret, own }).say()!).reply!;
  for (let at = 0; at < reply.length; at++) {
    const p = Buffer.from(reply);
    p[at]! ^= 128;
    expect(new PhonePairing({ secret, own }).receive(p).grant).toBeUndefined();
  }
  expect(new PhonePairing({ secret, own }).receive(reply).grant).toBeDefined();
});
