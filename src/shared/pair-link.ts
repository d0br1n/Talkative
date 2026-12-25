/** The version of the link. The app refuses one it does not know. */
export const PAIR_LINK_VERSION = 1;
export const DEFAULT_PAIR_PORT = 7890;

/**
 * What the QR code holds: where the voice side is, and its one-time code. Never the room token or the link
 * secret. `ios/TalkativeCore/Sources/TalkativeCore/PairLink.swift` reads it; both are tested on the same samples.
 */
export function pairLink(o: { host: string; port: number; code: string }): string {
  const address = o.port === DEFAULT_PAIR_PORT ? o.host : `${o.host}:${o.port}`;
  return `talkative://pair?v=${PAIR_LINK_VERSION}&a=${encodeURIComponent(address).replace("%3A", ":")}&c=${o.code.trim().split(/\s+/).join("-")}`;
}

/** The version for a relay. An app that only knows version 1 refuses it. */
export const RELAY_PAIR_LINK_VERSION = 2;
const LINK = `talkative://pair?v=${RELAY_PAIR_LINK_VERSION}&c=`;
const CLOUD = ".livekit.cloud";
const [SECRET, SIGNATURE] = [16, 32];
/** The app reads no longer one: the owner has to see what a link offers. */
const LONGEST = 512;
/** What a LiveKit key is made of. It goes into the token's text, where a quote could add claims. */
export const API_KEY = /^[\w-]+$/;

/** What a phone needs to join the pairing room and prove that it saw the code. */
export interface RelayOffer {
  /** `wss://name.livekit.cloud`, or a relay of the owner's own. */
  address: string;
  apiKey: string;
  /** When the code lapses, in minutes since 1970. */
  expires: number;
  /** Of the pairing token, see `pair-token.ts`. */
  signature: Uint8Array;
  secret: Uint8Array;
}

/** The relay's name as the link has it: a LiveKit project by its name alone, another relay by its whole host. */
export function relayHost(address: string): string {
  const host = /^wss:\/\/([a-z0-9.-]+(?::\d+)?)\/?$/.exec(address)?.[1] ?? /^ws:\/\/(127\.0\.0\.1:\d+)\/?$/.exec(address)?.[1];
  if (!host) throw new Error("the relay's address must look like wss://name.livekit.cloud");
  const short = host.endsWith(CLOUD) && !host.slice(0, -CLOUD.length).includes(".") ? host.slice(0, -CLOUD.length) : host;
  if (relayAddress(short) !== address.replace(/\/$/, "")) throw new Error("the relay's address must have a full name");
  return short;
}

/** The other way round. Null for what is no host. Without encryption only to this computer itself, for tests. */
export function relayAddress(host: string): string | null {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[1-9]\d{0,4})?$/.test(host)) return null;
  if (Number(host.split(":")[1] ?? 443) > 65535) return null;
  if (/^127\.0\.0\.1:/.test(host)) return `ws://${host}`;
  if (host.includes(".")) return `wss://${host}`;
  return host.includes(":") ? null : `wss://${host}${CLOUD}`;
}

/**
 * The QR code for a relay. After `c=` there are only digits: a QR code packs three of them into ten bits, so
 * nothing else gives a smaller one. They are the secret and the signature (seven bytes to 17 digits, the last six
 * to 15), the minute it lapses (8 digits), and then `key host`, two digits to a character: its ASCII code less 32.
 */
export function relayPairLink(o: RelayOffer): string {
  if (o.secret.length !== SECRET || o.signature.length !== SIGNATURE) throw new Error("pairing: wrong length of the secret or the signature");
  if (!API_KEY.test(o.apiKey)) throw new Error("pairing: the relay's API key has characters no LiveKit key has");
  const minute = String(o.expires);
  if (!/^\d{8}$/.test(minute)) throw new Error("pairing: a code lapses at a whole minute since 1970");
  const text = Array.from(`${o.apiKey} ${relayHost(o.address)}`, (c) => String(c.charCodeAt(0) - 32).padStart(2, "0")).join("");
  const link = `${LINK}${toDigits(Buffer.concat([o.secret, o.signature]))}${minute}${text}`;
  if (link.length > LONGEST) throw new Error("pairing: the relay's address is too long for a QR code");
  return link;
}

/** As the phone reads it. Null for everything the function above would not have written. */
export function readRelayPairLink(link: string): RelayOffer | null {
  const digits = link.startsWith(LINK) && link.length <= LONGEST ? link.slice(LINK.length) : "";
  const [bytes, minute] = [digitsFor(SECRET + SIGNATURE), 8];
  if (!/^\d+$/.test(digits) || digits.length % 2 === 0) return null;
  const raw = fromDigits(digits.slice(0, bytes), SECRET + SIGNATURE);
  const text = (digits.slice(bytes + minute).match(/../g) ?? []).map((d) => String.fromCharCode(Number(d) + 32)).join("");
  const [, apiKey, host] = /^([\w-]+) (\S+)$/.exec(text) ?? [];
  const address = host ? relayAddress(host) : null;
  if (!raw || !apiKey || !address) return null;
  return { address, apiKey, expires: Number(digits.slice(bytes, bytes + minute)), secret: raw.subarray(0, SECRET), signature: raw.subarray(SECRET) };
}

const CHUNK = 7;
/** How many digits hold every value of this many bytes. */
const digitsFor = (bytes: number): number => Math.floor(bytes / CHUNK) * 17 + [0, 3, 5, 8, 10, 13, 15][bytes % CHUNK]!;

function toDigits(bytes: Uint8Array): string {
  let out = "";
  for (let at = 0; at < bytes.length; at += CHUNK) {
    const part = bytes.subarray(at, at + CHUNK);
    out += BigInt(`0x${Buffer.from(part).toString("hex")}`).toString().padStart(digitsFor(part.length), "0");
  }
  return out;
}

function fromDigits(digits: string, bytes: number): Buffer | null {
  if (digits.length !== digitsFor(bytes)) return null;
  const out: Buffer[] = [];
  for (let at = 0; at * CHUNK < bytes; at++) {
    const size = Math.min(CHUNK, bytes - at * CHUNK);
    const hex = BigInt(digits.slice(at * 17, at * 17 + digitsFor(size))).toString(16).padStart(size * 2, "0");
    if (hex.length > size * 2) return null; // more than the bytes hold
    out.push(Buffer.from(hex, "hex"));
  }
  return Buffer.concat(out);
}
