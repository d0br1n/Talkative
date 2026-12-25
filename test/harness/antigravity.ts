import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentSide } from "../live/helpers";
import { check, Terminal, type Launch, type World } from "./check";
import { sleep } from "./model";
import { geminiModel } from "./model-gemini";

const AGY = process.env.TALKATIVE_CHECK_ANTIGRAVITY ?? Bun.which("agy") ?? "agy";
/** Nobody listens there: this model is all that Antigravity reaches. */
const NOWHERE = "http://127.0.0.1:9";

let home = "";
let launch: Launch;

const expect = (ok: boolean, why: string): void => {
  if (!ok) throw new Error(why);
};
const sessions = (w: World) => w.a.last("sessions").sessions;
const rest = (w: World) => w.wait("rest", () => sessions(w).find((s) => s.id === w.id)?.state === "idle");
/** Words that are refused, and what the owner hears. */
async function refused(w: World, words: string): Promise<string> {
  const o = w.say(words);
  await w.wait("the refusal", () => !!w.a.ended(o));
  expect(!w.a.ended(o)!.ok, `it took "${words}"`);
  return w.a.ended(o)!.error ?? "";
}
const heardBy = (w: World, words: string) => w.model.bodies.some((b) => b.includes(words));
/** The next card on the phone. */
async function card(w: World, about: string) {
  const find = () => w.a.all("approval").findLast((c) => c.summary.includes(about));
  await w.wait(`the approval of ${about}`, () => !!find());
  return find()!;
}
/** Another terminal with a shell in it, as an owner has one. */
async function shell(w: World, use: (t: Terminal, start: string) => Promise<void>): Promise<void> {
  const t = new Terminal(`check-antigravity-shell-${process.pid}`);
  try {
    await t.start({ argv: ["bash", "--norc", "-i"], env: { ...launch.env, PS1: "ready> " } }, w.project);
    await t.until(/ready>/);
    await use(t, `sh '${launch.argv[1]}'`);
  } finally {
    await t.stop();
  }
}
const line = async (t: Terminal, text: string) => {
  await t.type(text);
  await sleep(200);
  await t.keys("Enter");
};
const alive = (command: string) => Bun.spawnSync(["pgrep", "-xf", command]).exitCode === 0;
/** A second linked session beside the first, and what the phone says to it. */
async function second(w: World, use: (s: { t: Terminal; id: string; say(text: string): string; listed(): string[] }) => Promise<void>, size?: [number, number]): Promise<void> {
  await shell(w, async (t, start) => {
    if (size) await t.resize(...size);
    await line(t, start);
    const listed = () => sessions(w).map((s) => s.id).filter((id) => id !== w.id);
    await w.wait("a second session", () => listed().length === 1, 15_000);
    const id = listed()[0]!;
    await w.a.focused(id);
    await sleep(300);
    await use({ t, id, listed, say: (text) => {
      const o = `o-second-${Date.now()}`;
      w.a.c.turn(o, text, "normal", id);
      return o;
    } });
  });
  await w.wait("its end", () => sessions(w).length === 1);
  await w.a.focused(w.id);
}

await check({
  name: "antigravity",
  model: geminiModel,
  prepare({ home: h, project, model, plugin }) {
    home = h;
    const { host } = new URL(model.url);
    const config = join(home, ".gemini", "antigravity-cli");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "settings.json"), JSON.stringify({
      modelProvider: "gemini", model: "Scripted", customModelsConfig: { customModels: { scripted: { modelName: `gemini-api://${host}/models/scripted`, label: "Scripted" } } },
      trustedWorkspaces: [project], permissions: { allow: ["command(sleep)"] },
    }));
    // an editor that writes down each key
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(join(home, "bin", "editor"), `#!/bin/sh\nstty raw -echo\nprintf '\\033[?2004hthe editor is open'\nexec timeout --foreground 6 cat >"$HOME/typed"\n`, { mode: 0o755 });
    // stands in for the installed programs: Talkative brings its own Bun
    for (const [name, program] of [[join(home, ".talkative", "bin"), process.execPath], [join(home, "bin"), AGY]] as const) {
      mkdirSync(name, { recursive: true });
      symlinkSync(program, join(name, program === AGY ? "agy" : "bun"));
    }
    const env = {
      HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH}`, GEMINI_API_KEY: "not-a-real-key", GOOGLE_GEMINI_BASE_URL: model.url,
      HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: "127.0.0.1", EDITOR: join(home, "bin", "editor"),
    };
    const p = Bun.spawnSync(["agy", "plugin", "install", plugin], { env, cwd: project });
    if (p.exitCode !== 0) throw new Error(`agy plugin install: ${p.stderr}${p.stdout}`);
    // Antigravity writes its last lines after its terminal has gone: the folder would be there again
    if (!process.env.KEEP) process.on("exit", () => {
      Bun.sleepSync(2_000);
      rmSync(join(home, ".."), { recursive: true, force: true });
    });
    // what the owner's alias stands for
    launch = { argv: ["sh", join(home, ".gemini", "config", "plugins", "talkative", "antigravity", "agy")], env };
    return launch;
  },
  async ready(t) {
    await t.until(/Choose your color scheme/);
    await t.keys("Enter");
    // the one box is a consent to data collection, and stays empty
    await t.until(/> \[ \] Yes, I agree to help improve/);
    await t.keys("Down", "Right");
    await t.until(/> +Done/);
    if (!/^ +\[ \] Yes, I agree to help improve/m.test(await t.screen())) throw new Error("the consent is not empty");
    await t.keys("Enter");
    await t.until(/\? for shortcuts/);
    await sleep(500);
  },
  extra: {
    /** Words never go behind something that is half typed at the desk, or into a menu. */
    async notFree(w) {
      await w.t.type("half a thought");
      await sleep(400);
      expect(/begun to type/.test(await refused(w, "alpha beta")), `it said: ${w.a.last("turnEnd").error}`);
      expect(/^> half a thought$/m.test(await w.t.screen()), "what was typed has changed");
      await w.t.keys("C-a");
      expect(/begun to type/.test(await refused(w, "alpha beta")), "it did not see the text behind the cursor");
      await w.t.keys("C-e", "C-u");
      await w.t.type("/config");
      await sleep(400);
      await w.t.keys("Enter");
      await w.t.until(/Agent Mode/);
      expect(/something else is open/.test(await refused(w, "alpha beta")), `it said: ${w.a.last("turnEnd").error}`);
      expect(/Agent Mode/.test(await w.t.screen()) && !/alpha/.test(await w.t.screen()), "the words went into the menu");
      await w.t.keys("Escape");
      await w.t.until(/\? for shortcuts/);
      // its list of all conversations takes keys as commands
      await w.t.keys("M-[");
      await w.t.until(/Agent View/);
      expect(/something else is open/.test(await refused(w, "alpha beta")), `it said: ${w.a.last("turnEnd").error}`);
      await w.t.keys("Escape");
      await w.t.until((s) => /^\? for shortcuts/m.test(s) && !/Agent View/.test(s));
      expect(!heardBy(w, "alpha beta"), "the model got the words");
      const o = w.say("gamma delta");
      await w.wait("the reply", () => !!w.a.ended(o));
      expect(w.a.text(o).includes("gamma delta"), `the reply was: ${w.a.text(o)}`);
    },
    /** What the desk types in the moment the words are sent comes after them, and is not lost. */
    async typedMeanwhile(w) {
      for (const ms of [0, 15, 30, 60]) {
        const o = w.say("[[slow]]");
        await sleep(ms);
        await w.t.type(`desk${ms}`);
        await w.wait("a first word", () => w.a.text(o).length > 0 || !!w.a.ended(o));
        await sleep(200);
        expect(new RegExp(`^> desk${ms}$`, "m").test(await w.t.screen()), "what was typed is not in the prompt");
        expect(!heardBy(w, `desk${ms}`), "what was typed was sent");
        w.a.c.interrupt();
        await w.wait("the end", () => !!w.a.ended(o));
        await w.t.keys("C-e", "C-u");
        await rest(w);
        await sleep(300);
      }
    },
    /** Words are never one of Antigravity's commands, and arrive as they were said. */
    async words(w) {
      for (const said of ["/quit", "!ls and ?", "look at @made", "Größe 漢字 😀", "one\ntwo\n\nthree", `long ${"word ".repeat(400)}end`]) {
        const o = w.say(said);
        await w.wait("the reply", () => !!w.a.ended(o));
        expect(w.a.ended(o)!.ok, `${said.slice(0, 30)}: ${w.a.ended(o)!.error}`);
        expect(heardBy(w, JSON.stringify(said).slice(1, -1)), `the model did not get ${said.slice(0, 30)}`);
      }
    },
    /** The phone and the desk answer in the same moment: the dialog that comes next stays open, whoever was first. */
    async race(w) {
      for (const ms of [-300, -120, -60, -30, -15, -5, 0, 5, 15, 30, 60]) {
        const both = [`one_${ms}.txt`, `two_${ms}.txt`] as const;
        const o = w.say(both.map((f) => `[[run touch ${f}]]`).join(" "));
        // either may ask first
        const { id, summary } = await card(w, `_${ms}.txt`);
        const [a, b] = summary.includes(both[0]) ? both : [both[1], both[0]];
        await sleep(300);
        if (ms < 0) w.a.c.decide(id, true);
        await sleep(Math.abs(ms));
        await w.t.keys("Enter");
        if (ms >= 0) w.a.c.decide(id, true);
        const next = await card(w, b);
        await w.wait("the first file", () => w.file(a));
        await sleep(700);
        expect(!w.file(b), `the second ran without an answer (${ms} ms)`);
        expect(/> 1\. Yes, run command/.test(await w.t.screen()), "the mark in the second dialog has moved");
        w.a.c.decide(next.id, false);
        await w.wait("the end", () => !!w.a.ended(o));
        await rest(w);
        expect(!w.file(b), "the second ran after a no");
        await w.t.until(/^>$/m);
      }
    },
    /** Antigravity hangs while both answer: a key that was meant for the first dialog never answers the second. */
    async hangs(w) {
      const agy = () => {
        const runs = join(home, ".talkative", "run");
        return +readFileSync(join(runs, readdirSync(runs)[0]!, "pid"), "utf8");
      };
      for (const ms of [700, 2_150, 2_500, 3_600]) {
        const o = w.say(`[[run touch hang_a_${ms}.txt]] [[run touch hang_b_${ms}.txt]]`);
        const { id, summary } = await card(w, `_${ms}.txt`);
        const second = `hang_${summary.includes("_a_") ? "b" : "a"}_${ms}.txt`;
        await sleep(300);
        process.kill(agy(), "SIGSTOP");
        await w.t.keys("Enter");
        w.a.c.decide(id, true);
        await sleep(ms);
        process.kill(agy(), "SIGCONT");
        const { id: next } = await card(w, second);
        await sleep(3_000);
        expect(!w.file(second), `the second ran without an answer (${ms} ms)`);
        expect(/> (1\. Yes, run command|4\. No)/.test(await w.t.screen()), "the mark in the second dialog is on a lasting yes");
        w.a.c.decide(next, false);
        await w.wait("the end", () => !!w.a.ended(o));
        await rest(w);
      }
      await w.t.until(/^>$/m);
    },
    /** A no at the desk and a yes on the phone: no key is left over for the prompt. */
    async raceNo(w) {
      for (const ms of [0, 10, 25, 50]) {
        const o = w.say(`[[run touch no${ms}.txt]]`);
        const { id } = await card(w, `no${ms}.txt`);
        await sleep(300);
        w.a.c.decide(id, true);
        await sleep(ms);
        await w.t.keys("4");
        await w.wait("the end", () => !!w.a.ended(o));
        await rest(w);
        await sleep(400);
        const at = (await w.t.screen()).split("\n").findLast((l) => /^>/.test(l));
        // it may have come after the answer: then it is what somebody typed
        expect(at === ">" || at === "> 4", `the prompt holds: ${at}`);
        await w.t.keys("C-u");
        await sleep(200);
      }
    },
    async stopAtApproval(w) {
      const o = w.say("[[run touch stopped.txt]]");
      await card(w, "stopped.txt");
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(o), 3_000);
      await rest(w);
      expect(!w.file("stopped.txt"), "it ran after the stop");
      await w.t.until(/\? for shortcuts/);
    },
    /** A command that went to the background ends with the turn that is stopped. */
    async stopBackground(w) {
      const o = w.say("[[run sleep 94711]] [[run sleep 4714]]");
      await w.wait("the command", () => alive("sleep 94711") && alive("sleep 4714"));
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(o), 3_000);
      await w.wait("the command's end", () => !alive("sleep 94711"), 3_000);
      await rest(w);
    },
    /** A subagent goes on by itself after an Esc, but not after a stop from the phone. Nor does it take what is said next along. */
    async stopSubagent(w) {
      const o = w.say("[[agent sleep 4721]] [[run sleep 4722]]");
      await w.wait("both commands", () => alive("sleep 4721") && alive("sleep 4722"));
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(o), 3_000);
      await w.wait("the end of both commands", () => !alive("sleep 4721") && !alive("sleep 4722"), 3_000);
      await sleep(1_000);
      for (const ms of [30, 80]) {
        const back = w.say(`[[run touch back${ms}.txt]]`);
        await sleep(ms);
        w.a.c.interrupt();
        await w.wait("its end", () => !!w.a.ended(back));
        const mark = w.model.bodies.length;
        await sleep(1_500);
        expect(w.model.bodies.length - mark < 5, "it wakes up over and over");
        expect(!w.a.all("approval").some((c) => c.summary.includes(`back${ms}`)), "what was taken back is asked about");
      }
      await rest(w);
      const next = w.say("only this counts");
      await w.wait("the reply", () => !!w.a.ended(next));
      expect(w.a.text(next).includes("only this counts"), `the reply was: ${w.a.text(next)}`);
    },
    /** A stop works while something else is open at the desk, and leaves the owner's editor alone. */
    async stopBehind(w) {
      const stops = async (command: string) => {
        w.a.c.interrupt();
        await w.wait("the command's end", () => !alive(command), 5_000);
      };
      let o = w.say("[[run sleep 4723]]");
      await w.wait("the command", () => alive("sleep 4723"));
      await w.t.keys("C-g");
      await w.t.until(/the editor is open/);
      await w.t.type("a letter");
      await stops("sleep 4723");
      await w.t.until((s) => /^\? for shortcuts/m.test(s), 10_000);
      await w.wait("the end", () => !!w.a.ended(o));
      expect(readFileSync(join(home, "typed"), "utf8") === "a letter", `the editor got ${JSON.stringify(readFileSync(join(home, "typed"), "utf8"))}`);
      await w.t.keys("C-e", "C-u");
      await rest(w);
      o = w.say("[[run sleep 4724]]");
      await w.wait("the command", () => alive("sleep 4724"));
      // in Agent View the first Esc empties its search
      await w.t.keys("M-[");
      await w.t.until(/Agent View/);
      await w.t.type("/clear");
      await sleep(500);
      await stops("sleep 4724");
      await w.wait("the end", () => !!w.a.ended(o));
      for (let i = 0; i < 3 && !/^\? for shortcuts/m.test(await w.t.screen()); i++) {
        await w.t.keys("Escape");
        await sleep(1_200);
      }
      await w.t.until((s) => /^\? for shortcuts/m.test(s) && !/Agent View/.test(s));
    },
    /** What was stopped stays in the conversation, with a note that it no longer counts, and its reply is not said again. */
    async stoppedIsNoted(w) {
      for (const ms of [0, 30, 80, 150, 400, 1_200]) {
        const words = `[[slow]] paint shed number ${ms}`;
        const o = w.say(words);
        await sleep(ms);
        w.a.c.interrupt();
        await w.wait("its end", () => !!w.a.ended(o), 4_000);
        const mark = w.model.bodies.length;
        const next = w.say(`later ${ms}`);
        await w.wait("the reply", () => !!w.a.ended(next));
        expect(w.a.ended(next)!.ok && w.a.text(next).startsWith("Hello") && w.a.text(next).includes("later"), `after ${ms} ms: ${w.a.ended(next)!.error ?? w.a.text(next)}`);
        const body = w.model.bodies.slice(mark).find((b) => b.includes(`later ${ms}`)) ?? "";
        const said = (JSON.parse(body).contents as any[]).map((c) => c.parts.map((p: any) => p.text ?? "").join());
        const at = said.findLastIndex((t) => t.includes(`<USER_REQUEST>\n${words}`));
        if (at >= 0) expect(said.slice(at + 1).some((t) => t.includes("The user stopped this request") && t.includes(`number ${ms}`)), `after ${ms} ms the words stand there as if they still counted`);
      }
    },
    /** A command in the background, as there often is one: the rest goes on beside it, and a stop leaves it alone. */
    async beside(w) {
      const o = w.say("[[run sleep 94712]]");
      await w.wait("the end", () => !!w.a.ended(o));
      await w.t.until(/sleep 94712 running/);
      try {
        const run = w.say("[[run touch beside.txt]]");
        w.a.c.decide((await card(w, "beside.txt")).id, true);
        await w.wait("the end", () => !!w.a.ended(run));
        expect(w.file("beside.txt") && w.a.text(run).includes("Finished"), "it did not run");
        const slow = w.say("[[slow]]");
        await w.wait("a first word", () => w.a.text(slow).length > 0);
        w.a.c.interrupt();
        await w.wait("the end", () => !!w.a.ended(slow), 3_000);
        const asks = w.say("[[run touch beside-stopped.txt]]");
        await card(w, "beside-stopped.txt");
        w.a.c.interrupt();
        await w.wait("the end", () => !!w.a.ended(asks), 3_000);
        await sleep(500);
        expect(!w.file("beside-stopped.txt") && alive("sleep 94712"), "the stop did not end what it should, and only that");
      } finally {
        Bun.spawnSync(["pkill", "-xf", "sleep 94712"]);
      }
      // its end wakes the agent
      await sleep(1_500);
      await rest(w);
    },
    /**
     * Files are asked about as well, where the owner has set that. An edit stays open at an Esc, and still ends with a
     * stop. Here a status line of the owner's own stands where Antigravity says that it works.
     */
    async files(w) {
      const settings = join(home, ".gemini", "antigravity-cli", "settings.json");
      const was = readFileSync(settings, "utf8");
      const [path, content] = [join(w.project, "file.txt"), () => readFileSync(join(w.project, "file.txt"), "utf8")];
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(was), toolPermission: "strict", statusLine: { command: "echo mine" } }));
      try {
        await shell(w, async (t, start) => {
          await line(t, start);
          await w.wait("a second session", () => sessions(w).length === 2, 15_000);
          const { id } = sessions(w).find((s) => s.id !== w.id)!;
          await t.until(/^mine$/m);
          await w.a.focused(id);
          let n = 0;
          const ask = async (words: string, decide: (id: string, detail: string) => void) => {
            const o = `o-file-${++n}`;
            const seen = new Set(w.a.all("approval").map((c) => c.id));
            w.a.c.turn(o, words, "normal", id);
            while (!w.a.ended(o)) {
              const next = () => w.a.all("approval").find((c) => !seen.has(c.id));
              await w.wait("a card or the end", () => !!next() || !!w.a.ended(o));
              const c = next();
              if (!c) break;
              seen.add(c.id);
              expect(c.summary.includes("file.txt"), `the card says: ${c.summary}`);
              decide(c.id, c.detail ?? "");
            }
            await w.wait("rest", () => sessions(w).find((s) => s.id === id)?.state === "idle");
          };
          await ask(`[[write ${path}]]`, (c) => w.a.c.decide(c, true));
          expect(content() === "one\ntwo\nthree\n", "it was not written");
          await ask(`[[read ${path}]]`, (c) => w.a.c.decide(c, true));
          await ask(`[[edit ${path} two 2]]`, (c) => w.a.c.decide(c, false));
          await ask(`[[edit ${path} two 2]]`, () => w.a.c.interrupt());
          expect(content() === "one\ntwo\nthree\n", "it was changed after a no or a stop");
          // two for the same file: the one that is meant is known by its lines
          await ask(`[[edit ${path} one 1]] [[edit ${path} three 3]]`, (c, detail) => w.a.c.decide(c, detail.includes("+ 3")));
          expect(!content().includes("1"), `the other one was allowed: ${content()}`);
        });
      } finally {
        writeFileSync(settings, was);
        await w.a.focused(w.id);
      }
    },
    /** An answer that is none of the choices. */
    async ownAnswer(w) {
      const before = w.a.all("question").length;
      const o = w.say("[[ask]]");
      await w.wait("the question", () => w.a.all("question").length > before);
      w.a.c.turn("o-own", "a warm purple", "normal", w.id, w.a.last("question").id);
      await w.wait("the end", () => !!w.a.ended(o) && !!w.a.ended("o-own"));
      expect(w.model.bodies.some((b) => /A1: a warm purple/i.test(b)), "the agent did not get the answer");
    },
    /** A subagent's approval has its own place at the desk: the owner hears where it waits. */
    async subagent(w) {
      const cards = w.a.all("approval").length;
      const notices = () => w.a.all("notice").filter((n) => n.text.endsWith("needs something you can only give in its terminal.")).length;
      const before = notices();
      w.say("[[agent touch helped.txt]]");
      await w.wait("the notice", () => notices() > before);
      expect(w.a.all("approval").length === cards, "the phone was asked");
      expect(sessions(w).length === 1, "the subagent was listed");
      expect(!w.file("helped.txt"), "it ran without an answer");
      await w.t.keys("C-k");
      await w.wait("the file", () => w.file("helped.txt"));
      await rest(w);
    },
    async failure(w) {
      const o = w.say("[[fail]]");
      await w.wait("the end", () => !!w.a.ended(o), 30_000);
      expect(!w.a.ended(o)!.ok && /scripted failure/.test(w.a.ended(o)!.error ?? ""), `it was reported as ${JSON.stringify(w.a.ended(o))}`);
      const next = w.say("once more");
      await w.wait("the reply", () => !!w.a.ended(next));
      expect(w.a.text(next).includes("once more"), "it takes no words afterwards");
    },
    /** The agent side restarts while a dialog is open: the phone is asked again, and the desk may answer meanwhile. */
    async restarts(w) {
      const o = w.say("[[run touch later.txt]]");
      await card(w, "later.txt");
      const server = w.a.server();
      server.stop();
      const again = agentSide(join(home, ".talkative"), { settleMs: 1_000 });
      try {
        await again.focused(w.id);
        await w.wait("the card", () => !!again.last("approval"));
        again.c.decide(again.last("approval").id, true);
        await w.wait("the file", () => w.file("later.txt"));
      } finally {
        again.server().stop();
        server.start();
      }
      await w.wait("the end", () => !!w.a.ended(o));
      await sleep(2_500); // the bridge looks for it every two seconds
      await w.a.focused(w.id);
      const next = w.say("and now");
      await w.wait("the reply", () => !!w.a.ended(next));
      expect(w.a.text(next).includes("and now"), `it takes no words afterwards: ${w.a.ended(next)!.error}`);
    },
    /** Another conversation in the same terminal is another session. */
    async clear(w) {
      const other = (not?: string) => sessions(w).find((s) => s.id !== w.id && s.id !== not)?.id;
      const talk = async (id: string, o: string, words: string) => {
        await w.a.focused(id);
        w.a.c.turn(o, words, "normal", id);
        await w.wait("the reply", () => !!w.a.ended(o));
        expect(w.a.text(o).includes(words), `the reply was: ${w.a.text(o)} ${w.a.ended(o)!.error}`);
      };
      await shell(w, async (t, start) => {
        await line(t, start);
        await w.wait("a second session", () => !!other(), 15_000);
        const first = other()!;
        await talk(first, "o-before", "before the change");
        await t.until(/\? for shortcuts/);
        await sleep(500);
        await line(t, "/clear");
        await w.wait("another one", () => !!other(first), 8_000);
        await talk(other(first)!, "o-after", "after the change");
        expect(sessions(w).length === 2, "the old one is back");
        await line(t, "/exit");
        await w.wait("its end", () => !other());
      });
      await w.a.focused(w.id);
    },
    /** Words for a conversation that the terminal has just left are not for the next one, however late they come. */
    async leaves(w) {
      const leave = (ms: number, before?: string) => second(w, async ({ t, id, say, listed }) => {
        const o = say("in the old one");
        await w.wait("the reply", () => !!w.a.ended(o));
        await sleep(700);
        if (before) await line(t, before);
        await sleep(700);
        await t.type("/clear");
        await sleep(250);
        await t.keys("Enter");
        await sleep(ms);
        const late = say(`[[run touch late${ms}.txt]]`);
        await w.wait("another session", () => !listed().includes(id) && listed().length === 1, 8_000);
        await w.wait("the end", () => !!w.a.ended(late));
        await sleep(1_500);
        expect(!w.a.all("approval").some((c) => c.summary.includes(`late${ms}`)), `after ${ms} ms they were acted on`);
        expect(!/touch late/.test(await t.screen()) || !!before, `after ${ms} ms they were typed`);
        const now = listed()[0]!;
        await w.a.focused(now);
        const next = `o-next-${ms}`;
        w.a.c.turn(next, "in the new one", "normal", now);
        await w.wait("the reply", () => !!w.a.ended(next));
        expect(w.a.text(next).includes("in the new"), `the reply was: ${w.a.text(next)} ${w.a.ended(next)!.error}`);
      });
      for (const ms of [0, 150, 300]) await leave(ms);
      // nothing tells of it any more: their own first step does
      await leave(1_500, "/title off");
    },
    /** One that takes up an older conversation is on the phone as that one. */
    async takesUp(w) {
      let old = "";
      await second(w, async ({ t, say }) => {
        const o = say("in the old one");
        await w.wait("the reply", () => !!w.a.ended(o));
        await sleep(500);
        await line(t, "/exit");
        old = /agy --conversation=(\S+)/.exec(await t.until(/agy --conversation=\S+/))![1]!;
      });
      await second(w, async ({ t, listed }) => {
        await line(t, `/resume ${old}`);
        await w.wait("the old one", () => listed().join() === `live-antigravity-${old}`, 8_000);
      });
    },
    /** Hooks of the owner's own come before ours, and may take their time. */
    async slowHooks(w) {
      const hooks = join(home, ".gemini", "config", "hooks.json");
      writeFileSync(hooks, JSON.stringify({ mine: { SessionStart: [{ type: "command", command: "sleep 8; echo '{}'" }] } }));
      try {
        await second(w, async ({ say, id, listed }) => {
          const o = say("hello there");
          await w.wait("the reply", () => !!w.a.ended(o), 15_000);
          expect(w.a.text(o).startsWith("Hello from the model") && listed().join() === id, `the reply was: ${w.a.text(o)} ${w.a.ended(o)!.error}`);
        });
      } finally {
        rmSync(hooks);
      }
    },
    /** In a small window only the end of the words shows in the prompt. */
    async smallWindow(w) {
      await second(w, async ({ t, say }) => {
        for (const said of ["short words", `long ${"word ".repeat(60)}end`, "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight"]) {
          const o = say(said);
          await w.wait("the reply", () => !!w.a.ended(o));
          expect(w.a.ended(o)!.ok && heardBy(w, JSON.stringify(said).slice(1, -1)), `${said.slice(0, 20)}: ${w.a.ended(o)!.error}`);
          await sleep(300);
          await t.until(/^>$/m);
        }
      }, [44, 16]);
    },
    /** Ctrl-Z gives the shell back, `fg` the session. The exit code is Antigravity's, and the terminal is as before. */
    async shell(w) {
      await shell(w, async (t, start) => {
        await line(t, `stty -g > before; ${start}`);
        await t.until(/\? for shortcuts/);
        await t.keys("C-z");
        await t.until(/Stopped/);
        await line(t, "stty -g > stopped; echo in the $((40 + 2)) shell");
        await t.until(/^in the 42 shell$/m);
        await line(t, "fg");
        await t.until(/> fg\n[\s\S]*\? for shortcuts/);
        await line(t, "typed after fg");
        await t.until(/You said: typed after fg/);
        await t.resize(90, 30);
        await sleep(700);
        await line(t, "typed after resize");
        await t.until(/You said: typed after resize/);
        await line(t, "/exit");
        await t.until(/agy --conversation=\S+\s+ready>/);
        await line(t, "echo code $?; stty -g > after");
        await t.until(/^code 0$/m);
        // taken up again, it goes by Antigravity's own id
        const id = `live-antigravity-${/agy --conversation=(\S+)/.exec(await t.screen())![1]}`;
        await line(t, `clear; ${start} -c`);
        await w.wait("the session", () => sessions(w).some((s) => s.id === id), 15_000);
        await w.a.focused(id);
        w.a.c.turn("o-again", "said after it was taken up again", "normal", id);
        await w.wait("the reply", () => !!w.a.ended("o-again"));
        expect(w.a.text("o-again").includes("said after"), `the reply was: ${w.a.text("o-again")} ${w.a.ended("o-again")!.error}`);
        await w.a.focused(w.id);
      });
      await w.wait("its end", () => sessions(w).length === 1);
      const [before, stopped, after] = ["before", "stopped", "after"].map((f) => readFileSync(join(w.project, f), "utf8"));
      expect(before === stopped && before === after, `the terminal was ${before}, was ${stopped} while it was stopped, and is ${after}`);
    },
    /** Sessions nobody sits at, and the ones the owner keeps out, run as they would without us. */
    async notLinked(w) {
      const listed = () => sessions(w).length;
      const mark = w.a.all("sessions").length;
      await shell(w, async (t, start) => {
        await line(t, `${start} -p 'hello from a script' ; echo "code $?"`);
        await t.until(/Hello from the model[\s\S]*code 0/);
        await line(t, `${start} --version ; echo "version $?"`);
        await t.until(/version 0/);
        await line(t, `TALKATIVE_LIVE=off ${start}`);
        await t.until(/\? for shortcuts/);
        await line(t, "typed in a session that is kept out");
        await t.until(/You said: typed in a/);
        await sleep(1_000);
      });
      expect(w.a.all("sessions").slice(mark).every((m) => m.sessions.length <= listed()) && listed() === 1, "one was listed");
      // one that the agent runs has the same hooks and the same variables
      const o = w.say("[[run agy -p nested > nested.txt]]");
      w.a.c.decide((await card(w, "nested")).id, true);
      await w.wait("the end", () => !!w.a.ended(o), 25_000);
      expect(w.a.text(o).includes("Finished") && !w.a.text(o).includes("nested"), `its turn ended with: ${w.a.text(o)}`);
      expect(sessions(w).length === 1, "it was listed");
    },
    /** Its window is closed: nothing of it stays behind. */
    async closed(w) {
      const runs = join(home, ".talkative", "run");
      const was = readdirSync(runs);
      await shell(w, async (t, start) => {
        await line(t, start);
        await w.wait("the second session", () => sessions(w).length === 2, 15_000);
      });
      await w.wait("its end", () => sessions(w).length === 1, 3_000);
      await w.wait("the folder to go", () => readdirSync(runs).length === was.length, 3_000);
      expect(Bun.spawnSync(["pgrep", "-fc", `starter.ts ${runs}/`]).stdout.toString().trim() === "1", "a process was left behind");
    },
    /** Antigravity is killed: its session leaves the list at once. */
    async killed(w) {
      await shell(w, async (t, start) => {
        const runs = join(home, ".talkative", "run");
        const was = readdirSync(runs);
        await line(t, `${start}; echo "code $?"`);
        await w.wait("the second session", () => sessions(w).length === 2, 15_000);
        const dir = readdirSync(runs).find((d) => !was.includes(d))!;
        process.kill(+readFileSync(join(runs, dir, "pid"), "utf8"), "SIGKILL");
        await w.wait("its end", () => sessions(w).length === 1, 3_000);
        await t.until(/code 137/);
      });
    },
    /** The last one: its session stays in the list for a while. Should the starter die, the terminal is as it was, and the owner reads how to go on. */
    async crash(w) {
      await shell(w, async (t, start) => {
        const runs = join(home, ".talkative", "run");
        const was = readdirSync(runs);
        await line(t, `stty -g > before; ${start}; stty -g > after`);
        await t.until(/\? for shortcuts/);
        await sleep(500);
        const dir = readdirSync(runs).find((d) => !was.includes(d))!;
        const agy = readFileSync(join(runs, dir, "pid"), "utf8");
        Bun.spawnSync(["pkill", "-KILL", "-f", `starter.ts ${join(runs, dir)} `]);
        await t.until(/Take it up again with: agy -c/);
        await line(t, "echo $((40 + 2)) again");
        await t.until(/^42 again$/m);
        await sleep(1_500);
        expect(Bun.spawnSync(["kill", "-0", agy]).exitCode !== 0, "Antigravity was left behind");
        expect(!readdirSync(runs).includes(dir), "its folder was left behind");
      });
      const [before, after] = ["before", "after"].map((f) => readFileSync(join(w.project, f), "utf8"));
      expect(before === after, `the terminal was ${before} and is ${after}`);
    },
  },
  approveAtDesk: ["Enter"],
  // the first may still stop a turn that is about to end
  quit: ["C-c", "C-c", "C-c"],
});
