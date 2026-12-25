import { randomBytes } from "node:crypto";
import { derive, lock, mac, same, unlock } from "./crypto";

// The envelope of every message between the phone and the computer when a relay carries them. The relay sees and
// can change everything, and anybody with a room token can send into the room.
//
// Each end has a nonce on offer, 16 random bytes that serve once. The ends greet each other until both know that
// the other is there now and has the pair key. A greeting has no content: it is `kind | from | to | mac`, 65 bytes.
//
//   ask     here is my nonce, who is there?       (`to` is zeros)
//   answer  I have yours, and here is mine        (never changes anything: an old `ask` may have caused it)
//   proof   I have yours, so I am there now       (opens the connection at the end that gets it)
//   agreed  the connection is open here           (opens it at the other end)
//
// A connection opens only on a proof that holds the nonce this end has on offer, and uses that nonce up. So nothing
// recorded or held back from an earlier connection opens one, and one end can come back alone: it asks, and the
// other moves to the new connection. From then on nothing of the old one is accepted.
//
// A message is `5 | counter | AES-256-GCM of the text`. Its key is made from the pair key, the direction and both
// nonces, so a counter that starts at 1 again never meets a key it has been used with.
// `ios/TalkativeCore/Tests/TalkativeCoreTests/Fixtures/sealed.json` holds the exact bytes, for both languages.

export type Side = "computer" | "phone";
export const PAIR_KEY_BYTES = 32;
/** What the envelope adds to a message. */
export const ENVELOPE_BYTES = 25;

const NONCE = 16;
const [ASK, ANSWER, PROOF, AGREED, MESSAGE] = [1, 2, 3, 4, 5] as const;
const GREETING = 1 + NONCE * 2 + 32;
const NOBODY = new Uint8Array(NONCE);
/** In the authenticated part of a message: who sent it. */
const FROM: Record<Side, number> = { phone: 1, computer: 2 };

export const newPairKey = (): Uint8Array => randomBytes(PAIR_KEY_BYTES);

/** What the keys for sound are made from, in hex. It is not one itself: see `SealedEnd.sound`. */
export const mediaKey = (pairKey: Uint8Array): string => derive(pairKey, "media").toString("hex");

export interface Received {
  /** To be sent back at once. */
  reply?: Uint8Array;
  /** A new connection with the other end is open. What it was told on an earlier one may be lost: say it again. */
  opened?: true;
  text?: string;
}

interface Connection { mine: Uint8Array; theirs: Uint8Array; send: Uint8Array; hear: Uint8Array; sent: bigint; heard: bigint }

/**
 * One end of the envelope, without a network. One object serves for as long as this end is in the room.
 * Whoever drives it sends `ask()` on joining and every second until it is open, sends every `reply`, and calls
 * `close()` when the other end leaves the room.
 */
export class SealedEnd {
  private readonly other: Side;
  private offer: Uint8Array;
  private connection: Connection | null = null;

  /** `random` is for the samples: the nonces to use, one after another. */
  constructor(private readonly o: { key: Uint8Array; side: Side; random?: () => Uint8Array }) {
    if (o.key.length !== PAIR_KEY_BYTES) throw new Error("sealed: a pair key has 32 bytes");
    this.other = o.side === "phone" ? "computer" : "phone";
    this.offer = this.nonce();
  }

  /** The other end has the pair key and is there now. Until then nothing is done for it, and no sound listened to. */
  get open(): boolean {
    return this.connection !== null;
  }

  /**
   * The keys for the library's encryption of sound, by who speaks, for this connection only. With one key for both,
   * the relay could send the computer's own voice back to it as the phone's. With the same keys the next time, it
   * could play what the owner said once again. They are text, because the iPhone's library takes text.
   */
  get sound(): Record<Side, string> | null {
    const c = this.connection;
    if (!c) return null;
    const key = (from: Side) => derive(Buffer.from(mediaKey(this.o.key), "hex"), `sound from the ${from}`, { salt: this.salt(c) }).toString("hex");
    return { phone: key("phone"), computer: key("computer") };
  }

  /** What to send while the connection is not open. */
  ask(): Uint8Array | null {
    return this.connection ? null : this.greeting(ASK, this.offer, NOBODY);
  }

  /** Null while the connection is not open: there is nobody yet to say it to. */
  seal(text: string): Uint8Array | null {
    const c = this.connection;
    if (!c) return null;
    c.sent += 1n;
    const head = Buffer.alloc(9);
    head[0] = MESSAGE;
    head.writeBigUInt64BE(c.sent, 1);
    return Buffer.concat([head, lock(c.send, c.sent, this.bound(c, this.o.side, head), Buffer.from(text))]);
  }

  /** An empty result: it was not for this connection, or not from the other end. It is never answered. */
  receive(packet: Uint8Array): Received {
    const p = Buffer.from(packet); // a copy: the nonces in it are kept
    if (p[0] === MESSAGE) return this.message(p);
    const signed = p.subarray(0, 1 + NONCE * 2);
    if (p.length !== GREETING || !same(p.subarray(signed.length), mac(this.greetKey(this.other), signed))) return {};
    const [from, to] = [p.subarray(1, 1 + NONCE), p.subarray(1 + NONCE, signed.length)];
    if (p[0] === ASK) {
      const c = this.connection;
      // it asks again, because our `agreed` has not reached it
      if (c && same(from, c.theirs)) return { reply: this.greeting(AGREED, c.mine, from) };
      return { reply: this.greeting(ANSWER, this.offer, from) };
    }
    if (!same(to, this.offer)) return {};
    if (p[0] === ANSWER) return { reply: this.greeting(PROOF, this.offer, from) };
    if (p[0] !== PROOF && p[0] !== AGREED) return {};
    const mine = this.connect(from);
    return p[0] === PROOF ? { opened: true, reply: this.greeting(AGREED, mine, from) } : { opened: true };
  }

  /** The other end left the room. A greeting from before that does not open the connection again. */
  close(): void {
    this.connection = null;
    this.offer = this.nonce();
  }

  private connect(theirs: Uint8Array): Uint8Array {
    const mine = this.offer;
    const salt = this.salt({ mine, theirs });
    const key = (from: Side) => derive(derive(this.o.key, `messages from the ${from}`), "connection", { salt });
    this.connection = { mine, theirs, send: key(this.o.side), hear: key(this.other), sent: 0n, heard: 0n };
    this.offer = this.nonce();
    return mine;
  }

  private message(p: Buffer): Received {
    const c = this.connection;
    if (!c || p.length < ENVELOPE_BYTES) return {};
    const counter = p.readBigUInt64BE(1);
    if (counter <= c.heard) return {};
    const text = unlock(c.hear, counter, this.bound(c, this.other, p.subarray(0, 9)), p.subarray(9));
    if (!text) return {};
    c.heard = counter; // only now: a forged counter must not shut the real ones out
    return { text: text.toString("utf8") };
  }

  /** What a message is bound to besides its key: the kind and counter, who sent it, and both nonces. */
  private bound(c: Connection, from: Side, head: Uint8Array): Uint8Array {
    return Buffer.concat([head, Uint8Array.of(FROM[from]), this.salt(c)]);
  }

  /** Both nonces, the computer's first. */
  private salt({ mine, theirs }: Pick<Connection, "mine" | "theirs">): Uint8Array {
    return Buffer.concat(this.o.side === "computer" ? [mine, theirs] : [theirs, mine]);
  }

  private greeting(kind: number, from: Uint8Array, to: Uint8Array): Uint8Array {
    const signed = Buffer.concat([Uint8Array.of(kind), from, to]);
    return Buffer.concat([signed, mac(this.greetKey(this.o.side), signed)]);
  }

  /** A key for each direction: a greeting sent back to its sender is not one from the other end. */
  private greetKey(from: Side): Uint8Array {
    return derive(this.o.key, `greetings from the ${from}`);
  }

  private nonce(): Uint8Array {
    return this.o.random?.() ?? randomBytes(NONCE);
  }
}
