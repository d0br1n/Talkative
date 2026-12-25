import { expect, test } from "bun:test";
import { AccessToken, TokenVerifier } from "livekit-server-sdk";
import { readRelayPairLink, relayAddress, relayHost, relayPairLink } from "../../src/shared/pair-link";
import { newRelayOffer, pairRoom, pairToken, PAIR_MINUTES, signPairToken } from "../../src/shared/pair-token";
import samples from "../../ios/TalkativeCore/Tests/TalkativeCoreTests/Fixtures/pair-links.json";

const bytes = (s: string) => Buffer.from(s, "base64");
const relay = { address: "wss://talkative-ab12cd34.livekit.cloud", apiKey: "APInotarealkey1", apiSecret: "not a real secret" };

test("the relay samples: written, read, and the token made again", () => {
  for (const s of samples.relay.good) {
    const o = { address: s.address, apiKey: s.apiKey, expires: s.expires, secret: bytes(s.secret), signature: bytes(s.signature) };
    expect(relayPairLink(o)).toBe(s.link);
    expect(readRelayPairLink(s.link)).toEqual(o);
    expect(pairRoom(o.secret)).toBe(s.room);
    expect(pairToken(o)).toBe(s.token);
  }
  for (const { link, why } of samples.relay.bad) expect([why, readRelayPairLink(link)]).toEqual([why, null]);
});

test("neither version reads the other's links", () => {
  for (const { link } of samples.good) expect(readRelayPairLink(link)).toBeNull();
  for (const link of samples.bad) expect(readRelayPairLink(link)).toBeNull();
});

test("LiveKit's own library accepts the token that the phone makes again", async () => {
  const now = Date.now();
  const offer = newRelayOffer({ ...relay, now });
  const read = readRelayPairLink(relayPairLink(offer))!;
  const claims = await new TokenVerifier(relay.apiKey, relay.apiSecret).verify(pairToken(read));
  expect(claims.sub).toBe("phone");
  expect(claims.video).toEqual({ roomJoin: true, room: pairRoom(offer.secret), canPublish: false, canPublishData: true });
  const minutes = (claims.exp! * 1000 - now) / 60_000;
  expect(minutes).toBeGreaterThanOrEqual(PAIR_MINUTES);
  expect(minutes).toBeLessThanOrEqual(PAIR_MINUTES + 1);
  // another room, another minute or another key would need another signature
  for (const other of [{ secret: new Uint8Array(16) }, { expires: offer.expires + 1 }]) {
    await expect(new TokenVerifier(relay.apiKey, relay.apiSecret).verify(pairToken({ ...read, ...other }))).rejects.toThrow();
  }
  expect(await new AccessToken(relay.apiKey, relay.apiSecret, { identity: "phone" }).toJwt()).toStartWith(`${pairToken(read).split(".")[0]}.`);
});

test("no two codes are alike, and the API secret is in none", () => {
  const [a, b] = [newRelayOffer(relay), newRelayOffer(relay)];
  expect(relayPairLink(a)).not.toBe(relayPairLink(b));
  expect(JSON.stringify(a)).not.toContain(relay.apiSecret);
});

test("addresses", () => {
  expect(relayHost("wss://talkative-ab12cd34.livekit.cloud/")).toBe("talkative-ab12cd34");
  expect(relayHost("wss://relay.example.org:7443")).toBe("relay.example.org:7443");
  expect(relayAddress("eu.project.livekit.cloud")).toBe("wss://eu.project.livekit.cloud");
  for (const bad of ["ws://relay.example.org", "https://relay.example.org", "wss://localhost", "wss://localhost:7880", "wss://a.b/x", "wss://a.b?x=1", "wss://me@a.b", "wss://A.b", "wss://.livekit.cloud", "ws://127.0.0.2:7880", "relay.example.org", ""]) {
    expect(() => relayHost(bad)).toThrow("the relay's address");
  }
});

test("a key that is none is refused where the token is made", () => {
  const fields = { apiKey: 'k","sub":"voice', secret: new Uint8Array(16), expires: 29_460_000 };
  expect(() => signPairToken(fields, "x")).toThrow("API key");
  expect(() => pairToken({ ...fields, signature: new Uint8Array(32) })).toThrow("API key");
});
