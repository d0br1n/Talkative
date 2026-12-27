import { Room as LkRoom, RoomEvent } from "@livekit/rtc-node";
import { keyOf, newRelayPairing, ownToken, phoneToken, type Relay, type RelayPairing } from "../relay";
import { ComputerPairing } from "../shared/pair-exchange";
import { relayPairLink } from "../shared/pair-link";
import { newRelayOffer, pairRoom } from "../shared/pair-token";
import { RelayProxy } from "./relay-proxy";

/** The phone has the grant, and says so within a moment. When not, it is gone, and the code is used up. */
const GRANTED_MS = 20_000;
/** After the last word, which may have to be said twice. */
const LAST_MS = 3_000;
/** As long as `ComputerPairing` still listens after the code has lapsed. */
const LATE_MS = 60_000;

/** Pairing by a relay. One code at a time, only when somebody asks for one, and in memory only. */
export class RelayPairings {
  private now: { over: () => Promise<void> } | null = null;

  /** `onCode`: the text of the QR code; empty when it is no longer good. `onPaired`: keep it, and only then return. */
  constructor(private readonly o: { onCode: (code: string) => void; onPaired: (relay: Relay, pairing: RelayPairing) => void }) {}

  /** A new code. The one before is no longer good. */
  async offer(relay: Relay): Promise<void> {
    await this.stop();
    const offer = newRelayOffer(relay);
    const pairing = newRelayPairing();
    const end = new ComputerPairing({
      secret: offer.secret, expires: offer.expires * 60_000,
      grant: { address: relay.address, room: pairing.room, token: await phoneToken(relay, pairing.room), key: keyOf(pairing) },
    });
    const proxy = new RelayProxy({ address: relay.address });
    const room = new LkRoom();
    const timers: ReturnType<typeof setTimeout>[] = [];
    let good = true;
    const useless = () => {
      if (good) this.o.onCode("");
      good = false;
    };
    const mine = {
      over: async () => {
        if (this.now === mine) this.now = null;
        for (const t of timers.splice(0)) clearTimeout(t);
        useless();
        await room.disconnect().catch(() => {});
        await proxy.stop();
      },
    };
    const later = (ms: number, what: () => void) => void timers.push(setTimeout(what, ms));
    let paired = false;
    let granted = false;
    room.on(RoomEvent.DataReceived, (packet: Uint8Array) => {
      if (this.now !== mine) return; // it ended, and leaving the room takes a moment
      const r = end.receive(packet);
      if (r.paired) {
        try {
          this.o.onPaired(relay, pairing);
        } catch (e) {
          // no answer: the phone must not take it for done
          console.error(`voice: the pairing could not be saved: ${(e as Error).message}`);
          return void mine.over();
        }
        paired = true;
        console.log("voice: a phone paired by the relay");
        later(LAST_MS, () => void mine.over());
      }
      if (r.reply) void room.localParticipant?.publishData(r.reply, { reliable: true }).catch(() => {});
      if (r.refused) {
        console.error("voice: somebody tried to pair with a wrong code, which is used up now");
        void mine.over();
      } else if (r.reply && !granted) {
        granted = true;
        later(GRANTED_MS, () => paired || void mine.over());
      }
    });
    this.now = mine;
    proxy.start();
    try {
      await room.connect(proxy.address, await ownToken(relay, pairRoom(offer.secret)), { autoSubscribe: false, dynacast: false });
    } catch (e) {
      const why = (e as Error).message.replaceAll(proxy.address, "the relay");
      await mine.over();
      throw new Error(why);
    }
    // another one was asked for meanwhile
    if (this.now !== mine) return mine.over();
    this.o.onCode(relayPairLink(offer));
    const left = offer.expires * 60_000 - Date.now();
    later(left, useless);
    later(left + LATE_MS, () => void mine.over());
  }

  async stop(): Promise<void> {
    await this.now?.over();
  }
}
