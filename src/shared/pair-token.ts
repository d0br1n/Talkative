import { randomBytes } from "node:crypto";
import { derive, mac } from "./crypto";
import { API_KEY, type RelayOffer } from "./pair-link";

// The room token a phone pairs with. Whole, it is too long for a QR code in a terminal. So its text is fixed here,
// the phone builds the same text from a few short fields, and of the token only the signature has to travel.
// `ios/TalkativeCore` builds it too: not a byte of it may change without a new link version.

/** Names the pairing room, so that the room need not travel either. It tells nothing about the secret. */
export const pairRoom = (secret: Uint8Array): string => `pair-${derive(secret, "pairing room").toString("hex", 0, 16)}`;

export interface PairTokenFields {
  apiKey: string;
  /** The one-time secret of the QR code. */
  secret: Uint8Array;
  /** In minutes since 1970. */
  expires: number;
}

const base64url = (s: string) => Buffer.from(s).toString("base64url");

/** Header and claims. It may join its one room and send messages there, but no sound. */
function unsigned(o: PairTokenFields): string {
  if (!API_KEY.test(o.apiKey)) throw new Error("pairing: the relay's API key has characters no LiveKit key has");
  const grant = `{"roomJoin":true,"room":"${pairRoom(o.secret)}","canPublish":false,"canPublishData":true}`;
  return `${base64url('{"alg":"HS256"}')}.${base64url(`{"iss":"${o.apiKey}","sub":"phone","exp":${o.expires * 60},"video":${grant}}`)}`;
}

/** The computer's half. Only the 32 bytes of the signature go into the QR code. */
export const signPairToken = (o: PairTokenFields, apiSecret: string): Uint8Array => mac(Buffer.from(apiSecret), Buffer.from(unsigned(o)));

/** The phone's half: the whole token again. */
export const pairToken = (o: PairTokenFields & { signature: Uint8Array }): string => `${unsigned(o)}.${Buffer.from(o.signature).toString("base64url")}`;

/** A code is good for this long, and up to a minute more: it lapses at a whole minute. */
export const PAIR_MINUTES = 5;

/** A new code: what `relayPairLink` puts into the QR code. It pairs one phone. */
export function newRelayOffer(o: { address: string; apiKey: string; apiSecret: string; now?: number }): RelayOffer {
  const fields = { apiKey: o.apiKey, secret: randomBytes(16), expires: Math.ceil((o.now ?? Date.now()) / 60_000) + PAIR_MINUTES };
  return { address: o.address, ...fields, signature: signPairToken(fields, o.apiSecret) };
}
