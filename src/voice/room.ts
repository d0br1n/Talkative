// Portions adapted from crsmithdev/sidetone, Copyright (c) 2026 Chris Smith, MIT License.
//
// The voice's end of the LiveKit room: the phone's microphone in, one audio
// track out, and the reliable data channel for the phone protocol. Echo
// cancellation is the phone's job; nothing here guesses at it.
//
// By a relay, anybody it lets in can be in the room and call themselves the phone. Then (`sealed`) the phone is
// whoever opens the envelope: until that, nothing is done for it and no sound is listened to.
import {
  AudioFrame, AudioSource, AudioStream, LocalAudioTrack, Room as LkRoom, RoomEvent,
  TrackKind, TrackPublishOptions, TrackSource, type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication,
} from "@livekit/rtc-node";
import { decodeFromPhone, encodePhone, type FromPhone, type ToPhone } from "../shared/phone";
import { SealedEnd } from "../shared/sealed";
import { counted, isEncrypted, setSoundKeys, SOUND } from "./sound-keys";
import { Line } from "./line";
import type { PhonePort, Speaker } from "./mouth";
import { UnsealedSound } from "./unsealed-sound";

/** The part of the SDK's Room this file uses; a test gives its own. */
export type LkRoomLike = Pick<LkRoom, "on" | "connect" | "disconnect" | "remoteParticipants" | "localParticipant">;

const RATE = 48_000;
const FRAME = (RATE * 20) / 1000;
const PHONE = "phone";
/** A greeting can get lost, or come before the other end is there. */
const ASK_MS = 1000;
/** A phone that was cut off comes back as a new one, and may have opened the envelope before the news that the old one left. */
const LEFT_MS = 1000;
/** And the library may not know the new one until long after: seen up to 2.4 s, when it sends no sound. */
const KNOWN_MS = 3000;
/** How often a track is looked at. By a relay its sound is passed on then. */
const LOOK_MS = 100;
/** So often in a row without an answer is no longer the beginning of a track. */
const DEAF = 30;

export class Room {
  private readonly room: LkRoomLike;
  private lostCb: () => void = () => {};
  private sourceInst: AudioSource | null = null;
  private get source(): AudioSource {
    return (this.sourceInst ??= new AudioSource(RATE, 1));
  }
  private frameCb: (f: Int16Array) => void = () => {};
  private phoneCb: (m: FromPhone) => void = () => {};
  private goneCb: () => void = () => {};
  private joinedCb: () => void = () => {};
  /** the phone's audio track sids, oldest first; the newest feeds the ear */
  private tracks: string[] = [];
  /** a hello from a sender the SDK did not know yet, and the microphone and the audio behind it */
  private early: FromPhone[] = [];
  private earlyAt = 0;
  private closed = false;
  private joined = false;
  private sending: Promise<void> = Promise.resolve();
  private cur: { cancelled: boolean; done: () => void } | null = null;
  private readonly sealed: SealedEnd | null;
  /** The phone's sound. The library does not end these when the room is left. */
  private readonly readers = new Set<{ cancel(): Promise<void> }>();
  private local: LocalAudioTrack | undefined;
  private asking: ReturnType<typeof setInterval> | undefined;
  private leaving: ReturnType<typeof setTimeout> | undefined;
  /** when somebody last opened the envelope */
  private openedAt = 0;

  /**
   * `token` is called on every join attempt, so a retry never reuses an old token. `pairKey`: by a relay, so
   * everything is sealed with it. `lk` is a test seam.
   */
  constructor(private readonly o: { url: string; token: () => Promise<string>; pairKey?: Uint8Array; lk?: LkRoomLike }) {
    this.room = o.lk ?? (new LkRoom() as unknown as LkRoomLike);
    this.sealed = o.pairKey ? new SealedEnd({ key: o.pairKey, side: "computer" }) : null;
    this.register();
  }

  /** What the phone's token says of itself. Undefined while the SDK does not know the phone. */
  get phoneMetadata(): string | undefined {
    return this.room.remoteParticipants.get(PHONE)?.metadata;
  }

  /** The phone is there: by a relay, only once it has shown that it has the pair key. */
  get phoneHere(): boolean {
    return this.sealed ? this.sealed.open : this.room.remoteParticipants.has(PHONE);
  }

  /** The SDK gave up on the connection (it has already retried). */
  onLost(cb: () => void): void {
    this.lostCb = cb;
  }

  onFrame(cb: (frame48k: Int16Array) => void): void {
    this.frameCb = cb;
  }
  onPhone(cb: (m: FromPhone) => void): void {
    this.phoneCb = cb;
  }
  /**
   * The phone is in the room. Its first data messages can arrive before the SDK
   * knows who sent them, and are then dropped (the greeting waits for this), so
   * this is the dependable moment to bring it up to date. By a relay it is the
   * moment the envelope opens.
   */
  onPhoneJoined(cb: () => void): void {
    this.joinedCb = cb;
  }

  /** The phone left, or its audio track went away. */
  onPhoneGone(cb: () => void): void {
    this.goneCb = cb;
  }

  readonly speaker: Speaker = {
    play: async (pcm) => {
      this.cancel();
      let done!: () => void;
      const ended = new Promise<void>((r) => (done = r));
      const mine = { cancelled: false, done };
      this.cur = mine;
      try {
        for (let at = 0; at < pcm.length && !mine.cancelled; at += FRAME) {
          const data = new Int16Array(FRAME);
          data.set(pcm.subarray(at, at + FRAME));
          await this.source.captureFrame(new AudioFrame(data, RATE, 1, FRAME));
        }
        if (!mine.cancelled) await Promise.race([this.source.waitForPlayout(), ended]);
      } catch (e) {
        if (!mine.cancelled) console.error(`voice: playback failed: ${(e as Error).message}`);
      } finally {
        if (this.cur === mine) this.cur = null;
      }
    },
    stop: () => this.cancel(),
  };

  /** Barge-in: drop what is queued in the source and end the clip in flight. */
  private cancel(): void {
    const c = this.cur;
    this.cur = null;
    if (c) {
      c.cancelled = true;
      c.done();
    }
    try {
      this.source.clearQueue();
    } catch {}
  }

  readonly phone: PhonePort = {
    send: (m: ToPhone) => {
      let payload: Uint8Array | null;
      try {
        const text = encodePhone(m);
        payload = this.sealed ? this.sealed.seal(text) : new TextEncoder().encode(text);
      } catch (e) {
        return void console.error(`voice: not sending to phone: ${(e as Error).message}`);
      }
      this.send(payload);
    },
  };

  private send(payload: Uint8Array | null | undefined): void {
    const lp = this.room.localParticipant;
    if (!payload || !lp || this.closed) return;
    this.sending = this.sending
      .then(() => lp.publishData(payload, { reliable: true }))
      .catch((e) => {
        if (!this.closed) console.error(`voice: phone send failed: ${(e as Error).message}`);
      });
  }

  /** Join the room, retrying while LiveKit is still coming up (up to `deadlineMs`). */
  async join(deadlineMs = 60_000): Promise<void> {
    const until = Date.now() + deadlineMs;
    for (let wait = 500; ; wait = Math.min(wait * 2, 5000)) {
      try {
        await this.connect();
        this.joined = true;
        return;
      } catch (e) {
        if (Date.now() + wait >= until) throw e;
        console.error(`voice: waiting for livekit at ${this.o.url}: ${(e as Error).message}`);
        await Bun.sleep(wait);
      }
    }
  }

  /** Handlers go on once, here: a retried connect() must not add them again. */
  private register(): void {
    const r = this.room;
    r.on(RoomEvent.DataReceived, (payload: Uint8Array, p?: RemoteParticipant) => {
      // whoever it seems to be from: the envelope decides, and the SDK does not know at first
      if (this.sealed) return this.unseal(this.sealed, payload);
      if (p && p.identity !== PHONE) return;
      const m = this.decoded(new TextDecoder().decode(payload));
      if (!m) return;
      if (p) return this.phoneCb(m);
      // it cannot be lost: it says which messages the phone understands
      if (m.t === "hello") {
        this.early = [m];
        this.earlyAt = Date.now();
      }
      // without these the voice stays deaf, or reads aloud when it should not. Nothing with words is kept
      else if (this.early.length && (m.t === "mic" || m.t === "audio")) this.early.push(m);
    });
    r.on(RoomEvent.TrackSubscribed, (t: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (p.identity === PHONE) this.pump(t, pub);
    });
    r.on(RoomEvent.TrackUnsubscribed, (t: RemoteTrack, _pub: unknown, p: RemoteParticipant) => {
      if (p.identity !== PHONE || t.kind !== TrackKind.KIND_AUDIO) return;
      this.tracks = this.tracks.filter((s) => s !== t.sid);
      if (this.tracks.length === 0) this.goneCb();
    });
    r.on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
      if (p.identity !== PHONE) return;
      // anybody can take the name: it has yet to open the envelope, or did so already
      if (this.sealed) return;
      this.joinedCb();
      const early = this.early.splice(0);
      // what is older was said by a phone that left again: this one says itself whether it is muted
      if (Date.now() - this.earlyAt > KNOWN_MS) early.splice(1);
      for (const m of early) this.phoneCb(m);
    });
    r.on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
      if (p.identity !== PHONE) return;
      this.tracks = [];
      if (!this.sealed) return this.goneCb();
      clearTimeout(this.leaving);
      const left = Date.now();
      const gone = (last: boolean) => {
        // another phone than the one that left
        if (this.openedAt > left - LEFT_MS && this.room.remoteParticipants.has(PHONE)) return;
        if (this.openedAt > left && !last) return void (this.leaving = setTimeout(gone, KNOWN_MS, true));
        this.sealed!.close();
        this.goneCb();
      };
      this.leaving = setTimeout(gone, LEFT_MS, false);
    });
    r.on(RoomEvent.Disconnected, () => {
      if (this.joined && !this.closed) this.lostCb();
    });
  }

  private decoded(text: string): FromPhone | null {
    try {
      return decodeFromPhone(text);
    } catch (e) {
      console.error(`voice: dropped a malformed phone message: ${(e as Error).message}`);
      return null;
    }
  }

  private unseal(sealed: SealedEnd, packet: Uint8Array): void {
    const before = sealed.open;
    const { reply, opened, text } = sealed.receive(packet);
    this.send(reply);
    if (opened) {
      this.openedAt = Date.now();
      // it is there anew, without having left: what it was saying will never end
      if (before) this.goneCb();
      const { phone, computer } = sealed.sound!;
      const own = this.room.localParticipant?.identity;
      setSoundKeys(this.room, { [PHONE]: phone, ...(own !== undefined && { [own]: computer }) });
      this.joinedCb();
    }
    const m = text === undefined ? null : this.decoded(text);
    if (m) this.phoneCb(m);
  }

  private async connect(): Promise<void> {
    const r = this.room;
    await r.connect(this.o.url, await this.o.token(), { autoSubscribe: true, dynacast: false, ...(this.sealed && { e2ee: SOUND }) });
    if (this.sealed) {
      const { sealed } = this;
      this.send(sealed.ask());
      this.asking = setInterval(() => this.send(sealed.ask()), ASK_MS);
    }
    // a phone that was in the room first never fires the events above
    for (const p of r.remoteParticipants.values()) {
      if (p.identity !== PHONE) continue;
      if (!this.sealed) this.joinedCb();
      for (const pub of p.trackPublications.values()) if (pub.track) this.pump(pub.track as RemoteTrack, pub as RemoteTrackPublication);
    }
    const lp = r.localParticipant;
    if (!lp) return;
    const track = (this.local = LocalAudioTrack.createAudioTrack("voice", this.source));
    const options = new TrackPublishOptions();
    options.source = TrackSource.SOURCE_MICROPHONE;
    await lp.publishTrack(track, options);
  }

  /** One track feeds the ear: the newest. An older one stays subscribed and its frames are dropped. */
  private pump(track: RemoteTrack, pub: RemoteTrackPublication): void {
    if (track.kind !== TrackKind.KIND_AUDIO) return;
    if (this.sealed && !isEncrypted(this.room, pub, PHONE)) return void console.error("voice: not listening to a track that isn't encrypted");
    const sid = track.sid ?? `t${this.tracks.length}`;
    if (this.tracks.includes(sid)) return;
    this.tracks.push(sid);
    const reader = new AudioStream(track, { sampleRate: RATE, numChannels: 1 }).getReader();
    this.readers.add(reader);
    const listening = () => !this.closed && this.tracks.at(-1) === sid && (!this.sealed || this.sealed.open);
    const line = new Line();
    const hear = (f: Int16Array) => listening() && !line.dead && this.frameCb(f);
    const held = this.sealed && new UnsealedSound(hear);
    void this.look(line, held, track, pub, reader);
    void (async () => {
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        if (this.closed) return;
        if (!listening()) continue;
        const { data } = next.value;
        const frame = new Int16Array(data.buffer, data.byteOffset, data.length);
        if (held) held.add(frame);
        else hear(frame);
      }
    })().catch((e) => console.error(`voice: audio stream ended: ${(e as Error).message}`)).finally(() => this.readers.delete(reader));
  }

  /** For as long as a track is read: does its sound come from the phone, and by a relay, was it decrypted all along? */
  private async look(line: Line, held: UnsealedSound | null, track: RemoteTrack, pub: RemoteTrackPublication, reader: { cancel(): Promise<void> }): Promise<void> {
    const count = async () => {
      const now = await counted(track).catch(() => null);
      line.tell(now);
      return now;
    };
    for (let without = 0; !this.closed && this.readers.has(reader); await Bun.sleep(LOOK_MS)) {
      if (!held) {
        await count();
        continue;
      }
      const known = await held.look(async () => (isEncrypted(this.room, pub, PHONE) ? count() : null));
      without = known ? 0 : without + 1;
      if (without === DEAF) console.error("voice: can't tell whether the phone's sound was encrypted, so it isn't listened to");
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.asking);
    clearTimeout(this.leaving);
    this.sealed?.close();
    this.cancel();
    await this.room.disconnect();
    // by a relay there is a new room for each visit of the phone: nothing of this one may stay behind
    for (const r of this.readers) await r.cancel().catch(() => {});
    await this.local?.close(false);
    await this.sourceInst?.close();
  }
}
