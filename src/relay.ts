// The relay of the owner's choice: a LiveKit server that the phone and this computer both connect out to. Its address
// and keys, and the pairing by it, are in a file of their own. Nothing of it is ever printed or logged.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VideoGrant } from "livekit-server-sdk";
import { ensureHome, homeDir, writeSecretFile } from "./config";
import { mac } from "./shared/crypto";
import { API_KEY, relayAddress, relayHost } from "./shared/pair-link";
import { newPairKey, PAIR_KEY_BYTES } from "./shared/sealed";

export interface Relay { address: string; apiKey: string; apiSecret: string }
/** What makes the one phone the paired one: a room nobody else knows of, and the pair key in base64. */
export interface RelayPairing { room: string; key: string }
export interface SavedRelay extends Relay { pairing?: RelayPairing }

export const relayPath = (): string => join(homeDir(), "relay.json");

/** Null when there is none, or it is not whole. */
export function loadRelay(): SavedRelay | null {
  try {
    const { address, apiKey, apiSecret, pairing } = JSON.parse(readFileSync(relayPath(), "utf8"));
    const relay = asRelay({ address, apiKey, apiSecret });
    if (typeof relay === "string") return null;
    const paired = typeof pairing?.room === "string" && pairing.room && keyOf(pairing).length === PAIR_KEY_BYTES;
    return { ...relay, ...(paired && { pairing: { room: pairing.room, key: pairing.key } }) };
  } catch {
    return null;
  }
}

export function saveRelay({ address, apiKey, apiSecret, pairing }: SavedRelay): void {
  ensureHome();
  writeSecretFile(relayPath(), `${JSON.stringify({ address, apiKey, apiSecret, pairing }, null, 2)}\n`);
}

export const keyOf = (p: RelayPairing): Uint8Array => Buffer.from(String(p.key), "base64");
/** A new phone, or the same one again: what the one before knew leads to an empty room. */
export const newRelayPairing = (): RelayPairing => ({ room: `room-${randomBytes(16).toString("hex")}`, key: Buffer.from(newPairKey()).toString("base64") });

/** What was typed, as a relay. A sentence when it cannot be one, which never repeats what was typed. */
export function asRelay(o: { address: string; apiKey: string; apiSecret: string }): Relay | string {
  let address: string | null = null;
  try {
    // LiveKit's site also shows it as https://
    address = relayAddress(relayHost(String(o.address).trim().toLowerCase().replace(/^https:/, "wss:")));
  } catch {}
  if (!address) return "The address must look like wss://name.livekit.cloud.";
  const [apiKey, apiSecret] = [String(o.apiKey).trim(), String(o.apiSecret).trim()];
  if (!API_KEY.test(apiKey)) return "That is no API key of LiveKit's: they are letters and digits.";
  if (!/^[\x21-\x7e]+$/.test(apiSecret)) return "That is no API secret of LiveKit's: they are letters and digits.";
  return { address, apiKey, apiSecret };
}

/** The relay goes by its own clock. */
const FAST_S = 600;

/**
 * Not by LiveKit's class for it: its tokens are good from now on and not a second before, and a computer whose clock is
 * a few minutes fast is told that its keys are wrong.
 */
function token(r: Relay, identity: string, minutes: number, video: VideoGrant, metadata?: string): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: r.apiKey, sub: identity, nbf: now - FAST_S, exp: now + minutes * 60, video, ...(metadata !== undefined && { metadata }) };
  const text = [{ alg: "HS256", typ: "JWT" }, claims].map((o) => Buffer.from(JSON.stringify(o)).toString("base64url")).join(".");
  return `${text}.${mac(Buffer.from(r.apiSecret), Buffer.from(text)).toString("base64url")}`;
}

const TALK: VideoGrant = { roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true };

/** The phone's token for its room, good for 30 days. It says when it was made: the room shows that of the one in use. */
export const phoneToken = async (r: Relay, room: string, now = Date.now()): Promise<string> => token(r, "phone", 30 * 24 * 60, { ...TALK, room }, String(now));
export const ownToken = async (r: Relay, room: string): Promise<string> => token(r, `voice-${Date.now().toString(36)}`, 60, { ...TALK, room });

const TOKEN_MS = 24 * 3_600_000;
/** The token the phone came with is more than a day old, or does not say. */
export const isOld = (metadata: string | undefined, now = Date.now()): boolean => !(now - Number(metadata || NaN) < TOKEN_MS);

/** `clock`: this computer's is off, which looks to the relay like a token that has lapsed or is not good yet. */
export type Answer = "ok" | "refused" | "silent" | "clock";
/** A code for pairing is good for five minutes, by the relay's clock: with less than one left, no phone would be in time. */
const SLOW_S = 240;

/** The relay's own API. Not by LiveKit's client for it, which prints the relay's address when something fails. */
async function call(r: Relay, method: string, body: object, grant: VideoGrant): Promise<{ answer: Answer; body?: any; off?: boolean }> {
  try {
    const res = await fetch(`${r.address.replace(/^ws/, "http")}/twirp/livekit.RoomService/${method}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8_000), body: JSON.stringify(body),
      headers: { authorization: `Bearer ${token(r, "voice", 10, grant)}`, "content-type": "application/json" },
    });
    const slow = (Date.parse(res.headers.get("date") ?? "") - Date.now()) / 1000;
    const off = slow > SLOW_S || slow < -FAST_S;
    if (res.ok) return { answer: "ok", body: await res.json(), off };
    return { answer: res.status !== 401 && res.status !== 403 ? "silent" : off ? "clock" : "refused" };
  } catch {
    return { answer: "silent" };
  }
}

/** Does it answer, and take these keys? And could a phone pair? */
export async function checkRelay(r: Relay): Promise<Answer> {
  const { answer, off } = await call(r, "ListRooms", { names: ["none"] }, { roomList: true });
  return answer === "ok" && off ? "clock" : answer;
}

/** The paired phone is in its room. */
export async function phoneThere(r: Relay, room: string): Promise<{ answer: Answer; there: boolean }> {
  const { answer, body } = await call(r, "ListParticipants", { room }, { roomAdmin: true, room });
  return { answer, there: (body?.participants ?? []).some((p: any) => p?.identity === "phone" && p?.state !== "DISCONNECTED") };
}

export const WHY: Record<Exclude<Answer, "ok">, string> = {
  refused: "The relay doesn't accept this API key and secret.",
  silent: "The relay doesn't answer.",
  clock: "This computer's clock is several minutes off, and the relay goes by the right time.",
};
