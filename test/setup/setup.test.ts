import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initConfig, loadConfig, setBind, setHarnessesOff, setSpeech, setTerminals, writePaired } from "../../src/config";
import type { Answer } from "../../src/relay";
import { doctor, examine, table } from "../../src/setup/doctor";
import { APP, fetchModels, modelDir, MODELS as DOWNLOADS, modelsFolder, RESEARCH_MODEL, VOICE_MODEL } from "../../src/setup/parts";
import { foreign, manager, plist, SERVICES, unit, write } from "../../src/setup/services";
import { live, setup, start, uninstall } from "../../src/setup/setup";
import type { Sys } from "../../src/setup/system";

let home: string;
beforeEach(() => { process.env.TALKATIVE_HOME = join((home = mkdtempSync(join(tmpdir(), "talkative-setup-"))), ".talkative"); });
afterEach(() => {
  delete process.env.TALKATIVE_HOME;
  rmSync(home, { recursive: true, force: true });
});

const IP = "100.101.102.103";
const UP = JSON.stringify({ BackendState: "Running", Self: { TailscaleIPs: [IP, "fd7a::1"], DNSName: "pc.tail1.ts.net." }, Peer: { a: { OS: "iOS" } } });

/** A computer with these programs, pages and answers, that keeps what was run on it. */
function computer(o: { status?: string; pages?: string[]; there?: string[]; platform?: string; answers?: Record<string, string>; engine?: boolean; addresses?: string[]; relay?: Answer; fails?: (line: string) => boolean } = {}) {
  const ran: string[] = [];
  const pages = new Set(o.pages ?? []);
  const sys: Sys = {
    platform: o.platform ?? "linux", arch: "arm64", home, addresses: () => o.addresses ?? [IP, "100.101.102.104", "127.0.0.1"],
    which: (n) => (n === "tailscale" && o.status !== undefined ? "/usr/bin/tailscale" : n === "uv" ? "/usr/bin/uv" : null),
    exists: (p) => existsSync(p) || (o.there ?? []).some((t) => p.endsWith(t)),
    run: async (argv) => {
      const line = argv.join(" ");
      ran.push(line);
      if (o.fails?.(line)) return { code: 1, out: "", err: "no such thing" };
      const answer = Object.entries(o.answers ?? {}).find(([k]) => line.includes(k))?.[1];
      if (answer !== undefined) return { code: 0, out: answer, err: "" };
      if (line.includes("status --json")) return { code: 0, out: o.status ?? "", err: "" };
      if (line.includes("import numpy")) return { code: o.engine === false ? 1 : 0, out: "", err: "" };
      if (line.includes("is-system-running")) return { code: 0, out: "running\n", err: "" };
      return { code: 0, out: "", err: "" };
    },
    get: async (url) => (pages.has(url) ? { status: url.includes("7880") ? 200 : url.includes("7891") ? 426 : 404, text: "" } : null),
    relay: async () => o.relay ?? "ok",
  };
  return { sys, ran, pages };
}
const MODELS = ["sherpa-onnx-moonshine-base-en-int8", "vits-piper-en_US-kristin-medium"];
const RUNNING = [`http://${IP}:7880/`, `http://${IP}:7890/`];

test("a bare computer: everything is listed in the order it has to happen, and nothing is changed", async () => {
  const { sys, ran } = computer();
  const steps = await examine(sys);
  expect(steps.map((s) => [s.id, s.state])).toEqual([
    ["tailscale", "owner"], ["config", "todo"], ["models", "todo"], ["speech", "todo"], ["livekit", "todo"], ["voice", "todo"], ["phone", "owner"],
  ]);
  expect(existsSync(process.env.TALKATIVE_HOME!)).toBe(false);
  expect(ran.filter((r) => /enable|install|restart/.test(r))).toEqual([]);
  const out: string[] = [];
  expect(await doctor(sys, true, (s) => out.push(s))).toBe(1);
  expect(JSON.parse(out[0]!)).toMatchObject({ ready: false, next: "tailscale" });
});

test("a finished computer has nothing left to do", async () => {
  initConfig({ bind: IP, project: home, live: true });
  writeFileSync(join(process.env.TALKATIVE_HOME!, "live.json"), JSON.stringify({ url: "http://127.0.0.1:7892", token: "t" }));
  writePaired(new Date("2026-12-25T10:00:00Z"));
  const { sys } = computer({ status: UP, pages: RUNNING, there: [...MODELS, "/bin/python"] });
  const get = sys.get;
  sys.get = async (url) => (url.startsWith("http://127.0.0.1:7892") ? { status: 401, text: "" } : get(url));
  const steps = await examine(sys);
  expect(steps.filter((s) => s.state !== "ok")).toEqual([]);
  expect(await doctor(sys, false, () => {})).toBe(0);
  expect(table(steps)).toContain("paired on 2026-12-25");
});

test("doctor sees a Tailscale that is signed out, an address that changed, and a voice side elsewhere", async () => {
  const out = computer({ status: JSON.stringify({ BackendState: "NeedsLogin" }) });
  expect((await examine(out.sys))[0]).toMatchObject({ state: "owner", detail: "installed, but NeedsLogin", fix: "sudo tailscale up" });
  initConfig({ bind: "127.0.0.1", project: home });
  const moved = (await examine(computer({ status: UP }).sys)).find((s) => s.id === "config")!;
  expect(moved).toMatchObject({ state: "todo" });
  expect(moved.fix).toEndWith(`--bind ${IP}`);
  initConfig({ bind: "100.99.99.99", project: home, force: true, live: true });
  expect((await examine(computer({ status: UP }).sys)).map((s) => s.id)).toEqual(["tailscale", "config", "live"]);
});

test("setup writes a config for the sessions in terminals, on the Tailscale address, and is safe to repeat", async () => {
  const { sys, ran } = computer({ status: UP, there: [...MODELS, "livekit-server", "/bin/python"] });
  const said: string[] = [];
  expect(await setup(sys, [], (s) => said.push(s))).toBe(0);
  const c = loadConfig();
  expect(c.voice.bind).toBe(IP);
  expect(c.agent.live).toEqual({ port: 7892 });
  expect(existsSync(join(process.env.TALKATIVE_HOME!, "livekit.yaml"))).toBe(true);
  expect(await setup(sys, [], () => {})).toBe(0);
  expect(loadConfig()).toEqual(c);
  // it starts nothing: that is a step of its own
  expect(ran.filter((r) => /systemctl.*(enable|restart|start)/.test(r))).toEqual([]);
  expect(await setup(sys, ["--bind", "100.101.102.104"], () => {})).toBe(0);
  expect(loadConfig()).toMatchObject({ linkSecret: c.linkSecret, voice: { bind: "100.101.102.104", livekitUrl: "ws://100.101.102.104:7880" }, agent: { voiceUrl: "ws://100.101.102.104:7891" } });
});

test("setup without an address stops before it makes anything", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  expect(await setup(computer({ status: "" }).sys, [], () => {})).toBe(1);
  expect(existsSync(join(process.env.TALKATIVE_HOME!, "config.json"))).toBe(false);
  expect(err.mock.calls[0]![0]).toContain("Tailscale is not up");
  err.mockRestore();
});

test("setup installs the engine with the pinned versions into a place of its own", async () => {
  const { sys, ran } = computer({ status: UP, there: [...MODELS, "livekit-server"], engine: false });
  await setup(sys, [], () => {});
  expect(ran.find((r) => r.startsWith("/usr/bin/uv"))).toContain("--frozen --no-default-groups --no-install-project");
  expect(loadConfig().voice.python).toBe(join(process.env.TALKATIVE_HOME!, "venv", "bin", "python"));
});

/** Downloads that work when `ok` says so of their address. Each unpacks to its folder, with nothing of worth in it. */
function downloads(sys: Sys, ok: (url: string) => boolean): Disposable {
  const { run } = sys;
  const sums = Object.values(DOWNLOADS).map((d) => [d, d.sha256] as const);
  for (const [d] of sums) d.sha256 = createHash("sha256").update(d.url).digest("hex");
  sys.run = async (argv, o) => {
    const url = argv.at(-1)!;
    if (argv[0] === "curl" && !ok(url)) return { code: 6, out: "", err: "could not resolve host" };
    if (argv[0] === "curl") writeFileSync(argv[argv.indexOf("-o") + 1]!, url);
    if (argv[0] === "tar") mkdirSync(join(argv[argv.indexOf("-C") + 1]!, Object.keys(DOWNLOADS).find((n) => argv[2]!.includes(n))!));
    return run(argv, o);
  };
  return { [Symbol.dispose]: () => { for (const [d, sum] of sums) d.sha256 = sum; } };
}
const tts = () => loadConfig().voice.tts;
/** As 0.7.0 wrote it, which did not say whether the owner had chosen it. */
function had(voice: string): void {
  const path = join(process.env.TALKATIVE_HOME!, "config.json");
  writeFileSync(path, readFileSync(path, "utf8").replace(/"tts": "[^"]+"/, `"tts": "${voice}"`));
}
/** Set up by 0.7.0: the voice for research only, and these models. */
function older(...there: string[]): string {
  initConfig({ bind: IP, project: home, live: true });
  had("piper-medium");
  const models = join(process.env.TALKATIVE_HOME!, "models");
  for (const name of there) mkdirSync(join(models, name), { recursive: true });
  return models;
}

test("a computer with the voice for research only changes to the free one, and keeps a choice made after that", async () => {
  const models = older(MODELS[0]!, RESEARCH_MODEL);
  const { sys } = computer({ status: UP, there: ["livekit-server", "/bin/python"] });
  let online = false;
  using _ = downloads(sys, () => online);
  expect((await examine(sys)).find((s) => s.id === "models")).toMatchObject({ state: "todo", detail: "67 MB to download" });
  // without the new one, the old one stays
  await expect(setup(sys, [], () => {})).rejects.toThrow("could not download");
  expect(tts()).toBe("piper-medium");
  online = true;
  const said: string[] = [];
  expect(await setup(sys, [], (s) => said.push(s))).toBe(0);
  expect(tts()).toBe("piper-kristin");
  expect(said.join("\n")).toContain("Kristin");
  expect(existsSync(join(models, RESEARCH_MODEL))).toBe(true);
  setSpeech({ tts: "piper-medium" });
  expect(await setup(sys, [], () => {})).toBe(0);
  expect(tts()).toBe("piper-medium");
  // once its files are gone it cannot speak, whoever chose it
  rmSync(join(models, RESEARCH_MODEL), { recursive: true });
  expect((await examine(sys)).find((s) => s.id === "models")!.state).toBe("todo");
  expect(await setup(sys, [], () => {})).toBe(0);
  expect(tts()).toBe("piper-kristin");
});

test("it changes too when the free voice came before the rest did, and leaves another voice alone", async () => {
  older(RESEARCH_MODEL);
  const { sys } = computer({ status: UP, there: ["livekit-server", "/bin/python"] });
  let all = false;
  using _ = downloads(sys, (url) => all || url.includes(VOICE_MODEL));
  await expect(setup(sys, [], () => {})).rejects.toThrow("could not download");
  // the one that works goes on after the other has failed
  for (const end = Date.now() + 4_000; !modelDir(sys, VOICE_MODEL) && Date.now() < end; ) await Bun.sleep(5);
  expect(modelDir(sys, VOICE_MODEL)).not.toBeNull();
  all = true;
  expect(await setup(sys, [], () => {})).toBe(0);
  expect(tts()).toBe("piper-kristin");
  had("kokoro");
  expect(await setup(sys, [], () => {})).toBe(0);
  expect(tts()).toBe("kokoro");
});

test("a model goes where the others are: the voice side looks in one folder", async () => {
  const beside = join(process.env.TALKATIVE_HOME!, "models");
  const checkout = join(APP, "models");
  expect(modelsFolder(() => false)).toBe(beside);
  expect(modelsFolder((p) => p === checkout)).toBe(checkout);
  expect(modelsFolder(() => true)).toBe(beside);
  // what only the other folder has does not count
  const { sys, ran } = computer();
  sys.exists = (p) => p === beside || p === join(checkout, VOICE_MODEL);
  expect(modelDir(sys, VOICE_MODEL)).toBeNull();
  // a checkout with models gets the next one there. This one may have none
  const none = !existsSync(checkout);
  sys.exists = (p) => p === checkout || p === join(checkout, MODELS[0]!);
  const run = sys.run;
  sys.run = async (argv, o) => (await run(argv, o), { code: 1, out: "", err: "no" });
  await expect(fetchModels(sys, () => {})).rejects.toThrow("could not download");
  if (none) rmdirSync(checkout);
  expect(ran.at(-1)).toContain(`-o ${checkout}/.fetch-`);
  expect(existsSync(beside)).toBe(false);
});

test("start installs and starts the services, and leaves alone what the owner wrote or runs already", async () => {
  initConfig({ bind: IP, project: home, live: true });
  const units = join(home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(join(units, "talkative-agent.service"), "[Unit]\nDescription=my own\n");
  const { sys, ran, pages } = computer({ status: UP, pages: [RUNNING[1]!], there: ["livekit-server"] });
  const said: string[] = [];
  expect(await start(sys, [], (s) => said.push(s))).toBe(0);
  expect(ran).toContain("systemctl --user restart talkative-livekit.service talkative-voice.service");
  expect(readFileSync(join(units, "talkative-agent.service"), "utf8")).toContain("my own");
  expect(said.join("\n")).toContain("Left alone");
  // LiveKit in Docker has the port
  pages.add(RUNNING[0]!);
  ran.length = 0;
  await start(sys, ["--force"], (s) => said.push(s));
  expect(ran).toContain("systemctl --user restart talkative-voice.service talkative-agent.service");
  expect(readFileSync(join(units, "talkative-agent.service"), "utf8")).toContain("Written by `talkative start`");
  ran.length = 0;
  await uninstall(sys, () => {});
  expect(ran).toContain("systemctl --user disable --now talkative-agent.service");
  expect(SERVICES.filter((s) => existsSync(join(units, `talkative-${s}.service`)))).toEqual([]);
  expect(existsSync(join(process.env.TALKATIVE_HOME!, "config.json"))).toBe(true);
});

test("LiveKit is told twice to stop: after the first time it waits until everybody has left its rooms", async () => {
  initConfig({ bind: IP, project: home, live: true });
  for (const platform of ["linux", "darwin"]) {
    const { sys, ran } = computer({ status: UP, platform, there: ["livekit-server"] });
    const m = (await manager(sys))!;
    const signals = () => ran.filter((r) => /livekit/.test(r) && /kill|disable|restart|bootout/.test(r)).map((r) => /kill|disable|restart|bootout/.exec(r)![0]);
    await m.start(["livekit", "voice"]);
    expect(signals()).toEqual(["kill", platform === "linux" ? "restart" : "bootout"]);
    ran.length = 0;
    await m.remove(["voice", "livekit"]);
    expect(signals()).toEqual(["kill", platform === "linux" ? "disable" : "bootout"]);
    ran.length = 0;
    await m.start(["voice"]);
    expect(ran.join()).not.toContain("kill");
  }
});

test("the service files name this program, survive odd paths, and are not taken for the owner's own", async () => {
  initConfig({ bind: IP, project: home });
  const { sys } = computer({ there: ["livekit-server"] });
  sys.home = "/home/a b/50%";
  expect(unit(sys, "voice")).toContain(`ExecStart="${process.execPath}"`);
  expect(unit(sys, "voice")).toContain("/home/a b/50%%/.local/bin");
  expect(plist({ ...sys, home: "/Users/a&b" }, "agent")).toContain("/Users/a&amp;b/.local/bin");
  const m = (await manager({ ...sys, home }))!;
  write(m, "voice");
  expect(foreign(m, SERVICES)).toEqual([]);
  const mac = (await manager({ ...sys, home, platform: "darwin" }))!;
  expect(mac.file("agent")).toBe(join(home, "Library/LaunchAgents/io.github.d0br1n.talkative.agent.plist"));
});

test("a service finds the harnesses' settings where the owner's shell has them, and knows of no others", () => {
  initConfig({ bind: IP, project: home });
  const { sys } = computer({ there: ["livekit-server"] });
  const names = ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "PI_CODING_AGENT_DIR"];
  const was = names.map((n) => process.env[n]);
  try {
    for (const n of names) process.env[n] = `/home/a b/${n}`;
    for (const n of names) {
      expect(unit(sys, "agent")).toContain(`\nEnvironment="${n}=/home/a b/${n}"\n`);
      expect(plist(sys, "agent")).toContain(`<key>${n}</key><string>/home/a b/${n}</string>`);
    }
    delete process.env.CLAUDE_CONFIG_DIR;
    process.env.XDG_CONFIG_HOME = "";
    for (const text of [unit(sys, "agent"), plist(sys, "agent")]) {
      expect(names.filter((n) => text.includes(n))).toEqual(["CODEX_HOME", "PI_CODING_AGENT_DIR"]);
      expect(text).not.toContain("undefined");
    }
  } finally {
    names.forEach((n, i) => (was[i] === undefined ? delete process.env[n] : (process.env[n] = was[i])));
  }
});

test("live sessions are switched on and off without touching the rest", () => {
  initConfig({ bind: IP, project: home });
  const before = loadConfig();
  live(["on"], () => {});
  expect(loadConfig().agent.live).toEqual({ port: 7892 });
  live(["off"], () => {});
  expect(loadConfig()).toEqual(before);
  // what was set about them is kept for when they are on again
  setTerminals(true);
  setHarnessesOff(["codex"]);
  expect(loadConfig().agent.live).toEqual({ port: 7892, off: ["codex"] });
  live(["off"], () => {});
  live(["off"], () => {});
  expect(loadConfig().agent.live).toBeUndefined();
  live(["on"], () => {});
  live(["on"], () => {});
  expect(loadConfig().agent.live).toEqual({ port: 7892, off: ["codex"] });
  setHarnessesOff([]);
  expect(loadConfig().agent.live).toEqual({ port: 7892 });
  expect(() => live([], () => {})).toThrow("usage");
  expect(() => setBind("0.0.0.0")).toThrow("never 0.0.0.0");
});

/** What `setup` leaves on the computer that has the voice side. */
const voiceSide = (bind: string) => {
  initConfig({ bind, project: home, live: true });
  writeFileSync(join(process.env.TALKATIVE_HOME!, "keys.json"), "{}");
};
const step = (steps: Awaited<ReturnType<typeof examine>>, id: string) => steps.find((s) => s.id === id);

test("an address that Tailscale took away is not another computer's voice side", async () => {
  voiceSide("100.99.99.99");
  writePaired(new Date("2026-12-25T10:00:00Z"));
  const moved = await examine(computer({ status: UP }).sys);
  expect(step(moved, "config")).toMatchObject({ state: "todo", fix: expect.stringContaining(`setup --bind ${IP}`) });
  expect(step(moved, "voice")).toMatchObject({ state: "todo" });
  // and with Tailscale off, nobody has the address
  const off = await examine(computer({ status: JSON.stringify({ BackendState: "Stopped" }), addresses: ["127.0.0.1", "192.168.1.5"] }).sys);
  expect(off.map((s) => s.id)).toContain("voice");
  expect(step(off, "config")!.detail).not.toContain("another computer");
  const err = spyOn(console, "error").mockImplementation(() => {});
  const { sys, ran } = computer({ status: UP, there: ["livekit-server"] });
  expect(await start(sys, [], () => {})).toBe(1);
  expect(err.mock.calls[0]![0]).toContain("100.99.99.99");
  expect(ran.filter((r) => /enable|restart/.test(r))).toEqual([]);
  err.mockRestore();
  // the phone knows the old address: it has to pair again
  setBind(IP);
  expect(step(await examine(computer({ status: UP }).sys), "phone")).toMatchObject({ state: "owner" });
});

test("an address of this computer's that is not Tailscale's was chosen by the owner", async () => {
  voiceSide("192.168.1.5");
  expect(step(await examine(computer({ status: UP, addresses: [IP, "192.168.1.5"] }).sys), "config")).toMatchObject({ state: "ok" });
});

test("on the computer that has only the agents, setup gets no speech and makes no keys", async () => {
  initConfig({ bind: "100.99.99.99", project: home, live: true });
  const { sys, ran } = computer({ status: UP, engine: false });
  expect(await setup(sys, [], () => {})).toBe(0);
  expect(ran.filter((r) => /curl|uv/.test(r))).toEqual([]);
  expect(existsSync(join(process.env.TALKATIVE_HOME!, "keys.json"))).toBe(false);
  expect(loadConfig().voice.bind).toBe("100.99.99.99");
});

test("setup does not take an address that this computer does not have", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  expect(await setup(computer({ status: UP }).sys, ["--bind", "100.1.2.3"], () => {})).toBe(1);
  expect(existsSync(join(process.env.TALKATIVE_HOME!, "config.json"))).toBe(false);
  err.mockRestore();
});

test("a LiveKit service without its program stops neither doctor nor uninstall", async () => {
  voiceSide(IP);
  const units = join(home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(join(units, "talkative-livekit.service"), "# Written by `talkative start`.\n");
  const { sys } = computer({ status: UP });
  expect(step(await examine(sys), "livekit")).toMatchObject({ state: "todo" });
  expect(await uninstall(sys, () => {})).toBe(0);
  expect(existsSync(join(units, "talkative-livekit.service"))).toBe(false);
});

test("doctor --json is JSON whatever is in the files", async () => {
  voiceSide(IP);
  writeFileSync(join(process.env.TALKATIVE_HOME!, "live.json"), '{"url": "http://127');
  const out: string[] = [];
  await doctor(computer({ status: UP }).sys, true, (s) => out.push(s));
  expect(JSON.parse(out[0]!).steps.find((s: { id: string }) => s.id === "live").state).toBe("todo");
  // setup does not mend a config that cannot be read, so it is not the fix
  writeFileSync(join(process.env.TALKATIVE_HOME!, "config.json"), "{");
  const broken = step(await examine(computer({ status: UP }).sys), "config")!;
  expect(broken).toMatchObject({ state: "owner", detail: expect.stringContaining("cannot read") });
  expect(broken.fix).toContain("config.json");
});

test("a proxy or a stranger on the port is not a voice side that runs", async () => {
  voiceSide(IP);
  const { sys } = computer({ status: UP, there: ["livekit-server"] });
  sys.get = async () => ({ status: 503, text: "" });
  const steps = await examine(sys);
  expect(step(steps, "voice")).toMatchObject({ state: "todo", detail: "not running" });
});

test("without a service manager the commands are for the owner to run, and uninstall does not claim to have stopped anything", async () => {
  voiceSide(IP);
  const { sys } = computer({ status: UP, answers: { "is-system-running": "offline" } });
  const voice = step(await examine(sys), "voice")!;
  expect(voice).toMatchObject({ state: "owner" });
  expect(voice.fix).toContain("terminal");
  const units = join(home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(join(units, "talkative-voice.service"), "# Written by `talkative start`.\n");
  const err = spyOn(console, "error").mockImplementation(() => {});
  expect(await uninstall(sys, () => {})).toBe(1);
  expect(existsSync(join(units, "talkative-voice.service"))).toBe(true);
  err.mockRestore();
});

test("uninstall says so when a service does not stop", async () => {
  voiceSide(IP);
  const units = join(home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(join(units, "talkative-voice.service"), "# Written by `talkative start`.\n");
  const { sys } = computer({ fails: (l) => l.includes("disable") });
  await expect(uninstall(sys, () => {})).rejects.toThrow("disable --now talkative-voice.service");
  expect(existsSync(join(units, "talkative-voice.service"))).toBe(true);
});

test("doctor names what a harness still needs, and is done without it", async () => {
  initConfig({ bind: IP, project: home, live: true });
  mkdirSync(join(home, ".qwen", "extensions", "talkative-qwen", "qwen"), { recursive: true });
  writeFileSync(join(home, ".qwen", "settings.json"), "{}");
  writeFileSync(join(home, ".qwen", "extensions", "talkative-qwen", "qwen", "qwen"), "");
  const { sys } = computer({ status: UP, pages: RUNNING, there: [...MODELS, "/bin/python"] });
  const harnesses = async () => (await examine(sys)).filter((s) => s.id.startsWith("harness-"));
  const [step, ...others] = await harnesses();
  expect(others).toEqual([]);
  expect(step).toMatchObject({ id: "harness-qwen", title: "Qwen Code", state: "info", detail: "its sessions are not linked yet. Start it through Talkative" });
  writeFileSync(join(home, ".bashrc"), `${step!.fix}\n`);
  expect(await harnesses()).toEqual([]);
});

test("sessions in terminals are the owner's choice when a single Claude runs", async () => {
  initConfig({ bind: IP, project: "/home/me/shop" });
  expect(step(await examine(computer({ status: UP }).sys), "live")).toMatchObject({ state: "info", detail: expect.stringContaining("/home/me/shop") });
});

test("without a network doctor says that it could not look, and nothing else", async () => {
  voiceSide(IP);
  const steps = await examine(computer({ addresses: ["127.0.0.1"] }).sys);
  expect(steps.map((s) => [s.id, s.state])).toEqual([["network", "owner"]]);
});

test("a phone that paired with an earlier version counts as paired", async () => {
  voiceSide(IP);
  writeFileSync(join(process.env.TALKATIVE_HOME!, "phone.log"), "2026-12-01T10:00:00Z info joined\n");
  expect(step(await examine(computer({ status: UP }).sys), "phone")).toMatchObject({ state: "ok" });
});

test("a launch agent the owner wrote is left alone, and one that is still stopping is started again", async () => {
  voiceSide(IP);
  let tries = 0;
  const { sys } = computer({ platform: "darwin", there: ["livekit-server"], fails: (l) => l.includes("bootstrap") && tries++ === 0 });
  const m = (await manager(sys))!;
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(m.file("agent"), "<plist><string>io.github.d0br1n.talkative.agent</string><string>/my/own</string></plist>");
  expect(foreign(m, SERVICES)).toEqual(["agent"]);
  write(m, "voice");
  expect(foreign(m, ["voice"])).toEqual([]);
  await m.start(["voice"]);
  expect(tries).toBe(2);
});
