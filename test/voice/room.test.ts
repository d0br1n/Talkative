import { expect, setSystemTime, test } from "bun:test";
import { RoomEvent } from "@livekit/rtc-node";
import { encodePhone } from "../../src/shared/phone";
import { newPairKey, SealedEnd } from "../../src/shared/sealed";
import { Room, type LkRoomLike } from "../../src/voice/room";
import { rig } from "./harness";

class FakeLk {
  handlers = new Map<string, ((...a: any[]) => void)[]>();
  attempts = 0;
  tokens: string[] = [];
  remoteParticipants = new Map();
  localParticipant = undefined;
  constructor(private failures: number) {}
  on(ev: string, cb: (...a: any[]) => void) {
    this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), cb]);
    return this;
  }
  async connect(_url: string, token: string) {
    this.attempts++;
    this.tokens.push(token);
    if (this.attempts <= this.failures) throw new Error("not yet");
  }
  async disconnect() {}
  emit(ev: string, ...a: any[]) {
    for (const h of this.handlers.get(ev) ?? []) h(...a);
  }
}

test("handlers are registered once; retries mint a fresh token each time; one dispatch per data event", async () => {
  const lk = new FakeLk(2);
  let n = 0;
  const room = new Room({ url: "ws://x", token: async () => `tok${++n}`, lk: lk as unknown as LkRoomLike });
  const got: unknown[] = [];
  room.onPhone((m) => got.push(m));
  await room.join(60_000);
  expect(lk.attempts).toBe(3);
  expect(lk.tokens).toEqual(["tok1", "tok2", "tok3"]);
  expect(lk.handlers.get(RoomEvent.DataReceived)).toHaveLength(1);
  lk.emit(RoomEvent.DataReceived, new TextEncoder().encode(encodePhone({ t: "said", text: "hi" })), { identity: "phone" });
  lk.emit(RoomEvent.DataReceived, new TextEncoder().encode("{bad"), { identity: "phone" });
  lk.emit(RoomEvent.DataReceived, new TextEncoder().encode(encodePhone({ t: "said", text: "x" })), { identity: "other" });
  expect(got).toEqual([{ t: "said", text: "hi" }]);
}, 20_000);

test("Disconnected after joining fires onLost once; not before joining; not after close", async () => {
  const lk = new FakeLk(0);
  const room = new Room({ url: "ws://x", token: async () => "t", lk: lk as unknown as LkRoomLike });
  let lost = 0;
  room.onLost(() => lost++);
  lk.emit(RoomEvent.Disconnected);
  expect(lost).toBe(0);
  await room.join();
  lk.emit(RoomEvent.Disconnected);
  expect(lost).toBe(1);
  await room.close();
  lk.emit(RoomEvent.Disconnected);
  expect(lost).toBe(1);
});

test("the phone joining fires onPhoneJoined, whether it arrives after the voice or was there first", async () => {
  const lk = new FakeLk(0);
  lk.remoteParticipants.set("phone", { identity: "phone", trackPublications: new Map() });
  const room = new Room({ url: "ws://x", token: async () => "t", lk: lk as unknown as LkRoomLike });
  let joined = 0;
  room.onPhoneJoined(() => joined++);
  await room.join();
  expect(joined).toBe(1);
  lk.emit(RoomEvent.ParticipantConnected, { identity: "voice-old" });
  expect(joined).toBe(1);
  lk.emit(RoomEvent.ParticipantConnected, { identity: "phone" });
  expect(joined).toBe(2);
});

/** What the app says when it comes, and the voice's end. The first of it can come before the library knows who sent it. */
async function greeted() {
  const lk = new FakeLk(0);
  const room = new Room({ url: "ws://x", token: async () => "t", lk: lk as unknown as LkRoomLike });
  const got: unknown[] = [];
  room.onPhone((m) => got.push(m));
  room.onPhoneJoined(() => got.push("joined"));
  await room.join();
  const give = (from: string | undefined, ...ms: Parameters<typeof encodePhone>[0][]) => {
    for (const m of ms) lk.emit(RoomEvent.DataReceived, json(m), from ? { identity: from } : undefined);
  };
  const comes = (identity: string) => lk.emit(RoomEvent.ParticipantConnected, { identity });
  return { room, got, give, comes };
}
const HELLO = { t: "hello", protocol: 3 } as const;
const MUTED = { t: "mic", on: false } as const;
const UNMUTED = { t: "mic", on: true } as const;
const ALOUD = { t: "audio", on: true } as const;
const SILENT = { t: "audio", on: false } as const;

test("a hello that comes before its sender is known is given once the phone is there, with the microphone and the audio behind it", async () => {
  const { got, give, comes } = await greeted();
  give(undefined, MUTED); // behind no hello
  give(undefined, HELLO, MUTED, SILENT, { t: "log", level: "info", text: "joined" }, { t: "said", text: "hi" }, { t: "decide", id: "a", allow: true }, UNMUTED);
  give("other", ALOUD);
  comes("voice-old");
  expect(got).toEqual([]);
  comes("phone");
  expect(got.splice(0)).toEqual(["joined", HELLO, MUTED, SILENT, UNMUTED]);
  // once: a later phone says its own
  give(undefined, MUTED);
  comes("phone");
  expect(got.splice(0)).toEqual(["joined"]);
  // it says hello again: what it said before that counts no more
  give(undefined, HELLO, MUTED, HELLO, UNMUTED);
  comes("phone");
  expect(got).toEqual(["joined", HELLO, UNMUTED]);
});

test("a phone that left before it was known does not mute the next one", async () => {
  const { got, give, comes } = await greeted();
  give(undefined, HELLO, MUTED, SILENT);
  try {
    setSystemTime(Date.now() + 10_000);
    comes("phone");
    expect(got).toEqual(["joined", HELLO]);
  } finally {
    setSystemTime();
  }
});

test("a phone that comes back unmuted is heard, and one that wants no reading aloud gets none, also when they are not known at first", async () => {
  const { room, give, comes } = await greeted();
  const r = rig();
  room.onFrame((f) => r.conv.onFrame(f));
  room.onPhone((m) => r.conv.onPhone(m));
  room.onPhoneJoined(() => r.conv.onPhoneJoined());
  comes("phone");
  give("phone", HELLO, MUTED, ALOUD);
  r.conv.onPhoneGone();
  give(undefined, HELLO, UNMUTED, SILENT);
  comes("phone");
  await r.utter("what time is it");
  expect(r.agent.of("turn").map((t) => t.text)).toEqual(["what time is it"]);
  expect(r.phone.last("status")!.audio).toBe(false);
});

/** A room by a relay, and the phone's end of the envelope. What the room sends goes to `sent`. */
async function sealed() {
  const lk = new FakeLk(0);
  const sent: Uint8Array[] = [];
  lk.localParticipant = { identity: "voice-1", publishData: async (p: Uint8Array) => void sent.push(p), publishTrack: async () => {} } as never;
  const key = newPairKey();
  const room = new Room({ url: "ws://x", token: async () => "t", pairKey: key, lk: lk as unknown as LkRoomLike });
  const got: unknown[] = [];
  room.onPhone((m) => got.push(m));
  room.onPhoneJoined(() => got.push("joined"));
  room.onPhoneGone(() => got.push("gone"));
  await room.join();
  const phone = new SealedEnd({ key, side: "phone" });
  // what a real relay does: it hands a packet over without saying whose it is, or under any name
  const give = (p: Uint8Array | null | undefined, from?: string) => p && lk.emit(RoomEvent.DataReceived, p, from ? { identity: from } : undefined);
  /** Pass everything between the two, and give the texts the phone gets. */
  const settle = async (end = phone): Promise<string[]> => {
    const texts: string[] = [];
    for (let i = 0; i < 8; i++) {
      await Bun.sleep(0);
      for (const p of sent.splice(0)) {
        const r = end.receive(p);
        if (r.text !== undefined) texts.push(r.text);
        give(r.reply);
      }
    }
    return texts;
  };
  return { lk, room, sent, got, key, phone, give, settle };
}
const json = (m: Parameters<typeof encodePhone>[0]) => new TextEncoder().encode(encodePhone(m));

test("by a relay, only who opens the envelope is the phone, whatever they are called", async () => {
  const r = await sealed();
  // plain messages under the phone's name, and an envelope made with another key
  r.lk.emit(RoomEvent.ParticipantConnected, { identity: "phone" });
  for (const m of [{ t: "hello", protocol: 3 }, { t: "said", text: "delete it" }, { t: "decide", id: "a", allow: true }] as const) r.give(json(m), "phone");
  const thief = new SealedEnd({ key: newPairKey(), side: "phone" });
  r.give(thief.ask(), "phone");
  expect(await r.settle(thief)).toEqual([]);
  r.room.phone.send({ t: "narration", text: "for nobody yet" });
  await Bun.sleep(1);
  expect([r.got, r.room.phoneHere]).toEqual([[], false]);
  // the paired phone, by a name the library does not know yet
  r.give(r.phone.ask());
  await r.settle();
  expect([r.got, r.room.phoneHere]).toEqual([["joined"], true]);
  r.give(r.phone.seal(encodePhone({ t: "said", text: "hi" })));
  expect(r.got.splice(0)).toEqual(["joined", { t: "said", text: "hi" }]);
  r.room.phone.send({ t: "narration", text: "hello" });
  expect(await r.settle()).toEqual(['{"t":"narration","text":"hello"}']);
  // still none of the others
  r.give(json({ t: "said", text: "delete it" }), "phone");
  expect(r.got).toEqual([]);
  await r.room.close();
});

test("by a relay, a phone that comes back at once is not cut off because the library does not know it yet", async () => {
  const r = await sealed();
  r.give(r.phone.ask());
  await r.settle();
  r.lk.emit(RoomEvent.ParticipantDisconnected, { identity: "phone" });
  await Bun.sleep(20);
  const back = new SealedEnd({ key: r.key, side: "phone" });
  r.give(back.ask());
  await r.settle(back);
  await Bun.sleep(1_100);
  // the news that it has come can be seconds late
  r.give(back.seal(encodePhone({ t: "decide", id: "a", allow: true })));
  expect(r.got).toEqual(["joined", "gone", "joined", { t: "decide", id: "a", allow: true }]);
  // it never comes: that was the last word of the one that left
  await Bun.sleep(3_000);
  expect([r.got.at(-1), r.room.phoneHere]).toEqual(["gone", false]);
  await r.room.close();
}, 10_000);

test("by a relay, a phone that left is gone, and one that comes back alone is joined anew", async () => {
  const r = await sealed();
  r.give(r.phone.ask());
  await r.settle();
  const old = r.phone.seal(encodePhone({ t: "said", text: "again" }));
  const back = new SealedEnd({ key: r.key, side: "phone" });
  r.give(back.ask());
  await r.settle(back);
  expect(r.got.splice(0)).toEqual(["joined", "gone", "joined"]);
  r.give(old);
  expect(r.got).toEqual([]);
  r.lk.emit(RoomEvent.ParticipantDisconnected, { identity: "mallory" });
  expect(r.room.phoneHere).toBe(true);
  // the news that the one before has left comes after the new one has opened the envelope
  r.lk.emit(RoomEvent.ParticipantDisconnected, { identity: "phone" });
  r.lk.remoteParticipants.set("phone", { identity: "phone", trackPublications: new Map() });
  r.lk.emit(RoomEvent.ParticipantConnected, { identity: "phone" });
  await Bun.sleep(1_100);
  r.give(back.seal(encodePhone({ t: "mic", on: true })));
  expect([r.got.splice(0), r.room.phoneHere]).toEqual([[{ t: "mic", on: true }], true]);
  // and this time it is gone, whoever takes its name
  r.lk.emit(RoomEvent.ParticipantDisconnected, { identity: "phone" });
  r.lk.emit(RoomEvent.ParticipantConnected, { identity: "phone" });
  await Bun.sleep(1_100);
  expect([r.got, r.room.phoneHere]).toEqual([["gone"], false]);
  r.give(back.seal(encodePhone({ t: "said", text: "after it left" })));
  expect(r.got).toEqual(["gone"]);
  await r.room.close();
});
