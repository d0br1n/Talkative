import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fixtureText, FIXTURE_PATH, type EnvelopeStep } from "../../scripts/sealed-fixtures";
import { derive, unlock } from "../../src/shared/crypto";
import { MAX_PHONE_MESSAGE_BYTES } from "../../src/shared/phone";
import { ENVELOPE_BYTES, mediaKey, newPairKey, SealedEnd, type Side } from "../../src/shared/sealed";
import samples from "../../ios/TalkativeCore/Tests/TalkativeCoreTests/Fixtures/sealed.json";

const bytes = (s: string) => Buffer.from(s, "base64");
const base64 = (b: Uint8Array | null | undefined) => (b ? Buffer.from(b).toString("base64") : null);

/** Two ends that have greeted each other. */
function pair(key = newPairKey()) {
  const computer = new SealedEnd({ key, side: "computer" });
  const phone = new SealedEnd({ key, side: "phone" });
  settle(phone, computer, phone.ask()!);
  return { key, computer, phone };
}

/** Carry a packet from one to the other, and every reply, until nobody has more to say. Returns how many it took. */
function settle(from: SealedEnd, to: SealedEnd, packet: Uint8Array): number {
  for (let n = 1; ; n++) {
    if (n > 10) throw new Error("they never stop greeting");
    const { reply } = to.receive(packet);
    if (!reply) return n;
    [from, to, packet] = [to, from, reply];
  }
}

test("the committed samples are what the script generates", () => {
  expect(readFileSync(FIXTURE_PATH, "utf8")).toBe(fixtureText());
});

test("every step of the samples does what the file says", () => {
  const ends = {} as Record<Side, SealedEnd>;
  for (const s of samples.envelope as EnvelopeStep[]) {
    const nonces = (s.nonces ?? []).map(bytes);
    if (s.do === "connect") ends[s.at] = new SealedEnd({ key: bytes(samples.pairKey), side: s.at, random: () => nonces.shift()! });
    else if (s.do === "close") ends[s.at].close();
    else if (s.do === "ask") expect(base64(ends[s.at].ask())).toBe(s.packet!);
    else if (s.do === "say") expect(base64(ends[s.at].seal(s.text!))).toBe(s.packet!);
    else {
      const wasOpen = ends[s.at].open;
      const r = ends[s.at].receive(bytes(s.packet!));
      expect({ reply: base64(r.reply), opened: r.opened ?? false, text: r.text ?? null }).toEqual({ reply: s.reply!, opened: s.opened!, text: s.text! });
      if (s.refused) expect(r).toEqual({});
      expect(ends[s.at].open).toBe(wasOpen || s.opened!);
    }
  }
  expect(mediaKey(bytes(samples.pairKey))).toBe(samples.mediaKey);
});

test("both ends open once, whoever asks and in whatever order", () => {
  const key = newPairKey();
  for (const first of ["computer", "phone"] as const) {
    const ends = { computer: new SealedEnd({ key, side: "computer" }), phone: new SealedEnd({ key, side: "phone" }) };
    const [a, b] = first === "computer" ? [ends.computer, ends.phone] : [ends.phone, ends.computer];
    expect(settle(a, b, a.ask()!)).toBe(4);
    expect([a.open, b.open]).toEqual([true, true]);
    expect(b.receive(a.seal("x")!).text).toBe("x");
    expect(a.receive(b.seal("y")!).text).toBe("y");
  }
});

/** A small generator of its own, so that a failure can be repeated. */
function dice(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
}

test("a relay that loses, repeats, reorders and holds back what it likes never gets a message in twice or late", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const roll = dice(seed);
    const key = newPairKey();
    const ends = { computer: new SealedEnd({ key, side: "computer" }), phone: new SealedEnd({ key, side: "phone" }) };
    /** Everything ever sent, to either end. */
    const seen: { to: Side; packet: Uint8Array }[] = [];
    const heard = new Set<string>();
    /** Which life of the sender a message came from; an end that hears a newer life must not go back to an older one. */
    const life = { computer: 0, phone: 0 };
    const newest = { computer: 0, phone: 0 };
    let n = 0;
    const other = (s: Side): Side => (s === "phone" ? "computer" : "phone");
    const send = (from: Side, packet: Uint8Array | null) => { if (packet) seen.push({ to: other(from), packet }); };
    const deliver = (i: number) => {
      const { to, packet } = seen[i]!;
      const r = ends[to].receive(packet);
      if (r.reply) send(to, r.reply);
      if (r.text === undefined) return;
      expect(heard.has(`${to} ${r.text}`)).toBe(false);
      heard.add(`${to} ${r.text}`);
      const sender = Number(r.text.split(" ")[0]);
      expect(sender).toBeGreaterThanOrEqual(newest[to]);
      newest[to] = sender;
    };
    for (let step = 0; step < 120; step++) {
      const side: Side = roll(2) ? "phone" : "computer";
      const what = roll(12);
      if (what < 3) send(side, ends[side].ask());
      else if (what < 5) send(side, ends[side].seal(`${life[side]} ${n++}`));
      else if (what === 5 && roll(4) === 0) {
        ends[side] = new SealedEnd({ key, side });
        life[side]++;
        newest[side] = 0;
      } else if (seen.length) deliver(roll(3) ? seen.length - 1 : roll(seen.length));
    }
    // Such a relay can also leave the two in different connections, by keeping a greeting of a computer that is gone.
    // That stops everything, as dropping everything does. Closing one end, as when the other leaves, heals it.
    ends.computer.close();
    settle(ends.computer, ends.phone, ends.computer.ask()!);
    expect(ends.computer.receive(ends.phone.seal("last")!).text).toBe("last");
  }
});

test("when packets only get lost, and either end starts anew, they always find each other again", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const roll = dice(seed);
    const key = newPairKey();
    const ends = { computer: new SealedEnd({ key, side: "computer" }), phone: new SealedEnd({ key, side: "phone" }) };
    const way = { computer: [] as Uint8Array[], phone: [] as Uint8Array[] };
    const step = (to: Side, loss: boolean): string | undefined => {
      const packet = way[to].shift();
      if (!packet || (loss && roll(3) === 0)) return;
      const r = ends[to].receive(packet);
      if (r.reply) way[to === "phone" ? "computer" : "phone"].push(r.reply);
      return r.text;
    };
    const ask = () => {
      for (const [from, to] of [["phone", "computer"], ["computer", "phone"]] as const) {
        const p = ends[from].ask();
        if (p) way[to].push(p);
      }
    };
    for (let i = 0; i < 80; i++) {
      const side: Side = roll(2) ? "phone" : "computer";
      if (roll(20) === 0) ends[side] = new SealedEnd({ key, side });
      else if (roll(4) === 0) ask();
      else step(side, true);
    }
    for (let second = 0; second < 3; second++) {
      ask();
      while (way.phone.length || way.computer.length) step(roll(2) ? "phone" : "computer", false);
    }
    expect(ends.computer.receive(ends.phone.seal("to the computer")!).text).toBe("to the computer");
    expect(ends.phone.receive(ends.computer.seal("to the phone")!).text).toBe("to the phone");
  }
});

test("the largest message fits, and the envelope adds what it says", () => {
  const { phone, computer } = pair();
  const text = "x".repeat(MAX_PHONE_MESSAGE_BYTES);
  const p = phone.seal(text)!;
  expect(p.length).toBe(text.length + ENVELOPE_BYTES);
  expect(computer.receive(p).text).toBe(text);
});

test("no key and counter are ever used for two messages", () => {
  const key = newPairKey();
  const computer = new SealedEnd({ key, side: "computer" });
  const boxes: Buffer[] = [];
  for (let i = 0; i < 3; i++) {
    const phone = new SealedEnd({ key, side: "phone" });
    settle(phone, computer, phone.ask()!);
    boxes.push(Buffer.from(phone.seal("the same text")!), Buffer.from(computer.seal("the same text")!));
  }
  // the counter is 1 in all of them, so with one key the encrypted text would be the same
  expect(new Set(boxes.map((b) => b.subarray(1, 9).toString("hex"))).size).toBe(1);
  expect(new Set(boxes.map((b) => b.subarray(9, 22).toString("hex"))).size).toBe(6);
});

test("the pair key itself seals nothing, and has the right length", () => {
  const { key, phone } = pair();
  const p = Buffer.from(phone.seal("x")!);
  expect(unlock(key, 1n, new Uint8Array(0), p.subarray(9))).toBeNull();
  expect(() => new SealedEnd({ key: new Uint8Array(16), side: "phone" })).toThrow("32 bytes");
});

test("HKDF as in RFC 5869 is what derive uses", () => {
  // with a label of its own the RFC's samples cannot be used, so this is the RFC's formula written out
  const { createHmac } = require("node:crypto") as typeof import("node:crypto");
  const h = (k: Uint8Array, d: Uint8Array) => createHmac("sha256", k).update(d).digest();
  const [key, salt, bind] = [Buffer.from("key"), Buffer.from("salt"), Buffer.from("bound")];
  const by = h(h(salt, key), Buffer.concat([Buffer.from("talkative/2 label"), bind, Uint8Array.of(1)]));
  expect(derive(key, "label", { salt, bind: [bind] }).equals(by)).toBe(true);
});
