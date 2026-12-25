import { afterEach, expect, spyOn, test } from "bun:test";
import { Encryption_Type, JoinResponse, LeaveRequest, ParticipantInfo, RegionInfo, RegionSettings, RoomMovedResponse, SignalResponse, TrackInfo, TrackPublishedResponse } from "@livekit/protocol";
import { cleaned, RelayProxy } from "../../src/voice/relay-proxy";

type Said = NonNullable<SignalResponse["message"]>;
const say = (message: Said): Uint8Array => new SignalResponse({ message }).toBinary();
const read = (b: Uint8Array | null): any => SignalResponse.fromBinary(b!).message.value;
const NONE = Encryption_Type.NONE;
const track = () => new TrackInfo({ sid: "TR_1", encryption: NONE });
const who = (identity: string) => new ParticipantInfo({ identity, tracks: [track()] });
const join = () => say({ case: "join", value: new JoinResponse({ sifTrailer: Buffer.from("chosen by the relay"), alternativeUrl: "wss://elsewhere.example", participant: who("voice-1"), otherParticipants: [who("phone")], serverVersion: "1.2" }) });

test("the marker is one the relay cannot know, and another one each time", () => {
  const [a, b] = [read(cleaned(join())), read(cleaned(join()))];
  expect(a.sifTrailer).toHaveLength(32);
  expect(Buffer.from(a.sifTrailer)).not.toEqual(Buffer.from(b.sifTrailer));
  expect(a.serverVersion).toBe("1.2");
});

test("whatever the relay says, every track is encrypted, this computer's own too", () => {
  const j = read(cleaned(join()));
  expect([j.participant, ...j.otherParticipants].map((p) => p.tracks[0].encryption)).toEqual([Encryption_Type.GCM, Encryption_Type.GCM]);
  const update = read(cleaned(new SignalResponse({ message: { case: "update", value: { participants: [who("phone")] } } }).toBinary()));
  expect(update.participants[0].tracks[0].encryption).toBe(Encryption_Type.GCM);
  const own = read(cleaned(say({ case: "trackPublished", value: new TrackPublishedResponse({ cid: "c", track: track() }) })));
  expect(own.track.encryption).toBe(Encryption_Type.GCM);
});

test("the relay cannot send the library to a server that this does not stand in front of", () => {
  expect(read(cleaned(join())).alternativeUrl).toBe("");
  const leave = say({ case: "leave", value: new LeaveRequest({ canReconnect: true, regions: new RegionSettings({ regions: [new RegionInfo({ url: "wss://elsewhere.example" })] }) }) });
  const left = read(cleaned(leave));
  expect([left.canReconnect, left.regions]).toEqual([true, undefined]);
  expect(() => cleaned(say({ case: "roomMoved", value: new RoomMovedResponse({ token: "t" }) }))).toThrow("another room");
  expect(() => cleaned(new Uint8Array([0xff, 0xff, 0xff]))).toThrow();
});

test("what it does not know, the library does not get", () => {
  /** A field with a number and some bytes, as protobuf writes it. */
  const field = (no: number, bytes: number[]) => [((no << 3) & 127) | 130, no >> 4, bytes.length, ...bytes];
  expect(cleaned(Uint8Array.from(field(99, [1, 2, 3])))).toBeNull();
  const inside = field(60, [7, 7, 7]);
  const joined = cleaned(Uint8Array.from([(1 << 3) | 2, inside.length, ...inside]))!;
  expect(read(joined).sifTrailer).toHaveLength(32);
  expect(Buffer.from(joined).includes(Buffer.from([60 >> 4, 3, 7, 7, 7]))).toBe(false);
});

const stops: (() => void)[] = [];
afterEach(() => stops.splice(0).forEach((s) => s()));

/** A relay that says these things to whoever connects, and the proxy in front of it. */
function rig(says: (Uint8Array | string)[]) {
  const asked: { path: string; authorization: string | null }[] = [];
  const got: string[] = [];
  const relay = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(r, s) {
      const u = new URL(r.url);
      asked.push({ path: u.pathname + u.search, authorization: r.headers.get("authorization") });
      if (s.upgrade(r)) return undefined;
      return new Response("the reason", { status: 401 });
    },
    websocket: { open: (ws) => says.forEach((m) => void ws.send(m)), message: (_, m) => void got.push(Buffer.from(m as Buffer).toString()) },
  });
  const proxy = new RelayProxy({ address: `ws://127.0.0.1:${relay.port}/` });
  proxy.start();
  stops.push(() => void proxy.stop(), () => void relay.stop(true));
  return { asked, got, proxy };
}
const connect = (url: string, headers: Record<string, string> = {}) => {
  const ws = new WebSocket(url, { headers } as unknown as string[]);
  ws.binaryType = "arraybuffer";
  const got: Uint8Array[] = [];
  const closed = Promise.withResolvers<void>();
  ws.onmessage = (e) => void got.push(new Uint8Array(e.data));
  ws.onclose = () => closed.resolve();
  return { ws, got, closed: closed.promise };
};
const until = async (cond: () => boolean) => {
  for (const end = Date.now() + 2_000; !cond(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
};

test("the library's messages pass, the relay's are cleaned, and the token goes along", async () => {
  const r = rig([join()]);
  const c = connect(`${r.proxy.address}/rtc/v1?join_request=abc`, { authorization: "Bearer t" });
  await until(() => c.got.length === 1);
  expect(read(c.got[0]!).sifTrailer).toHaveLength(32);
  expect(r.asked).toEqual([{ path: "/rtc/v1?join_request=abc", authorization: "Bearer t" }]);
  c.ws.send("up");
  await until(() => r.got.length === 1);
  const why = await fetch(`${r.proxy.address.replace("ws:", "http:")}/rtc/v1/validate`);
  expect([why.status, await why.text()]).toEqual([401, "the reason"]);
  c.ws.close();
});

test("what it cannot read ends the connection, instead of reaching the library", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  for (const bad of [new Uint8Array([0xff, 0xff, 0xff]), '{"join":{}}']) {
    const c = connect(`${rig([bad]).proxy.address}/rtc/v1`);
    await c.closed;
    expect(c.got).toEqual([]);
  }
  err.mockRestore();
});

test("another program on this computer, or a page in its browser, gets nothing from it", async () => {
  const r = rig([join()]);
  const http = r.proxy.address.replace("ws:", "http:");
  const { origin, pathname } = new URL(http);
  const status = async (url: string, o: RequestInit = {}) => (await fetch(url, o)).status;
  expect(await status(`${origin}/rtc/v1`)).toBe(404);
  expect(await status(`${origin}/${"0".repeat(64)}/rtc/v1/validate`)).toBe(404);
  expect(await status(`${origin}${pathname.slice(0, -1)}/rtc/v1/validate`)).toBe(404);
  expect(await status(`${http}/twirp/livekit.RoomService/ListRooms`)).toBe(404);
  expect(await status(`${http}/rtc/v1/validate`, { method: "POST" })).toBe(404);
  expect(await status(`${http}/rtc/v1/validate`, { headers: { origin: "https://example.com" } })).toBe(404);
  await connect(`${origin.replace("http", "ws")}/rtc/v1`).closed;
  // none of it got as far as the relay
  expect(r.asked).toEqual([]);
  expect(new URL(http).hostname).toBe("127.0.0.1");
});
