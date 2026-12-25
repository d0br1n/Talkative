#!/usr/bin/env bun
// Portions adapted from crsmithdev/sidetone, Copyright (c) 2026 Chris Smith, MIT License.
//
// A phone, without the phone. It pairs the way the app does, joins the room as
// `phone`, plays WAV files into it as its microphone, and reports what comes
// back: the voice's audio and the phone-protocol messages.
//
//   bun scripts/fake-phone.ts --pair http://127.0.0.1:7890 --code "amber cedar tide" \
//     --say tests/fixtures/sentence.wav [--say more.wav] [--text "typed turn"] [--text "another"] \
//     [--setup '{"voice":"kokoro"}'] [--protocol 2] [--decide allow|deny|none | --approve] [--wait <seconds>]
//
// By a relay, `--relay <link>` takes the place of `--pair` and `--code`: the link in the QR code, which `talkative code`
// prints while `talkative pair` shows it. Everything is then sealed as in the app. With `--grant <file>` it keeps what
// it was given there (keys!), and without a link or a code it comes back with that, as an app that was closed does.
//
// Each WAV is played as 48 kHz 20 ms frames in real time, followed by 2 s of
// silence; like a real phone's, the microphone sends silence whenever no WAV
// plays. A later WAV waits for the voice to start answering the one before
// it (up to 15 s), so a second WAV lands during the reply: that is a barge-in.
// `--text` sends a typed turn after the WAVs. A later one waits until the one
// before it is over: the agent is not thinking and the voice has gone quiet. So
// a script can switch sessions: --text "switch to login" --text "run the tests".
// `--setup` changes settings of the computer: each is sent as it is, one right after the other, as soon as the
// computer has sent its own. The WAVs begin at once, so the first is spoken while they are being changed; the typed
// turns wait for the answers. `{}` changes nothing and is answered too.
// `--protocol` is what it says it speaks (default: the newest).
// `--decide` answers every approval; `--approve` is `--decide allow`.
// `--wait` is how long to keep listening after the last action (default 8 s).
//
// Output is one JSON line per event, `{event, t, ...}`, where t is seconds
// since the end of the utterance just played (or the typed turn just sent).
// Events: joined, opened (by a relay: the computer is there, `after` so many seconds), move, moved (it came by another
// way), ignored (sound of somebody else in the relay's room), token (a new one for the room), played, said, unfinished (a typed turn that took too long to wait
// for), heard, firstAudio, sentence, speaking, status, settings, sessions, narration, approval,
// decide, approvalDone, error, setup (the computer's settings; with `id`, the answer to a `--setup`, numbered from 1),
// change (one was sent), unanswered (one that was not answered), and at the end lastAudio: `last` is
// when loud audio last arrived and `loudMs` how much arrived, both since the
// last utterance ended.
import {
  AudioFrame, AudioSource, AudioStream, dispose, LocalAudioTrack, Room, RoomEvent,
  TrackKind, TrackPublishOptions, TrackSource, type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication,
} from "@livekit/rtc-node";
import { readFileSync, writeFileSync } from "node:fs";
import { flag } from "../src/cli";
import { decodeToPhone, encodePhone, PHONE_PROTOCOL, type FromPhone, type ToPhone } from "../src/shared/phone";
import type { LkRoomLike } from "../src/voice/room";
import { isEncrypted, SOUND } from "../src/voice/sound-keys";
import { pairByRelay, SealedPhone } from "./sealed-phone";

const RATE = 48_000;
const FRAME = RATE / 50; // 20 ms
const SILENCE_AFTER_MS = 2000;
/** an incoming sample louder than this is the voice talking, not codec noise */
const LOUD = 800;
/** A typed turn is over once nothing came from the voice for this long: more than it takes to make a sentence. */
const QUIET_MS = 2500;
const TURN_LIMIT_MS = 120_000;

const USAGE =
  "usage: bun scripts/fake-phone.ts (--pair <http://host:7890> --code <words> | --relay <link> | --grant <file>) [--say <wav> ...] " +
  "[--text <typed> ...] [--setup <json> ...] [--protocol <n>] [--decide allow|deny|none | --approve] [--wait <seconds>]";

function all(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== `--${name}`) continue;
    const v = args[i + 1];
    if (!v || v.startsWith("--")) throw new Error(`--${name} needs a value`);
    out.push(v);
  }
  return out;
}

const args = process.argv.slice(2);
let pair: string | undefined, code: string | undefined, link: string | undefined, keep: string | undefined, says: string[], texts: string[], setups: object[], protocol: number, decide: string, waitS: number;
try {
  pair = flag(args, "pair");
  code = flag(args, "code");
  link = flag(args, "relay");
  keep = flag(args, "grant");
  says = all(args, "say");
  texts = all(args, "text");
  setups = all(args, "setup").map((s) => JSON.parse(s));
  protocol = Number(flag(args, "protocol") ?? PHONE_PROTOCOL);
  const approve = args.includes("--approve");
  decide = flag(args, "decide") ?? (approve ? "allow" : "none");
  if (approve && decide !== "allow") throw new Error("--approve and --decide disagree");
  waitS = Number(flag(args, "wait") ?? 8);
} catch (e) {
  console.error(`${(e as Error).message}\n${USAGE}`);
  process.exit(2);
}
if (!(pair && code) && !link && !keep || (!says.length && !texts.length && !setups.length && !keep && !flag(args, "protocol")) || !(protocol >= 1) || !["allow", "deny", "none"].includes(decide) || !(waitS >= 0)) {
  console.error(USAGE);
  process.exit(2);
}

/** Decode any WAV to 48 kHz mono Int16 with ffmpeg. */
async function load(path: string): Promise<Int16Array> {
  const p = Bun.spawn(["ffmpeg", "-v", "error", "-i", path, "-f", "s16le", "-ac", "1", "-ar", String(RATE), "-"], {
    stdout: "pipe", stderr: "pipe",
  });
  const [bytes, err, status] = await Promise.all([
    new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited,
  ]);
  if (status !== 0) throw new Error(`ffmpeg could not read ${path}: ${err.trim()}`);
  return new Int16Array(bytes.slice(0, bytes.byteLength - (bytes.byteLength % 2)));
}

const clips = await Promise.all(says.map(load));

// ---- events ----

/** the end of the utterance just played; t is measured from here */
let mark = performance.now();
let firstAudioSeen = false;
let lastLoud = 0;
let loudMsSinceMark = 0;
let firstAudio = Promise.withResolvers<void>();
let thinking = false;
/** when the last message from the voice came */
let lastMessage = 0;
/** approvals already answered: a card is sent again when the phone says hello */
const decided = new Set<string>();
/** the changes that were sent and not answered, and the computer's settings, once they came */
const unanswered = new Set<string>();
const settings = Promise.withResolvers<void>();
/** the voice's first status: it has seen us join */
const greeted = Promise.withResolvers<void>();

function emit(event: string, fields: Record<string, unknown> = {}, at = performance.now()): void {
  console.log(JSON.stringify({ event, t: Number(((at - mark) / 1000).toFixed(3)), ...fields }));
}

function newMark(): void {
  mark = performance.now();
  firstAudioSeen = false;
  loudMsSinceMark = 0;
  firstAudio = Promise.withResolvers<void>();
}

// ---- pairing ----

/** What the computer gave this phone. `key`, in base64: it comes by a relay. */
interface Pairing { address: string; token: string; key?: string }

async function paired(): Promise<Pairing> {
  if (link) {
    const { address, token, key } = await pairByRelay(link);
    return { address, token, key: Buffer.from(key).toString("base64") };
  }
  if (!pair) return JSON.parse(readFileSync(keep!, "utf8"));
  const res = await fetch(`${pair.replace(/\/$/, "")}/pair`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const { url, token } = (await res.json()) as { url: string; token: string };
  return { address: url, token };
}
const remember = (p: Pairing) => {
  if (keep) writeFileSync(keep, JSON.stringify(p), { mode: 0o600 });
};
const first = await paired().catch((e) => {
  console.error(`fake-phone: pairing failed: ${(e as Error).message}`);
  process.exit(1);
});
remember(first);

// ---- the room ----

/** One way to the computer. While it moves to another one, the phone has two. */
interface Line { room: Room; source: AudioSource; pairing: Pairing; say(m: FromPhone): Promise<void>; close(): Promise<void> }

async function join(pairing: Pairing): Promise<Line> {
  const room = new Room();
  const source = new AudioSource(RATE, 1);
  const began = performance.now();
  const hello = () => void line.say({ t: "hello", protocol });
  const heard = (text: string) => {
    let m;
    try {
      m = decodeToPhone(text);
    } catch (e) {
      return void console.error(`fake-phone: bad message: ${(e as Error).message}`);
    }
    onMessage(m, line);
  };
  const sealed = pairing.key === undefined ? null : new SealedPhone(room, Buffer.from(pairing.key, "base64"), {
    text: heard,
    open: () => {
      emit("opened", { after: Number(((performance.now() - began) / 1000).toFixed(3)) });
      hello();
    },
  });
  const line: Line = {
    room, source, pairing,
    say: async (m) => {
      const text = encodePhone(m);
      if (sealed) return sealed.say(text) ? undefined : console.error(`fake-phone: not sent, the computer is not there: ${m.t}`);
      await room.localParticipant?.publishData(new TextEncoder().encode(text), { reliable: true })
        .catch((e) => console.error(`fake-phone: send failed: ${(e as Error).message}`));
    },
    close: async () => {
      sealed?.stop();
      await room.disconnect();
    },
  };
  if (!sealed) room.on(RoomEvent.DataReceived, (payload: Uint8Array) => heard(new TextDecoder().decode(payload)));
  const from = (p: RemoteParticipant, pub: RemoteTrackPublication, track: RemoteTrack) => {
    // by a relay, others can be in the room
    if (sealed && !(p.identity.startsWith("voice-") && isEncrypted(room as unknown as LkRoomLike, pub, p.identity))) return emit("ignored", { identity: p.identity });
    listen(track);
  };
  room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => from(p, pub, track));
  await room.connect(pairing.address, pairing.token, { autoSubscribe: true, dynacast: false, ...(sealed && { e2ee: SOUND }) });
  for (const p of room.remoteParticipants.values()) {
    for (const pub of p.trackPublications.values()) if (pub.track) from(p, pub as RemoteTrackPublication, pub.track as RemoteTrack);
  }
  const track = LocalAudioTrack.createAudioTrack("mic", source);
  const options = new TrackPublishOptions();
  options.source = TrackSource.SOURCE_MICROPHONE;
  await room.localParticipant!.publishTrack(track, options);
  if (sealed) sealed.start();
  else hello();
  return line;
}

/** The computer offers another way: be there too, and stay there once it says that it is the one in use. */
async function move(m: Extract<ToPhone, { t: "move" }>): Promise<void> {
  emit("move", { id: m.id, to: m.to });
  // as a phone that cannot get there: tests of the way back
  if (process.env.FAKE_PHONE_STAYS) return;
  try {
    coming = await join({ address: m.address, token: m.token, ...(m.key !== undefined && { key: m.key }) });
    settle(m.id);
  } catch (e) {
    console.error(`fake-phone: could not go there: ${(e as Error).message}`);
  }
}
let current: Line;
let coming: Line | null = null;
/** On which line each `setup` was answered. */
const answers = new Map<string, Line>();

/** The answer is the last word: when it came on the new way that is the one in use, and else nothing has changed. */
function settle(id: string): void {
  const on = answers.get(id);
  if (!coming || !on) return;
  const [stay, leave] = on === coming ? [coming, current] : [current, coming];
  if (stay !== current) emit("moved");
  current = stay;
  coming = null;
  remember(stay.pairing);
  void leave.close();
}

function onMessage(m: ToPhone, line: Line): void {
  lastMessage = performance.now();
  switch (m.t) {
    case "heard": return emit("heard", { text: m.text });
    case "sentence": return emit("sentence", { turnId: m.turnId, index: m.index, text: m.text });
    case "speaking": return emit("speaking", { turnId: m.turnId, index: m.index });
    case "status":
      greeted.resolve();
      thinking = m.thinking;
      return emit("status", { agent: m.agent, thinking: m.thinking, jobs: m.jobs, audio: m.audio });
    case "sessions":
      return emit("sessions", {
        focus: m.sessions.find((s) => s.id === m.focus)?.title ?? m.focus,
        sessions: m.sessions.map(({ id, title, project, harness, state }) => ({ id, title, project, harness, state })),
      });
    case "settings": {
      const { t: _, ...values } = m;
      return emit("settings", values);
    }
    case "move":
      return void move(m);
    case "token":
      line.pairing.token = m.token;
      remember(line.pairing);
      return emit("token");
    case "setup": {
      const { t: _, ...values } = m;
      if (m.id !== undefined) {
        answers.set(m.id, line);
        settle(m.id);
      }
      if (m.id !== undefined) unanswered.delete(m.id);
      settings.resolve();
      return emit("setup", values);
    }
    case "error": return emit("error", { text: m.text });
    case "narration": return emit("narration", { text: m.text });
    case "approvalDone": return emit("approvalDone", { id: m.id, allow: m.allow, by: m.by });
    case "approval":
      emit("approval", { id: m.id, session: m.session, tool: m.tool, summary: m.summary, expiresAt: m.expiresAt });
      if (decide !== "none" && !decided.has(m.id)) {
        decided.add(m.id);
        void line.say({ t: "decide", id: m.id, allow: decide === "allow" });
        emit("decide", { id: m.id, allow: decide === "allow" });
      }
      return;
  }
}

const listened = new Set<string>();
function listen(track: RemoteTrack): void {
  if (track.kind !== TrackKind.KIND_AUDIO) return;
  const sid = track.sid ?? String(listened.size);
  if (listened.has(sid)) return;
  listened.add(sid);
  void (async () => {
    for await (const frame of new AudioStream(track, { sampleRate: RATE, numChannels: 1 })) {
      let loud = false;
      for (const s of frame.data) if (s > LOUD || s < -LOUD) { loud = true; break; }
      if (!loud) continue;
      const now = performance.now();
      lastLoud = now;
      loudMsSinceMark += (frame.samplesPerChannel / RATE) * 1000;
      if (!firstAudioSeen) {
        firstAudioSeen = true;
        emit("firstAudio", {}, now);
        firstAudio.resolve();
      }
    }
  })().catch((e) => console.error(`fake-phone: audio stream ended: ${(e as Error).message}`));
}

let closing = false;
async function close(code: number): Promise<never> {
  if (!closing) {
    closing = true;
    try { await Promise.all([current.close(), coming?.close()]); } catch {}
    try { await dispose(); } catch {}
  }
  process.exit(code);
}
process.on("SIGTERM", () => void close(0));
process.on("SIGINT", () => void close(0));

current = await join(first);
const send = (m: FromPhone) => current.say(m);
newMark();
emit("joined", { room: current.room.name });

/**
 * The microphone: like a real phone's, it never stops sending. A frame of the
 * clip being played, or silence. Paced by the wall clock, 20 ms a frame.
 */
interface Clip { pcm: Int16Array; at: number; ended: () => void }
let clip = null as Clip | null;
void (async () => {
  const start = performance.now();
  for (let n = 0; !closing; n++) {
    const ahead = start + n * 20 - performance.now();
    if (ahead > 0) await Bun.sleep(ahead);
    const data = new Int16Array(FRAME);
    const c = clip;
    if (c) {
      data.set(c.pcm.subarray(c.at, c.at + FRAME));
      c.at += FRAME;
      if (c.at >= c.pcm.length) {
        clip = null;
        c.ended();
      }
    }
    try {
      await (coming ?? current).source.captureFrame(new AudioFrame(data, RATE, 1, FRAME));
    } catch (e) {
      if (!closing) console.error(`fake-phone: mic failed: ${(e as Error).message}`);
      return;
    }
  }
})();

/** Play one clip, then let 2 s of silence go out after it. */
async function play(pcm: Int16Array): Promise<void> {
  await new Promise<void>((ended) => (clip = { pcm, at: 0, ended }));
  newMark(); // the last frame of the clip went out: from here, t counts
  await Bun.sleep(SILENCE_AFTER_MS);
}

// anything said before the voice has seen us is lost: wait for its status, then a moment for it to subscribe
const seen = await Promise.race([greeted.promise.then(() => true), Bun.sleep(10_000).then(() => false)]);
if (!seen) console.error("fake-phone: no status from the voice after 10 s; playing anyway");
await Bun.sleep(300);

const answered = async () => {
  for (const until = performance.now() + TURN_LIMIT_MS; unanswered.size && performance.now() < until; ) await Bun.sleep(50);
  for (const id of unanswered) emit("unanswered", { id });
};
if (setups.length) {
  if (!(await Promise.race([settings.promise.then(() => true), Bun.sleep(5_000)]))) console.error("fake-phone: the computer sent no settings after 5 s");
  for (const [i, change] of setups.entries()) {
    const id = String(i + 1);
    unanswered.add(id);
    // as it was given: also what a real phone would never send
    void send({ ...change, t: "setup", id } as FromPhone);
    // the keys of a relay are in here
    emit("change", { id, ...Object.fromEntries(Object.entries(change).map(([k, v]) => [k, /^relay(Key|Secret)$/.test(k) ? "…" : v])) });
  }
}

for (const [i, pcm] of clips.entries()) {
  if (i > 0) {
    // a later clip is a barge-in: it waits for the voice to start answering
    await Promise.race([firstAudio.promise, Bun.sleep(15_000)]);
  }
  await play(pcm);
  emit("played", { file: says[i], seconds: Number((pcm.length / RATE).toFixed(2)) });
}
/** Wait for the typed turn just sent to be over. False when it took too long. */
async function over(): Promise<boolean> {
  const sent = performance.now();
  while (performance.now() - sent < TURN_LIMIT_MS) {
    await Bun.sleep(100);
    if (!thinking && performance.now() - Math.max(sent, lastMessage, lastLoud) >= QUIET_MS) return true;
  }
  return false;
}

await answered();
for (const [i, text] of texts.entries()) {
  if (i > 0 && !(await over())) emit("unfinished", { text: texts[i - 1] });
  await send({ t: "said", text });
  newMark();
  emit("said", { text });
}

await Bun.sleep(waitS * 1000);
emit("lastAudio", { last: lastLoud ? Number(((lastLoud - mark) / 1000).toFixed(3)) : null, loudMs: Math.round(loudMsSinceMark) });
await close(0);
