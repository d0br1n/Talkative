import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asRelay, checkRelay, isOld, keyOf, loadRelay, newRelayPairing, phoneThere, phoneToken, relayPath, saveRelay } from "../src/relay";

let home: string;
beforeEach(() => { process.env.TALKATIVE_HOME = home = mkdtempSync(join(tmpdir(), "talkative-relay-")); });
afterEach(() => {
  delete process.env.TALKATIVE_HOME;
  rmSync(home, { recursive: true, force: true });
});

const RELAY = { address: "wss://talk.livekit.cloud", apiKey: "APIkey", apiSecret: "sekret" };
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString());

test("the relay and its pairing are kept for the owner only, and come back as they were", () => {
  expect(loadRelay()).toBeNull();
  saveRelay(RELAY);
  expect(loadRelay()).toEqual(RELAY);
  const pairing = newRelayPairing();
  saveRelay({ ...RELAY, pairing });
  expect(loadRelay()).toEqual({ ...RELAY, pairing });
  expect(keyOf(pairing)).toHaveLength(32);
  expect(statSync(relayPath()).mode & 0o777).toBe(0o600);
  // a pairing that is not whole is none
  writeFileSync(relayPath(), JSON.stringify({ ...RELAY, pairing: { room: pairing.room, key: "short" } }));
  expect(loadRelay()).toEqual(RELAY);
  writeFileSync(relayPath(), readFileSync(relayPath(), "utf8").slice(0, 30));
  expect(loadRelay()).toBeNull();
});

test("what is typed is taken as LiveKit's site shows it, and a refusal does not repeat it", () => {
  expect(asRelay({ address: " https://Talk.livekit.cloud/ ", apiKey: " APIkey ", apiSecret: "sekret " })).toEqual(RELAY);
  for (const bad of [
    { address: "ws://talk.livekit.cloud" }, { address: "wss://127.0.0.1@x.y/" }, { address: "" }, { address: "wss://a.b/path" },
    { apiKey: "" }, { apiKey: 'a","x":"' }, { apiSecret: "" }, { apiSecret: "two words" }, { address: undefined as never },
  ]) {
    const said = asRelay({ ...RELAY, ...bad });
    expect(said).toBeString();
    for (const v of Object.values(bad)) if (v) expect(said).not.toContain(v);
  }
});

test("the phone's token is for its room alone, for 30 days, and says when it was made", async () => {
  const now = Date.now();
  const c = claims(await phoneToken(RELAY, "room-1", now));
  expect(c).toMatchObject({ iss: "APIkey", sub: "phone", metadata: String(now), video: { roomJoin: true, room: "room-1", canPublish: true } });
  expect(c.video.roomAdmin).toBeUndefined();
  expect(c.exp - now / 1000).toBeWithin(29.9 * 86_400, 30.1 * 86_400);
  // the relay goes by its own clock, and this computer's may be fast
  expect(c.nbf).toBeLessThanOrEqual(now / 1000 - 600);
  const day = 86_400_000;
  expect([isOld(c.metadata, now + day - 1000), isOld(c.metadata, now + day + 1000), isOld(undefined), isOld(""), isOld("x")]).toEqual([false, true, true, true, true]);
});

test("the relay's API: who is there, wrong keys, and no answer", async () => {
  const asked: { path: string; body: any; claims: any }[] = [];
  let status = 200;
  let date: string | undefined;
  let participants: object[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (r) => {
      asked.push({ path: new URL(r.url).pathname, body: await r.json(), claims: claims(r.headers.get("authorization")!.slice(7)) });
      return new Response(status === 200 ? JSON.stringify({ participants }) : "no", { status, ...(date && { headers: { date } }) });
    },
  });
  const relay = { ...RELAY, address: `ws://127.0.0.1:${server.port}` };
  expect(await phoneThere(relay, "r1")).toEqual({ answer: "ok", there: false });
  expect(asked[0]).toMatchObject({ path: "/twirp/livekit.RoomService/ListParticipants", body: { room: "r1" }, claims: { video: { roomAdmin: true, room: "r1" } } });
  participants = [{ identity: "mallory", state: "ACTIVE" }, { identity: "phone", state: "DISCONNECTED" }];
  expect((await phoneThere(relay, "r1")).there).toBe(false);
  participants.push({ identity: "phone", state: "ACTIVE" });
  expect((await phoneThere(relay, "r1")).there).toBe(true);
  expect(await checkRelay(relay)).toBe("ok");
  status = 401;
  expect(await checkRelay(relay)).toBe("refused");
  // this computer's clock is slow or fast, by the relay's: only a few minutes do no harm
  for (const [minutes, answer] of [[-9, "ok"], [2, "ok"], [-12, "clock"], [6, "clock"]] as const) {
    for (status of [200, 401]) {
      date = new Date(Date.now() + minutes * 60_000).toUTCString();
      expect(await checkRelay(relay)).toBe(answer === "ok" && status === 401 ? "refused" : answer);
      // talking goes on for as long as the relay lets it: only a new code would be too old at once
      expect((await phoneThere(relay, "r1")).answer).toBe(status === 200 ? "ok" : answer === "ok" ? "refused" : answer);
    }
  }
  date = undefined;
  status = 503;
  expect(await phoneThere(relay, "r1")).toEqual({ answer: "silent", there: false });
  server.stop(true);
  expect(await checkRelay(relay)).toBe("silent");
});
