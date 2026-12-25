// Writes the samples the Swift envelope and pairing are tested against: what each end is given, one step after
// another, and the exact bytes it must send. Run: bun scripts/sealed-fixtures.ts
//
// `refused` says why a step must have no effect at all. Every packet is base64, and none of the keys is in use.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { derive, lock, mac } from "../src/shared/crypto";
import { ComputerPairing, PhonePairing, type Grant } from "../src/shared/pair-exchange";
import { mediaKey, SealedEnd, type Side } from "../src/shared/sealed";

export const FIXTURE_PATH = new URL("../ios/TalkativeCore/Tests/TalkativeCoreTests/Fixtures/sealed.json", import.meta.url).pathname;

type Bytes = Uint8Array;
const base64 = (b: Bytes) => Buffer.from(b).toString("base64");
/** Bytes that are the same in every run. */
const fixed = (name: string, length = 32): Bytes => createHash("sha256").update(name).digest().subarray(0, length);
const json = (o: unknown): Bytes => Buffer.from(JSON.stringify(o));
/** The packet with one bit of this byte turned. */
const turned = (p: Bytes, at: number): Bytes => {
  const c = Buffer.from(p);
  c[at < 0 ? c.length + at : at]! ^= 1;
  return c;
};

export interface EnvelopeStep {
  at: Side; do: "connect" | "ask" | "say" | "receive" | "close";
  /** `connect`: a new end takes the place of the one before. It uses these nonces in this order. */
  nonces?: string[];
  /** `say`, `receive`: the message. */
  text?: string | null;
  /** `ask`, `say`: what it makes, null when it must make nothing. `receive`: what it is given. */
  packet?: string | null;
  reply?: string | null;
  opened?: boolean;
  refused?: string;
}

const PAIR_KEY = fixed("pair key");

function envelope(): EnvelopeStep[] {
  const steps: EnvelopeStep[] = [];
  const ends = {} as Record<Side, SealedEnd>;
  const count = { computer: 0, phone: 0 };
  const connect = (at: Side) => {
    const name = `${at} ${++count[at]}`;
    const nonces = Array.from({ length: 6 }, (_, i) => fixed(`${name} nonce ${i}`, 16));
    steps.push({ at, do: "connect", nonces: nonces.map(base64) });
    ends[at] = new SealedEnd({ key: PAIR_KEY, side: at, random: () => nonces.shift()! });
  };
  const ask = (at: Side): Bytes => {
    const p = ends[at].ask();
    steps.push({ at, do: "ask", packet: p && base64(p) });
    return p!;
  };
  const say = (at: Side, text: string): Bytes => {
    const p = ends[at].seal(text);
    steps.push({ at, do: "say", text, packet: p && base64(p) });
    return p!;
  };
  const receive = (at: Side, packet: Bytes, refused?: string): Bytes => {
    const r = ends[at].receive(packet);
    if (Boolean(refused) === Object.keys(r).length > 0) throw new Error(refused ? `not refused: ${refused}` : `step ${steps.length} has no effect`);
    steps.push({ at, do: "receive", packet: base64(packet), reply: r.reply ? base64(r.reply) : null, opened: r.opened ?? false, text: r.text ?? null, ...(refused ? { refused } : {}) });
    return r.reply!;
  };
  const close = (at: Side) => {
    steps.push({ at, do: "close" });
    ends[at].close();
  };
  const stranger = (side: Side) => new SealedEnd({ key: fixed("another pair key"), side, random: () => fixed(`stranger ${side}`, 16) });

  // the phone comes into a room where the computer waits
  connect("computer");
  const firstAsk = ask("computer");
  connect("phone");
  say("phone", "too early");
  const hello = '{"t":"hello","protocol":3}';
  receive("computer", json({ t: "hello", protocol: 3 }), "a message without an envelope");
  receive("computer", stranger("phone").ask()!, "a greeting made with another pair key");
  const asked = ask("phone");
  receive("phone", asked, "its own greeting, sent back");
  receive("computer", turned(asked, 5), "a greeting with another nonce in it");
  receive("computer", asked.subarray(0, 64), "a greeting cut short");
  receive("computer", Buffer.concat([asked, Buffer.alloc(1)]), "a greeting with something after it");
  receive("computer", new Uint8Array(0), "nothing");
  const answer = receive("computer", asked);
  receive("phone", turned(answer, 0), "an answer turned into a proof");
  const proof = receive("phone", answer);
  const agreed = receive("computer", proof);
  receive("computer", proof, "a proof used twice");
  receive("phone", turned(agreed, 20), "a greeting for another nonce");
  receive("phone", agreed);
  receive("phone", agreed, "the same greeting again");
  ask("phone");

  // messages
  const one = say("phone", hello);
  receive("computer", one);
  receive("computer", one, "a message for the second time");
  const [two, three] = [say("phone", '{"t":"mic","on":true}'), say("phone", '{"t":"decide","id":"a1","allow":true}')];
  receive("computer", three);
  receive("computer", two, "a counter that does not go up");
  const four = say("phone", "Grüße, 日本 🎉");
  const [strange, friend] = [stranger("phone"), stranger("computer")];
  strange.receive(friend.receive(strange.receive(friend.receive(strange.ask()!).reply!).reply!).reply!);
  strange.seal("1");
  strange.seal("2");
  strange.seal("3");
  receive("computer", strange.seal('{"t":"decide","id":"a1","allow":true}')!, "a message sealed with another pair key");
  receive("computer", turned(four, 1), "a counter that was changed");
  receive("computer", turned(four, 12), "a text that was changed");
  receive("computer", turned(four, -1), "a tag that was changed");
  receive("computer", four.subarray(0, 24), "a message shorter than an envelope");
  receive("computer", four);
  receive("phone", four, "its own message, sent back");
  receive("phone", say("computer", '{"t":"narration","text":"hi"}'));
  receive("phone", say("computer", ""));

  // the phone comes back alone, while the computer still holds the old connection
  const held = say("phone", '{"t":"decide","id":"a2","allow":true}');
  connect("phone");
  const cutOff = say("computer", '{"t":"narration","text":"for the phone that left"}');
  receive("phone", cutOff, "a message of a connection this end was never in");
  const again = receive("computer", ask("phone"));
  receive("phone", receive("computer", receive("phone", again)));
  receive("computer", held, "held back from the connection before");
  receive("computer", one, "recorded in the connection before");
  receive("computer", proof, "the proof that opened the connection before");
  receive("phone", cutOff, "held back from the connection before");
  receive("phone", receive("computer", asked), "the answer to a greeting that somebody replayed");
  receive("computer", receive("phone", firstAsk), "the answer to a greeting that somebody replayed");
  receive("computer", say("phone", hello));

  // a phone's proof is held back, and let go once a newer connection is open
  connect("phone");
  const heldProof = receive("phone", receive("computer", ask("phone")));
  connect("phone");
  receive("phone", receive("computer", receive("phone", receive("computer", ask("phone")))));
  receive("computer", heldProof, "a proof from before the connection that is open");

  // the computer comes back alone
  const lost = say("phone", '{"t":"said","text":"to the computer that left"}');
  connect("computer");
  receive("computer", lost, "a message for the computer before");
  receive("computer", receive("phone", receive("computer", receive("phone", ask("computer")))));
  receive("computer", lost, "a message for the computer before");
  receive("computer", say("phone", hello));

  // the last greeting is lost, so the phone asks once more
  connect("phone");
  receive("computer", receive("phone", receive("computer", ask("phone"))));
  receive("phone", receive("computer", ask("phone")));
  receive("phone", say("computer", '{"t":"narration","text":"here"}'));

  // both ask at the same time
  connect("computer");
  connect("phone");
  const [fromComputer, fromPhone] = [ask("computer"), ask("phone")];
  const [toComputer, toPhone] = [receive("phone", fromComputer), receive("computer", fromPhone)];
  const [proofOfPhone, proofOfComputer] = [receive("phone", toPhone), receive("computer", toComputer)];
  const [agreedOfComputer, agreedOfPhone] = [receive("computer", proofOfPhone), receive("phone", proofOfComputer)];
  receive("phone", agreedOfComputer, "it is open already");
  receive("computer", agreedOfPhone, "it is open already");
  receive("computer", say("phone", hello));
  receive("phone", say("computer", '{"t":"narration","text":"here"}'));

  // the phone leaves the room
  const late = say("phone", '{"t":"mic","on":true}');
  connect("phone");
  const lateProof = receive("phone", receive("computer", ask("phone")));
  close("computer");
  say("computer", "nobody is there");
  receive("computer", late, "a message of a connection that was closed");
  receive("computer", lateProof, "a proof from before the connection was closed");
  return steps;
}

export interface PairingStep {
  at: Side; do: "say" | "receive";
  packet: string | null;
  /** The clock, in milliseconds since 1970. */
  now?: number;
  reply?: string | null;
  /** `grant`: it now has the grant of this run. `refused`: this pairing is over at this end. */
  result?: "grant" | "paired" | "refused" | null;
  refused?: string;
}
export interface PairingRun {
  name: string; secret: string; expires: number;
  /** The X25519 private keys. */
  own: Record<Side, string>;
  grant: { address: string; room: string; token: string; key: string };
  steps: PairingStep[];
}

// the two private keys of RFC 7748, section 6.1
const PHONE = Buffer.from("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a", "hex");
const COMPUTER = Buffer.from("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb", "hex");
const EXPIRES = 29_460_000 * 60_000;
const GRANT: Grant = { address: "wss://talkative-ab12cd34.livekit.cloud", room: "talkative-7f3a", token: "not.a.token", key: PAIR_KEY };

function pairing(): PairingRun[] {
  const runs: PairingRun[] = [];
  const run = (name: string, o: { secret?: Bytes; phone?: Bytes; computer?: Bytes; grant?: Grant }) => {
    const { secret = fixed("secret", 16), phone = PHONE, computer = COMPUTER, grant = GRANT } = o;
    const steps: PairingStep[] = [];
    let now = EXPIRES - 60_000;
    const ends = { phone: new PhonePairing({ secret, own: phone }), computer: new ComputerPairing({ secret, own: computer, grant, expires: EXPIRES, now: () => now }) };
    runs.push({ name, secret: base64(secret), expires: EXPIRES, own: { phone: base64(phone), computer: base64(computer) }, grant: { ...grant, key: base64(grant.key) }, steps });
    return {
      secret,
      say: (): Bytes => {
        const p = ends.phone.say();
        steps.push({ at: "phone", do: "say", packet: p && base64(p) });
        return p!;
      },
      receive: (at: Side, packet: Bytes, refused?: string, clock?: number): Bytes => {
        if (clock) now = clock;
        const r: { reply?: Bytes; grant?: Grant; paired?: true; refused?: true } = ends[at].receive(packet);
        const result = r.grant ? "grant" : r.paired ? "paired" : r.refused ? "refused" : null;
        if (Boolean(refused) === Boolean(r.reply || r.grant || r.paired)) throw new Error(refused ? `not refused: ${refused}` : `${name}: a step has no effect`);
        steps.push({ at, do: "receive", packet: base64(packet), ...(at === "computer" ? { now } : {}), reply: r.reply ? base64(r.reply) : null, result, ...(refused ? { refused } : {}) });
        return r.reply!;
      },
    };
  };
  const helloOf = (secret: Bytes, own: Bytes) => new PhonePairing({ secret, own }).say()!;
  /** A public key and what follows it, by somebody who has the secret and puts zeros for his key. */
  const zeroHello = (secret: Bytes) => {
    const signed = Buffer.concat([Uint8Array.of(17), Buffer.alloc(32)]);
    return Buffer.concat([signed, mac(derive(secret, "pairing hello"), signed)]);
  };
  const zeroGrant = (secret: Bytes, phone: Bytes) => {
    const head = Buffer.concat([Uint8Array.of(18), Buffer.alloc(32)]);
    const key = derive(new Uint8Array(32), "pairing grant", { salt: secret, bind: [phone, new Uint8Array(32)] });
    return Buffer.concat([head, lock(key, 0n, Buffer.concat([head, phone]), json({ ...GRANT, key: base64(PAIR_KEY) }))]);
  };

  const good = run("a phone pairs", {});
  const hello = good.say();
  good.receive("phone", hello, "its own packet, sent back");
  good.receive("computer", json({ code: "amber wire lantern" }), "no packet of this exchange");
  const grant = good.receive("computer", hello);
  good.receive("computer", hello); // the grant was lost: the same one again
  good.receive("computer", grant, "its own packet, sent back");
  good.receive("computer", helloOf(good.secret, fixed("a second phone")), "a second phone with the same code");
  const done = good.receive("phone", grant);
  good.say();
  good.receive("computer", turned(done, 9), "a wrong end");
  good.receive("phone", done, "its own packet, sent back");
  const over = good.receive("computer", done);
  good.receive("computer", done); // `over` was lost
  good.receive("phone", turned(over, 9), "a wrong end");
  good.receive("phone", over);
  good.say();

  const middle = run("a relay puts its own key in the phone's hello", {});
  const swapped = Buffer.from(middle.say());
  Buffer.from(helloOf(fixed("not the secret", 16), fixed("the relay"))).copy(swapped, 1, 1, 33);
  middle.receive("computer", swapped, "not made with the secret");
  middle.receive("computer", middle.say(), "the wrong attempt used the code up");

  const guess = run("somebody tries another secret", {});
  guess.receive("computer", helloOf(fixed("not the secret", 16), PHONE), "not made with the secret");
  guess.receive("computer", guess.say(), "the wrong attempt used the code up");

  const short = run("a hello cut short", {});
  short.receive("computer", short.say().subarray(0, 40), "cut short");
  short.receive("computer", short.say(), "the wrong attempt used the code up");

  const answered = run("a relay answers instead of the computer", {});
  const relays = new ComputerPairing({ secret: fixed("not the secret", 16), own: fixed("the relay"), grant: GRANT, expires: EXPIRES, now: () => 0 });
  const forged = relays.receive(helloOf(fixed("not the secret", 16), PHONE)).reply!;
  answered.say();
  answered.receive("phone", forged, "not made with the secret");
  answered.receive("phone", answered.receive("computer", hello), "this scan is over");

  const changed = run("a relay changes the grant", {});
  changed.receive("phone", turned(changed.receive("computer", changed.say()), 60), "changed on the way");

  const cut = run("a grant cut short", {});
  cut.receive("phone", cut.receive("computer", cut.say()).subarray(0, 20), "cut short");

  const old = run("a relay replays an old pairing to a new code", { secret: fixed("secret 2", 16), phone: fixed("phone 2"), computer: fixed("computer 2") });
  old.say();
  old.receive("phone", grant, "the grant of an old pairing");
  old.receive("computer", hello, "the hello of an old pairing");

  const twice = run("a relay replays a grant to a phone that scans the same code again", { phone: fixed("phone 2") });
  twice.say();
  twice.receive("phone", grant, "made for the key of the scan before");

  const lapsed = run("the code has lapsed", {});
  lapsed.receive("computer", lapsed.say(), "too late", EXPIRES);

  const slow = run("the phone says that it is done long after", {});
  const slowDone = slow.receive("phone", slow.receive("computer", slow.say(), undefined, EXPIRES - 1));
  slow.receive("computer", slowDone, "too late", EXPIRES + 60_000);

  const zero = run("a public key of zeros, by somebody who has the secret", {});
  zero.receive("phone", zeroGrant(zero.secret, zero.say().subarray(1, 33)), "makes the same key with everybody");
  zero.receive("computer", zeroHello(zero.secret), "makes the same key with everybody");

  for (const [what, g] of [
    ["a pair key that is too short", { ...GRANT, key: PAIR_KEY.subarray(0, 16) }],
    ["an address without encryption", { ...GRANT, address: "ws://talkative-ab12cd34.livekit.cloud" }],
    ["no token", { ...GRANT, token: "" }],
  ] as const) {
    const bad = run(`a grant with ${what}`, { grant: g });
    bad.receive("phone", bad.receive("computer", bad.say()), what);
  }
  return runs;
}

export function fixtures() {
  return { pairKey: base64(PAIR_KEY), mediaKey: mediaKey(PAIR_KEY), envelope: envelope(), pairing: pairing() };
}

/** The exact text of the fixture file: a line for each step. */
export function fixtureText(): string {
  const f = fixtures();
  const lines = (steps: object[], pad: string) => steps.map((s) => pad + JSON.stringify(s)).join(",\n");
  const runs = f.pairing.map(({ steps, ...run }) => `    ${JSON.stringify(run).slice(0, -1)}, "steps": [\n${lines(steps, "      ")}\n    ]}`);
  return `{\n  "pairKey": "${f.pairKey}",\n  "mediaKey": "${f.mediaKey}",\n  "envelope": [\n${lines(f.envelope, "    ")}\n  ],\n  "pairing": [\n${runs.join(",\n")}\n  ]\n}\n`;
}

if (import.meta.main) {
  writeFileSync(FIXTURE_PATH, fixtureText());
  console.log(`wrote ${FIXTURE_PATH}`);
}
