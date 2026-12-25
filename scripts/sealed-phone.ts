// The phone's end of a relay, for scripts/fake-phone.ts: what the app does in Swift. Pairing from the link in the
// QR code, and then the envelope around every phone message.
import { Room, RoomEvent, type RemoteParticipant } from "@livekit/rtc-node";
import { PhonePairing, type Grant } from "../src/shared/pair-exchange";
import { readRelayPairLink } from "../src/shared/pair-link";
import { pairToken } from "../src/shared/pair-token";
import { SealedEnd } from "../src/shared/sealed";
import type { LkRoomLike } from "../src/voice/room";
import { setSoundKeys } from "../src/voice/sound-keys";

/** A greeting can get lost, or come before the other end is there. */
const AGAIN_MS = 1000;

/** The part of the SDK's room this file uses. */
type DataRoom = Pick<Room, "on" | "localParticipant" | "remoteParticipants">;

const sender = (room: DataRoom) => (packet: Uint8Array | null | undefined): void => {
  if (packet) void room.localParticipant?.publishData(packet, { reliable: true }).catch((e) => console.error(`sealed phone: send failed: ${(e as Error).message}`));
};

/** Pair as the app does after a scan. The room it joins for that is only for pairing, and is left again. */
export async function pairByRelay(link: string, waitMs = 15_000): Promise<Grant> {
  const offer = readRelayPairLink(link);
  if (!offer) throw new Error("this is no link of a relay");
  const pairing = new PhonePairing({ secret: offer.secret });
  const room = new Room();
  const send = sender(room);
  const done = Promise.withResolvers<Grant>();
  done.promise.catch(() => {}); // it can fail while the room is still being joined
  let grant: Grant | undefined;
  room.on(RoomEvent.DataReceived, (packet: Uint8Array) => {
    const r = pairing.receive(packet);
    grant ??= r.grant;
    send(r.reply);
    if (r.paired) done.resolve(grant!);
    if (r.refused) done.reject(new Error("the answer was not from the computer that showed this code; ask it for a new one"));
  });
  const timer = setInterval(() => send(pairing.say()), AGAIN_MS);
  const late = setTimeout(() => {
    // the computer may have saved it and its last word got lost: the real room will tell
    if (grant) done.resolve(grant);
    else done.reject(new Error("the computer did not answer: the code was used, or has lapsed"));
  }, waitMs);
  try {
    await room.connect(offer.address, pairToken(offer), { autoSubscribe: false, dynacast: false });
    send(pairing.say());
    return await done.promise;
  } finally {
    clearInterval(timer);
    clearTimeout(late);
    await room.disconnect();
  }
}

/** The phone messages of a room, in their envelopes, and the keys for its sound. Make it before `connect`, and call `start` after it. */
export class SealedPhone {
  private readonly end: SealedEnd;
  private readonly send: (packet: Uint8Array | null | undefined) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private computer: string | undefined;

  /** `onOpen`: the computer is there, or is there anew. Say `hello` then, each time. */
  constructor(private readonly room: DataRoom, key: Uint8Array, on: { open: () => void; text: (text: string) => void }) {
    this.end = new SealedEnd({ key, side: "phone" });
    this.send = sender(room);
    room.on(RoomEvent.DataReceived, (packet: Uint8Array, from?: RemoteParticipant) => {
      const r = this.end.receive(packet);
      this.send(r.reply);
      // who sent it is not known to the SDK at first
      if (r.opened || r.text !== undefined) this.computer = from?.identity ?? this.computer;
      if (r.opened) {
        this.keys();
        on.open();
      }
      if (r.text !== undefined) on.text(r.text);
    });
    room.on(RoomEvent.ParticipantConnected, () => this.keys());
    // not when an earlier one leaves, which can be after the new one has come
    room.on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
      if (p.identity === this.computer) this.end.close();
    });
  }

  /** New ones with each connection. The computer may be known by name only after the envelope has opened. */
  private keys(): void {
    const { sound } = this.end;
    if (!sound) return;
    const computers = [...this.room.remoteParticipants.keys()].filter((id) => id.startsWith("voice-"));
    setSoundKeys(this.room as unknown as LkRoomLike, { phone: sound.phone, ...Object.fromEntries(computers.map((id) => [id, sound.computer])) });
  }

  start(): void {
    this.send(this.end.ask());
    this.timer ??= setInterval(() => this.send(this.end.ask()), AGAIN_MS);
  }

  /** False while the computer is not there: nothing was sent. */
  say(text: string): boolean {
    const packet = this.end.seal(text);
    this.send(packet);
    return packet !== null;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
