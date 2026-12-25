// Runs a real harness in tmux, with a scratch home and a scripted model, against the real agent side.
//   bun test/harness/<harness>.ts [scenario ...]
// Nothing here logs in, and nothing touches the owner's own configuration.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LiveClient } from "../../src/live/client";
import type { AgentToVoice } from "../../src/shared/link";
import { agentSide } from "../live/helpers";
import { sleep, type Model } from "./model";

export interface Launch {
  /** The command and its environment: the environment is all the harness gets. */
  argv: string[];
  env: Record<string, string>;
}

export interface Harness {
  /** `claude`: the ids of its sessions begin with `live-claude-`. */
  name: string;
  model: () => Model;
  /** Prepare the scratch home (install the plugin the way an owner would) and say how to start it. */
  prepare(o: { home: string; project: string; model: Model; plugin: string }): Promise<Launch> | Launch;
  /** Get past first-run screens until the prompt is there. */
  ready(t: Terminal): Promise<void>;
  /** The keys that approve what the dialog at the desk asks. */
  approveAtDesk: string[];
  /** The keys that stop the agent at the desk, one after the other: Escape, unless it is something else. */
  stopAtDesk?: string[];
  /** The keys that end the session. */
  quit: string[];
  /** Scenarios it cannot pass, and why: they are reported, never hidden. */
  cannot?: Record<string, string>;
  /** For a harness that the agent side joins from outside. Returns what to do once all is over. */
  join?(o: { live: LiveClient; home: string }): () => void;
  /** Scenarios of its own, run before the others. */
  extra?: Record<string, (w: World) => Promise<void>>;
}

const PLUGIN = join(import.meta.dir, "..", "..", "plugins", "talkative");

export class Terminal {
  constructor(private readonly socket: string) {}

  private async tmux(...args: string[]): Promise<string> {
    const p = Bun.spawn(["tmux", "-L", this.socket, ...args], { stdout: "pipe", stderr: "pipe" });
    const out = await new Response(p.stdout).text();
    await p.exited;
    return out;
  }

  async start(l: Launch, cwd: string): Promise<void> {
    const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
    const line = ["env", "-i", ...Object.entries({ TERM: "xterm-256color", LANG: "C.UTF-8", ...l.env }).map(([k, v]) => `${k}=${v}`), ...l.argv].map(quote).join(" ");
    // tmux 3.2 opens a window nobody looks at in 80 by 24, whatever it is asked for
    await this.tmux("new-session", "-d", "-c", cwd, "sleep 1");
    await this.tmux("set", "-g", "status", "off");
    await this.tmux("new-window", "-k", "-t", ":0", "-c", cwd, `sleep 0.3; ${line}; sleep 600`);
    await this.resize(150, 50);
  }

  resize = (columns: number, rows: number): Promise<string> => this.tmux("resize-window", "-x", String(columns), "-y", String(rows));

  keys = (...keys: string[]): Promise<string> => this.tmux("send-keys", ...keys);
  type = (text: string): Promise<string> => this.tmux("send-keys", "-l", text);
  screen = (): Promise<string> => this.tmux("capture-pane", "-p");
  /** With the colours, as escape codes. */
  colours = (): Promise<string> => this.tmux("capture-pane", "-p", "-e");
  stop = (): Promise<string> => this.tmux("kill-server");

  async until(what: RegExp | ((screen: string) => boolean), ms = 20_000): Promise<string> {
    const end = Date.now() + ms;
    for (;;) {
      const s = await this.screen();
      if (typeof what === "function" ? what(s) : what.test(s)) return s;
      if (Date.now() > end) throw new Error(`the screen never showed ${what}:\n${s.replace(/\n{2,}/g, "\n")}`);
      await sleep(100);
    }
  }
}

export interface World {
  a: ReturnType<typeof agentSide>;
  t: Terminal;
  id: string;
  project: string;
  model: Model;
  h: Harness;
  /** say it as the owner on the phone; resolves with the turn's id at once */
  say(text: string): string;
  wait(what: string, cond: () => boolean, ms?: number): Promise<void>;
  file(name: string): boolean;
}

const last = (w: World) => w.a.last("sessions").sessions.find((s) => s.id === w.id);

/** Each leaves the session idle. */
export const SCENARIOS: Record<string, (w: World) => Promise<void>> = {
  /** The first words arrive while the rest is still being written. */
  async reply(w: World) {
    const o = w.say("hello there");
    await w.wait("the reply", () => !!w.a.ended(o));
    expect(w.a.text(o).startsWith("Hello from the model."), `the reply was: ${w.a.text(o)}`);
    expect(w.a.ended(o)!.ok, "the turn failed");
  },
  async streams(w: World) {
    const o = w.say("[[slow]]");
    await w.wait("a first word", () => w.a.text(o).length > 0);
    expect(!w.a.ended(o), "the reply came only when it was complete");
    await w.wait("the end", () => !!w.a.ended(o));
    expect(w.a.text(o).includes("word39"), "the reply is cut");
  },
  /** What is typed at the desk is heard on the phone. */
  async desk(w: World) {
    const before = w.a.all("turnStart").length;
    await w.t.type("typed at the desk");
    await sleep(300);
    await w.t.keys("Enter");
    await w.wait("a turn", () => w.a.all("turnStart").length > before);
    const turn = w.a.last("turnStart");
    expect(turn.origin === "agent", "it was taken for the owner's own words");
    await w.wait("its end", () => !!w.a.ended(turn.turnId));
    expect(w.a.text(turn.turnId).includes("Hello from the model"), "nothing was said");
  },
  /** Words sent while a command runs reach the agent in the same turn or right after it, and get their answer. */
  async steer(w: World) {
    const first = w.say("[[run sleep 3]]");
    await w.wait("the command", () => w.a.all("tool").some((m) => m.phase === "start" && m.summary.includes("sleep 3")));
    const second = w.say("and this too");
    await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second), 20_000);
    expect(w.a.ended(second)!.ok, "the second words failed");
    expect(w.model.bodies.some((b) => b.includes("and this too")), "the model never got them");
  },
  async stop(w: World) {
    const o = w.say("[[slow]]");
    await w.wait("a first word", () => w.a.text(o).length > 0);
    w.a.c.interrupt();
    await w.wait("the end", () => !!w.a.ended(o), 3_000);
    expect(!w.a.text(o).includes("word39"), "it spoke to the end");
    await w.wait("rest", () => last(w)?.state === "idle");
  },
  /** Stop is the brake: it ends the command too. */
  async stopCommand(w: World) {
    const o = w.say("[[run sleep 4711]]");
    await w.wait("the command", () => running("sleep 4711"));
    w.a.c.interrupt();
    await w.wait("the end", () => !!w.a.ended(o), 5_000);
    await w.wait("the command's end", () => !running("sleep 4711"), 3_000);
    await w.wait("rest", () => last(w)?.state === "idle");
  },
  /** Words that waited behind a stopped turn are never acted on, and do not keep its command alive. */
  async stopWaiting(w: World) {
    const first = w.say("[[run sleep 4712]]");
    await w.wait("the command", () => running("sleep 4712"));
    const second = w.say("[[run touch waited.txt]]");
    await sleep(700);
    w.a.c.interrupt();
    await w.wait("both ends", () => !!w.a.ended(first) && !!w.a.ended(second), 8_000);
    await w.wait("the command's end", () => !running("sleep 4712"), 3_000);
    await sleep(1_500);
    expect(!w.file("waited.txt"), "the words that waited were acted on");
    await w.wait("rest", () => last(w)?.state === "idle");
  },
  /** The owner stops it at the desk, walks away, and talks on from the phone. */
  async deskStops(w: World) {
    const o = w.say("[[slow]]");
    await w.wait("a first word", () => w.a.text(o).length > 0);
    for (const k of w.h.stopAtDesk ?? ["Escape"]) {
      await w.t.keys(k);
      await sleep(200);
    }
    await w.wait("the end", () => !!w.a.ended(o), 4_000);
    await sleep(500);
    const next = w.say("and now this");
    await w.wait("the reply", () => !!w.a.ended(next));
    const end = w.a.ended(next)!;
    if (end.ok) return expect(w.a.text(next).includes("Hello from the model"), "there was no reply");
    // a harness may insist on somebody at the desk, but the owner has to hear why
    expect(/at the desk/.test(end.error ?? ""), `it failed with: ${end.error}`);
    await SCENARIOS.desk!(w);
    const again = w.say("and now that");
    await w.wait("the reply", () => !!w.a.ended(again));
    expect(w.a.text(again).includes("Hello from the model"), "it takes no words after somebody typed at the desk");
  },
  async approve(w: World) {
    const o = w.say("[[run touch approved.txt]]");
    const card = await approval(w);
    expect(card.summary.includes("touch approved.txt"), `the card says: ${card.summary}`);
    expect(!w.file("approved.txt"), "it ran before it was approved");
    w.a.c.decide(card.id, true);
    await w.wait("the end", () => !!w.a.ended(o));
    expect(w.file("approved.txt"), "it did not run");
  },
  async deny(w: World) {
    const o = w.say("[[run touch denied.txt]]");
    const card = await approval(w);
    w.a.c.decide(card.id, false);
    await w.wait("the end", () => !!w.a.ended(o));
    expect(!w.file("denied.txt"), "it ran although it was denied");
    await w.wait("rest", () => last(w)?.state === "idle");
  },
  /** The dialog at the desk is open too, and its answer ends the card on the phone. */
  async deskAnswers(w: World) {
    const o = w.say("[[run touch desk.txt]]");
    const card = await approval(w);
    await sleep(500);
    await w.t.keys(...w.h.approveAtDesk);
    await w.wait("the card to go", () => w.a.all("approvalDone").some((d) => d.id === card.id));
    await w.wait("the end", () => !!w.a.ended(o));
    expect(w.file("desk.txt"), "it did not run");
  },
  async question(w: World) {
    const before = w.a.all("question").length;
    const o = w.say("[[ask]]");
    await w.wait("the question", () => w.a.all("question").length > before);
    const q = w.a.last("question");
    expect(q.text === "Which colour?" && q.options.join() === "Red,Blue", JSON.stringify(q));
    const answer = `o-answer-${q.id}`;
    w.a.c.turn(answer, "blue", "normal", w.id, q.id);
    await w.wait("the end", () => !!w.a.ended(o) && !!w.a.ended(answer));
    expect(w.a.text(answer).includes("Finished"), "the answer did not reach the agent");
  },
  async quit(w: World) {
    for (const k of w.h.quit) {
      await w.t.keys(k);
      await sleep(200);
    }
    await w.wait("the session to leave the list", () => !last(w), 5_000);
  },
};

/** Only our own checks run these. */
const running = (command: string): boolean => Bun.spawnSync(["pgrep", "-xf", command]).exitCode === 0;

async function approval(w: World) {
  const before = new Set(w.a.all("approvalDone").map((d) => d.id));
  await w.wait("the approval", () => w.a.all("approval").some((c) => !before.has(c.id)));
  return w.a.all("approval").filter((c) => !before.has(c.id)).at(-1)!;
}

function expect(ok: boolean, why: string): void {
  if (!ok) throw new Error(why);
}

/** Run the scenarios, or the ones named on the command line. The exit code is the number that failed. */
export async function check(h: Harness): Promise<never> {
  const only = process.argv.slice(2);
  // not in /tmp: some harnesses refuse to keep their configuration there
  const root = mkdtempSync(join(process.env.TALKATIVE_CHECK_DIR ?? tmpdir(), `talkative-${h.name}-`));
  const [home, project] = [join(root, "home"), join(root, "shop")];
  mkdirSync(home);
  mkdirSync(project);
  const talkative = join(home, ".talkative");
  process.env.TALKATIVE_HOME = talkative;
  mkdirSync(talkative, { mode: 0o700 });
  const model = h.model();
  const a = agentSide(talkative);
  const leave = h.join?.({ live: a.live(), home });
  const t = new Terminal(`check-${h.name}-${process.pid}`);
  let failed = 0;
  try {
    await t.start(await h.prepare({ home, project, model, plugin: PLUGIN }), project);
    await h.ready(t);
    const listed = () => a.last("sessions")?.sessions.find((s) => s.id.startsWith(`live-${h.name}-`));
    const wait = async (what: string, cond: () => boolean, ms = 12_000) => {
      const end = Date.now() + ms;
      while (!cond()) {
        if (Date.now() > end) throw new Error(`no sign of ${what}`);
        await sleep(20);
      }
    };
    await wait("the session in the list", () => !!listed(), 20_000);
    const { id } = listed()!;
    await a.focused(id);
    let n = 0;
    const w: World = {
      a, t, id, project, model, h, wait, file: (name) => existsSync(join(project, name)),
      say: (text) => {
        const o = `o-${++n}`;
        a.c.turn(o, text, "normal", id);
        return o;
      },
    };
    const all: Record<string, (w: World) => Promise<void>> = { ...h.extra, ...SCENARIOS };
    for (const name of Object.keys(all).filter((s) => !only.length || only.includes(s))) {
      const why = h.cannot?.[name];
      if (why) {
        console.log(`-    ${name}: cannot, ${why}`);
        continue;
      }
      const from = Date.now();
      const mark = a.out.length;
      try {
        await all[name]!(w);
        console.log(`ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
      } catch (e) {
        failed++;
        console.log(`FAIL ${name}: ${(e as Error).message}`);
        for (const m of a.out.slice(mark).filter((m: AgentToVoice) => m.t !== "delta").slice(-12)) console.log(`       ${JSON.stringify(m).slice(0, 220)}`);
        console.log((await t.screen()).replace(/\n{2,}/g, "\n").split("\n").slice(-25).map((l) => `     | ${l}`).join("\n"));
        // leave no dialog open for the next one
        w.a.c.interrupt();
        await t.keys("Escape");
        await sleep(1_000);
      }
    }
  } catch (e) {
    failed++;
    console.log(`FAIL ${(e as Error).message}\n${(await t.screen()).replace(/\n{2,}/g, "\n")}`);
  }
  await t.stop();
  leave?.();
  a.stop();
  model.stop();
  if (process.env.KEEP) console.log(`kept ${root}`);
  else rmSync(root, { recursive: true, force: true });
  process.exit(failed);
}
