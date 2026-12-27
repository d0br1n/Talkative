import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codePath, initConfig, loadConfig, pairedPath, pairRequestPath, setBind, setRelay, writeCode, writePaired } from "../../src/config";
import { loadRelay, newRelayPairing, relayPath, saveRelay, type Answer } from "../../src/relay";
import { doctor, examine } from "../../src/setup/doctor";
import { pair, relayScreen } from "../../src/setup/pair";
import { relay, unpair } from "../../src/setup/relay";
import { setup, start } from "../../src/setup/setup";
import type { Sys } from "../../src/setup/system";
import { relayPairLink } from "../../src/shared/pair-link";
import { newRelayOffer } from "../../src/shared/pair-token";
import { SoundServer } from "../../src/voice/sound-server";
import { scan } from "./scan";

let home: string;
let server: ReturnType<typeof Bun.serve>;
let status: number;
let errors: string[];
beforeEach(() => {
  process.env.TALKATIVE_HOME = join((home = mkdtempSync(join(tmpdir(), "talkative-by-relay-"))), ".talkative");
  status = 200;
  errors = [];
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (status === 200 ? Response.json({ rooms: [] }) : new Response("no", { status })) });
  spyOn(console, "error").mockImplementation((...a) => void errors.push(a.join(" ")));
});
afterEach(() => {
  spyOn(console, "error").mockRestore();
  server.stop(true);
  delete process.env.TALKATIVE_HOME;
  rmSync(home, { recursive: true, force: true });
});

const IP = "100.101.102.103";
const UP = JSON.stringify({ BackendState: "Running", Self: { TailscaleIPs: [IP], DNSName: "x.ts.net." }, Peer: {} });
const SECRET = "very-secret-secret";
const keys = () => ({ address: `ws://127.0.0.1:${server.port}`, apiKey: "APIkey123", apiSecret: SECRET });

/** A computer with the speech parts there and no Tailscale, that keeps what was run on it. */
function computer(o: { tailscale?: boolean; answer?: Answer; pages?: Record<string, number>; livekit?: boolean } = {}) {
  const ran: string[] = [];
  const pages = o.pages ?? {};
  const sys: Sys = {
    platform: "linux", arch: "arm64", home, addresses: () => ["192.168.1.5", ...(o.tailscale ? [IP] : [])],
    which: (n) => (n === "tailscale" && o.tailscale ? "/usr/bin/tailscale" : n === "livekit-server" && o.livekit ? "/usr/bin/livekit-server" : n === "uv" ? "/usr/bin/uv" : null),
    exists: (p) => existsSync(p) || ["moonshine-base-en-int8", "kristin-medium", "/bin/python"].some((t) => p.endsWith(t)),
    run: async (argv) => {
      const line = argv.join(" ");
      ran.push(line);
      if (line.includes("status --json")) return { code: 0, out: UP, err: "" };
      if (line.includes("is-system-running")) return { code: 0, out: "running\n", err: "" };
      return { code: 0, out: "", err: "" };
    },
    get: async (url) => (pages[url] ? { status: pages[url], text: "" } : null),
    relay: async () => o.answer ?? "ok",
  };
  return { sys, ran, pages };
}
const input = (lines: (string | null)[]) => () => ({ ask: async () => lines.shift() ?? null, close: () => {} });
const typed = () => input([keys().address, keys().apiKey, SECRET]);

test("a computer without Tailscale is set up by a relay: the keys first or later, and nothing asks for Tailscale or LiveKit", async () => {
  const { sys, ran } = computer();
  expect(await setup(sys, [], () => {})).toBe(1);
  // as the owner can type it: `talkative` alone is not on their PATH
  expect(errors.at(-1)).toMatch(/main\.ts setup --relay`/);
  expect((await examine(sys))[0]!.detail).toMatch(/main\.ts relay`/);
  const said: string[] = [];
  expect(await setup(sys, ["--relay"], (s) => said.push(s))).toBe(0);
  const { voice, agent } = loadConfig();
  expect([voice.relay, voice.bind, agent.voiceUrl, agent.live]).toEqual([true, "127.0.0.1", "ws://127.0.0.1:7891", { port: 7892 }]);
  expect(existsSync(join(process.env.TALKATIVE_HOME!, "livekit.yaml"))).toBe(false);
  expect(ran.join()).not.toContain("livekit");
  let steps = await examine(sys);
  expect(steps.map((s) => s.id)).toEqual(["relay", "config", "models", "speech", "voice", "live", "phone"]);
  expect(steps[0]).toMatchObject({ state: "owner", fix: expect.stringContaining("terminal of your own") });
  expect(await start(sys, [], () => {})).toBe(1);
  expect(await relay(sys, [], (s) => said.push(s), typed())).toBe(0);
  expect(loadRelay()).toEqual(keys());
  steps = await examine(sys);
  expect(steps[0]).toMatchObject({ id: "relay", state: "ok" });
  expect(steps.find((s) => s.id === "voice")).toMatchObject({ state: "todo" });
  const json: string[] = [];
  expect(await doctor(sys, true, (s) => json.push(s))).toBe(1);
  expect(JSON.parse(json[0]!).next).toBe("voice");
  expect([...said, ...json, ...errors].join()).not.toMatch(new RegExp(`${SECRET}|APIkey123`));
  // the other order
  rmSync(process.env.TALKATIVE_HOME!, { recursive: true });
  expect(await relay(sys, [], (s) => said.push(s), typed())).toBe(0);
  expect(said.at(-1)).toContain("setup");
  expect(await setup(sys, [], () => {})).toBe(0);
  expect(loadConfig().voice.relay).toBe(true);
});

test("keys that are not taken, or not all typed, change nothing", async () => {
  initConfig({ bind: IP, project: home, live: true });
  writePaired(new Date());
  const before = readFileSync(join(process.env.TALKATIVE_HOME!, "config.json"), "utf8");
  const { sys } = computer({ tailscale: true });
  status = 401;
  expect(await relay(sys, [], () => {}, typed())).toBe(1);
  expect(errors.at(-1)).toContain("doesn't accept");
  status = 500;
  expect(await relay(sys, [], () => {}, typed())).toBe(1);
  expect(await relay(sys, [], () => {}, input(["wss://a.livekit.cloud", "key", null]))).toBe(1);
  expect(errors.at(-1)).toContain("terminal of your own");
  expect(await relay(sys, [], () => {}, input(["my.example", "key", "secret"]))).toBe(1);
  expect(existsSync(relayPath())).toBe(false);
  expect(readFileSync(join(process.env.TALKATIVE_HOME!, "config.json"), "utf8")).toBe(before);
  expect(readFileSync(pairedPath(), "utf8")).not.toBe("");
  await expect(relay(sys, ["on"], () => {}, typed())).rejects.toThrow("usage");
});

test("from Tailscale to a relay and back, on the command line", async () => {
  initConfig({ bind: IP, project: home, live: true });
  writePaired(new Date());
  const { sys } = computer({ tailscale: true });
  // as LiveKit's site offers it to copy
  expect(await relay(sys, [], () => {}, input([`LIVEKIT_URL=${keys().address}`, `LIVEKIT_API_KEY="APIkey123"`, `export LIVEKIT_API_SECRET=${SECRET}`]))).toBe(0);
  expect([loadConfig().voice.relay, loadConfig().voice.bind, loadRelay(), readFileSync(pairedPath(), "utf8")]).toEqual([true, IP, keys(), ""]);
  // typing the same again keeps the phone, other keys do not
  const pairing = newRelayPairing();
  saveRelay({ ...keys(), pairing });
  writePaired(new Date());
  const said: string[] = [];
  await relay(sys, [], (s) => said.push(s), typed());
  expect([loadRelay()?.pairing, readFileSync(pairedPath(), "utf8") !== ""]).toEqual([pairing, true]);
  expect(said.at(-1)).toContain("stays paired");
  expect(said.join()).not.toContain("pair again");
  await relay(sys, [], () => {}, input([keys().address, "another", SECRET]));
  expect([loadRelay()?.pairing, readFileSync(pairedPath(), "utf8")]).toEqual([undefined, ""]);
  expect(await relay(sys, ["off"], () => {})).toBe(0);
  expect([loadConfig().voice.relay, loadConfig().voice.bind, loadRelay()?.apiKey]).toEqual([undefined, IP, "another"]);
  expect((await examine(sys))[0]!.id).toBe("tailscale");
  // without Tailscale no phone reaches it now
  setBind("127.0.0.1");
  expect((await examine(computer().sys)).find((s) => s.id === "config")!.detail).toContain("this computer only");
  // set up without Tailscale, which has come since
  initConfig({ bind: "127.0.0.1", project: home, force: true, relay: true });
  expect(await relay(sys, ["off"], () => {})).toBe(0);
  expect(loadConfig().voice).toMatchObject({ bind: IP, livekitUrl: `ws://${IP}:7880` });
});

test("start by a relay runs no LiveKit, and takes away the one from before", async () => {
  initConfig({ bind: "127.0.0.1", project: home, live: true, relay: true });
  saveRelay(keys());
  const { sys, ran } = computer({ pages: { "http://127.0.0.1:7891/": 426 } });
  const units = join(home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(join(units, "talkative-livekit.service"), "# Written by `talkative start`.\n");
  expect(await start(sys, [], () => {})).toBe(0);
  expect(ran).toContain("systemctl --user disable --now talkative-livekit.service");
  expect(ran).toContain("systemctl --user restart talkative-voice.service talkative-agent.service");
  expect(existsSync(join(units, "talkative-livekit.service"))).toBe(false);
  // the owner's own is theirs
  writeFileSync(join(units, "talkative-livekit.service"), "[Unit]\n");
  await start(sys, [], () => {});
  expect(existsSync(join(units, "talkative-livekit.service"))).toBe(true);
});

test("doctor says what is wrong with a relay, and when it runs all is well", async () => {
  initConfig({ bind: IP, project: home, live: true, relay: true });
  saveRelay({ ...keys(), pairing: newRelayPairing() });
  writePaired(new Date("2026-12-25T10:00:00Z"));
  writeFileSync(join(process.env.TALKATIVE_HOME!, "live.json"), JSON.stringify({ url: "http://127.0.0.1:7892" }));
  const pages = { [`http://${IP}:7891/`]: 426, "http://127.0.0.1:7892/": 401 };
  const well = await examine(computer({ tailscale: true, pages }).sys);
  expect(well.filter((s) => s.state !== "ok")).toEqual([]);
  const first = async (answer: Answer) => (await examine(computer({ tailscale: true, pages, answer }).sys))[0]!;
  expect(await first("refused")).toMatchObject({ state: "owner", detail: expect.stringContaining("doesn't accept") });
  expect(await first("silent")).toMatchObject({ state: "owner", detail: expect.stringContaining("doesn't answer") });
  expect(await first("clock")).toMatchObject({ state: "owner", detail: expect.stringContaining("clock"), fix: expect.stringContaining("right time") });
  // `talkative relay` was typed, and the voice side has not been started again since: no phone can pair with it
  const old = await examine(computer({ tailscale: true, pages: { ...pages, [`http://${IP}:7890/`]: 404 } }).sys);
  expect(old.filter((s) => s.state !== "ok")).toMatchObject([{ id: "voice", state: "todo", detail: expect.stringContaining("before the relay"), fix: expect.stringContaining("start") }]);
  // Tailscale was removed afterwards: only the link between the two sides still used its address
  writeFileSync(join(process.env.TALKATIVE_HOME!, "keys.json"), "{}");
  const { sys } = computer({ pages });
  expect((await examine(sys)).find((s) => s.id === "config")).toMatchObject({ state: "todo", fix: expect.stringContaining("--bind 127.0.0.1") });
  expect(await setup(sys, ["--bind", "127.0.0.1"], () => {})).toBe(0);
  expect([loadConfig().voice.bind, readFileSync(pairedPath(), "utf8") !== ""]).toEqual(["127.0.0.1", true]);
});

test("doctor tells a broken relay.json from one that is not there", async () => {
  const { sys } = computer();
  initConfig({ bind: "127.0.0.1", project: home, relay: true });
  const said = async () => (await examine(sys)).find((s) => s.id === "relay");
  expect(await said()).toMatchObject({ state: "owner", detail: "chosen, but it has no address and keys yet" });
  writeFileSync(relayPath(), '{"address": "wss://');
  expect(await said()).toMatchObject({ state: "owner", detail: `${relayPath()} is broken`, fix: expect.stringContaining("relay`") });
});

test("unpair changes what the phone's token is good for, with a relay and without", () => {
  const { sys } = computer({ tailscale: true });
  initConfig({ bind: IP, project: home });
  writePaired(new Date());
  expect(unpair(sys, () => {})).toBe(0);
  expect(loadConfig().voice.room).toMatch(/^talkative-[0-9a-f]{16}$/);
  expect(readFileSync(pairedPath(), "utf8")).toBe("");
  setRelay(true);
  saveRelay({ ...keys(), pairing: newRelayPairing() });
  // until the next start the voice side may still be the one without the relay
  const { room } = loadConfig().voice;
  expect(unpair(sys, () => {})).toBe(0);
  expect(loadRelay()).toEqual(keys());
  expect(loadConfig().voice.room).not.toBe(room);
});

test("where only the agents are, unpair changes nothing and says where to run it", () => {
  const path = join(process.env.TALKATIVE_HOME!, "config.json");
  const { sys } = computer({ tailscale: true });
  const said: string[] = [];
  for (const byRelay of [false, true]) {
    initConfig({ bind: "100.99.99.99", project: home, live: true, force: true, relay: byRelay });
    const before = readFileSync(path, "utf8");
    expect(unpair(sys, (s) => said.push(s))).toBe(1);
    expect(errors.at(-1)).toContain("100.99.99.99");
    expect([said, readFileSync(path, "utf8"), existsSync(pairedPath())]).toEqual([[], before, false]);
  }
});

test("where only the agents are, pair says which computer shows the code", async () => {
  const { sys } = computer({ tailscale: true });
  for (const byRelay of [false, true]) {
    initConfig({ bind: "100.99.99.99", project: home, live: true, force: true, relay: byRelay });
    expect(await pair({ print: () => {}, wait: false, sys })).toBe(1);
    expect(errors.at(-1)).toBe("The voice side is on another computer, 100.99.99.99, and the iPhone pairs with that one: run this there.");
  }
});

test("unpair works where the phone was paired, also without the Tailscale address from then", () => {
  const { sys } = computer();
  // the voice side made its keys here, and Tailscale has been taken off since
  initConfig({ bind: IP, project: home });
  writeFileSync(join(process.env.TALKATIVE_HOME!, "keys.json"), "{}");
  expect(unpair(sys, () => {})).toBe(0);
  expect(loadConfig().voice.room).toMatch(/^talkative-[0-9a-f]{16}$/);
  setRelay(true);
  saveRelay({ ...keys(), pairing: newRelayPairing() });
  expect(unpair(sys, () => {})).toBe(0);
  expect(loadRelay()).toEqual(keys());
  // set up by a relay from the beginning, and not started yet
  rmSync(process.env.TALKATIVE_HOME!, { recursive: true });
  initConfig({ bind: "127.0.0.1", project: home, relay: true });
  saveRelay({ ...keys(), pairing: newRelayPairing() });
  expect(unpair(sys, () => {})).toBe(0);
  expect([loadRelay(), errors]).toEqual([keys(), []]);
});

test("unpair does not claim to have unpaired by a file it cannot read, and typing the keys again does it", async () => {
  const { sys } = computer();
  initConfig({ bind: "127.0.0.1", project: home, relay: true });
  saveRelay({ ...keys(), pairing: newRelayPairing() });
  writePaired(new Date());
  const cut = readFileSync(relayPath(), "utf8").slice(0, 40);
  writeFileSync(relayPath(), cut);
  const said: string[] = [];
  expect(unpair(sys, (s) => said.push(s))).toBe(1);
  expect(errors.at(-1)).toContain("may still be paired");
  expect([said, readFileSync(relayPath(), "utf8"), readFileSync(pairedPath(), "utf8") !== ""]).toEqual([[], cut, true]);
  expect(await relay(sys, [], () => {}, typed())).toBe(0);
  expect([loadRelay(), readFileSync(pairedPath(), "utf8")]).toEqual([keys(), ""]);
});

test("pair by a relay asks the voice side for a code, shows it, and stays until it was used", async () => {
  initConfig({ bind: "127.0.0.1", project: home, relay: true });
  expect(await pair({ print: () => {}, wait: false })).toBe(1);
  expect(errors.at(-1)).toContain("no relay yet");
  saveRelay(keys());
  writeCode("");
  const link = relayPairLink(newRelayOffer(keys()));
  /** The voice side, as far as this command sees it. */
  const voice = async (then: () => void) => {
    while (!existsSync(pairRequestPath())) await Bun.sleep(2);
    rmSync(pairRequestPath());
    writeCode("");
    await Bun.sleep(5);
    writeCode(link);
    await Bun.sleep(40);
    then();
  };
  const out: string[] = [];
  const run = () => pair({ print: (s) => out.push(s), wait: true, everyMs: 5 });
  void voice(() => (writePaired(new Date()), writeCode("")));
  expect(await run()).toBe(0);
  expect(scan(out[0]!)).toBe(link);
  expect(out.at(-1)).toStartWith("Paired.");
  // a long name of a project makes a code that is too high for a small window
  const long = relayScreen(relayPairLink(newRelayOffer({ ...keys(), address: `wss://${"n".repeat(60)}.livekit.cloud` })));
  expect(long).toContain("lines high");
  expect(out[0]).not.toContain("lines high");
  void voice(() => writeCode(""));
  expect(await run()).toBe(1);
  expect(out.at(-1)).toContain("no longer good");
  expect(readFileSync(codePath(), "utf8").trim()).toBe("");
});

test("the sound server: one that runs is used, ours is started and taken away, the owner's own is left alone", async () => {
  initConfig({ bind: "127.0.0.1", project: home });
  const { voice } = loadConfig();
  const page = "http://127.0.0.1:7880";
  const runs = computer({ pages: { [page]: 200 } });
  expect(await new SoundServer(runs.sys, voice).start()).toBe(true);
  expect(runs.ran).toEqual([]);
  expect(await new SoundServer(computer().sys, voice, 50).start()).toBe(false);
  const { sys, ran, pages } = computer({ livekit: true });
  const run = sys.run;
  sys.run = async (argv) => (argv.includes("restart") && (pages[page] = 200), run(argv));
  const ours = new SoundServer(sys, voice);
  expect(await ours.start()).toBe(true);
  expect(ran).toContain("systemctl --user restart talkative-livekit.service");
  await ours.stop();
  expect(ran).toContain("systemctl --user disable --now talkative-livekit.service");
  const unit = join(home, ".config", "systemd", "user", "talkative-livekit.service");
  writeFileSync(unit, "[Unit]\n");
  ran.length = 0;
  await ours.stop();
  expect(ran.join()).not.toContain("disable");
});
