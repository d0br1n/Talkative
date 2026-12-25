// The iPhone's LiveKit library and the computer's in one room, for a Mac: messages and sound, both ways, with the
// right keys and with wrong ones, by a relay that lies, and with somebody in the room who has no key. Each end is a
// process of its own.
//
//   bun scripts/relay-interop.ts [--server <livekit-server>] [--phone <command>]
//
// The phone is the test in ios/RelayInterop, with the app's own files. The computer is src/voice/room.ts. `--phone`
// puts another program in the phone's place: it is given what it needs in RELAY_INTEROP, and fails when it is not well.
import { AudioFrame, AudioSource, AudioStream, LocalAudioTrack, Room as LkRoom, RoomEvent, TrackKind, TrackPublishOptions, TrackSource, type RemoteParticipant, type RemoteTrack } from "@livekit/rtc-node";
import { Encryption_Type, SignalResponse } from "@livekit/protocol";
import { AccessToken } from "livekit-server-sdk";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flag } from "../src/cli";
import { keyOf, newRelayPairing, ownToken, phoneToken, type Relay, type RelayPairing } from "../src/relay";
import { ComputerPairing } from "../src/shared/pair-exchange";
import { relayPairLink } from "../src/shared/pair-link";
import { newRelayOffer, pairRoom } from "../src/shared/pair-token";
import type { FromPhone } from "../src/shared/phone";
import { RelayProxy } from "../src/voice/relay-proxy";
import { Room } from "../src/voice/room";

/** What each one plays, in hertz: whole waves in ten milliseconds. */
const TONES = { phone: 500, computer: 800, guest: 1300 } as const;
const RATE = 48_000;

/**
 * `open`: all goes well. `shut`: the phone has another pair key. `deaf`: only the keys for sound are wrong. `liar`: the
 * relay tells the phone that no track is encrypted, and LiveKit then encrypts none. `naked`: the same, to a phone that
 * does not guard its microphone. Then it is heard, or this could not tell.
 */
type Expect = "open" | "shut" | "deaf" | "liar" | "naked";
interface Given { expect: Expect; relay: Relay; pairing: RelayPairing }
/** `longest`: of each tone, the most pieces of ten milliseconds in a row, and `first` where it was first heard. */
interface Heard { frames: number; loud: number; tones: Record<string, number>; longest: Record<string, number>; first: Record<string, number> }
interface Result { opened: number; messages: FromPhone[]; heard: Record<string, Heard> }

// ---- sound ----

const wave = (hertz: number, seconds: number): Int16Array => Int16Array.from({ length: RATE * seconds }, (_, i) => 9000 * Math.sin((2 * Math.PI * hertz * i) / RATE));

/** Counts the pieces of ten milliseconds in which one tone is nearly all there is. */
function ear(): Heard & { listen(d: Int16Array): void } {
  const piece = RATE / 100;
  const h: Heard = { frames: 0, loud: 0, tones: {}, longest: {}, first: {} };
  const now: Record<string, number> = {};
  return Object.assign(h, {
    listen(d: Int16Array) {
      for (let at = 0; at + piece <= d.length; at += piece) {
        const s = d.subarray(at, at + piece);
        const energy = s.reduce((sum, x) => sum + x * x, 0);
        h.frames++;
        const loud = energy / piece >= 5e5;
        if (loud) h.loud++;
        for (const [who, hertz] of Object.entries(TONES)) {
          let [re, im] = [0, 0];
          s.forEach((x, i) => {
            const w = (2 * Math.PI * hertz * i) / RATE;
            re += x * Math.cos(w);
            im += x * Math.sin(w);
          });
          now[who] = loud && (2 * (re * re + im * im)) / (piece * energy) > 0.8 ? (now[who] ?? 0) + 1 : 0;
          if (!now[who]) continue;
          h.tones[who] = (h.tones[who] ?? 0) + 1;
          h.longest[who] = Math.max(h.longest[who] ?? 0, now[who]);
          h.first[who] ??= h.frames;
        }
      }
    },
  });
}

/** To the process that started this one. The library writes lines of its own. */
const tell = (what: string) => Bun.write(Bun.stdout, `${MARK}${what}\n`);
const MARK = "interop: ";

/** Until the orchestrator has seen enough. */
const over = async (): Promise<void> => {
  for await (const _ of Bun.stdin.stream()) break;
};

async function report(r: Result): Promise<never> {
  await tell(JSON.stringify(r));
  process.exit(0);
}

// ---- the others in the room ----

/** Lets the phone pair with a link first, unless it has a wrong key. Then it is in the room, as the voice side is. */
async function computer({ expect, relay, pairing }: Given): Promise<never> {
  if (expect === "open" || expect === "deaf") await pairOnce(relay, pairing);
  const r: Result = { opened: 0, messages: [], heard: { phone: ear() } };
  const proxy = new RelayProxy({ address: relay.address });
  proxy.start();
  const room = new Room({ url: proxy.address, token: () => ownToken(relay, pairing.room), pairKey: keyOf(pairing) });
  // from the start: a right one, even for a moment, would let sound through
  if (expect === "deaf") Object.defineProperty((room as unknown as { sealed: object }).sealed, "sound", { get: () => ({ phone: "wrong", computer: "wrong" }) });
  room.onFrame((f) => (r.heard.phone as ReturnType<typeof ear>).listen(f));
  room.onPhone((m) => r.messages.push(m));
  room.onPhoneJoined(() => {
    r.opened++;
    room.phone.send({ t: "narration", text: "from the computer" });
    void room.speaker.play(wave(TONES.computer, 60));
  });
  await room.join(20_000);
  await over();
  return report(r);
}

async function pairOnce(relay: Relay, pairing: RelayPairing): Promise<void> {
  const offer = newRelayOffer(relay);
  const end = new ComputerPairing({
    secret: offer.secret, expires: offer.expires * 60_000,
    grant: { address: relay.address, room: pairing.room, token: await phoneToken(relay, pairing.room), key: keyOf(pairing) },
  });
  const room = new LkRoom();
  const paired = Promise.withResolvers<void>();
  room.on(RoomEvent.DataReceived, (packet: Uint8Array) => {
    const r = end.receive(packet);
    if (r.reply) void room.localParticipant!.publishData(r.reply, { reliable: true });
    if (r.paired) paired.resolve();
    if (r.refused) paired.reject(new Error("the phone was refused"));
  });
  await room.connect(relay.address, await ownToken(relay, pairRoom(offer.secret)), { autoSubscribe: false, dynacast: false });
  await tell(relayPairLink(offer));
  await paired.promise;
}

/** Has a token and no key, and calls itself the voice side. It listens from the start, and speaks and writes too. */
async function guest({ relay, pairing }: Given): Promise<never> {
  const r: Result = { opened: 0, messages: [], heard: {} };
  const token = new AccessToken(relay.apiKey, relay.apiSecret, { identity: "voice-guest", ttl: "1h" });
  token.addGrant({ roomJoin: true, room: pairing.room, canPublish: true, canSubscribe: true, canPublishData: true });
  const room = new LkRoom();
  room.on(RoomEvent.TrackSubscribed, (t: RemoteTrack, _p: unknown, from: RemoteParticipant) => {
    if (t.kind !== TrackKind.KIND_AUDIO) return;
    const who = from.identity === "phone" ? "phone" : "computer";
    const e = (r.heard[who] ??= ear()) as ReturnType<typeof ear>;
    void (async () => {
      for await (const f of new AudioStream(t, { sampleRate: RATE, numChannels: 1 })) e.listen(new Int16Array(f.data.buffer, f.data.byteOffset, f.data.length));
    })();
  });
  await room.connect(relay.address, await token.toJwt(), { autoSubscribe: true, dynacast: false });
  setInterval(() => void room.localParticipant!.publishData(new TextEncoder().encode('{"t":"narration","text":"from the guest"}'), { reliable: true }).catch(() => {}), 500);
  const source = new AudioSource(RATE, 1);
  const options = new TrackPublishOptions();
  options.source = TrackSource.SOURCE_MICROPHONE;
  await room.localParticipant!.publishTrack(LocalAudioTrack.createAudioTrack("voice", source), options);
  void (async () => {
    const second = wave(TONES.guest, 1);
    for (;;) for (let at = 0; at < RATE; at += 480) await source.captureFrame(new AudioFrame(second.slice(at, at + 480), RATE, 1, 480));
  })();
  await tell("ready");
  await over();
  return report(r);
}

/** Stands before the relay, for the phone only, and tells it that nothing is encrypted. */
function liar(relay: Relay): { address: string; stop(): void } {
  type Passed = { up: WebSocket; early: Uint8Array[]; down?: Bun.ServerWebSocket<Passed> };
  const lie = (message: Uint8Array): Uint8Array => {
    const m = SignalResponse.fromBinary(message);
    const { case: kind, value } = m.message;
    const who = kind === "join" ? [value.participant, ...value.otherParticipants] : kind === "update" ? value.participants : [];
    for (const t of [...who.flatMap((p) => p?.tracks ?? []), ...(kind === "trackPublished" ? [value.track] : [])]) if (t) t.encryption = Encryption_Type.NONE;
    return m.toBinary();
  };
  const server = Bun.serve<Passed>({
    hostname: "127.0.0.1", port: 0,
    async fetch(req, s) {
      const { pathname, search } = new URL(req.url);
      const headers = { authorization: req.headers.get("authorization") ?? "" };
      const to = `${relay.address}${pathname}${search}`;
      if (!req.headers.has("upgrade")) return fetch(to.replace(/^ws/, "http"), { headers });
      const up = new WebSocket(to, { headers } as unknown as string[]);
      up.binaryType = "arraybuffer";
      const data: Passed = { up, early: [] };
      up.onmessage = ({ data: m }) => {
        const bytes = lie(new Uint8Array(m as ArrayBuffer));
        if (data.down) data.down.send(bytes);
        else data.early.push(bytes);
      };
      up.onclose = () => data.down?.close();
      await new Promise((done) => (up.onopen = up.onerror = done));
      return s.upgrade(req, { data }) ? undefined : new Response("expected a websocket", { status: 400 });
    },
    websocket: {
      open(down) {
        down.data.down = down;
        for (const m of down.data.early.splice(0)) down.send(m);
      },
      message: (down, m) => void down.data.up.send(m),
      close: (down) => down.data.up.close(),
    },
  });
  return { address: `ws://127.0.0.1:${server.port}`, stop: () => void server.stop(true) };
}

// ---- one round ----

/** What is encrypted sounds like noise, and noise is a tone now and then: for a piece or two, never for longer. */
const clear = (h: Heard | undefined, who: keyof typeof TONES): boolean => (h?.longest[who] ?? 0) > 2;

/** A process of this script, whose output is read a line at a time. */
function start(role: "computer" | "guest", given: Given) {
  const p = Bun.spawn([process.execPath, import.meta.path, role], { env: { ...process.env, RELAY_INTEROP: JSON.stringify(given) }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const reader = p.stdout.getReader();
  let text = "";
  const line = async (): Promise<string> => {
    for (;;) {
      const at = text.indexOf("\n");
      if (at >= 0) {
        const first = text.slice(0, at);
        text = text.slice(at + 1);
        if (first.startsWith(MARK)) return first.slice(MARK.length);
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error(`the ${role} ended without a word`);
      text += new TextDecoder().decode(value);
    }
  };
  return {
    line,
    result: async (): Promise<Result> => {
      p.stdin.write("\n");
      p.stdin.end();
      return JSON.parse(await line());
    },
    stop: () => p.kill("SIGKILL"),
  };
}

async function round(expect: Expect, relay: Relay, phone: string[]): Promise<string[]> {
  const pairing = newRelayPairing();
  const lying = expect === "liar" || expect === "naked" ? liar(relay) : null;
  const given: Given = { expect, relay, pairing };
  const listener = start("guest", given);
  const voice = start("computer", given);
  try {
    await listener.line();
    const its = expect === "open" || expect === "deaf"
      ? { expect, link: await voice.line() }
      : { expect, address: lying?.address ?? relay.address, token: await phoneToken(relay, pairing.room), key: (lying ? pairing : newRelayPairing()).key };
    const code = await Bun.spawn(phone, { env: { ...process.env, RELAY_INTEROP: JSON.stringify(its) }, stdout: "inherit", stderr: "inherit" }).exited;
    const [there, here] = [await voice.result(), await listener.result()];
    console.log(`${expect}: the computer ${JSON.stringify(there)}\n${expect}: the guest ${JSON.stringify(here)}`);
    const heard = there.heard.phone!.tones.phone ?? 0;
    const said = there.messages.some((m) => m.t === "said" && m.text === "from the phone");
    const checks: [boolean, string][] = [
      [code === 0, "the phone's own checks failed"],
      [expect === "shut" ? there.opened === 0 && !there.messages.length : there.opened > 0 && said, expect === "shut" ? "a wrong pair key opened the envelope" : "the phone's message did not arrive"],
      [expect === "open" ? heard >= 100 : heard === 0, expect === "open" ? `the computer heard the phone for ${heard / 100} s only` : "the computer heard the phone without its key"],
      [!clear(there.heard.phone, "guest"), "the computer heard the guest"],
      // also in the first moment of the phone's track, when the library does not encrypt yet
      [clear(here.heard.phone, "phone") === (expect === "naked"), expect === "naked" ? "the guest did not hear a phone that does not guard its microphone, so the other rounds prove nothing" : "the guest heard the phone"],
      [!clear(here.heard.computer, "computer"), "the guest heard the computer"],
      [(here.heard.phone?.frames ?? 0) > 50, "the guest was not listening to the phone, so it proves nothing"],
    ];
    return checks.filter(([ok]) => !ok).map(([, what]) => `${expect}: ${what}`);
  } finally {
    listener.stop();
    voice.stop();
    lying?.stop();
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const server = flag(args, "server") ?? "livekit-server";
  const phone = flag(args, "phone")?.split(" ") ?? ["swift", "test", "--package-path", new URL("../ios/RelayInterop", import.meta.url).pathname];
  const port = 17_886;
  const relay: Relay = { address: `ws://127.0.0.1:${port}`, apiKey: "interop", apiSecret: randomBytes(32).toString("hex") };
  const dir = mkdtempSync(join(tmpdir(), "relay-interop-"));
  const config = join(dir, "livekit.yaml");
  writeFileSync(config, JSON.stringify({
    port, bind_addresses: ["127.0.0.1"], keys: { [relay.apiKey]: relay.apiSecret }, logging: { level: "warn" },
    rtc: { tcp_port: 0, port_range_start: 52_300, port_range_end: 52_400, node_ip: "127.0.0.1", use_external_ip: false, enable_loopback_candidate: true, ips: { includes: ["127.0.0.1/32"] } },
  }), { mode: 0o600 });
  const answers = () => fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false);
  if (await answers()) throw new Error(`port ${port} is taken`);
  const livekit = Bun.spawn([server, "--config", config], { stdout: "inherit", stderr: "inherit" });
  try {
    for (let i = 0; ; i++) {
      if (await answers()) break;
      if (i === 100) throw new Error("the LiveKit server did not start");
      await Bun.sleep(100);
    }
    const wrong: string[] = [];
    for (const expect of ["open", "deaf", "shut", "liar", "naked"] as const) wrong.push(...(await round(expect, relay, phone)));
    console.log(wrong.length ? `\n${wrong.join("\n")}` : "\nall as it should be");
    return wrong.length ? 1 : 0;
  } finally {
    livekit.kill("SIGKILL"); // a gentler signal waits until everybody has left
    rmSync(dir, { recursive: true });
  }
}

const role = process.argv[2];
if (role === "computer" || role === "guest") {
  const given: Given = JSON.parse(process.env.RELAY_INTEROP!);
  await (role === "computer" ? computer(given) : guest(given));
} else process.exit(await main());
