import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { pairScreen } from "../../src/setup/pair";
import { pairLink } from "../../src/shared/pair-link";
import { scan } from "../setup/scan";
import { check, SCENARIOS, Terminal, type World } from "./check";
import { QUESTION, sleep } from "./model";
import { chatModel } from "./model-chat";

// version 1, `opencode-ai` on npm: `opencode.ts` checks version 2
const OPENCODE = process.env.TALKATIVE_CHECK_OPENCODE1 ?? "opencode";
const PAIR = { host: "100.101.102.103", port: 7890, code: "amber wire lantern" };
const HOME_SCREEN = /Build · Scripted Check/;
/** Filled in by `prepare`, which knows the version. */
const cannot: Record<string, string> = {};
/** Set by `prepare`: nothing of OpenCode runs without the scratch home in it. */
let env: Record<string, string> | null = null;

const run = (argv: string[], cwd: string): string => {
  if (!env?.HOME) throw new Error("no scratch home");
  const p = Bun.spawnSync(argv, { env, cwd });
  if (p.exitCode !== 0) throw new Error(`${argv.join(" ")}: ${p.stderr}${p.stdout}`);
  return `${p.stdout}`;
};
const sessions = (w: World) => w.a.last("sessions").sessions;
const listed = (w: World) => sessions(w).map((s) => s.id).join();
/** Nothing but the session of this terminal was in the list since then. */
const only = (w: World, from: number) => {
  if (w.a.out.slice(from).some((m) => m.t === "sessions" && m.sessions.some((s) => s.id !== w.id)) || listed(w) !== w.id) throw new Error(`it lists ${listed(w)}`);
};
const rest = (w: World) => w.wait("rest", () => sessions(w).find((s) => s.id === w.id)?.state === "idle");
const working = (w: World, command: string) => w.wait("the command", () => w.a.all("tool").some((m) => m.phase === "start" && m.summary.includes(command)));
/** Say it, and get the usual reply to exactly these words. */
async function answers(w: World, words: string): Promise<void> {
  const o = w.say(words);
  await w.wait("the reply", () => !!w.a.ended(o));
  if (!w.a.text(o).includes(`You said: ${words}`)) throw new Error(`to "${words}" it said "${w.a.text(o)}", ${JSON.stringify(w.a.ended(o))}`);
  await rest(w);
}
/** Do something with a second terminal. */
async function other(argv: string[], w: World, what: (t: Terminal) => Promise<void>, more: Record<string, string> = {}): Promise<void> {
  const t = new Terminal(`check-opencode-other-${process.pid}-${Date.now()}`);
  try {
    await t.start({ argv: [OPENCODE, ...argv], env: { ...env!, ...more } }, w.project);
    await what(t);
  } finally {
    await t.stop();
  }
}
/** A server that programs use, with one session in it. */
async function served(w: World, what: (url: string, id: string) => Promise<void>): Promise<void> {
  const free = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const url = `http://127.0.0.1:${free.port}`;
  free.stop(true);
  const server = Bun.spawn([OPENCODE, "serve", "--port", url.split(":").at(-1)!], { env: env!, cwd: w.project, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  try {
    let up = false;
    const look = async () => {
      while (!up) up = await fetch(`${url}/session`, { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok, () => sleep(200).then(() => false));
    };
    void look();
    await w.wait("the server", () => up, 20_000);
    const post = async (path: string, body: object) => (await (await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as { id: string };
    const { id } = await post("/session", {});
    await post(`/session/${id}/message`, { parts: [{ type: "text", text: "hello from a program" }] });
    await what(url, id);
  } finally {
    server.kill();
    await server.exited;
    await w.a.focused(w.id);
  }
}
async function enter(t: Terminal, words: string): Promise<void> {
  await t.type(words);
  await sleep(300);
  await t.keys("Enter");
}
/** The conversation as the model was sent it last, with its tools: not the request for a title. */
const sent = (w: World) => w.model.bodies.filter((b) => b.includes('"tools":[')).at(-1)!;

await check({
  name: "opencode",
  model: () => chatModel({
    // [[run subagent sleep 1]] has a subagent run it
    run: (command) => command.startsWith("subagent ")
      ? ["task", { subagent_type: "general", description: "Do as asked", prompt: `[[run ${command.slice(9)}]]` }]
      : ["bash", { command, description: "Do as asked" }],
    ask: () => ["question", { questions: [{ question: QUESTION.text, header: "Colour", options: QUESTION.options.map((label) => ({ label, description: label })) }] }],
  }),
  prepare({ home, project, model, plugin }) {
    env = { HOME: home, PATH: process.env.PATH!, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" };
    const [, minor] = run([OPENCODE, "--version"], project).trim().split(".").map(Number);
    if (minor! < 16) cannot.lostServer = "OpenCode tells its plugins only since 1.16 that the connection broke: the words said meanwhile are missing from the reply";
    const config = join(home, ".config", "opencode");
    // at its first start it gets a package of its own from npm, which can take a minute: it finds that done
    mkdirSync(join(config, "node_modules"), { recursive: true });
    writeFileSync(join(config, "package-lock.json"), JSON.stringify({ packages: { "": { dependencies: { "@opencode-ai/plugin": "*" } } } }));
    writeFileSync(join(config, "opencode.json"), JSON.stringify({
      model: "check/scripted",
      provider: { check: { name: "Check", npm: "@ai-sdk/openai-compatible", options: { baseURL: `${model.url}/v1`, apiKey: "none" }, models: { scripted: { name: "Scripted" } } } },
      permission: { bash: { "*": "ask", "sleep *": "allow" } },
    }));
    // stands in for the installed program: the voice side is not part of this check
    mkdirSync(join(home, ".talkative", "bin"));
    writeFileSync(join(home, ".talkative", "bin", "talkative"), `#!/bin/sh\ncat <<'E'\n${pairScreen(PAIR)}\nE\n`, { mode: 0o755 });
    // as an owner installs it from GitHub, only from a repository on this machine
    const repo = join(home, "repo");
    cpSync(plugin, join(repo, "plugins", "talkative"), { recursive: true });
    cpSync(join(plugin, "..", "..", "package.json"), join(repo, "package.json"));
    for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=check", "-c", "user.email=check@example.invalid", "commit", "-qm", "check"]]) run(["git", ...args], repo);
    run([OPENCODE, "plugin", `talkative-plugin@git+file://${repo}#path:plugins/talkative`, "--global"], project);
    return { argv: [OPENCODE], env };
  },
  async ready(t) {
    await t.until(HOME_SCREEN, 40_000);
    await sleep(1_000);
    // there is no session before the first words
    await enter(t, "hello from the desk");
    await t.until(/Hello from the model/);
    await sleep(500);
  },
  extra: {
    /** The code can be scanned off the screen of a small window, and no request to the model holds it. */
    async pairCode(w) {
      await w.t.resize(80, 24);
      await sleep(300);
      await enter(w.t, "/talkative-qr");
      await w.t.until((s) => s.split("\n").filter((l) => /[▀▄█]{3}/.test(l)).length > 12);
      await sleep(300);
      // it writes its colours out in full, or in a terminal that does not say it has them all as the nearest of 256
      const read = scan((await w.t.colours()).replace(/([34]8);2;(\d+);(\d+);(\d+)/g, (_, which, r, g, b) => `${which};5;${+r + +g + +b > 600 ? 231 : 16}`).replace(/([34]8;5);15(?!\d)/g, "$1;231"));
      if (read !== pairLink(PAIR)) throw new Error(`a phone would read ${read}\n${await w.t.screen()}`);
      if (!/amber wire lantern/.test(await w.t.screen())) throw new Error("the code is not there to type");
      await w.t.keys("Escape");
      await w.t.resize(150, 50);
      await sleep(300);
      await answers(w, "hello after pairing");
      if (w.model.bodies.some((b) => /amber.wire.lantern/.test(b))) throw new Error("the model was sent the pairing code");
    },
    /** A subagent is no session of its own, but what it asks is asked of the owner. */
    async subagent(w) {
      const from = w.a.out.length;
      const o = w.say("[[run subagent touch sub.txt]]");
      const asked = () => w.a.all("approval").find((c) => c.summary.includes("touch sub.txt"));
      await w.wait("its approval", () => !!asked());
      w.a.c.decide(asked()!.id, true);
      await w.wait("the end", () => !!w.a.ended(o));
      if (!w.file("sub.txt")) throw new Error("it did not run");
      if (!w.a.text(o).includes("Finished")) throw new Error(`it said: ${w.a.text(o)}`);
      await rest(w);
      await sleep(1_000);
      only(w, from);
    },
    /** A stop ends a subagent's command too. */
    async stopSubagent(w) {
      const o = w.say("[[run subagent sleep 4717]]");
      const running = () => Bun.spawnSync(["pgrep", "-xf", "sleep 4717"]).exitCode === 0;
      await w.wait("its command", running);
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(o) && !running(), 4_000);
      await answers(w, "after a subagent");
    },
    /** A stop while something is asked closes the dialog at the desk too: an answer there would go nowhere. */
    async stopAsking(w) {
      for (const [words, dialog] of [["[[run touch never.txt]]", /Permission required/], ["[[ask]]", /Which colour\?/], ["[[run subagent touch never.txt]]", /Permission required/]] as const) {
        const o = w.say(words);
        await w.t.until(dialog);
        await sleep(400);
        w.a.c.interrupt();
        await w.wait("the end", () => !!w.a.ended(o), 3_000);
        await w.t.until((s) => HOME_SCREEN.test(s), 3_000);
        await rest(w);
      }
      if (w.file("never.txt")) throw new Error("it ran");
      await answers(w, "hello after asking");
    },
    /** What is said right after a stop gets its answer, and the agent has nothing of what was stopped before it began. */
    async stopThenSay(w) {
      for (let i = 0; i < 9; i++) {
        const cards = w.a.all("approval").length;
        const first = w.say(i % 3 ? "[[run touch never.txt]]" : "[[slow]]");
        if (i % 3 === 1) await w.wait("the approval", () => w.a.all("approval").length > cards);
        if (i % 3 === 2) await sleep(i * 10);
        w.a.c.interrupt();
        const next = w.say("only this");
        await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(next));
        if (!w.a.text(next).includes("You said: only this")) throw new Error(`round ${i}: it said "${w.a.text(next)}"`);
        // it may have begun to speak, and was cut off anywhere
        if (!(i % 3 ? "Let me run that." : "").startsWith(w.a.text(first).trimEnd())) throw new Error(`round ${i}: the first went on: ${w.a.text(first)}`);
        await rest(w);
      }
      if (w.file("never.txt")) throw new Error("it ran");
    },
    /** The agent is told that what was stopped does not count, and nothing of it shows at the desk. */
    async stoppedIsMarked(w) {
      const o = w.say("[[slow]] marked");
      await w.wait("a first word", () => w.a.text(o).length > 0);
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(o));
      await answers(w, "after a mark");
      const messages = JSON.parse(sent(w)).messages as { content: unknown }[];
      const marked = messages.filter((m) => JSON.stringify(m.content).includes("[[slow]] marked"));
      if (marked.length !== 1 || !JSON.stringify(marked[0]!.content).includes("The user stopped this request")) throw new Error(JSON.stringify(marked));
      if (/stopped this request/.test(await w.t.screen())) throw new Error("the note is on the screen");
    },
    /** Words that waited at a stop are not in what the model is sent later. */
    async takenBack(w) {
      const first = w.say("[[run sleep 4716]]");
      await working(w, "sleep 4716");
      const second = w.say("a word taken back");
      await sleep(700);
      w.a.c.interrupt();
      await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second));
      const mark = w.model.bodies.length;
      await answers(w, "hello after that");
      if (w.model.bodies.slice(mark).some((b) => b.includes("a word taken back"))) throw new Error("the model was sent the words");
      if (/a word taken back/.test(await w.t.screen())) throw new Error("the words are still on the screen");
    },
    /** A stop at the desk is one for the words that waited too: OpenCode would keep them for whatever is typed next. */
    async deskStopsWaiting(w) {
      const first = w.say("[[run sleep 4718]]");
      await working(w, "sleep 4718");
      const second = w.say("[[run touch deskwaited.txt]]");
      await sleep(700);
      // twice, and once more when it missed one, as anybody would
      for (let i = 0; i < 4 && !w.a.ended(first); i++) {
        await w.t.keys("Escape");
        await sleep(300);
      }
      await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second), 5_000);
      if (w.a.ended(second)!.ok || !/at the desk/.test(w.a.ended(second)!.error ?? "")) throw new Error(JSON.stringify(w.a.ended(second)));
      await sleep(500);
      await answers(w, "hello after that");
      if (w.file("deskwaited.txt") || sent(w).includes("deskwaited")) throw new Error("the words that waited were kept");
    },
    /** Words that come in while a run is ending get their answer, once. */
    async atTheEnd(w) {
      for (let i = 0; i < 16; i++) {
        const first = w.say(`first ${i}`);
        await w.wait("the last word", () => w.a.text(first).includes("You said"), 5_000);
        await sleep(i * 3);
        const next = w.say(`next number ${i}`);
        await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(next));
        const heard = [first, next].map((o) => w.a.text(o)).join(" ");
        if (heard.split(`You said: next number ${i}`).length !== 2) throw new Error(`round ${i}: it said "${heard}"`);
        await rest(w);
      }
    },
    /** The agent that only plans goes on planning: words from the phone do not bring back the one that writes. */
    async keepsAgent(w) {
      await w.t.keys("Tab");
      await w.t.until(/Plan · Scripted Check/);
      const turns = w.a.all("turnEnd").length;
      await enter(w.t, "typed to the planner");
      await w.wait("its end", () => w.a.all("turnEnd").length > turns);
      await answers(w, "words for the");
      if (!/Plan · Scripted ·(?![\s\S]*Build · Scripted ·)/.test(await w.t.screen())) throw new Error("another agent answered");
      await w.t.keys("Tab");
      await w.t.until(HOME_SCREEN);
      await SCENARIOS.desk!(w);
    },
    /** Nobody sits at these. */
    async headless(w) {
      const from = w.a.out.length;
      // not `spawnSync`: the model it talks to is in this process
      const said = await new Response(Bun.spawn([OPENCODE, "run", "hello from a script"], { env: env!, cwd: w.project, stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout).text();
      if (!said.includes("Hello from the model")) throw new Error(`it said: ${said}`);
      await sleep(1_000);
      only(w, from);
    },
    /** A server that programs use is no session, until somebody joins it from a terminal: and two that do are one session. */
    async attached(w) {
      const from = w.a.out.length;
      await served(w, async (url, id) => {
        await sleep(1_000);
        only(w, from);
        const them = `live-opencode-${id}`;
        const others = () => sessions(w).filter((s) => s.id === them).length;
        const claim = join(env!.HOME!, ".talkative", "open", `opencode-${id}`);
        const show = ["attach", url, "-s", id];
        await other(show, w, async (one) => {
          await w.wait("it in the list", () => others() === 1, 20_000);
          await other(show, w, async () => {
            await w.wait("the second to stand in line", () => existsSync(`${claim}.next`), 20_000);
            await sleep(2_000);
            await w.a.focused(them);
            const turns = w.a.all("turnStart").length;
            const o = `o-attached-${Date.now()}`;
            w.a.c.turn(o, "[[slow]]", "normal", them);
            await w.wait("a first word", () => w.a.text(o).length > 0);
            // the one that links it goes away in the middle of a reply
            process.kill(Number(readFileSync(claim, "utf8")), "SIGHUP");
            await w.wait("the end", () => !!w.a.ended(o));
            const words = w.a.text(o).match(/word\d+/g)!;
            if (words.join() !== Array.from({ length: 40 }, (_, i) => `word${i}`).join()) throw new Error(`it said: ${words}`);
            if (w.a.all("turnStart").length !== turns + 1) throw new Error("the turn was told twice");
            if (others() !== 1) throw new Error("the phone lost the session");
          });
          await one.stop();
        });
        await w.wait("its end", () => others() === 0, 5_000);
      });
      await answers(w, "back in the");
    },
    /** The connection to such a server breaks: in the middle of a reply, and right after words were sent. */
    async lostServer(w) {
      await served(w, async (url, id) => {
        const open = new Set<Socket>();
        let broken = false;
        const between = createServer((c) => {
          if (broken) return void c.destroy();
          const s = connect(Number(url.split(":").at(-1)), "127.0.0.1");
          for (const [x, y] of [[c, s], [s, c]] as const) {
            open.add(x);
            x.pipe(y).on("error", () => {});
            x.on("error", () => {}).on("close", () => (open.delete(x), y.destroy()));
          }
        });
        await new Promise<void>((resolve) => between.listen(0, "127.0.0.1", resolve));
        const them = `live-opencode-${id}`;
        try {
          await other(["attach", `http://127.0.0.1:${(between.address() as AddressInfo).port}`, "-s", id], w, async () => {
            await w.wait("it in the list", () => listed(w).includes(them), 20_000);
            await w.a.focused(them);
            await sleep(2_000);
            const all = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
            const there = async (words: string) => (await (await fetch(`${url}/session/${id}/message`)).text()).includes(words);
            for (const [i, [words, reply]] of ([["[[slow]] in the middle", all], ["[[slow]] at the start", all], ["said just before", "Hello from the model. You said: said just before"]] as const).entries()) {
              const o = `o-lost-${i}`;
              const turns = w.a.all("turnStart").length;
              w.a.c.turn(o, words, "normal", them);
              while (!(await there(words))) await sleep(5);
              if (!i) await w.wait("the first words", () => w.a.text(o).length > 0).then(() => sleep(700));
              broken = true;
              for (const s of [...open]) s.destroy();
              await sleep(300);
              broken = false;
              await w.wait("the end", () => !!w.a.ended(o), 20_000);
              if (!w.a.ended(o)!.ok || !w.a.text(o).trim().startsWith(reply)) throw new Error(`it said: ${w.a.text(o)}, ${JSON.stringify(w.a.ended(o))}`);
              await sleep(1_500);
              if (w.a.all("turnStart").length !== turns + 1) throw new Error("it was told twice");
            }
          });
          await w.wait("its end", () => !listed(w).includes(them), 5_000);
        } finally {
          between.close();
        }
      });
      await answers(w, "back in the");
    },
    /** Two terminals show the session, each with a server of its own: it is linked once, and stays while either is open. */
    async twoTerminals(w) {
      const from = w.a.out.length;
      await other(["-s", w.id.replace("live-opencode-", "")], w, async (t) => {
        await t.until(/Hello from the model/);
        await sleep(3_000);
        await answers(w, "with two terminals");
        const turns = w.a.all("turnStart").length;
        // whichever was used last has it
        await SCENARIOS.desk!(w);
        await answers(w, "hello first one");
        if (w.a.all("turnStart").length !== turns + 2) throw new Error("a turn was told twice");
        only(w, from);
        await enter(t, "typed in the second");
        await w.wait("its turn", () => w.a.all("turnStart").length === turns + 3);
        await rest(w);
        await answers(w, "hello second one");
        await t.keys("C-c");
        await sleep(500);
      });
      // the first asks every ten seconds
      await w.wait("the first to have it again", () => listed(w) === w.id, 12_000);
      await w.a.focused(w.id);
      await answers(w, "hello once more");
    },
    /** The session is opened in a second terminal while the agent works in the first: the phone hears that to its end. */
    async openedTwice(w) {
      const o = w.say("[[run sleep 9]]");
      await working(w, "sleep 9");
      await other(["-s", w.id.replace("live-opencode-", "")], w, async (t) => {
        await t.until(/Let me run that/);
        await w.wait("the end", () => !!w.a.ended(o));
        if (w.a.text(o) !== "Let me run that.Finished.") throw new Error(`it said: ${w.a.text(o)}`);
        // now the second one has been opened last
        await sleep(3_000);
        await answers(w, "hello second one");
        await t.until(/hello second one/, 2_000);
        await t.keys("C-c");
        await sleep(500);
      });
      await w.wait("the first to have it again", () => listed(w) === w.id, 12_000);
      await w.a.focused(w.id);
      await answers(w, "hello first one");
    },
    /** The skills came along, and the agent is told where their files are. */
    async setupCommand(w) {
      const turns = w.a.all("turnStart").length;
      await w.t.type("/talkative-setup");
      await sleep(500);
      // the first picks it from the list
      await w.t.keys("Enter");
      await sleep(300);
      await w.t.keys("Enter");
      await w.wait("a turn", () => w.a.all("turnStart").length > turns);
      await w.wait("its end", () => !!w.a.ended(w.a.last("turnStart").turnId));
      const body = sent(w);
      const folder = /Base directory for this skill: ([^\\"]+)/.exec(body)?.[1];
      if (!body.includes("# Set up Talkative") || !folder || !existsSync(join(folder, "scripts", "install.sh")) || !existsSync(join(folder, "..", "talkative-pair", "SKILL.md"))) throw new Error(`the skill is in ${folder}`);
      for (const name of ["setup", "pair", "status"]) if (!body.includes(`<name>talkative-${name}</name>`)) throw new Error(`${name} is not offered`);
    },
    /** `TALKATIVE_LIVE=off` in a terminal keeps its session out. */
    async liveOff(w) {
      const from = w.a.out.length;
      await other([], w, async (t) => {
        await t.until(HOME_SCREEN);
        await sleep(1_000);
        await enter(t, "hello from the quiet one");
        await t.until(/Hello from the model/);
        await sleep(2_000);
        only(w, from);
      }, { TALKATIVE_LIVE: "off" });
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
      await answers(w, "hello after that");
    },
    /** `/new` leaves the session for another, and going back to it brings it back. */
    async otherSession(w) {
      await enter(w.t, "/new");
      await w.wait("it to leave the list", () => !listed(w).includes(w.id), 5_000);
      await enter(w.t, "a new beginning");
      await w.wait("the new one", () => sessions(w).length === 1);
      const { id } = sessions(w)[0]!;
      // it is listed a moment before its first words are in it
      await w.wait("its name", () => /a new beginning|A title/.test(sessions(w)[0]?.title ?? ""), 5_000);
      await w.a.focused(id);
      const o = `o-new-${Date.now()}`;
      w.a.c.turn(o, "still there", "normal", id);
      await w.wait("the reply", () => !!w.a.ended(o));
      await w.t.stop();
      await w.t.start({ argv: [OPENCODE, "-s", w.id.replace("live-opencode-", "")], env: env! }, w.project);
      await w.wait("the first one again", () => listed(w) === w.id, 20_000);
      await w.a.focused(w.id);
      await sleep(2_000);
      await answers(w, "hello old one");
    },
  },
  cannot,
  approveAtDesk: ["Enter"],
  stopAtDesk: ["Escape", "Escape"],
  quit: ["C-c"],
});
