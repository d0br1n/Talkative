import { expect, test } from "bun:test";
import { beside, terminalQr } from "../../src/setup/qr";
import { relayPairLink } from "../../src/shared/pair-link";
import { newRelayOffer } from "../../src/shared/pair-token";
import { scan } from "./scan";

const WORDS = [
  "Scan this with your iPhone's",
  "camera or with Talkative.",
  "",
  "It works once, and lapses in",
  "five minutes.",
];
const plain = (s: string) => s.replace(/\x1b\[[\d;]*m/g, "");
/** A key as long as those of LiveKit's service, for a project with a name of this length. */
const linkFor = (name: number) => relayPairLink(newRelayOffer({ address: `wss://${"n".repeat(name)}.livekit.cloud`, apiKey: "APInotarealkey1", apiSecret: "x" }));

test("the code for a relay and its words fit a terminal of 80 by 24, and scan", () => {
  // up to 19 characters it is 21 lines high, up to 53 it is 23; the cursor needs a line too
  for (const [name, high] of [[10, 21], [18, 21], [19, 21], [20, 23], [36, 23], [53, 23], [54, 25]] as const) {
    const link = linkFor(name);
    const screen = beside(terminalQr(link), WORDS);
    const lines = plain(screen).split("\n");
    expect([name, lines.length]).toEqual([name, high]);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(80);
    for (const w of WORDS) expect(plain(screen)).toContain(w);
    expect(scan(screen)).toBe(link);
  }
});
