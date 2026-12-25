import { mkdirSync, writeFileSync } from "node:fs";
import { pairScreen } from "../../src/setup/pair";
import { pairLink } from "../../src/shared/pair-link";
import { scan } from "../setup/scan";
import { join } from "node:path";
import { agentSide } from "../live/helpers";
import { check, Terminal, type Launch } from "./check";
import { anthropicModel } from "./model-anthropic";
import { sleep } from "./model";

const PAIR = { host: "100.101.102.103", port: 7890, code: "amber wire lantern" };
const KEY = "sk-ant-not-a-real-key-for-the-check";

let home = "";
let launch: Launch;

await check({
  name: "claude",
  model: anthropicModel,
  async prepare({ home: h, project, model, plugin }) {
    home = h;
    const config = join(home, ".claude");
    mkdirSync(config);
    writeFileSync(join(config, ".claude.json"), JSON.stringify({
      hasCompletedOnboarding: true, theme: "dark", projects: { [project]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    }));
    // stands in for the installed program: the voice side is not part of this check
    mkdirSync(join(home, ".talkative", "bin"));
    writeFileSync(join(home, ".talkative", "bin", "talkative"), `#!/bin/sh\ncat <<'E'\n${pairScreen(PAIR)}\nE\n`, { mode: 0o755 });
    const env = { HOME: home, PATH: process.env.PATH!, CLAUDE_CONFIG_DIR: config, ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
    const run = (...argv: string[]) => {
      const p = Bun.spawnSync(["claude", ...argv], { env, cwd: project });
      if (p.exitCode !== 0) throw new Error(`claude ${argv.join(" ")}: ${p.stderr}${p.stdout}`);
    };
    run("plugin", "marketplace", "add", join(plugin, "..", ".."));
    run("plugin", "install", "talkative@talkative");
    launch = { argv: ["claude", "--permission-mode", "default", "--allowedTools", "Bash(sleep:*)", "--debug-file", join(home, "debug.log")], env };
    return launch;
  },
  async ready(t) {
    await t.until(/custom API key|shortcuts|manual mode/);
    if (/custom API key/.test(await t.screen())) {
      await t.keys("Up", "Enter");
      await t.until(/shortcuts|manual mode/);
    }
    await sleep(500);
  },
  extra: {
    /** The code can be scanned off the screen of a small window, and no request to the model holds it. */
    async pairCode(w) {
      await w.t.resize(80, 24);
      await sleep(300);
      await w.t.type("/talkative-qr");
      await sleep(400);
      await w.t.keys("Enter");
      await w.t.until((s) => s.split("\n").filter((l) => /[▀▄█]{3}/.test(l)).length > 12);
      await sleep(300);
      const read = scan(await w.t.colours());
      if (read !== pairLink(PAIR)) throw new Error(`a phone would read ${read}`);
      await w.t.resize(150, 50);
      const o = w.say("hello after pairing");
      await w.wait("the reply", () => !!w.a.ended(o));
      if (w.model.bodies.some((b) => /amber.wire.lantern/.test(b))) throw new Error("the model was sent the pairing code");
    },
    /** A plan can only be approved at the desk, so the phone is told and not asked. */
    async plan(w) {
      const mode = async (name: RegExp) => {
        for (let i = 0; i < 6 && !name.test(await w.t.screen()); i++) {
          await w.t.keys("BTab");
          await sleep(400);
        }
      };
      await mode(/plan mode on/);
      const o = w.say("[[plan]]");
      await w.wait("the notice", () => w.a.all("notice").some((n) => n.text.endsWith("needs something you can only give in its terminal.")));
      if (w.a.last("sessions").sessions[0]?.state !== "needsApproval") throw new Error("it does not show that it waits");
      if (w.a.last("approval")) throw new Error("the phone was asked");
      await w.t.until(/Exit plan mode\?/);
      await sleep(700); // a dialog takes no key in its first moment
      await w.t.keys("Enter");
      await w.wait("the end", () => !!w.a.ended(o));
      await w.wait("rest", () => w.a.last("sessions").sessions[0]?.state === "idle");
      await mode(/manual mode on/);
    },
    /** What was stopped before a word of the answer stays in the conversation, with a note that it no longer counts. */
    async stoppedIsNoted(w) {
      const words = "paint the shed green";
      for (const ms of [0, 20, 50]) {
        const o = w.say(words);
        await sleep(ms);
        w.a.c.interrupt();
        await w.wait("its end", () => !!w.a.ended(o));
        await sleep(800);
        const mark = w.model.bodies.length;
        const next = w.say(`later ${ms}`);
        await w.wait("the reply", () => !!w.a.ended(next));
        const body = w.model.bodies.slice(mark).find((b) => b.includes(`later ${ms}`)) ?? "";
        const last = JSON.stringify(JSON.parse(body).messages.findLast((m: any) => m.role === "user"));
        if (last.includes(`${words}\\n`) && !last.includes("The user stopped this request")) throw new Error(`after ${ms} ms the words stand there as if they still counted: ${last.slice(-900)}`);
      }
      const again = w.say(words);
      await w.wait("the reply", () => !!w.a.ended(again));
      if (!w.a.text(again).startsWith("Hello from the model.")) throw new Error("the same words, said again, were not answered");
    },
    /** Words that waited behind a stopped turn never enter the conversation. */
    async stopForgets(w) {
      const first = w.say("[[run sleep 4713]]");
      await w.wait("the command", () => w.a.all("tool").some((m) => m.phase === "start" && m.summary.includes("sleep 4713")));
      const second = w.say("[[run touch forgotten.txt]]");
      await sleep(700);
      w.a.c.interrupt();
      await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second));
      const mark = w.model.bodies.length;
      const o = w.say("something else");
      await w.wait("the reply", () => !!w.a.ended(o));
      const later = w.model.bodies.slice(mark);
      if (!later.some((b) => b.includes("something else")) || later.some((b) => b.includes("forgotten.txt"))) throw new Error("the model was sent the words that were taken back");
    },
    /** The same session in a second terminal: words reach the one used last, once, and the other is back when that one goes. */
    async twoTerminals(w) {
      const first = w.say("hello from the first");
      await w.wait("the reply", () => !!w.a.ended(first));
      const other = new Terminal(`check-claude-other-${process.pid}`);
      try {
        await other.start({ ...launch, argv: ["claude", "--resume", w.id.replace("live-claude-", ""), ...launch.argv.slice(1, 3)] }, w.project);
        await other.until(/shortcuts|manual mode/);
        await sleep(2_500);
        for (const words of ["alpha beta", "gamma delta"]) {
          const mark = w.model.bodies.length;
          const o = w.say(words);
          await w.wait("the reply", () => !!w.a.ended(o));
          if (!w.a.text(o).includes(words)) throw new Error(`${words}: ${JSON.stringify(w.a.ended(o))}`);
          await sleep(1_500);
          const asked = w.model.bodies.slice(mark).filter((b) => JSON.stringify(JSON.parse(b).messages?.at(-1) ?? "").includes(words)).length;
          if (asked !== 1) throw new Error(`the model was asked ${asked} times`);
        }
        if (/alpha beta/.test(await w.t.screen())) throw new Error("the words are in the first terminal too");
      } finally {
        await other.stop();
      }
      await w.wait("the end of the second", () => w.a.last("sessions").sessions.length === 0);
      await w.wait("the first terminal", () => w.a.last("sessions").sessions.length === 1, 15_000);
      await w.a.focused(w.id);
      const back = w.say("back again");
      await w.wait("the reply", () => !!w.a.ended(back));
      if (!w.a.text(back).includes("back again")) throw new Error(`the first terminal takes no words: ${w.a.ended(back)!.error}`);
    },
    /** A subagent's dialog waits for the phone, but not for ever: then it opens at the desk. */
    async subagent(w) {
      const cards = () => w.a.all("approval").length;
      const idle = () => w.a.last("sessions").sessions[0]?.state === "idle";
      const before = cards();
      w.say("[[agent touch helped.txt]]");
      await w.wait("the approval", () => cards() > before);
      w.a.c.decide(w.a.last("approval").id, true);
      await w.wait("the file", () => w.file("helped.txt"));
      await w.wait("rest", idle);
      const live = w.a.live() as any;
      live.o.agentAskMs = 1_000;
      w.say("[[agent touch desk-helped.txt]]");
      await w.wait("the approval", () => cards() > before + 1);
      await w.t.until(/Do you want to proceed/);
      await w.wait("the news", () => w.a.last("notice")?.text.endsWith("needs something you can only give in its terminal."));
      if (w.a.last("sessions").sessions[0]?.state !== "needsApproval") throw new Error("it does not show that it waits");
      await sleep(700);
      await w.t.keys("Enter");
      await w.wait("the file", () => w.file("desk-helped.txt"));
      await w.wait("rest", idle);
      live.o.agentAskMs = undefined;
    },
    /** The dialog is answered at the desk while the agent side is down: the one that comes next has nothing to ask. */
    async deskAnswersAlone(w) {
      const o = w.say("[[run touch alone.txt]]");
      const before = w.a.all("approvalDone").length;
      await w.wait("the approval", () => w.a.all("approval").length > before);
      const server = w.a.server();
      server.stop();
      await sleep(700);
      await w.t.keys("Enter");
      await w.wait("the file", () => w.file("alone.txt"));
      const again = agentSide(join(home, ".talkative"), { settleMs: 1_000 });
      try {
        await again.focused(w.id);
        await sleep(3_000);
        if (again.last("approval")) throw new Error("the phone was asked what the desk had answered");
      } finally {
        again.server().stop();
        server.start();
      }
      await w.wait("the end", () => !!w.a.ended(o));
      await sleep(2_500); // the bridge looks for it every two seconds
      await w.a.focused(w.id);
      const next = w.say("and now");
      await w.wait("the reply", () => !!w.a.ended(next));
      if (!w.a.text(next).includes("and now")) throw new Error(`it takes no words afterwards: ${w.a.ended(next)!.error}`);
    },
  },
  approveAtDesk: ["Enter"],
  quit: ["C-c", "C-c"],
});
