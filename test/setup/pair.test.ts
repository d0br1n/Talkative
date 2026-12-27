import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initConfig, writeCode, writePaired } from "../../src/config";
import { pair, pairScreen } from "../../src/setup/pair";
import { terminalQr } from "../../src/setup/qr";
import { pairLink } from "../../src/shared/pair-link";
import { scan } from "./scan";
import samples from "../../ios/TalkativeCore/Tests/TalkativeCoreTests/Fixtures/pair-links.json";

let home: string;
beforeEach(() => { process.env.TALKATIVE_HOME = home = mkdtempSync(join(tmpdir(), "talkative-pair-")); });
afterEach(() => {
  delete process.env.TALKATIVE_HOME;
  rmSync(home, { recursive: true, force: true });
});

test("the QR code in the terminal scans, on a dark screen, to the link", () => {
  for (const o of [{ host: "100.101.102.103", port: 7890, code: "amber wire lantern" }, { host: "a-long-machine-name.tail12345.ts.net", port: 17890, code: "thistle timber sparrow" }]) {
    expect(scan(pairScreen(o))).toBe(pairLink(o));
  }
});

test("it fits a small terminal", () => {
  const lines = terminalQr(pairLink({ host: "100.101.102.103", port: 7890, code: "amber wire lantern" })).split("\n");
  expect(lines.length).toBeLessThanOrEqual(19);
});

test("the link holds the address and the code, as the app reads them", () => {
  expect(pairLink({ host: "100.101.102.103", port: 7890, code: "amber wire lantern" })).toBe(samples.good[0]!.link);
  expect(pairLink({ host: "100.101.102.103", port: 7000, code: "amber wire lantern" })).toBe(samples.good[1]!.link);
});

test("pair needs a running voice side, and stays until the phone has paired", async () => {
  initConfig({ bind: "127.0.0.1", project: "/tmp" });
  const { writeFileSync, readFileSync } = await import("node:fs");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("not found", { status: 404 }) });
  const path = join(home, "config.json");
  const port = (n: number) => writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), voice: { ...JSON.parse(readFileSync(path, "utf8")).voice, pairPort: n } }));
  const out: string[] = [];
  port(1);
  writeCode("amber wire lantern");
  expect(await pair({ print: (s) => out.push(s), wait: false })).toBe(1);
  expect(out).toEqual([]);
  port(server.port!);
  expect(await pair({ print: (s) => out.push(s), wait: false })).toBe(0);
  expect(out.join("\n")).toContain("Code: amber wire lantern");
  const waiting = pair({ print: (s) => out.push(s), wait: true, everyMs: 5 });
  await Bun.sleep(30);
  writePaired(new Date());
  writeCode("oak fern dune");
  expect(await waiting).toBe(0);
  expect(out.at(-1)).toStartWith("Paired.");
  const restarted = pair({ print: (s) => out.push(s), wait: true, everyMs: 5 });
  await Bun.sleep(30);
  writeCode("moss reef crane");
  expect(await restarted).toBe(1);
  server.stop(true);
});

test("the owner's web proxy is not asked whether the voice side runs", async () => {
  initConfig({ bind: "127.0.0.1", project: "/tmp" });
  const voice = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("not found", { status: 404 }) });
  let asked = 0;
  // it has no way to this address
  const proxy = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open: (s) => { asked++; s.end(); }, data() {} } });
  const path = join(home, "config.json");
  const config = JSON.parse(readFileSync(path, "utf8"));
  config.voice.pairPort = voice.port;
  writeFileSync(path, JSON.stringify(config));
  writeCode("amber wire lantern");
  const names = ["http_proxy", "HTTP_PROXY", "no_proxy", "NO_PROXY"];
  const was = names.map((n) => process.env[n]);
  try {
    for (const n of names) delete process.env[n];
    process.env.http_proxy = `http://127.0.0.1:${proxy.port}`;
    const out: string[] = [];
    expect([await pair({ print: (s) => out.push(s), wait: false }), asked]).toEqual([0, 0]);
    expect(out.join("\n")).toContain("Code: amber wire lantern");
    voice.stop(true);
    expect([await pair({ print: () => {}, wait: false }), asked]).toEqual([1, 0]);
  } finally {
    names.forEach((n, i) => (was[i] === undefined ? delete process.env[n] : (process.env[n] = was[i])));
    proxy.stop(true);
    voice.stop(true);
  }
});
