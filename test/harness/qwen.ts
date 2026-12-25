import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { check, type World } from "./check";
import { sleep } from "./model";
import { chatModel } from "./model-chat";

const QWEN = process.env.TALKATIVE_CHECK_QWEN ?? Bun.which("qwen") ?? "qwen";
const COLOUR = { question: "Which colour?", header: "Colour", options: [{ label: "Red", description: "Red" }, { label: "Blue", description: "Blue" }], multiSelect: false };

/** No other check on this machine runs this one. */
const LONG = String(9_000_000 + process.pid);
const running = () => Bun.spawnSync(["pgrep", "-xf", `sleep ${LONG}`]).exitCode === 0;
const type = async (w: World, text: string) => {
  await w.t.type(text);
  await sleep(500);
  await w.t.keys("Enter");
};
/** The stop ends the command, and nothing goes on after it. */
async function stopped(w: World, turn: () => string | undefined) {
  w.a.c.interrupt();
  await w.wait("the command's end", () => !running(), 3_000);
  await w.wait("the end", () => !!turn() && !!w.a.ended(turn()!), 5_000);
  await sleep(1_500);
  if (running()) throw new Error("it runs again");
  await rest(w);
}

const rest = (w: World) => w.wait("rest", () => w.a.last("sessions").sessions.find((s) => s.id === w.id)?.state === "idle");

await check({
  name: "qwen",
  model: () => chatModel({
    // Qwen Code refuses a command that begins with a long `sleep`
    run: (command) => ["run_shell_command", { command: command.startsWith("sleep") ? `true; ${command}` : command, description: "Check", is_background: false }],
    ask: () => ["ask_user_question", { questions: [COLOUR] }],
    agent: (prompt) => ["agent", { description: "Help", prompt, subagent_type: "general-purpose", run_in_background: false }],
  }),
  prepare({ home, project, model, plugin }) {
    const config = join(home, ".qwen");
    mkdirSync(config);
    writeFileSync(join(config, "settings.json"), JSON.stringify({
      $version: 4, security: { auth: { selectedType: "openai" } }, model: { name: "scripted" }, tools: { approvalMode: "default" },
      permissions: { allow: ["Bash(true *)", "Bash(sleep *)", "Bash(exec *)", "Agent"] }, general: { enableAutoUpdate: false }, privacy: { usageStatisticsEnabled: false }, telemetry: { enabled: false },
    }));
    // stands in for the installed program, which brings its own Bun
    mkdirSync(join(home, ".talkative", "bin"));
    symlinkSync(process.execPath, join(home, ".talkative", "bin", "bun"));
    const env = { HOME: home, PATH: `${dirname(QWEN)}:${process.env.PATH}`, OPENAI_API_KEY: "none", OPENAI_BASE_URL: `${model.url}/v1`, OPENAI_MODEL: "scripted" };
    // From an address, as the owner does: Qwen Code gets a copy of the repository for that, and deletes it afterwards.
    // From a folder it would work even if the plugin needed files that are only there.
    const source = join(home, "..", "source");
    const run = (...argv: string[]) => {
      const p = Bun.spawnSync(argv, { env, cwd: argv[0] === "git" ? source : project });
      if (p.exitCode !== 0) throw new Error(`${argv.join(" ")}: ${p.stderr}${p.stdout}`);
      return `${p.stderr}${p.stdout}`;
    };
    for (const part of [[".claude-plugin"], ["plugins", "talkative"]]) cpSync(join(plugin, "..", "..", ...part), join(source, ...part), { recursive: true });
    writeFileSync(join(home, ".gitconfig"), `[user]\n\tname = check\n\temail = check@example.invalid\n[url "file://${source}"]\n\tinsteadOf = https://git.invalid/talkative\n`);
    run("git", "init", "-q");
    run("git", "add", "-A");
    run("git", "commit", "-qm", "check");
    const said = run("qwen", "extensions", "install", "https://git.invalid/talkative:talkative-qwen", "--consent");
    if (!said.includes("installed successfully")) throw new Error(`qwen extensions install: ${said}`);
    rmSync(source, { recursive: true });
    // Qwen Code writes its last lines after its terminal has gone: the folder would be there again
    if (!process.env.KEEP) process.on("exit", () => {
      Bun.sleepSync(1_500);
      rmSync(join(home, ".."), { recursive: true, force: true });
    });
    // what the owner's alias stands for
    return { argv: ["sh", join(config, "extensions", "talkative-qwen", "qwen", "qwen")], env };
  },
  async ready(t) {
    await t.until(/Type your message/);
    await sleep(500);
  },
  extra: {
    /** It writes its sentence to the end, but does nothing after the stop, and then takes the owner's next words. */
    async stopSpeaking(w) {
      const cards = w.a.all("approval").length;
      const o = w.say("[[slow]] [[run touch after.txt]]");
      await w.wait("a first word", () => w.a.text(o).length > 0);
      w.a.c.interrupt();
      const next = w.say("and now this");
      await w.wait("both ends", () => !!w.a.ended(o) && !!w.a.ended(next));
      if (w.a.all("approval").length > cards || w.file("after.txt")) throw new Error("it went on to its next step");
      if (!w.a.text(next).includes("Hello from the model")) throw new Error("the next words got no reply");
      await rest(w);
    },
    async stopAtApproval(w) {
      const o = w.say("[[run touch stopped.txt]]");
      await w.wait("the approval", () => w.a.all("approval").some((c) => c.summary.includes("stopped.txt")));
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(o), 3_000);
      await rest(w);
      if (w.file("stopped.txt")) throw new Error("it ran after the stop");
    },
    /** Qwen Code has the words already, and has not begun with them. */
    async takenBack(w) {
      // Qwen Code writes words that seem to name a file anew
      const o = w.say("[[run touch back.txt]] for bob@example.com and @nobody");
      await sleep(60);
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(o), 3_000);
      await sleep(2_000);
      if (w.model.bodies.some((b) => b.includes("back.txt"))) throw new Error("the model got the words");
      const next = w.say("something else");
      await w.wait("the reply", () => !!w.a.ended(next));
      if (!/something/.test(w.a.text(next))) throw new Error(`the reply was: ${w.a.text(next)}`);
    },
    /** Handed over between two steps, and stopped before Qwen Code has begun with them. */
    async takenBackLate(w) {
      const o = w.say("[[run sleep 2]]");
      await w.wait("the command", () => w.a.all("tool").some((m) => m.summary.includes("sleep 2")));
      const late = w.say("[[run touch late.txt]] for bob@example.com and @nobody");
      const runs = join(process.env.TALKATIVE_HOME!, "run");
      await w.wait("the words on their way", () => readdirSync(runs).some((d) => readFileSync(join(runs, d, "in.jsonl"), "utf8").includes("late.txt")));
      w.a.c.interrupt();
      await w.wait("both ends", () => !!w.a.ended(o) && !!w.a.ended(late));
      await sleep(2_500);
      if (w.model.bodies.some((b) => b.includes("late.txt"))) throw new Error("the model got the words");
      await rest(w);
    },
    /** The agent gets what the owner said, in the words Qwen Code itself has for an answer. */
    async answer(w) {
      const before = w.a.all("question").length;
      const o = w.say("[[ask]]");
      await w.wait("the question", () => w.a.all("question").length > before);
      w.a.c.turn("o-said", "blue", "normal", w.id, w.a.last("question").id);
      await w.wait("the end", () => !!w.a.ended(o) && !!w.a.ended("o-said"));
      const results = w.model.bodies.flatMap((b) => (JSON.parse(b).messages ?? []).filter((m: any) => m.role === "tool"));
      const got = JSON.stringify(results.at(-1)?.content);
      if (!/following answers:\\n\\n\*\*Colour\*\*: Blue/.test(got)) throw new Error(`the agent got ${got}`);
    },
    /** One that the agent runs has the same hooks, and is no session of the owner. */
    async nested(w) {
      const o = w.say("[[run qwen --prompt nested > nested.txt]]");
      await w.wait("the approval", () => w.a.all("approval").some((c) => c.summary.includes("nested")));
      w.a.c.decide(w.a.last("approval").id, true);
      await w.wait("the end", () => !!w.a.ended(o), 25_000);
      if (!w.a.text(o).includes("Finished")) throw new Error(`its turn ended with: ${w.a.text(o)}`);
      if (w.a.all("sessions").some((m) => m.sessions.length > 1)) throw new Error("it was listed");
    },
    /** Words are never one of Qwen Code's commands, and are known again when it has written them anew. */
    async words(w) {
      for (const [said, heard] of [["/quit", "/quit"], ["mail bob@example.com and @nobody", "mail bob @example.com"]]) {
        const o = w.say(said!);
        await w.wait("the reply", () => !!w.a.ended(o));
        if (!w.a.text(o).startsWith("Hello from the model") || !w.model.bodies.some((b) => b.includes(heard!))) throw new Error(`the reply was: ${w.a.text(o)}`);
      }
    },
    /** What is typed there goes to bash, unasked, and it stays on: words from the phone may not. */
    async shellMode(w) {
      await w.t.type("!");
      await w.t.until(/shell mode enabled/);
      // the quotes match those of the note that goes with the words
      const words = "touch shell.txt and don't ask";
      const o = w.say(words);
      await w.wait("the reason", () => !!w.a.ended(o));
      if (w.file("shell.txt")) throw new Error("bash ran the words");
      if (!/shell mode/.test(w.a.ended(o)!.error ?? "")) throw new Error(`it ended with ${JSON.stringify(w.a.ended(o))}`);
      await w.t.keys("Escape");
      await sleep(500);
      const again = w.say(words);
      await w.wait("the reply", () => !!w.a.ended(again));
      if (!w.a.text(again).startsWith("Hello from the model")) throw new Error("the same words were not taken again");
    },
    /** bash gives its place to a single command, which is then seen without its quotes. */
    async stopQuoted(w) {
      const o = w.say(`[[run exec sleep "${LONG}"]]`);
      await w.wait("the command", running);
      await stopped(w, () => o);
    },
    async stopSubagent(w) {
      const o = w.say(`[[agent sleep ${LONG}]]`);
      await w.wait("the command", running);
      await stopped(w, () => o);
    },
    /** A goal is worked on turn after turn, with no words before them: a stop ends more than the running one. */
    async stopGoal(w) {
      const before = w.a.all("turnStart").length;
      await type(w, `/goal [[run sleep ${LONG}]]`);
      await w.wait("the command", running);
      await stopped(w, () => w.a.all("turnStart")[before]?.turnId);
      await w.t.until(/goal paused/);
      await type(w, "/goal clear");
    },
    /** Qwen Code does not say goodbye when it goes from one conversation to another. */
    async resume(w) {
      const listed = (id?: string) => w.wait(`${id ?? "another one"} alone`, () => {
        const all = w.a.last("sessions").sessions;
        return all.length === 1 && (id ? all[0]!.id === id : all[0]!.id !== w.id);
      });
      await type(w, "/clear");
      await listed();
      await w.t.until(/Type your message/);
      await sleep(1_000);
      await type(w, "/resume");
      // the last one is the one chosen
      await w.t.until(/Resume Session[^]*› \S/);
      await sleep(300);
      await w.t.keys("Enter");
      await listed(w.id);
      await w.a.focused(w.id);
      const o = w.say("back here");
      await w.wait("the reply", () => !!w.a.ended(o));
      if (!w.a.text(o).startsWith("Hello from the model")) throw new Error(`the reply was: ${w.a.text(o)}`);
    },
  },
  approveAtDesk: ["Enter"],
  quit: ["C-c", "C-c", "C-c"],
  cannot: {
    stop: "Qwen Code ends a reply it is writing only at a key in its terminal: its files, hooks and inbox have nothing for it, and a signal does nothing or ends Qwen Code",
  },
});
