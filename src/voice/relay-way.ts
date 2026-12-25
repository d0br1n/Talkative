import { isOld, keyOf, ownToken, phoneThere, phoneToken, WHY, type Relay, type RelayPairing } from "../relay";
import type { PhonePort, Speaker } from "./mouth";
import { RelayProxy } from "./relay-proxy";
import { Room } from "./room";
import type { Way, WayEvents } from "./way";

/** How often the relay is asked whether the phone is there: 28,800 times a day. The phone waits half of it on average. */
export const LOOK_MS = 3_000;
/** The phone may come back soon, from a lift for example, and then finds this computer still there. */
export const LEAVE_MS = 60_000;
/** Somebody is in the phone's room and does not open the envelope: it is not the paired phone, or it hangs. */
const SHUT_MS = 120_000;
const MOST_MS = 30_000;

export interface RelayWayOptions {
  relay: Relay;
  /** Without one no phone is paired: there is nobody to wait for, and the relay is not asked. */
  pairing?: RelayPairing;
  lookMs?: number;
  leaveMs?: number;
  shutMs?: number;
}

/**
 * By a relay: this computer is in the phone's room only while the phone is, because the minutes in a room are what a
 * relay counts. Losing it is nothing to restart for: it is asked again until it answers.
 */
export class RelayWay implements Way {
  private room: Room | null = null;
  private stopped = false;
  private wake: () => void = () => {};
  private leave: () => void = () => {};
  private hush: () => void = () => {};
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly o: RelayWayOptions, private readonly to: WayEvents) {}

  readonly phone: PhonePort = { send: (m) => this.room?.phone.send(m) };

  readonly speaker: Speaker = {
    play: async (pcm) => {
      if (this.room?.phoneHere) return this.room.speaker.play(pcm);
      // to nobody, but no faster: what follows would all be over before the phone is there
      const ended = Promise.withResolvers<void>();
      const timer = setTimeout(ended.resolve, pcm.length / 48);
      this.hush = ended.resolve;
      await ended.promise;
      clearTimeout(timer);
    },
    stop: () => {
      this.hush();
      this.room?.speaker.stop();
    },
  };

  /** Pairing is on demand: `RelayPairings`. */
  async open(): Promise<void> {}

  async start(): Promise<void> {
    const { pairing } = this.o;
    if (pairing) this.running = this.run(pairing);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake();
    this.leave();
    this.hush();
    await this.running;
  }

  private async run(pairing: RelayPairing): Promise<void> {
    const look = this.o.lookMs ?? LOOK_MS;
    let failed = 0;
    while (!this.stopped) {
      const { answer, there } = await phoneThere(this.o.relay, pairing.room);
      if (answer === "ok" && failed) console.log("voice: the relay answers again");
      if (answer !== "ok" && !failed) console.error(`voice: ${WHY[answer]} It is asked again until it does.`);
      failed = answer === "ok" ? 0 : failed + 1;
      const visit = there && !this.stopped ? await this.visit(pairing) : "over";
      if (visit === "failed") failed++;
      await this.pause(visit === "shut" ? MOST_MS : Math.min(look * 2 ** failed, Math.max(look, MOST_MS)));
    }
  }

  private async pause(ms: number): Promise<void> {
    if (this.stopped) return;
    const over = Promise.withResolvers<void>();
    this.wake = over.resolve;
    const timer = setTimeout(over.resolve, ms);
    await over.promise;
    clearTimeout(timer);
  }

  /** Into the phone's room, until some time after it has left. `shut`: the envelope never opened. */
  private async visit(pairing: RelayPairing): Promise<"over" | "shut" | "failed"> {
    const { relay } = this.o;
    const over = Promise.withResolvers<void>();
    let opened = false;
    let alone: ReturnType<typeof setTimeout> | undefined;
    const patience = (ms: number) => {
      clearTimeout(alone);
      alone = setTimeout(over.resolve, ms);
    };
    const proxy = new RelayProxy({ address: relay.address });
    proxy.start();
    const room = new Room({ url: proxy.address, token: () => ownToken(relay, pairing.room), pairKey: keyOf(pairing) });
    room.onFrame((f) => this.to.frame(f));
    room.onPhone((m) => this.to.message(m));
    room.onPhoneJoined(() => {
      opened = true;
      clearTimeout(alone);
      void this.renew(room, pairing);
      this.to.joined();
    });
    room.onPhoneGone(() => {
      if (!room.phoneHere) patience(this.o.leaveMs ?? LEAVE_MS);
      this.to.gone();
    });
    room.onLost(over.resolve);
    this.leave = over.resolve;
    this.room = room;
    try {
      patience(this.o.shutMs ?? SHUT_MS);
      if (!this.stopped) await room.join(0);
      await over.promise;
      if (!opened && !this.stopped) console.error("voice: somebody was in the phone's room, but didn't open the envelope");
    } catch (e) {
      // the library names the address it could not reach, and that one is the proxy's secret
      console.error(`voice: could not join the relay's room: ${(e as Error).message.replaceAll(proxy.address, "the relay")}`);
      return "failed";
    } finally {
      clearTimeout(alone);
      this.leave = () => {};
      this.room = null;
      if (room.phoneHere) this.to.gone();
      await room.close().catch((e) => console.error(`voice: leaving the relay's room failed: ${(e as Error).message}`));
      await proxy.stop();
    }
    return opened ? "over" : "shut";
  }

  /** When the token the phone came with is more than a day old: it lapses after 30, and the phone may not be back before. */
  private async renew(room: Room, pairing: RelayPairing): Promise<void> {
    // the envelope can open before the library knows the phone: seen up to 2.4 s
    for (let i = 0; i < 12 && room.phoneMetadata === undefined; i++) await Bun.sleep(250);
    if (isOld(room.phoneMetadata)) room.phone.send({ t: "token", token: await phoneToken(this.o.relay, pairing.room) });
  }
}
