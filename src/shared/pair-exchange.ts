import { createPrivateKey, createPublicKey, diffieHellman, randomBytes, type KeyObject } from "node:crypto";
import { derive, lock, mac, same, unlock } from "./crypto";
import { relayHost } from "./pair-link";
import { PAIR_KEY_BYTES } from "./sealed";
import { badField } from "./validate";

// How a phone that scanned the computer's QR code gets the pair key, through a relay that sees and can change
// everything. The code holds a one-time secret of 128 bits. Each end makes an X25519 key for this one time.
//
//   phone     hello  17 | its public key | mac by the secret
//   computer  grant  18 | its public key | AES-256-GCM of the grant, by a key from the secret and both X25519 keys
//   phone     done   19 | mac by a key from the same
//   computer  over   20 | mac by a key from the same
//
// - A relay in the middle does not have the secret: it can neither make a hello nor put its own key in a grant.
// - Something recorded from another pairing was made with another secret, or for another key of the phone's.
// - A picture of the code, taken later, is worth nothing: what the X25519 keys were is gone.
// - The computer changes nothing before `done`: a pairing that is cut off leaves the phone it had.
//
// Whoever sees the code while it is valid can pair instead of the owner. Then the owner's phone cannot.

export interface Grant {
  /** The relay's: `wss://...` */
  address: string;
  room: string;
  /** The phone's token for that room. */
  token: string;
  key: Uint8Array;
}

const [HELLO, GRANT, DONE, OVER] = [17, 18, 19, 20] as const;
const KEY = 32;
/** A phone that got its grant in time may still say so this long after the code has lapsed. */
const LATE_MS = 60_000;

// X25519 keys travel as their 32 bytes; node wants them wrapped
const PRIVATE = Buffer.from("302e020100300506032b656e04220420", "hex");
const PUBLIC = Buffer.from("302a300506032b656e032100", "hex");

function ownKey(raw: Uint8Array): { key: KeyObject; publicKey: Buffer } {
  const key = createPrivateKey({ key: Buffer.concat([PRIVATE, raw]), format: "der", type: "pkcs8" });
  return { key, publicKey: createPublicKey(key).export({ format: "der", type: "spki" }).subarray(PUBLIC.length) };
}

/** What both X25519 keys make together. Null for a public key that would make the same with every other. */
function shared(own: KeyObject, theirs: Uint8Array): Buffer | null {
  try {
    const s = diffieHellman({ privateKey: own, publicKey: createPublicKey({ key: Buffer.concat([PUBLIC, theirs]), format: "der", type: "spki" }) });
    return s.some((b) => b !== 0) ? s : null;
  } catch {
    return null;
  }
}

/** The keys both ends come to. The secret and the X25519 result are both needed for them. */
const keys = (secret: Uint8Array, dh: Uint8Array, phone: Uint8Array, computer: Uint8Array) => {
  const key = (label: string) => derive(dh, label, { salt: secret, bind: [phone, computer] });
  return { grant: key("pairing grant"), end: key("pairing end") };
};

const helloMac = (secret: Uint8Array, publicKey: Uint8Array) => mac(derive(secret, "pairing hello"), Buffer.concat([Uint8Array.of(HELLO), publicKey]));
const closing = (end: Uint8Array, kind: number): Uint8Array => Buffer.concat([Uint8Array.of(kind), mac(end, Uint8Array.of(kind))]);

function readGrant(text: Buffer): Grant | null {
  try {
    const g = JSON.parse(text.toString("utf8"));
    if (badField(g, { address: "string", room: "string", token: "string", key: "string" }) || !g.room || !g.token) return null;
    relayHost(g.address); // throws for an address no phone should go to
    const key = Buffer.from(g.key, "base64");
    return key.length === PAIR_KEY_BYTES ? { address: g.address, room: g.room, token: g.token, key } : null;
  } catch {
    return null;
  }
}

/** The computer's end, for one code. It lives in memory only: after a restart there is a new code. */
export class ComputerPairing {
  private readonly own: Uint8Array;
  private used = false;
  private paired = false;
  private given: { hello: Buffer; grant: Uint8Array; end: Uint8Array } | null = null;

  /** `expires` is in milliseconds since 1970. `own` is for the samples. */
  constructor(private readonly o: { secret: Uint8Array; grant: Grant; expires: number; now?: () => number; own?: Uint8Array }) {
    this.own = o.own ?? randomBytes(KEY);
  }

  /** A phone can still start to pair with this code. When not, the owner needs a new one. */
  get usable(): boolean {
    return !this.used && this.time() < this.o.expires;
  }

  /**
   * `refused`: somebody tried with a wrong secret, and the code is used up. `paired`: the phone has the grant.
   * Save the pair key and the room first, and only then send the reply: it tells the phone that all is done.
   */
  receive(packet: Uint8Array): { reply?: Uint8Array; paired?: true; refused?: true } {
    const p = Buffer.from(packet);
    if (p[0] === HELLO) return this.hello(p);
    const g = this.given;
    if (!g || this.time() >= this.o.expires + LATE_MS || !same(p, closing(g.end, DONE))) return {};
    const again = this.paired;
    this.paired = true;
    return { reply: closing(g.end, OVER), ...(again ? {} : { paired: true }) };
  }

  private hello(p: Buffer): { reply?: Uint8Array; refused?: true } {
    // the same phone says it again, because the grant has not reached it
    if (this.given && same(p, this.given.hello)) return { reply: this.given.grant };
    if (!this.usable) return {};
    this.used = true;
    const phone = p.subarray(1, 1 + KEY);
    if (p.length !== 1 + KEY + 32 || !same(p.subarray(1 + KEY), helloMac(this.o.secret, phone))) return { refused: true };
    const own = ownKey(this.own);
    const dh = shared(own.key, phone);
    if (!dh) return { refused: true };
    const k = keys(this.o.secret, dh, phone, own.publicKey);
    const head = Buffer.concat([Uint8Array.of(GRANT), own.publicKey]);
    const { address, room, token, key } = this.o.grant;
    const text = JSON.stringify({ address, room, token, key: Buffer.from(key).toString("base64") });
    // the key is for this one message, so its counter can be 0
    this.given = { hello: p, grant: Buffer.concat([head, lock(k.grant, 0n, Buffer.concat([head, phone]), Buffer.from(text))]), end: k.end };
    return { reply: this.given.grant };
  }

  private time(): number {
    return (this.o.now ?? Date.now)();
  }
}

/** The phone's end, for one scan. The fake phone uses it; the app has its own in Swift. */
export class PhonePairing {
  private readonly own: { key: KeyObject; publicKey: Buffer };
  private end: Uint8Array | null = null;
  private state: "waiting" | "granted" | "paired" | "refused" = "waiting";

  /** `own` is for the samples. */
  constructor(private readonly o: { secret: Uint8Array; own?: Uint8Array }) {
    this.own = ownKey(o.own ?? randomBytes(KEY));
  }

  /** What to send on joining and every second until paired. Null when there is nothing more to say. */
  say(): Uint8Array | null {
    if (this.state === "waiting") return Buffer.concat([Uint8Array.of(HELLO), this.own.publicKey, helloMac(this.o.secret, this.own.publicKey)]);
    return this.state === "granted" ? closing(this.end!, DONE) : null;
  }

  /**
   * `grant`: keep it, and send the reply. `paired`: the computer has saved it too, so the room can be left.
   * `refused`: not from the computer that showed the code. This scan is over, and the owner needs a new code.
   */
  receive(packet: Uint8Array): { reply?: Uint8Array; grant?: Grant; paired?: true; refused?: true } {
    const p = Buffer.from(packet);
    if (this.state === "waiting" && p[0] === GRANT) return this.open(p);
    if (this.state !== "granted" || !same(p, closing(this.end!, OVER))) return {};
    this.state = "paired";
    return { paired: true };
  }

  private open(p: Buffer): { reply?: Uint8Array; grant?: Grant; refused?: true } {
    const head = p.subarray(0, 1 + KEY);
    const computer = head.subarray(1);
    const dh = computer.length === KEY ? shared(this.own.key, computer) : null;
    const k = dh && keys(this.o.secret, dh, this.own.publicKey, computer);
    const text = k && unlock(k.grant, 0n, Buffer.concat([head, this.own.publicKey]), p.subarray(head.length));
    const grant = text && readGrant(text);
    if (!grant) {
      this.state = "refused";
      return { refused: true };
    }
    this.state = "granted";
    this.end = k.end;
    return { grant, reply: closing(k.end, DONE) };
  }
}
