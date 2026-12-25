import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pairScreen } from "../../src/setup/pair";
import { pairLink } from "../../src/shared/pair-link";
import { scan } from "../setup/scan";
import { check, SCENARIOS, Terminal, type World } from "./check";
import { QUESTION, sleep } from "./model";
import { chatModel } from "./model-chat";

const OPENCODE = process.env.TALKATIVE_CHECK_OPENCODE ?? "opencode";
const PAIR = { host: "100.101.102.103", port: 7890, code: "amber wire lantern" };
/** Set by `prepare`: nothing of OpenCode runs without the scratch home in it. */
let env: Record<string, string> | null = null;

const run = (argv: string[], cwd: string): string => {
  if (!env?.HOME) throw new Error("no scratch home");
  const p = Bun.spawnSync(argv, { env, cwd });
  if (p.exitCode !== 0) throw new Error(`${argv.join(" ")}: ${p.stderr}${p.stdout}`);
  return `${p.stdout}`;
};
const listed = (w: World) => w.a.last("sessions").sessions.map((s) => s.id).join();
const only = (w: World) => {
  if (w.a.out.some((m) => m.t === "sessions" && m.sessions.some((s) => s.id !== w.id)) || listed(w) !== w.id) throw new Error(`it lists ${listed(w)}`);
};

await check({
  name: "opencode",
  model: () => {
    const model = chatModel({
      // [[run subagent sleep 1]] has a subagent run it
      run: (command) => command.startsWith("subagent ")
        ? ["subagent", { agent: "general", description: "Do as asked", prompt: `[[run ${command.slice(9)}]]` }]
        : ["shell", { command, description: "Do as asked" }],
      ask: () => ["question", { questions: [{ question: QUESTION.text, header: "Colour", options: QUESTION.options.map((label) => ({ label, description: label })) }] }],
    });
    // one server runs behind all terminals, and goes on without them
    return { ...model, stop: () => { if (env?.HOME) run([OPENCODE, "service", "stop"], env.HOME); model.stop(); } };
  },
  prepare({ home, project, model, plugin }) {
    env = { HOME: home, PATH: process.env.PATH!, OPENCODE_DISABLE_AUTOUPDATE: "1" };
    const config = join(home, ".config", "opencode");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "opencode.json"), JSON.stringify({
      model: "check/scripted",
      providers: { check: { name: "Check", package: "aisdk:@ai-sdk/openai-compatible", settings: { baseURL: `${model.url}/v1`, apiKey: "none" }, models: { scripted: { name: "Scripted" } } } },
      permissions: [{ action: "shell", resource: "*", effect: "ask" }, { action: "shell", resource: "sleep *", effect: "allow" }],
    }));
    // stands in for the installed program: the voice side is not part of this check
    mkdirSync(join(home, ".talkative", "bin"));
    writeFileSync(join(home, ".talkative", "bin", "talkative"), `#!/bin/sh\ncat <<'E'\n${pairScreen(PAIR)}\nE\n`, { mode: 0o755 });
    // the owner's own server may have the usual port
    const free = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = String(free.port);
    free.stop(true);
    run([OPENCODE, "service", "set", "port", port], project);
    // as an owner installs it from GitHub, only from a repository on this machine
    const repo = join(home, "repo");
    cpSync(plugin, join(repo, "plugins", "talkative"), { recursive: true });
    // version 1 reads this one, and version 2 must not
    cpSync(join(plugin, "..", "..", "package.json"), join(repo, "package.json"));
    for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=check", "-c", "user.email=check@example.invalid", "commit", "-qm", "check"]]) run(["git", ...args], repo);
    run([OPENCODE, "plugin", "add", `git+file://${repo}#path:plugins/talkative`], project);
    return { argv: [OPENCODE], env };
  },
  async ready(t) {
    // it has read its models
    await t.until(/Build · Scripted/);
    await sleep(500);
    // there is no session before the first words
    await t.type("hello from the desk");
    await sleep(300);
    await t.keys("Enter");
    await t.until(/Hello from the model/);
    await sleep(500);
  },
  extra: {
    /** The code can be scanned off the screen of a small window, and no request to the model holds it. */
    async pairCode(w) {
      await w.t.resize(80, 24);
      await sleep(300);
      await w.t.type("/talkative-qr");
      await sleep(500);
      await w.t.keys("Enter");
      await w.t.until((s) => s.split("\n").filter((l) => /[▀▄█]{3}/.test(l)).length > 12);
      await sleep(300);
      // it writes its colours out in full
      const read = scan((await w.t.colours()).replace(/([34]8);2;(\d+);(\d+);(\d+)/g, (_, which, r, g, b) => `${which};5;${+r + +g + +b > 600 ? 231 : 16}`));
      if (read !== pairLink(PAIR)) throw new Error(`a phone would read ${read}\n${await w.t.screen()}`);
      if (!/amber wire lantern/.test(await w.t.screen())) throw new Error("the code is not there to type");
      await w.t.keys("Escape");
      await w.t.resize(150, 50);
      await sleep(300);
      const o = w.say("hello after pairing");
      await w.wait("the reply", () => !!w.a.ended(o));
      if (w.model.bodies.some((b) => /amber.wire.lantern/.test(b))) throw new Error("the model was sent the pairing code");
    },
    /** A subagent is no session of its own, but what it asks is asked of the owner. */
    async subagent(w) {
      const o = w.say("[[run subagent touch sub.txt]]");
      const asked = () => w.a.all("approval").find((c) => c.summary.includes("touch sub.txt"));
      await w.wait("its approval", () => !!asked());
      only(w);
      w.a.c.decide(asked()!.id, true);
      await w.wait("the end", () => !!w.a.ended(o));
      await w.wait("the file", () => w.file("sub.txt"));
      await w.wait("rest", () => w.a.last("sessions").sessions[0]?.state === "idle");
      await sleep(1_000);
      only(w);
    },
    /** A stop while something is asked closes the dialog at the desk too: an answer there would go nowhere. */
    async stopAsking(w) {
      for (const [words, dialog] of [["[[run touch never.txt]]", /Permission required/], ["[[ask]]", /Which colour\?/]] as const) {
        const o = w.say(words);
        await w.t.until(dialog);
        await sleep(400);
        w.a.c.interrupt();
        await w.wait("the end", () => !!w.a.ended(o), 3_000);
        await w.t.until((s) => /Build · Scripted Check/.test(s), 3_000);
        await w.wait("rest", () => w.a.last("sessions").sessions[0]?.state === "idle");
      }
      if (w.file("never.txt")) throw new Error("it ran");
      await SCENARIOS.reply!(w);
    },
    /** What is said right after a stop gets its answer, whatever the stop still has to do. */
    async stopThenSay(w) {
      for (let i = 0; i < 6; i++) {
        const cards = w.a.all("approval").length;
        const first = w.say(i % 2 ? "[[run touch never.txt]]" : "[[slow]]");
        if (i % 2) await w.wait("the approval", () => w.a.all("approval").length > cards);
        w.a.c.interrupt();
        const next = w.say("only this");
        await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(next));
        if (!w.a.text(next).includes("You said: only this")) throw new Error(`round ${i}: it said "${w.a.text(next)}"`);
        if (/word|run/.test(w.a.text(first).replace("Let me run that.", ""))) throw new Error(`round ${i}: the first went on: ${w.a.text(first)}`);
        await w.wait("rest", () => w.a.last("sessions").sessions[0]?.state === "idle");
      }
      if (w.file("never.txt")) throw new Error("it ran");
    },
    /** Words that waited at a stop are not in what the model is sent later. */
    async takenBack(w) {
      const first = w.say("[[run sleep 4716]]");
      await w.wait("the command", () => w.a.all("tool").some((m) => m.phase === "start" && m.summary.includes("sleep 4716")));
      const second = w.say("a word taken back");
      await sleep(700);
      w.a.c.interrupt();
      await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second));
      const mark = w.model.bodies.length;
      await SCENARIOS.reply!(w);
      if (w.model.bodies.slice(mark).some((b) => b.includes("a word taken back"))) throw new Error("the model was sent the words");
    },
    /** Nobody sits at this one. */
    async headless(w) {
      // not `spawnSync`: the model it talks to is in this process
      const said = await new Response(Bun.spawn([OPENCODE, "run", "hello from a script"], { env: env!, cwd: w.project, stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout).text();
      if (!said.includes("Hello from the model")) throw new Error(`it said: ${said}`);
      await sleep(1_000);
      only(w);
    },
    /** Two terminals show the session: it is linked once, and stays linked while either is open. */
    async twoTerminals(w) {
      const other = new Terminal(`check-opencode-other-${process.pid}`);
      try {
        await other.start({ argv: [OPENCODE, "-s", w.id.replace("live-opencode-", "")], env: env! }, w.project);
        await other.until(/Hello from the model/);
        await sleep(3_000);
        const turns = w.a.all("turnStart").length;
        const lists = w.a.all("sessions").length;
        await SCENARIOS.reply!(w);
        await sleep(3_000);
        if (w.a.all("turnStart").length !== turns + 1) throw new Error("the turn was told twice");
        if (w.a.all("sessions").length > lists + 4) throw new Error("the two take the session from each other");
        only(w);
      } finally {
        await other.stop();
      }
      await sleep(500);
      await SCENARIOS.reply!(w);
    },
    /** The terminal that links the session is closed in the middle of a reply, and the other goes on with it. */
    async handover(w) {
      const other = new Terminal(`check-opencode-other-${process.pid}`);
      const claim = join(env!.HOME!, ".talkative", "open", w.id.replace("live-", ""));
      const show = { argv: [OPENCODE, "-s", w.id.replace("live-opencode-", "")], env: env! };
      try {
        await other.start(show, w.project);
        await other.until(/Hello from the model/);
        await w.wait("it to stand in line", () => existsSync(`${claim}.next`));
        await sleep(2_000);
        const from = w.a.out.length;
        const o = w.say("[[slow]]");
        await w.wait("a first word", () => w.a.text(o).length > 0);
        process.kill(Number(readFileSync(claim, "utf8")), "SIGHUP");
        await w.wait("the end", () => !!w.a.ended(o));
        const words = w.a.text(o).match(/word\d+/g)!;
        if (words.join() !== Array.from({ length: 40 }, (_, i) => `word${i}`).join()) throw new Error(`it said: ${words}`);
        await SCENARIOS.reply!(w);
        // and back
        await w.t.stop();
        await w.t.start(show, w.project);
        await w.t.until(/Build · Scripted/);
        await w.wait("it to stand in line again", () => existsSync(`${claim}.next`));
        await other.stop();
        await w.wait("the first to have it", () => !existsSync(`${claim}.next`));
        await SCENARIOS.reply!(w);
        if (w.a.out.slice(from).some((m) => m.t === "sessions" && m.focus !== w.id)) throw new Error("the phone lost the session");
      } finally {
        await other.stop();
      }
    },
    /** The skills came along, and the agent is told where their files are. */
    async setupCommand(w) {
      const before = w.model.bodies.length;
      const turns = w.a.all("turnStart").length;
      await w.t.type("/talkative-setup");
      await sleep(500);
      // the first picks it from the list
      await w.t.keys("Enter");
      await sleep(300);
      await w.t.keys("Enter");
      await w.wait("a turn", () => w.a.all("turnStart").length > turns);
      await w.wait("its end", () => !!w.a.ended(w.a.last("turnStart").turnId));
      const body = w.model.bodies.slice(before).find((b) => b.includes("# Set up Talkative"));
      const folder = /Base directory for this skill: ([^\\"]+)/.exec(body ?? "")?.[1];
      if (!folder || !existsSync(join(folder, "scripts", "install.sh")) || !existsSync(join(folder, "..", "talkative-pair", "SKILL.md"))) throw new Error(`the skill is in ${folder}`);
      for (const name of ["setup", "pair", "status"]) if (!body!.includes(`<id>talkative-${name}</id>`)) throw new Error(`${name} is not offered`);
    },
    /** `TALKATIVE_LIVE=off` in a terminal keeps its session out. */
    async liveOff(w) {
      const other = new Terminal(`check-opencode-off-${process.pid}`);
      try {
        await other.start({ argv: [OPENCODE], env: { ...env!, TALKATIVE_LIVE: "off" } }, w.project);
        await other.until(/Build · Scripted/);
        await sleep(500);
        await other.type("hello from the quiet one");
        await sleep(300);
        await other.keys("Enter");
        await other.until(/Hello from the model/);
        await sleep(2_000);
        only(w);
      } finally {
        await other.stop();
      }
    },
    /** OpenCode's own server starts anew, as after an update, in the middle of a reply. */
    async serverRestarts(w) {
      const o = w.say("[[slow]]");
      await w.wait("a first word", () => w.a.text(o).length > 0);
      await Bun.spawn([OPENCODE, "service", "restart"], { env: env!, cwd: w.project, stdout: "ignore", stderr: "ignore" }).exited;
      await w.wait("the end", () => !!w.a.ended(o), 15_000);
      await sleep(3_000);
      await w.wait("rest", () => w.a.last("sessions").sessions[0]?.state === "idle", 15_000);
      // it goes on by itself, and that is heard too
      if (!w.a.out.some((m) => m.t === "delta" && m.text.includes("The server restarted"))) throw new Error("what it said after the restart was lost");
      await SCENARIOS.reply!(w);
      only(w);
    },
    /** The agent side forgets everything in the middle of a reply. */
    async agentSideRestarts(w) {
      const o = w.say("[[slow]]");
      await w.wait("a first word", () => w.a.text(o).length > 0);
      w.a.server().stop();
      (w.a.live() as unknown as { sessions: Map<string, unknown> }).sessions.clear();
      await sleep(500);
      w.a.server().start();
      await w.wait("the end", () => !!w.a.ended(o));
      const words = w.a.text(o).match(/word\d+/g)!;
      if (words.join() !== Array.from({ length: 40 }, (_, i) => `word${i}`).join()) throw new Error(`it said: ${words}`);
      await SCENARIOS.reply!(w);
    },
  },
  approveAtDesk: ["Enter"],
  stopAtDesk: ["Escape", "Escape"],
  quit: ["C-c", "C-c"],
});
