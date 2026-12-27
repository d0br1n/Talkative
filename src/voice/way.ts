import { AccessToken } from "livekit-server-sdk";
import { writeCode, writePaired, type Config } from "../config";
import type { FromPhone } from "../shared/phone";
import type { Keys } from "./livekit";
import type { PhonePort, Speaker } from "./mouth";
import { Pairing } from "./pairing";
import { Room } from "./room";

export interface WayEvents {
  /** One 48 kHz mono frame of the owner's microphone. */
  frame(pcm: Int16Array): void;
  message(m: FromPhone): void;
  joined(): void;
  gone(): void;
  /** It ended for good, and only a restart brings it back. */
  lost(): void;
}

/** One way for the phone to reach this computer. */
export interface Way {
  readonly speaker: Speaker;
  readonly phone: PhonePort;
  /** Let a phone pair by it. */
  open(): Promise<void>;
  /** Be there for the paired phone. Resolves once it can come. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Tailscale: the phone reaches the LiveKit server on this computer itself, and pairs at a port of this program. */
export class DirectWay implements Way {
  private readonly pairing: Pairing;
  private readonly room: Room;

  constructor(voice: Config["voice"], { apiKey, apiSecret }: Keys, to: WayEvents) {
    const { bind, pairPort: port, livekitUrl, room } = voice;
    this.pairing = new Pairing({ bind, port, apiKey, apiSecret, livekitUrl, room, onCode: writeCode, onPaired: () => writePaired(new Date()) });
    this.room = new Room({
      url: livekitUrl,
      token: async () => {
        const t = new AccessToken(apiKey, apiSecret, { identity: `voice-${Date.now().toString(36)}`, ttl: "1h" });
        t.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: true });
        return t.toJwt();
      },
    });
    this.room.onFrame((f) => to.frame(f));
    this.room.onPhone((m) => to.message(m));
    this.room.onPhoneJoined(() => to.joined());
    this.room.onPhoneGone(() => to.gone());
    this.room.onLost(() => to.lost());
  }

  get speaker(): Speaker {
    return this.room.speaker;
  }
  get phone(): PhonePort {
    return this.room.phone;
  }
  /** For the log: where a phone pairs. The code stays out of it, because whoever has that can listen and speak here. */
  get pairs(): { port: number } {
    return { port: this.pairing.port };
  }

  open(): Promise<void> {
    return this.pairing.start(); // writes the code file through onCode
  }

  start(): Promise<void> {
    return this.room.join();
  }

  async stop(): Promise<void> {
    this.pairing.stop();
    await this.room.close();
  }
}
