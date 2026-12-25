import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pairScreen } from "../../src/setup/pair";
import { pairLink } from "../../src/shared/pair-link";
import { scan } from "../setup/scan";
import { check, SCENARIOS, Terminal, type World } from "./check";
import { QUESTION, sleep } from "./model";
import { chatModel } from "./model-chat";

const COPILOT = process.env.TALKATIVE_CHECK_COPILOT ?? "copilot";
const PAIR = { host: "100.101.102.103", port: 7890, code: "amber wire lantern" };

/** Not ctrl+c twice: right after a reply the first may still count as one that stops the agent. */
const QUIT = ["/exit", "Enter"];

/** Copilot takes a plugin from a git server only, or runs it out of its own folder: this is a server for one repository. */
function gitServer(root: string): { url: string; stop(): void } {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const p = Bun.spawn(["git", "http-backend"], {
        env: {
          PATH: process.env.PATH!, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method,
          CONTENT_TYPE: req.headers.get("content-type") ?? "", HTTP_CONTENT_ENCODING: req.headers.get("content-encoding") ?? "", HTTP_GIT_PROTOCOL: req.headers.get("git-protocol") ?? "",
        },
        stdin: new Uint8Array(await req.arrayBuffer()), stdout: "pipe",
      });
      const out = Buffer.from(await new Response(p.stdout).arrayBuffer());
      const end = out.indexOf("\r\n\r\n");
      const headers = new Headers(out.subarray(0, end).toString().split("\r\n").map((l) => l.split(/: ?(.*)/, 2) as [string, string]));
      const status = parseInt(headers.get("status") ?? "200");
      headers.delete("status");
      return new Response(out.subarray(end + 4), { status, headers });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => void server.stop(true) };
}

/** Set by `prepare`: nothing of Copilot runs without the scratch home in it. */
let env: Record<string, string> | null = null;

const run = async (argv: string[], cwd: string): Promise<string> => {
  if (!env?.HOME) throw new Error("no scratch home");
  // not `spawnSync`: the servers it talks to are in this process
  const p = Bun.spawn(argv, { env, cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  if ((await p.exited) !== 0) throw new Error(`${argv.join(" ")}: ${err}${out}`);
  return out;
};

const now = (w: World) => w.a.last("sessions").sessions;
const only = (w: World) => {
  if (w.a.out.some((m) => m.t === "sessions" && m.sessions.some((s) => s.id !== w.id)) || now(w).map((s) => s.id).join() !== w.id) throw new Error(`it lists ${now(w).map((s) => s.id)}`);
};

await check({
  name: "copilot",
  model: () => {
    const model = chatModel({
      // a reply that was stopped is left out of what the model gets
      bare: true,
      // [[run subagent touch a.txt]] has a subagent run it, [[run async sleep 1]] does not wait for it
      run: (command) => command === "reload" ? ["extensions_reload", {}]
        : command.startsWith("async ") ? ["bash", { command: command.slice(6), description: "Do as asked", mode: "async" }]
        : command.startsWith("subagent ") ? ["task", { agent_type: "general-purpose", name: "helper", description: "Do as asked", prompt: `[[run ${command.slice(9)}]]`, mode: "sync" }]
        : ["bash", { command, description: "Do as asked" }],
      plan: () => ["exit_plan_mode", { summary: "- write the test" }],
      ask: () => ["ask_user", { message: QUESTION.text, requestedSchema: { properties: { colour: { type: "string", title: "Colour", enum: QUESTION.options } }, required: ["colour"] } }],
    });
    // it writes to its home until it has ended, and the check removes that next
    return { ...model, stop: () => { Bun.sleepSync(1_500); model.stop(); } };
  },
  async prepare({ home, project, model, plugin }) {
    env = {
      HOME: home, PATH: process.env.PATH!, COPILOT_OFFLINE: "true", COPILOT_AUTO_UPDATE: "false",
      COPILOT_PROVIDER_BASE_URL: `${model.url}/v1`, COPILOT_MODEL: "scripted",
    };
    // stands in for the installed program: the voice side is not part of this check
    mkdirSync(join(home, ".talkative", "bin"));
    writeFileSync(join(home, ".talkative", "bin", "talkative"), `#!/bin/sh\ncat <<'E'\n${pairScreen(PAIR)}\nE\n`, { mode: 0o755 });
    const repo = join(home, "git", "talkative");
    mkdirSync(join(repo, "plugins"), { recursive: true });
    cpSync(join(plugin, "..", "..", ".claude-plugin"), join(repo, ".claude-plugin"), { recursive: true });
    cpSync(plugin, join(repo, "plugins", "talkative"), { recursive: true });
    for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=check", "-c", "user.email=check@example.invalid", "commit", "-qm", "check"]]) await run(["git", ...args], repo);
    const server = gitServer(join(home, "git"));
    try {
      await run([COPILOT, "plugin", "marketplace", "add", `${server.url}/talkative/.git`], project);
      await run([COPILOT, "plugin", "install", "talkative@talkative"], project);
      await run([COPILOT, "config", "experimental", "true"], project);
    } finally {
      server.stop();
    }
    if (!existsSync(join(home, ".copilot/installed-plugins/talkative/talkative/bridge/core.ts"))) throw new Error("the plugin was not copied");
    return { argv: [COPILOT], env };
  },
  async ready(t) {
    await t.until(/Do you trust the files in this folder\?/);
    await sleep(300);
    await t.keys("Enter");
    await t.until(/Launch extension "plugin:talkative:talkative"\?/);
    await sleep(300);
    // "Yes, and always allow"
    await t.keys("Down");
    await sleep(200);
    await t.keys("Enter");
    await t.until(/\? help/);
  },
  extra: {
    /** As the skill has the owner do it: the code can be scanned off the screen, and no request to the model holds it. */
    async pairCode(w) {
      await w.t.resize(80, 24);
      await sleep(300);
      await w.t.type("$");
      await sleep(300);
      await w.t.keys("Enter");
      await w.t.until(/return to Copilot/);
      await w.t.type("~/.talkative/bin/talkative pair");
      await w.t.keys("Enter");
      await w.t.until((s) => s.split("\n").filter((l) => /[▀▄█]{3}/.test(l)).length > 12);
      await sleep(300);
      const read = scan(await w.t.colours());
      await w.t.type("exit");
      await w.t.keys("Enter");
      await w.t.resize(150, 50);
      await w.t.until(/\? help/);
      if (read !== pairLink(PAIR)) throw new Error(`a phone would read ${read}`);
      const o = w.say("hello after pairing");
      await w.wait("the reply", () => !!w.a.ended(o));
      if (w.model.bodies.some((b) => /amber.wire.lantern/.test(b))) throw new Error("the model was sent the pairing code");
    },
    /** A plan can only be approved at the desk, so the phone is told and not asked. */
    async plan(w) {
      const cards = w.a.all("approval").length;
      await w.t.keys("BTab");
      await w.t.until(/· Plan ·/);
      const o = w.say("[[plan]]");
      await w.wait("the notice", () => w.a.all("notice").some((n) => n.text.endsWith("needs something you can only give in its terminal.")));
      if (now(w)[0]?.state !== "needsApproval") throw new Error("it does not show that it waits");
      if (w.a.all("approval").length !== cards) throw new Error("the phone was asked");
      await sleep(500);
      await w.t.keys("Escape");
      await w.wait("the end", () => !!w.a.ended(o));
      await w.wait("rest", () => now(w)[0]?.state === "idle");
      for (let i = 0; i < 4 && !/· Interactive ·/.test(await w.t.screen()); i++) {
        await w.t.keys("BTab");
        await sleep(400);
      }
    },
    /** An autopilot goes on until its task is done: that is one turn, not a row of replies. */
    async autopilot(w) {
      await w.t.keys("BTab");
      await sleep(400);
      await w.t.keys("BTab");
      await w.t.until(/· Autopilot ·/);
      const turns = w.a.all("turnStart").length;
      // it starts at the desk, with a question that only the desk can answer
      await w.t.type("go on");
      await w.t.keys("Enter");
      await w.t.until(/Enable autopilot mode/);
      await sleep(300);
      await w.t.type("3");
      await sleep(300);
      await w.t.keys("Enter");
      await w.wait("the end at the desk", () => w.a.all("turnStart").length > turns && !!w.a.ended(w.a.last("turnStart").turnId));
      await sleep(1_000);
      const o = w.say("hello autopilot");
      await w.wait("the end", () => !!w.a.ended(o));
      await sleep(1_000);
      if (w.a.all("turnStart").length !== turns + 2) throw new Error(`two turns were told as ${w.a.all("turnStart").length - turns}`);
      const said = w.a.text(o).match(/Hello from the model/g)?.length ?? 0;
      if (said < 2) throw new Error("the autopilot did not go on");
      await w.t.keys("BTab");
      await w.t.until(/· Interactive ·/);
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
      await w.wait("rest", () => now(w)[0]?.state === "idle");
      if (w.a.text(o).match(/Finished/g)?.length !== 1) throw new Error(`it said: ${w.a.text(o)}`);
      only(w);
    },
    /** A stop while something is asked closes the dialog at the desk too. */
    async stopAsking(w) {
      for (const [words, dialog] of [["[[run touch never.txt]]", /Do you want to run this command\?/], ["[[ask]]", /Copilot needs information/]] as const) {
        const o = w.say(words);
        await w.t.until(dialog);
        await sleep(400);
        w.a.c.interrupt();
        await w.wait("the end", () => !!w.a.ended(o), 3_000);
        await w.t.until((s) => !dialog.test(s) && /\? help/.test(s), 3_000);
        await w.wait("rest", () => now(w)[0]?.state === "idle");
      }
      if (w.file("never.txt")) throw new Error("it ran");
      await SCENARIOS.reply!(w);
    },
    /** What was stopped stays in the conversation if it got that far, with a note that it no longer counts. What only waited does not. */
    async stoppedIsNoted(w) {
      const words = "paint the shed green";
      for (const ms of [0, 5, 20, 60]) {
        const o = w.say(words);
        await sleep(ms);
        w.a.c.interrupt();
        await w.wait("its end", () => !!w.a.ended(o));
        await sleep(500);
        const mark = w.model.bodies.length;
        const next = w.say(`later ${ms}`);
        await w.wait("the reply", () => !!w.a.ended(next));
        const [last, before] = JSON.parse(w.model.bodies.slice(mark).find((b) => b.includes(`later ${ms}`))!).messages.reverse().map((m: any) => JSON.stringify(m.content));
        if (before.includes(words) && !last.includes(`The user stopped \\"${words}\\"`)) throw new Error(`after ${ms} ms the words stand there as if they still counted: ${last.slice(-900)}`);
      }
      const first = w.say("[[run sleep 4714]]");
      await w.wait("the command", () => w.a.all("tool").some((m) => m.summary.includes("sleep 4714")));
      const second = w.say("[[run touch forgotten.txt]]");
      await sleep(500);
      w.a.c.interrupt();
      await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second));
      const mark = w.model.bodies.length;
      const o = w.say("something else");
      await w.wait("the reply", () => !!w.a.ended(o));
      if (w.model.bodies.slice(mark).some((b) => b.includes("forgotten.txt"))) throw new Error("the model was sent the words that were taken back");
      const again = w.say(words);
      await w.wait("the reply", () => !!w.a.ended(again));
      if (!w.a.text(again).startsWith("Hello from the model.")) throw new Error("the same words, said again, were not answered");
    },
    /** Stopped at the desk while words from the phone wait: they are not acted on, and the owner hears why. */
    async deskStopsWaiting(w) {
      const first = w.say("[[run sleep 4713]]");
      await w.wait("the command", () => w.a.all("tool").some((m) => m.summary.includes("sleep 4713")));
      const second = w.say("[[run touch waited2.txt]]");
      await sleep(700);
      await w.t.keys("C-c");
      await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second), 5_000);
      if (!/at its terminal/.test(w.a.ended(second)!.error ?? "")) throw new Error(`it ended with ${JSON.stringify(w.a.ended(second))}`);
      await sleep(1_000);
      if (w.file("waited2.txt")) throw new Error("the words that waited were acted on");
      await w.wait("rest", () => now(w)[0]?.state === "idle");
      await SCENARIOS.reply!(w);
    },
    /** Words said while the model still writes do not move its next command to the background, where a stop would miss it. */
    async earlyWords(w) {
      const running = () => Bun.spawnSync(["pgrep", "-xf", "sleep 4715"]).exitCode === 0;
      const first = w.say("[[slow]] [[run sleep 4715]]");
      await w.wait("a first word", () => w.a.text(first).length > 0);
      const second = w.say("[[run touch early.txt]]");
      await w.wait("the command", running);
      await sleep(700);
      if (w.a.ended(first)) throw new Error("the agent went on without its command");
      w.a.c.interrupt();
      await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second), 5_000);
      await w.wait("the command's end", () => !running(), 3_000);
      await sleep(1_000);
      if (w.file("early.txt")) throw new Error("the words that waited were acted on");
      await SCENARIOS.reply!(w);
    },
    /** Nobody sits at these, though they may run extensions. */
    async headless(w) {
      const said = await run([COPILOT, "-p", "hello from a script"], w.project);
      if (!said.includes("Hello from the model")) throw new Error(`it said: ${said}`);
      const asks = await run([COPILOT, "-p", "[[run touch headless.txt]]"], w.project);
      if (!asks.includes("Permission denied")) throw new Error(`it said: ${asks}`);
      await sleep(1_000);
      only(w);
    },
    /** `TALKATIVE_LIVE=off` in a terminal keeps its session out, and where Talkative is not set up Copilot is as it always was. */
    async quietOnes(w) {
      for (const [name, more] of [["off", { TALKATIVE_LIVE: "off" }], ["bare", { TALKATIVE_HOME: join(env!.HOME!, "nothing") }]] as const) {
        const other = new Terminal(`check-copilot-${name}-${process.pid}`);
        try {
          await other.start({ argv: [COPILOT], env: { ...env!, ...more } }, w.project);
          await other.until(/Do you trust the files in this folder\?/);
          await sleep(300);
          await other.keys("Enter");
          await other.until(/\? help/);
          await sleep(1_000);
          await other.type(`[[run touch ${name}.txt]]`);
          await sleep(300);
          await other.keys("Enter");
          await other.until(/Do you want to run this command\?/);
          await sleep(500);
          await other.keys("Enter");
          await other.until(/Finished/);
          if (!w.file(`${name}.txt`)) throw new Error("it did not run");
          await sleep(1_000);
          only(w);
        } finally {
          await other.stop();
        }
      }
    },
    /** What goes on in the background is known, and what the agent says when it is done is heard. */
    async background(w) {
      const jobs = () => (w.a.live() as unknown as { sessions: Map<string, { background: { label: string }[] }> }).sessions.get(w.id)!.background;
      const o = w.say("[[run async sleep 2]]");
      await w.wait("the end", () => !!w.a.ended(o), 1_500);
      await w.wait("the job", () => jobs()[0]?.label === "Do as asked", 1_000);
      const meanwhile = w.say("hello meanwhile");
      await w.wait("a reply while it runs", () => !!w.a.ended(meanwhile) && jobs().length === 1, 1_000);
      const turns = w.a.all("turnStart").length;
      await w.wait("the next turn", () => w.a.all("turnStart").length > turns);
      await w.wait("its end", () => !!w.a.ended(w.a.last("turnStart").turnId));
      await w.wait("the job's end", () => jobs().length === 0);
    },
    /** Copilot loads its extensions anew, as after an update of the plugin: the session stays, with the focus on it. */
    async reload(w) {
      const o = w.say("[[run reload]]");
      // the phone is not asked about extensions
      await w.t.until(/Copilot wants to reload extensions/);
      await sleep(400);
      await w.t.keys("Enter");
      await w.wait("the end", () => !!w.a.ended(o));
      await sleep(2_000);
      only(w);
      if (w.a.last("sessions").focus !== w.id) throw new Error("the session lost the focus");
      await SCENARIOS.reply!(w);
    },
    /** Suspended with ctrl+z it takes no words: the owner hears so, and they are not acted on once it goes on. */
    async suspended(w) {
      const other = new Terminal(`check-copilot-suspended-${process.pid}`);
      const id = () => now(w).map((s) => s.id).find((s) => s !== w.id);
      try {
        await other.start({ argv: ["bash", "--norc", "-i"], env: env! }, w.project);
        await other.until(/\$\s*$/);
        await other.type(COPILOT);
        await other.keys("Enter");
        await other.until(/Do you trust the files in this folder\?/);
        await sleep(300);
        await other.keys("Enter");
        await w.wait("a second session", () => !!id());
        await other.until(/\? help/);
        w.a.c.focus(id()!);
        await w.wait("the focus", () => w.a.last("sessions").focus === id());
        await other.keys("C-z");
        await other.until(/has been suspended/);
        const cards = w.a.all("approval").length;
        w.a.c.turn("o-suspended", "[[run touch suspended.txt]]", "normal", id());
        await w.wait("a word about it", () => !!w.a.ended("o-suspended"));
        if (!/didn't take it/.test(w.a.ended("o-suspended")!.error ?? "")) throw new Error(`it ended with ${JSON.stringify(w.a.ended("o-suspended"))}`);
        await other.type("fg");
        await other.keys("Enter");
        await other.until(/\? help/);
        await sleep(2_000);
        if (w.a.all("approval").length !== cards) throw new Error("the words were acted on");
        w.a.c.turn("o-goes-on", "hello again", "normal", id());
        await w.wait("a reply", () => w.a.text("o-goes-on").includes("Hello from the model"));
      } finally {
        await other.stop();
        w.a.c.focus(w.id);
        await w.wait("the focus", () => w.a.last("sessions").focus === w.id);
      }
      await SCENARIOS.reply!(w);
    },
    /** After /clear the terminal goes on with another conversation, and so does the list. */
    async clear(w) {
      const other = new Terminal(`check-copilot-clear-${process.pid}`);
      const others = () => now(w).map((s) => s.id).filter((id) => id !== w.id);
      try {
        await other.start({ argv: [COPILOT], env: env! }, w.project);
        await other.until(/Do you trust the files in this folder\?/);
        await sleep(300);
        await other.keys("Enter");
        await w.wait("a second session", () => others().length === 1);
        const [first] = others();
        await other.until(/\? help/);
        await other.type("/clear");
        await sleep(500);
        await other.keys("Enter");
        await w.wait("the next conversation", () => others().length === 1 && others()[0] !== first);
        const [next] = others();
        w.a.c.focus(next!);
        await w.wait("the focus", () => w.a.last("sessions").focus === next);
        const o = "o-clear";
        w.a.c.turn(o, "hello after clear", "normal", next);
        await w.wait("its reply", () => !!w.a.ended(o));
        if (!w.a.text(o).includes("Hello from the model")) throw new Error(`it said: ${w.a.text(o)}`);
        for (const k of QUIT) {
          await other.keys(k);
          await sleep(200);
        }
        await w.wait("it to leave the list", () => others().length === 0, 5_000);
      } finally {
        await other.stop();
        w.a.c.focus(w.id);
        await w.wait("the focus", () => w.a.last("sessions").focus === w.id);
      }
      await SCENARIOS.reply!(w);
    },
    /** With /resume Copilot goes on with another conversation and keeps the last one open: both leave the list when it ends. */
    async resumed(w) {
      const other = new Terminal(`check-copilot-resumed-${process.pid}`);
      const others = () => now(w).map((s) => s.id).filter((id) => id !== w.id);
      try {
        await other.start({ argv: [COPILOT], env: env! }, w.project);
        await other.until(/Do you trust the files in this folder\?/);
        await sleep(300);
        await other.keys("Enter");
        await w.wait("a second session", () => others().length === 1);
        const [first] = others();
        await other.until(/\? help/);
        await other.type("hello first");
        await sleep(300);
        await other.keys("Enter");
        await other.until(/Hello from the model/);
        await sleep(500);
        await other.type("/clear");
        await sleep(500);
        await other.keys("Enter");
        await w.wait("the next conversation", () => others().length === 1 && others()[0] !== first);
        await sleep(1_000);
        await other.type(`/resume ${first!.replace("live-copilot-", "")}`);
        await sleep(500);
        await other.keys("Enter");
        await w.wait("both", () => others().length === 2 && others().includes(first!));
        await sleep(1_500);
        for (const k of QUIT) {
          await other.keys(k);
          await sleep(300);
        }
        await w.wait("both to leave the list", () => others().length === 0, 5_000);
      } finally {
        await other.stop();
      }
      await SCENARIOS.reply!(w);
    },
    /** The same session in a second terminal: words reach the one used last, once, and the first is back when that one goes. */
    async twoTerminals(w) {
      const other = new Terminal(`check-copilot-other-${process.pid}`);
      try {
        await other.start({ argv: [COPILOT, `--resume=${w.id.replace("live-copilot-", "")}`], env: env! }, w.project);
        await other.until(/Do you trust the files in this folder\?/);
        await sleep(300);
        await other.keys("Enter");
        await other.until(/Resume anyway/);
        // only looked at, it takes nothing from the first
        const here = w.say("hello to the first");
        await w.wait("the reply", () => !!w.a.ended(here));
        await w.t.until(/hello to the first/, 2_000);
        await other.keys("Enter");
        await other.until(/\? help/);
        const turns = w.a.all("turnStart").length;
        await other.type("typed in the second");
        await sleep(300);
        await other.keys("Enter");
        await w.wait("its turn", () => w.a.all("turnStart").length > turns && !!w.a.ended(w.a.last("turnStart").turnId));
        await sleep(3_000);
        const there = w.say("hello to the second");
        await w.wait("the reply", () => !!w.a.ended(there));
        await other.until(/hello to the second/, 2_000);
        if (/hello to the second/.test(await w.t.screen())) throw new Error("the words are in the first terminal too");
        if (w.a.all("turnStart").length !== turns + 2) throw new Error("a turn was told twice");
        if (now(w).length !== 1) throw new Error("it is listed twice");
        for (const k of QUIT) {
          await other.keys(k);
          await sleep(300);
        }
      } finally {
        await other.stop();
      }
      await sleep(500);
      await w.wait("the first to be back", () => now(w)[0]?.id === w.id, 25_000);
      w.a.c.focus(w.id);
      await w.wait("the focus", () => w.a.last("sessions").focus === w.id);
      await SCENARIOS.reply!(w);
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
  stopAtDesk: ["C-c"],
  quit: QUIT,
});
