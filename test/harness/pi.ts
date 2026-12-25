import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, SCENARIOS, Terminal, type Launch, type World } from "./check";
import { sleep } from "./model";
import { chatModel } from "./model-chat";

const PI = process.env.TALKATIVE_CHECK_PI ?? "pi";
const NO_APPROVAL = "Pi runs every tool without asking, and has no permission system to answer for";

let launch: Launch;
const sessions = (w: World) => w.a.last("sessions").sessions;
/** Type a command at the desk, and pick its first choice if it has any. */
async function command(t: Terminal, text: string, ...then: string[]): Promise<void> {
  await t.type(text);
  await sleep(300);
  for (const k of ["Enter", ...then]) {
    await t.keys(k);
    await sleep(500);
  }
}
/** In a second Pi, for what would take the first away from the session that the other scenarios talk to. */
async function elsewhere(w: World, run: (t: Terminal, now: () => string) => Promise<void>): Promise<void> {
  const t = new Terminal(`check-pi-other-${process.pid}`);
  const others = () => sessions(w).filter((s) => s.id !== w.id);
  try {
    await t.start(launch, w.project);
    await w.wait("the second session", () => others().length === 1, 20_000);
    await run(t, () => {
      if (others().length !== 1) throw new Error(`it is listed ${others().length} times`);
      return others()[0]!.id;
    });
  } finally {
    await t.stop();
  }
  await w.wait("its end", () => !others().length, 5_000);
  await w.a.focused(w.id);
}
/** Words from the phone are answered in this session, and it is the only one of its terminal. */
async function answers(w: World, id: string): Promise<void> {
  await w.wait(`${id} in the list`, () => sessions(w).map((s) => s.id).filter((s) => s !== w.id).join() === id);
  await w.a.focused(id);
  const o = `o-${id}-${Date.now()}`;
  w.a.c.turn(o, "still there", "normal", id);
  await w.wait("the reply", () => !!w.a.ended(o));
  if (!w.a.text(o).includes("Hello from the model")) throw new Error(`no reply, but: ${JSON.stringify(w.a.ended(o))}`);
}

/** Another extension, which delays Pi and rewrites what goes in, as long as a scenario asks for it. */
const OTHER = `import { readFileSync } from "node:fs";
const now = () => { try { return JSON.parse(readFileSync(process.env.HOME + "/other.json", "utf8")); } catch { return {}; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms ?? 0));
export default (pi) => {
  pi.on("turn_start", () => sleep(now().turnStart));
  pi.on("agent_settled", () => sleep(now().settled));
  pi.on("input", async (e) => {
    const { input, before } = now();
    await sleep(input);
    if (before) return { action: "transform", text: before + e.text };
  });
};
`;
const other = (w: World, o: { turnStart?: number; settled?: number; input?: number; before?: string }) => writeFileSync(join(w.project, "..", "home", "other.json"), JSON.stringify(o));

/** Words sent while a command runs are on their way in when `stop` comes: Pi has them, and the model must never. */
async function onTheirWay(w: World, mark: string, stop: () => unknown): Promise<string> {
  const [first, second] = [w.say("[[run sleep 1]]"), w.say(`${mark} [[run touch ${mark}.txt]]`)];
  await w.wait("the command's end", () => w.a.all("tool").filter((m) => m.phase === "end").some((m) => m.turnId === first));
  await sleep(600);
  await stop();
  await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second), 8_000);
  await sleep(1_500);
  return second;
}

/** They are not acted on, not in the input box, and not in what the model is sent with the next words. */
async function gone(w: World, mark: string): Promise<void> {
  other(w, {});
  if (w.file(`${mark}.txt`)) throw new Error("words taken back were acted on");
  // it is between the last two lines across
  const box = (await w.t.screen()).split(/^──.*$/m).at(-2) ?? "";
  if (box.includes(mark)) throw new Error(`words taken back are in the input box:\n${box}`);
  const from = w.model.bodies.length;
  await SCENARIOS.reply!(w);
  await SCENARIOS.desk!(w);
  if (w.model.bodies.slice(from).some((b) => b.includes(mark))) throw new Error("the model was sent words that were taken back");
}

await check({
  name: "pi",
  model: () => chatModel({ run: (command) => ["bash", { command }], bare: true }),
  prepare({ home, project, model, plugin }) {
    const config = join(home, ".pi", "agent");
    mkdirSync(config, { recursive: true });
    const models = [{ id: "scripted", name: "Scripted", contextWindow: 100_000, maxTokens: 1_000 }];
    writeFileSync(join(config, "models.json"), JSON.stringify({ providers: { check: { baseUrl: `${model.url}/v1`, api: "openai-completions", apiKey: "none", models } } }));
    writeFileSync(join(config, "settings.json"), JSON.stringify({ defaultProvider: "check", defaultModel: "scripted" }));
    mkdirSync(join(config, "extensions"));
    writeFileSync(join(config, "extensions", "other.ts"), OTHER);
    // the token must not go through the owner's proxy: nothing listens on this one
    const proxy = { HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: new URL(model.url).host };
    const env = { HOME: home, PATH: process.env.PATH!, PI_OFFLINE: "1", PI_TELEMETRY: "0", ...proxy };
    // from the repository's folder Pi reads the same `pi` key as from GitHub, without cloning it and running npm
    const p = Bun.spawnSync([PI, "install", join(plugin, "..", "..")], { env, cwd: project });
    if (p.exitCode !== 0) throw new Error(`pi install: ${p.stderr}${p.stdout}`);
    return (launch = { argv: [PI], env });
  },
  async ready(t) {
    await t.until(/scripted/);
  },
  extra: {
    /** Nobody sits at this one. */
    async headless(w) {
      const said = await new Response(Bun.spawn([PI, "-p", "hello from a script"], { env: launch.env, cwd: w.project, stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout).text();
      if (!said.includes("Hello from the model")) throw new Error(`it said: ${said}`);
      if (w.a.out.some((m) => m.t === "sessions" && m.sessions.some((s) => s.id !== w.id))) throw new Error("it was listed");
    },
    /** Two in one folder: words go to the one they are for, and the other leaves the list at once although it ends at work. */
    async twoSessions(w) {
      await elsewhere(w, async (t, now) => {
        const id = now();
        await SCENARIOS.reply!(w);
        if (/hello there/.test(await t.screen())) throw new Error("the words went to the other session");
        await t.type("[[slow]]");
        await sleep(300);
        await t.keys("Enter");
        await w.wait("its work", () => sessions(w).some((s) => s.id === id && s.state === "working"));
        await sleep(1_000);
        await t.keys("C-c");
        await sleep(100);
        await t.keys("C-c");
        await w.wait("its end", () => sessions(w).length === 1, 5_000);
      });
    },
    /** Pi goes to another session in the same terminal, or loads its extensions anew. */
    async commands(w) {
      await elsewhere(w, async (t, now) => {
        // Pi puts the words it goes back to into the input box
        const empty = () => sleep(700).then(() => t.keys("C-c")).then(() => sleep(700));
        const id = now();
        await answers(w, id);
        for (const c of ["/reload", "/compact", "/tree"]) {
          await command(t, c, ...(c === "/tree" ? ["Up", "Up", "Enter", "Enter"] : []));
          await empty();
          await answers(w, id);
        }
        await command(t, "/fork", "Enter");
        await empty();
        const fork = now();
        if (fork === id) throw new Error("no fork");
        await answers(w, fork);
        await command(t, "/new");
        await sleep(500);
        if (now() === fork) throw new Error("no new session");
        await answers(w, now());
      });
    },
    /** The stop comes when Pi has taken the words out of its line, and has not put them into the conversation yet. */
    async stopLate(w) {
      other(w, { turnStart: 1_500 });
      await onTheirWay(w, "stopped-late", () => w.a.c.interrupt());
      await gone(w, "stopped-late");
    },
    async stopLateAtDesk(w) {
      other(w, { turnStart: 1_500 });
      await onTheirWay(w, "stopped-at-desk", () => w.t.keys("Escape"));
      await gone(w, "stopped-at-desk");
    },
    /** Another extension holds the words while the owner takes them back. */
    async stopEarly(w) {
      other(w, { input: 1_000 });
      const o = w.say("held-back [[run touch held-back.txt]]");
      await sleep(400);
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(o));
      await sleep(2_000);
      await gone(w, "held-back");
    },
    /** Another extension is slow at every turn: words still arrive once, in order, and so do their replies. */
    async slowOther(w) {
      other(w, { input: 700, settled: 700 });
      const said = ["[[run sleep 1]] first-mark", "second-mark", "third-mark"].map((text) => w.say(text));
      await w.wait("all ends", () => said.every((o) => !!w.a.ended(o)), 20_000);
      if (!said.every((o) => w.a.ended(o)!.ok)) throw new Error(JSON.stringify(said.map((o) => w.a.ended(o))));
      const fourth = w.say("fourth-mark"); // Pi still tells of the end
      await w.wait("its reply", () => !!w.a.ended(fourth), 20_000);
      if (!w.a.text(fourth).includes("You said: fourth-mark")) throw new Error(`the reply was: ${JSON.stringify(w.a.ended(fourth))} ${w.a.text(fourth)}`);
      other(w, {});
      await SCENARIOS.reply!(w);
      const said4 = (JSON.parse(w.model.bodies.at(-1)!).messages as { role: string }[]).filter((m) => m.role === "user").map((m) => /(\w+)-mark/.exec(JSON.stringify(m))?.[1]).filter(Boolean).join();
      if (said4 !== "first,second,third,fourth") throw new Error(`the model was told ${said4}`);
    },
    /** The session is left while another extension still holds the words: nobody acts on them. */
    async leaving(w) {
      await elsewhere(w, async (t, now) => {
        for (const c of ["reload", "new"]) {
          const id = now();
          await w.a.focused(id);
          other(w, { input: 1_500 });
          const from = w.model.bodies.length;
          w.a.c.turn(`o-${c}`, `${c}-mark [[run touch ${c}-mark.txt]]`, "normal", id);
          await sleep(300);
          await command(t, `/${c}`);
          await sleep(2_500);
          other(w, {});
          if (w.file(`${c}-mark.txt`) || w.model.bodies.slice(from).some((b) => b.includes(`${c}-mark`))) throw new Error("they were acted on");
          // after /new it is only seen to be gone
          if (c === "reload" && w.a.ended(`o-${c}`)?.ok !== false) throw new Error(`the owner heard: ${JSON.stringify(w.a.ended(`o-${c}`))}`);
          await answers(w, now());
        }
      });
    },
    /** Pi refuses to reload at work: the turn goes on as if nothing had been asked. */
    async reloadAtWork(w) {
      const o = w.say("[[slow]]");
      await w.wait("a first word", () => w.a.text(o).length > 0);
      await command(w.t, "/reload");
      await w.wait("the end", () => !!w.a.ended(o));
      if (!w.a.ended(o)!.ok || (w.a.text(o).match(/word39/g) ?? []).length !== 1) throw new Error(`it said: ${w.a.text(o)}`);
      if (sessions(w).length !== 1) throw new Error("it is listed twice");
    },
    async rewritten(w) {
      other(w, { before: "[10:32] " });
      const o = w.say("hello there");
      await w.wait("the reply", () => !!w.a.ended(o));
      if (!w.a.text(o).includes("Hello from the model")) throw new Error("the reply was not heard as one to these words");
      other(w, { before: "[10:32] ", turnStart: 1_500 });
      await onTheirWay(w, "redone", () => w.a.c.interrupt());
      await gone(w, "redone");
      other(w, { before: "[10:32] ", input: 1_000 });
      const early = w.say("redone-early [[run touch redone-early.txt]]");
      await sleep(400);
      w.a.c.interrupt();
      await w.wait("the end", () => !!w.a.ended(early));
      await sleep(2_000);
      await gone(w, "redone-early");
    },
  },
  approveAtDesk: [],
  quit: ["C-c", "C-c"],
  cannot: {
    approve: NO_APPROVAL,
    deny: NO_APPROVAL,
    deskAnswers: NO_APPROVAL,
    question: "Pi has no tool that asks the user",
  },
});
