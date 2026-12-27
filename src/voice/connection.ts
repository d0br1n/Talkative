// How the phone reaches this computer: which way is in use, and changing it. The old way stays until the phone has
// come by the new one, so a mistake never locks the owner out. The conversation does not know about any of it.
import { randomBytes } from "node:crypto";
import { existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  clearCode, clearPaired, homeDir, loadConfig, pairRequestPath, setRelay, setRoom, writeCode, writePaired, type Config,
} from "../config";
import {
  asRelay, checkRelay, loadRelay, newRelayPairing, phoneToken, relayPath, saveRelay, WHY, type Relay, type RelayPairing,
} from "../relay";
import type { Connection, FromPhone, ToPhone, Way as WayId, WayInfo } from "../shared/phone";
import type { Keys } from "./livekit";
import type { PhonePort, Speaker } from "./mouth";
import { roomToken } from "./pairing";
import { RelayPairings } from "./relay-pairings";
import { RelayWay } from "./relay-way";
import { connectionOf } from "./setup-settings";
import { DirectWay, type Way, type WayEvents } from "./way";

/** How long the phone has to come by the new way. */
export const MOVE_MS = 60_000;
/** The answer to the phone still goes out before it is cut off. */
const LAST_WORD_MS = 1_500;
const TICK_MS = 1_000;

/** What decides a way: with another one of these, the phone's token is good for nothing. */
export type Spec = { kind: "direct"; room: string } | { kind: "relay"; relay?: Relay; pairing?: RelayPairing };

export const SAYS = {
  sameWay: "It's connected that way already.",
  keysNeeded: "This computer has no relay yet. Type its address, API key and secret.",
  noTailscale: "This computer isn't set up with Tailscale. That's done on the computer.",
  tailscaleOff: "Tailscale is off on this computer.",
  noSound: "The sound server that Tailscale needs didn't start on this computer.",
  noShow: "The iPhone didn't come by the new connection within a minute, so the old one stays.",
  notSaved: "The new connection couldn't be saved on this computer, so the old one stays. The computer's log says why.",
  meanwhile: "The settings were changed on the computer meanwhile, so the old connection stays.",
  stopping: "The voice side is stopping.",
  unpaired: "This iPhone was unpaired on the computer.",
} as const;

export interface PhoneConnectionOptions {
  config: Config;
  keys: Keys;
  events: WayEvents;
  /** The LiveKit server on this computer, which only the direct way needs. */
  sound: { start(): Promise<boolean>; stop(): Promise<void> };
  /** Why the direct way cannot be used now; null when it can. */
  directBlocked: () => string | null;
  /** Test seams. */
  make?: (spec: Spec, events: WayEvents, hurry: boolean) => Way;
  moveMs?: number;
  lastWordMs?: number;
}

/** Of one way: what it says goes on only while it is the one in use. One that is being tried keeps it back. */
class Events implements WayEvents {
  to: WayEvents | null = null;
  readonly kept: ((to: WayEvents) => void)[] = [];
  onHello: () => void = () => {};
  onLost: () => void = () => {};

  frame(pcm: Int16Array): void {
    this.to?.frame(pcm);
  }
  message(m: FromPhone): void {
    this.pass((to) => to.message(m));
    if (m.t === "hello") this.onHello();
  }
  joined(): void {
    this.pass((to) => to.joined());
  }
  gone(): void {
    if (this.to) this.to.gone();
    else this.kept.length = 0; // it has to come again
  }
  lost(): void {
    this.onLost();
    this.to?.lost();
  }
  private pass(what: (to: WayEvents) => void): void {
    if (this.to) what(this.to);
    else this.kept.push(what);
  }
}

interface InUse { spec: Spec; way: Way; events: Events }

export class PhoneConnection {
  private now: InUse;
  private trying: { way: Way; give: (up: string) => void } | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private seen = "";
  private started = false;
  private stopped = false;
  private moving = false;
  private readonly pairings: RelayPairings;

  constructor(private readonly o: PhoneConnectionOptions) {
    const { relay, room } = o.config.voice;
    this.now = this.made(relay ? relaySpec() : { kind: "direct", room });
    this.now.events.to = o.events;
    this.pairings = new RelayPairings({
      onCode: writeCode,
      onPaired: (by, pairing) => {
        saveRelay({ ...by, pairing });
        writePaired(new Date());
        // once the phone has the last word of the pairing
        void this.replace({ kind: "relay", relay: by, pairing });
      },
    });
  }

  readonly speaker: Speaker = { play: (pcm) => this.now.way.speaker.play(pcm), stop: () => this.now.way.speaker.stop() };
  readonly phone: PhonePort = { send: (m: ToPhone) => this.now.way.phone.send(m) };

  get kind(): Connection {
    return this.now.spec.kind === "relay" ? "relay" : connectionOf(this.o.config.voice.bind);
  }

  /** The way in use, for the log. */
  get way(): Way {
    return this.now.way;
  }

  /** The one that is not in use. */
  ways(): WayInfo[] {
    if (this.now.spec.kind === "direct") return [{ id: "relay", ...(loadRelay() ? { ready: true } : { ready: false, text: SAYS.keysNeeded }) }];
    const text = this.o.directBlocked();
    return [{ id: "tailscale", ...(text ? { ready: false, text } : { ready: true }) }];
  }

  /** A phone can pair from here on. The speech models take a while to load, and `talkative start` does not wait for them. */
  open(): Promise<void> {
    this.seen = stamps();
    rmSync(pairRequestPath(), { force: true });
    this.timer = setInterval(() => this.look(), TICK_MS);
    return this.now.way.open();
  }

  /** What the phone says can be heard now. */
  async start(): Promise<void> {
    this.started = true;
    await this.now.way.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.trying?.give(SAYS.stopping);
    await Promise.all([this.pairings.stop(), this.trying?.way.stop(), this.now.way.stop()]);
  }

  /** To the other way, or to another relay. Gives why not; the old way is in use then. */
  async change(id: string, to: WayId, given?: Relay): Promise<string | undefined> {
    const next = await this.prepared(to, given);
    if (typeof next === "string") return next;
    const { spec, move } = next;
    const before = savedWay();
    const { way, events } = this.made(spec, true);
    const came = Promise.withResolvers<string | null>();
    this.trying = { way, give: came.resolve };
    this.moving = true;
    events.onHello = () => came.resolve(null);
    events.onLost = () => came.resolve(SAYS.noSound);
    const timer = setTimeout(() => came.resolve(SAYS.noShow), this.o.moveMs ?? MOVE_MS);
    let error: string | null = SAYS.noSound;
    try {
      way.start().catch((e) => {
        console.error(`voice: the new connection did not start: ${(e as Error).message}`);
        came.resolve(SAYS.noSound);
      });
      this.phone.send({ t: "move", id, ...move });
      error = await came.promise;
      // `talkative unpair` for example, which must not be undone
      if (error === null && (savedWay() ?? before) !== before) error = SAYS.meanwhile;
      if (error === null) error = this.saved(spec);
      if (error === null) this.use({ spec, way, events });
    } finally {
      clearTimeout(timer);
      this.trying = null;
      this.moving = false;
    }
    if (error !== null) {
      await way.stop();
      if (spec.kind === "direct") await this.soundOff();
      return error;
    }
    // a code that is still open is for the relay of before. First, because it empties the file with the code
    await this.pairings.stop();
    if (spec.kind === "relay") await this.soundOff();
    else await way.open().catch((e) => console.error(`voice: no phone can pair now: ${(e as Error).message}`));
    return undefined;
  }

  /** Forget the phone. What it still has opens an empty room. The way itself stays. */
  async unpair(): Promise<void> {
    const { spec } = this.now;
    const next: Spec = spec.kind === "relay" ? { ...spec, pairing: undefined } : { kind: "direct", room: `talkative-${randomBytes(8).toString("hex")}` };
    if (next.kind === "direct") setRoom(next.room);
    else if (next.relay) saveRelay(next.relay);
    clearPaired();
    this.seen = stamps();
    // it is saved: the phone has a moment for the answer
    setTimeout(() => void this.replace(next), this.o.lastWordMs ?? LAST_WORD_MS);
  }

  // ---- what the owner does at this computer ----

  /** `talkative pair` asks for a code, `unpair` and `relay` change what is saved. */
  private look(): void {
    if (this.stopped || this.moving) return;
    const { spec } = this.now;
    const now = stamps();
    // left lying otherwise: that tells `pair` that the relay is not in use here yet
    if (now === this.seen && spec.kind === "relay" && spec.relay && existsSync(pairRequestPath())) {
      rmSync(pairRequestPath(), { force: true });
      this.pairings.offer(spec.relay).catch((e) => console.error(`voice: no pairing code: ${(e as Error).message}`));
    }
    if (now === this.seen) return;
    this.seen = now;
    // half written, or edited by hand with a mistake: that is no unpairing
    if (this.now.spec.kind === "relay" && existsSync(relayPath()) && !loadRelay()) return;
    let saved: Spec;
    try {
      saved = this.now.spec.kind === "relay" ? relaySpec() : { kind: "direct", room: loadConfig().voice.room };
    } catch {
      return; // half written, or broken: `doctor` says so
    }
    if (JSON.stringify(saved) === JSON.stringify(this.now.spec)) return;
    // whoever scanned a code from before would bring the old keys back
    void this.pairings.stop();
    this.phone.send({ t: "error", text: SAYS.unpaired });
    setTimeout(() => void this.replace(saved), 500);
  }

  // ---- changing ----

  private made(spec: Spec, hurry = false): InUse {
    const events = new Events();
    return { spec, events, way: (this.o.make ?? this.make)(spec, events, hurry) };
  }

  private readonly make = (spec: Spec, events: WayEvents, hurry: boolean): Way => {
    const { voice } = this.o.config;
    if (spec.kind === "direct") return new DirectWay({ ...voice, room: spec.room }, this.o.keys, events);
    // without a relay there is nothing to do but wait for `talkative relay`
    const { relay, pairing } = spec;
    return new RelayWay({ relay: relay ?? { address: "", apiKey: "", apiSecret: "" }, ...(relay && pairing && { pairing }), ...(hurry && { lookMs: 1_000 }) }, events);
  };

  private async prepared(to: WayId, given?: Relay): Promise<{ spec: Spec; move: Omit<Extract<ToPhone, { t: "move" }>, "t" | "id"> } | string> {
    const { voice } = this.o.config;
    if (to === "tailscale") {
      if (this.now.spec.kind === "direct") return SAYS.sameWay;
      const blocked = this.o.directBlocked();
      if (blocked) return blocked;
      if (!(await this.o.sound.start())) return SAYS.noSound;
      const { room } = loadConfig().voice;
      return { spec: { kind: "direct", room }, move: { to, address: voice.livekitUrl, room, token: await roomToken({ ...this.o.keys, room }) } };
    }
    if (!given && this.now.spec.kind === "relay") return SAYS.sameWay;
    const relay = given ? asRelay(given) : loadRelay();
    if (!relay) return SAYS.keysNeeded;
    if (typeof relay === "string") return relay;
    const answer = await checkRelay(relay);
    if (answer !== "ok") return WHY[answer];
    const { address, apiKey, apiSecret } = relay;
    const pairing = newRelayPairing();
    const { room, key } = pairing;
    return { spec: { kind: "relay", relay: { address, apiKey, apiSecret }, pairing }, move: { to, address, room, key, token: await phoneToken(relay, room) } };
  }

  /** Null once it is what the next start uses. */
  private saved(spec: Spec): string | null {
    try {
      if (spec.kind === "relay") {
        saveRelay({ ...spec.relay!, pairing: spec.pairing });
        setRelay(true);
        clearCode(); // the one for the way that ends
      } else {
        setRelay(false);
        const relay = loadRelay();
        if (relay) saveRelay({ ...relay, pairing: undefined });
      }
      return null;
    } catch (e) {
      console.error(`voice: could not save the connection: ${(e as Error).message}`);
      return SAYS.notSaved;
    }
  }

  /** From now on it is this one. The one before ends. */
  private use(next: InUse): void {
    const old = this.now;
    old.events.to = null;
    this.now = next;
    this.seen = stamps();
    this.o.events.gone();
    next.events.to = this.o.events;
    for (const say of next.events.kept.splice(0)) say(this.o.events);
    void old.way.stop().catch((e) => console.error(`voice: the old connection did not end well: ${(e as Error).message}`));
  }

  /** The same way for another phone, or for none. The old one ends first: both have the same ports. */
  private async replace(spec: Spec): Promise<void> {
    if (this.stopped) return;
    const old = this.now;
    const next = this.made(spec);
    const { started } = this; // when not, `start` does it for this one
    this.now = next;
    this.seen = stamps();
    old.events.to = null;
    this.o.events.gone();
    next.events.to = this.o.events;
    try {
      await old.way.stop();
      if (this.stopped) return;
      await next.way.open();
      if (started) await next.way.start();
    } catch (e) {
      console.error(`voice: the connection did not come back: ${(e as Error).message}`);
      this.o.events.lost();
    }
  }

  private async soundOff(): Promise<void> {
    await this.o.sound.stop().catch((e) => console.error(`voice: the sound server was not stopped: ${(e as Error).message}`));
  }
}

function relaySpec(): Spec {
  const saved = loadRelay();
  if (!saved) return { kind: "relay" };
  const { pairing, ...relay } = saved;
  return { kind: "relay", relay, ...(pairing && { pairing }) };
}

/** What the files say of how the phone comes, or null when they cannot be read. The voice side saves more than that in them. */
function savedWay(): string | null {
  try {
    const { bind, relay, room } = loadConfig().voice;
    return JSON.stringify([bind, relay, room, loadRelay()]);
  } catch {
    return null;
  }
}

/** Changes when one of the two files does. */
const stamps = (): string =>
  [relayPath(), join(homeDir(), "config.json")].map((p) => {
    const s = statSync(p, { throwIfNoEntry: false });
    return s ? `${s.ino} ${s.mtimeMs}` : "";
  }).join(" ");
