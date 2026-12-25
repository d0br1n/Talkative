// Antigravity CLI: runs it in a terminal of its own, and passes everything on between that and the owner's terminal.
// `agy` beside this file starts it, on Talkative's own Bun. link.ts does the rest; an error in there never ends this.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { http, hub, sleep } from "../bridge/node.ts";
import { Link, type Desk } from "./link.ts";
import { Screen } from "./screen.ts";

const [dir, real, ...args] = process.argv.slice(2) as [string, string, ...string[]];
const { TALKATIVE_CWD: cwd = process.cwd(), TALKATIVE_STTY: saved = "", ...env } = process.env;

/** The screen is read once it has been still for this long, or this often. */
const LOOK_MS = 25;
const TICK_MS = 200;
/** How long a hook waits for its answer, and a little more. */
const READ_MS = 5_000;
/** How long a command may take to end by itself. */
const END_MS = 1_000;
/** How long the goodbye may keep the owner waiting. It takes a moment, but an agent side that hangs would take longer. */
const BYE_MS = 400;
/** In a terminal's local flags: input comes in lines. macOS counts otherwise than Linux. */
const ICANON = process.platform === "darwin" ? 0x100 : 0x2;

const squeezed = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * The sessions of these commands, among the children of Antigravity: it gives each its own. `table`: pid, parent,
 * group and arguments of every process.
 */
export function groupsOf(table: string, agy: number, commands: string[]): number[] {
  const wanted = commands.map(squeezed).filter(Boolean);
  return table.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    if (!m || +m[2]! !== agy || m[1] !== m[3]) return [];
    const run = squeezed(m[4]!);
    // the shell may have given its place to the command
    return wanted.some((c) => run === c || run.endsWith(` -c ${c}`)) ? [+m[1]!] : [];
  });
}

/** What is typed is kept back for this long at most. */
const HOLD_MS = 3_000;
/** What a terminal sends by itself: its answers, whether its window has the focus, and where the mouse is while no button is down. */
const ITSELF = /\x1b(?:\[[?>][\d;]*\$?[a-z]|\[[IO]|\[\d+;\d+R|\[<(?:3[59]|4[37]|5[159]|63);\d+;\d+M|\][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\)/gi;
/** Enter, space, a number, y or n, as terminals send them. */
const ANSWER = /^(?:[\r\n 0-9yn]|\x1b\[(?:13|32|4[89]|5[0-7])(?:;1)?u)+$/i;

/** What is typed here, on its way to Antigravity. */
export class Typed {
  /** when the last key came */
  at = 0;
  private kept: Uint8Array[] | null = null;
  private keeping: ReturnType<typeof setTimeout> | undefined;
  private deafUntil = 0;
  private deafMs = 0;

  constructor(private readonly send: (bytes: Uint8Array) => void) {}

  add(bytes: Uint8Array): void {
    if (latin(bytes, 1_000).replace(ITSELF, "")) this.at = Date.now();
    if (this.kept) this.kept.push(bytes.slice());
    else this.pass(bytes);
  }

  hold(): void {
    this.kept ??= [];
    clearTimeout(this.keeping);
    this.keeping = setTimeout(() => this.release(), HOLD_MS);
  }

  release(): void {
    clearTimeout(this.keeping);
    const all = this.kept ?? [];
    this.kept = null;
    // what was kept back was typed for the dialog that is gone, however long that took
    if (this.deafMs) this.deafUntil = Date.now() + this.deafMs;
    this.deafMs = 0;
    for (const bytes of all) this.pass(bytes);
  }

  /** For this long, and for what is kept back now, a key that answers a dialog reaches nobody. */
  deafen(ms: number): void {
    if (this.kept) this.deafMs = ms;
    else this.deafUntil = Date.now() + ms;
  }

  private pass(bytes: Uint8Array): void {
    if (Date.now() < this.deafUntil && bytes.length < 16 && ANSWER.test(latin(bytes))) return;
    this.send(bytes);
  }
}

const latin = (bytes: Uint8Array, most = 16): string => String.fromCharCode(...bytes.subarray(0, most));

function endCommands(agy: number, commands: string[]): void {
  execFile("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,args="], { maxBuffer: 16_000_000 }, (_, table) => {
    const groups = groupsOf(table ?? "", agy, commands);
    const signal = (s: NodeJS.Signals) => {
      for (const g of groups) try { process.kill(-g, s); } catch {} // it is over
    };
    signal("SIGTERM");
    if (groups.length) setTimeout(() => signal("SIGKILL"), END_MS);
  });
}

/** The owner's settings: a script for the window's title, and what keeps a session from being linked. */
function settings(): any {
  try {
    return JSON.parse(readFileSync(join(homedir(), ".gemini", "antigravity-cli", "settings.json"), "utf8")) ?? {};
  } catch {
    return {}; // Antigravity itself says what is wrong with them
  }
}

/** What a run that was cut off left behind. */
function sweep(runs: string): void {
  for (const name of readdirSync(runs)) {
    const pid = Number(/^antigravity-(\d+)$/.exec(name)?.[1]);
    if (!pid) continue;
    try {
      process.kill(pid, 0);
    } catch {
      rmSync(join(runs, name), { recursive: true, force: true });
    }
  }
}

const stty = (...how: string[]): void => void spawnSync("stty", how, { stdio: ["inherit", "ignore", "ignore"] });
// everything goes to Antigravity as it comes, and nothing it writes is changed on the way
const raw = (): void => stty("raw", "-echo", "-iexten");
const quote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;
const attempt = (f: () => unknown): void => {
  try { f(); } catch {}
};

async function main(): Promise<never> {
  const own = settings();
  // on the shared server no hook of this session would hear of us: `agy` then starts it without a link
  if (typeof Bun.Terminal !== "function" || own.agentViewOnStart || ["attach", "auto-start"].includes(own.sharedServer) || !process.stdout.columns) process.exit(0);
  const { stdin, stdout } = process;
  const screen = new Screen(stdout.columns, stdout.rows);

  const typed = new Typed((bytes) => void terminal.write(bytes));
  /** when Ctrl-Z was typed */
  let zAt = 0;

  // ---- the look at the screen ----
  let link: Link | null = null;
  let looking: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    looking = undefined;
    attempt(() => link?.look());
  };

  const title = own.title?.enabled !== false && typeof own.title?.command === "string" ? own.title.command : "";
  // for this session only. The survey would stand where the prompt is, and keep out words from the phone
  const mine = { showFeedbackSurvey: false, title: { type: "command", command: `sh ${quote(join(import.meta.dir, "title.sh"))} ${quote(dir)}` } };
  // from here on there is no other start: should this fail, `agy` does it
  if (!existsSync(real)) process.exit(1);
  writeFileSync(join(dir, "pid"), "0");
  raw();
  const start = () => Bun.spawn([real, "--settings", JSON.stringify(mine), ...args], {
    cwd, env: { ...env, PWD: cwd, TALKATIVE_ANTIGRAVITY: dir, TALKATIVE_TITLE: title },
    terminal: {
      cols: stdout.columns, rows: stdout.rows, name: env.TERM,
      data(_, bytes) {
        stdout.write(bytes);
        attempt(() => screen.write(bytes));
        looking ??= setTimeout(look, LOOK_MS);
        if (zAt && Date.now() - zAt < 1_000) setTimeout(suspended, 50);
      },
    },
  });
  let agy: ReturnType<typeof start>;
  try {
    agy = start();
  } catch {
    // a shell may still know how to run it, and in which folder
    rmSync(join(dir, "pid"));
    process.exit(1);
  }
  const terminal = agy.terminal!;
  attempt(() => writeFileSync(join(dir, "pid"), String(agy.pid)));

  const desk: Desk = {
    screen,
    keys: (s) => void terminal.write(s),
    hold: () => typed.hold(),
    release: () => typed.release(),
    deafen: (ms) => typed.deafen(ms),
    typedAt: () => typed.at,
    end: (commands) => endCommands(agy.pid, commands),
  };

  /** Antigravity has let go of the terminal for a Ctrl-Z, and waits to be woken. No shell sees that: this stops itself. */
  function suspended(): void {
    if (!zAt || screen.paste || !(terminal.localFlags & ICANON)) return;
    zAt = 0;
    stty(saved);
    process.kill(0, "SIGTSTP");
    // from here on the shell has brought it back, or there is none that could
    setTimeout(() => {
      raw();
      resize();
      agy.kill("SIGCONT");
    }, 50);
  }
  function resize(): void {
    if (!stdout.columns) return;
    terminal.resize(stdout.columns, stdout.rows);
    attempt(() => screen.resize(stdout.columns, stdout.rows));
  }

  stdin.on("data", (bytes: Uint8Array) => {
    if (/^(\x1a|\x1b\[122;5u|\x1b\[27;5;122~)$/.test(latin(bytes))) zAt = Date.now();
    typed.add(bytes);
  });
  stdin.resume();
  process.on("SIGWINCH", resize);
  // from outside: Ctrl-C and the like are keys here
  for (const s of ["SIGTERM", "SIGINT", "SIGQUIT", "SIGUSR1", "SIGUSR2"] as const) process.on(s, () => (agy.exitCode === null && !agy.signalCode ? agy.kill(s) : process.exit(1)));
  // stopped and woken by somebody else than us: the shell has set the terminal for itself in between
  process.on("SIGCONT", () => {
    raw();
    resize();
  });
  // the owner's terminal is gone: so is Antigravity's
  process.on("SIGHUP", () => {
    agy.kill("SIGHUP");
    attempt(() => terminal.close());
  });
  // `agy` is gone, and the shell has its terminal back: nobody would see what Antigravity does for the phone
  const parent = process.ppid;
  const alone = () => process.ppid !== parent;
  setInterval(() => alone() && agy.kill("SIGTERM"), 1_000);
  for (const s of [stdin, stdout]) s.on("error", () => {});

  // ---- the link ----
  attempt(() => {
    const full = own.toolPermission === "always-proceed" || args.includes("--dangerously-skip-permissions");
    const it = (link = new Link({ desk, ports: { hub, http, sleep }, cwd, full }));
    const answer = async (file: string) => {
      const pid = file.slice("ask-".length);
      const text = readFileSync(join(dir, file), "utf8");
      rmSync(join(dir, file));
      const { say, taken } = await it.hook(JSON.parse(text));
      const reply = join(dir, `answer-${pid}`);
      writeFileSync(join(dir, `new-${pid}`), JSON.stringify(say));
      renameSync(join(dir, `new-${pid}`), reply);
      if (!taken) return;
      for (const end = Date.now() + READ_MS; existsSync(reply) && Date.now() < end;) await sleep(10);
      // removed here, it was not read there
      try {
        rmSync(reply);
        taken(false);
      } catch {
        taken(true);
      }
    };
    const news = () => {
      for (const file of readdirSync(dir)) {
        if (file.startsWith("ask-")) answer(file).catch(() => {});
        else if (file === "title") attempt(() => {
          // the next one may come while this one is read
          const told = join(dir, "told");
          renameSync(join(dir, file), told);
          it.tell(JSON.parse(readFileSync(told, "utf8")));
        });
      }
    };
    watch(dir, () => attempt(news));
    setInterval(() => {
      attempt(news);
      look();
    }, TICK_MS);
    sweep(dirname(dir));
  });

  await agy.exited;
  // its last words are still on their way
  await sleep(30);
  await new Promise<void>((resolve) => {
    stdout.write("", () => resolve());
    setTimeout(resolve, 500);
  });
  if (!alone()) stty(saved);
  await Promise.race([link!?.end(), sleep(BYE_MS)]);
  // `agy` clears up after this, unless it is gone
  attempt(() => (alone() ? rmSync(dir, { recursive: true, force: true }) : writeFileSync(join(dir, "ended"), "")));
  const signal = agy.signalCode ? (await import("node:os")).constants.signals[agy.signalCode as NodeJS.Signals] : 0;
  process.exit(signal ? 128 + signal : (agy.exitCode ?? 1));
}

if (import.meta.main) {
  // the owner's session goes on, whatever is wrong in here
  process.on("uncaughtException", () => {});
  process.on("unhandledRejection", () => {});
  await main().catch(() => process.exit(1));
}
