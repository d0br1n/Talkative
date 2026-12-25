// The keys for the library's own encryption of sound. Each end has one of its own, and there are new ones each time
// the envelope opens (`SealedEnd.sound` says why). Until they are set, no sound goes out or comes in.
import { EncryptionType, type E2EEOptions, type RemoteTrack, type RemoteTrackPublication } from "@livekit/rtc-node";
import type { LkRoomLike } from "./room";
import type { Counted } from "./unsealed-sound";

/**
 * The iPhone's library must be told the same: some of its defaults differ. Without a shared key here, the library
 * wants one for each participant. The ratchet would let the relay make this computer try 16 keys for each frame.
 */
export const SOUND: E2EEOptions = {
  encryptionType: EncryptionType.GCM,
  keyProviderOptions: {
    ratchetSalt: new TextEncoder().encode("LKFrameEncryptionKey"), ratchetWindowSize: 0, keyRingSize: 16, failureTolerance: -1,
    keyDerivationFunction: 0, // PBKDF2
  },
};

interface Library {
  request(r: object): any;
  getNextRequestAsyncId(): bigint;
  waitFor(what: (e: { message: { case?: string; value?: any } }) => boolean, o: { signal: AbortSignal }): Promise<any>;
}
const inside = (): Library | undefined => (globalThis as unknown as { _ffiClientInstance?: Library })._ffiClientInstance;

interface Cryptor { participantIdentity: string; trackSid: string; enabled: boolean }

/**
 * Ask the library directly, past its own classes: `KeyProvider.setKey` leaves the key out of its request, and
 * `frameCryptors` does not say which track one is for. Undefined when the room is not joined.
 */
function ask(room: LkRoomLike, message: { case: string; value: object }): any {
  const roomHandle = (room as unknown as { ffiHandle?: { handle: bigint } }).ffiHandle?.handle;
  if (roomHandle === undefined) return undefined;
  const library = inside();
  if (!library) throw new Error("the LiveKit library has changed: no keys for the sound can be set");
  return library.request({ message: { case: "e2ee", value: { roomHandle, message } } }).message?.value;
}

/** By the identity of who speaks with it. */
export function setSoundKeys(room: LkRoomLike, keys: Record<string, string>): void {
  for (const [participantIdentity, key] of Object.entries(keys)) {
    ask(room, { case: "setKey", value: { participantIdentity, key: new TextEncoder().encode(key), keyIndex: 0 } });
  }
}

/** What the relay said of a track is not enough: it can say something else a moment later. So the decryption has to be there. */
export function isEncrypted(room: LkRoomLike, pub: RemoteTrackPublication, from: string): boolean {
  const all: Cryptor[] = ask(room, { case: "managerGetFrameCryptors", value: {} })?.frameCryptors ?? [];
  return pub.encryptionType === EncryptionType.GCM && all.some((c) => c.trackSid === pub.sid && c.participantIdentity === from && c.enabled);
}

/** What the buffer of this track has counted. Null while there is none yet. */
export async function counted(track: RemoteTrack): Promise<Counted | null> {
  const library = inside();
  if (!library) return null;
  const requestAsyncId = library.getNextRequestAsyncId();
  const answer = library.waitFor(({ message: m }) => m.case === "getStats" && m.value.asyncId === requestAsyncId, { signal: AbortSignal.timeout(2_000) });
  library.request({ message: { case: "getStats", value: { trackHandle: track.ffi_handle.handle, requestAsyncId } } });
  const all: { stats: { case?: string; value?: Record<"inbound" | "received", Record<string, unknown> | undefined> } }[] = (await answer).stats;
  const c = all.find((s) => s.stats.case === "inboundRtp")?.stats.value;
  if (!c?.inbound || !c.received) return null;
  const now = {
    given: Number(c.inbound.totalSamplesReceived), played: Number(c.inbound.jitterBufferEmittedCount),
    waited: Number(c.inbound.jitterBufferDelay), packets: Number(c.received.packetsReceived),
  };
  return Object.values(now).every(Number.isFinite) ? now : null;
}
