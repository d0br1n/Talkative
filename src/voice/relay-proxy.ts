import { randomBytes } from "node:crypto";
import { Encryption_Type, SignalResponse, type ParticipantInfo, type TrackInfo } from "@livekit/protocol";
import { same } from "../shared/crypto";
import { withoutWebProxy } from "./web-proxy";

// Between the LiveKit library and the relay, on this computer. The library believes the relay in two things that
// decide whether sound is encrypted, and offers no way to say otherwise. So they are changed on their way in:
//
// - Whether a track is encrypted, this computer's own too. A relay that says "no" would get the voice in the clear,
//   and could speak to the agent. Here every track is, and what is not encrypted with the key is not heard.
// - The marker behind a frame that is let through as it is. It becomes random bytes that nobody else ever sees.
//
// Only the signalling passes here. The sound itself does not.

type Relayed = { up: WebSocket; early: Uint8Array[]; down: Bun.ServerWebSocket<Relayed> | null };

const encrypted = (tracks: (TrackInfo | undefined)[]): void => {
  for (const t of tracks) if (t) t.encryption = Encryption_Type.GCM;
};
const tracksOf = (who: (ParticipantInfo | undefined)[]): TrackInfo[] => who.flatMap((p) => p?.tracks ?? []);

/**
 * Every message of the relay is read and written anew: what this does not know the library does not get, which may
 * know it. Null when that is all of the message.
 */
export function cleaned(message: Uint8Array, marker: () => Uint8Array = () => randomBytes(32)): Uint8Array | null {
  const m = SignalResponse.fromBinary(message, { readUnknownFields: false });
  const { case: kind, value } = m.message;
  switch (kind) {
    case undefined:
      return null;
    case "join":
      value.sifTrailer = marker();
      encrypted(tracksOf([value.participant, ...value.otherParticipants]));
      value.alternativeUrl = ""; // a server that this does not stand in front of
      break;
    case "leave":
      value.regions = undefined; // the same
      break;
    case "update":
      encrypted(tracksOf(value.participants));
      break;
    case "trackPublished":
      encrypted([value.track]);
      break;
    case "roomMoved":
      throw new Error("it wants to move to another room");
  }
  return m.toBinary();
}

export class RelayProxy {
  /** Whoever does not know it gets nothing here: other programs on this computer can reach the port. */
  private readonly path = randomBytes(32).toString("hex");
  private server: Bun.Server<Relayed> | null = null;
  private open = 0;

  /** `address` is the relay's, `wss://...`. Nothing in a request chooses where it goes. `marker` is for tests. */
  constructor(private readonly o: { address: string; marker?: () => Uint8Array }) {}

  /** The address the library gets in place of the relay's. */
  get address(): string {
    if (!this.server) throw new Error("the relay's proxy is not running");
    return `ws://127.0.0.1:${this.server.port}/${this.path}`;
  }

  start(): void {
    withoutWebProxy();
    this.server ??= Bun.serve<Relayed>({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, server) => this.handle(req, server),
      websocket: {
        maxPayloadLength: 4 * 1024 * 1024,
        idleTimeout: 120, // LiveKit's two ends say something every few seconds
        open: (down) => {
          this.open++;
          down.data.down = down;
          for (const m of down.data.early.splice(0)) this.pass(down, m);
          if (down.data.up.readyState !== WebSocket.OPEN) down.close();
        },
        message: (down, m) => void (down.data.up.readyState === WebSocket.OPEN && down.data.up.send(m)),
        close: (down) => {
          this.open--;
          down.data.up.close();
        },
      },
    });
  }

  /** The library's last word, that it leaves, may still be on its way: without it the relay waits half a minute for it. */
  async stop(): Promise<void> {
    const { server } = this;
    this.server = null;
    void server?.stop();
    for (const until = Date.now() + 1_000; this.open && Date.now() < until; ) await Bun.sleep(10);
    await server?.stop(true);
  }

  private async handle(req: Request, server: Bun.Server<Relayed>): Promise<Response | undefined> {
    const url = new URL(req.url);
    const [, path = "", ...rest] = url.pathname.split("/");
    // a page in a browser has an origin, and the library has none
    if (!same(Buffer.from(path), Buffer.from(this.path)) || rest[0] !== "rtc" || req.method !== "GET" || req.headers.has("origin")) {
      return new Response("not found", { status: 404 });
    }
    const target = `${this.o.address.replace(/\/$/, "")}/${rest.join("/")}${url.search}`;
    const headers = { authorization: req.headers.get("authorization") ?? "" };
    // the library asks for the reason of a refusal this way
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      const r = await fetch(target.replace(/^ws/, "http"), { headers, redirect: "manual", signal: AbortSignal.timeout(10_000) }).catch(() => null);
      return r ? new Response(await r.text(), { status: r.status }) : new Response("the relay does not answer", { status: 502 });
    }
    const up = new WebSocket(target, { headers } as unknown as string[]); // Bun's own, which the types do not know
    up.binaryType = "arraybuffer";
    const data: Relayed = { up, early: [], down: null };
    const opened = new Promise<boolean>((resolve) => {
      up.onopen = () => resolve(true);
      up.onerror = () => resolve(false);
      up.onclose = () => {
        resolve(false);
        data.down?.close();
      };
    });
    up.onmessage = ({ data: m }) => {
      if (typeof m === "string") return up.close();
      const bytes = new Uint8Array(m as ArrayBuffer);
      if (data.down) this.pass(data.down, bytes);
      else data.early.push(bytes);
    };
    const late = setTimeout(() => up.close(), 10_000);
    const answered = await opened;
    clearTimeout(late);
    if (!answered) return new Response("the relay does not answer", { status: 502 });
    if (server.upgrade(req, { data })) return undefined;
    up.close();
    return new Response("expected a websocket", { status: 400 });
  }

  private pass(down: Bun.ServerWebSocket<Relayed>, message: Uint8Array): void {
    try {
      const m = cleaned(message, this.o.marker);
      if (m) down.send(m);
    } catch (e) {
      console.error(`voice: dropped the relay's connection: ${(e as Error).message}`);
      down.close();
    }
  }
}
