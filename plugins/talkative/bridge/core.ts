// The bridge's end of a live session: shared by every harness that runs our code inside the session.
// No imports: a plugin is installed on its own, and each harness brings its own runtime.
// The agent side's end is src/live/ in the repository; docs/specs/2026-12-25-harness-plugins-design.md explains both.

export type Step = "run" | "edit" | "read" | "find" | "search" | "other";

export interface Session {
  /** `live-<harness>-<the harness's own id>` */
  id: string;
  harness: string;
  title: string;
  cwd: string;
  model?: string;
  mode?: "ask" | "auto" | "full";
}

export type Command =
  | { t: "say"; id: string; text: string }
  | { t: "stop"; turn: string; keep?: boolean }
  | { t: "decide"; id: string; allow: boolean }
  | { t: "answer"; id: string; answers: Record<string, string> };

/** What the harness lends the bridge. */
export interface Ports {
  /** The text of `live.json`, or null when Talkative is not set up here. */
  hub(): Promise<string | null>;
  http(url: string, init: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number }): Promise<{ status: number; text: string }>;
  sleep(ms: number): Promise<void>;
  /** The session as it is now. */
  session(): Session;
  /** Do what the owner asked for on the phone. */
  act(c: Command): void;
}

type Event = { t: string; [key: string]: unknown };

const VERSION = 1;
/** How soon to look for the agent side again, first and later. */
const RETRY_MS = 2_000;
const IDLE_RETRY_MS = 10_000;
/** The agent side holds a poll open until there is something to do. One that does not is asked no more often than this. */
const POLL_AGAIN_MS = 1_000;
const BATCH = 200;
/** The agent side takes a megabyte at a time, and a letter can be three bytes. */
const BATCH_LETTERS = 250_000;
const WHAT_CAP = 2_000;
/** What an approval is about and its details go on the phone's card together, which holds no more than this. */
const CARD_CAP = 4_000;
const LEFT_OUT = "Too long for this card: some of it is left out.";

/** One line of at most this length, never ending in half a character. */
export function cut(s: string, cap = WHAT_CAP): string {
  return s.length > cap ? s.slice(0, cap - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : s;
}

/** The first line of what the owner asked for, as a title. */
export function titleOf(prompt: string): string {
  const line = prompt.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("<")) ?? "";
  return cut(line, 60);
}

/**
 * For a harness that leaves a request that was stopped in the conversation without a mark: the agent would act on it
 * with the next words. It names the request.
 */
export const takenBack = (words: string): string =>
  `The user stopped this request: "${cut(words.split("\n\n[")[0]!, 500)}". Do not act on it and do not go on with that work, although it is still in the conversation. It counts again only if they ask for it once more after that.`;

/** Not with a doubt behind it, as in "Okay, don't push it". */
const YES = /^\W*(yes|true|yeah|yep|sure|ok|okay)\b(?!.*(\b(no|not|but|wait|hold|stop|don['’]?t)\b|\?))/is;
const NO = /^\W*(no(?=\W*$|[,.;!]|\s+(thank|please|don))|nope\b|nah\b|false\b|don['’]?t\b(?!\s+(know|care|mind)))/i;
const MORE_THAN_A_FIGURE = /\b(minus|negative|half|point|dozen|hundred|thousand|(m|b|tr)illion)\b|\dk\b/i;

/**
 * What was said to a field of a form that takes a yes or no, or a number. When it is not plainly one, it stays as it was
 * said, and is for the desk: a guess would be acted on.
 */
export function plainValue(type: "boolean" | "number", said: string): boolean | number | string {
  if (type === "boolean") return YES.test(said) || (NO.test(said) ? false : said);
  const figures = said.match(/-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?/g) ?? [];
  return figures.length === 1 && !MORE_THAN_A_FIGURE.test(said) ? Number(figures[0]!.replaceAll(",", "")) : said;
}

/** Whether these words are no answer to a field of this type. */
export const isUnclear = (type: string | undefined, value: unknown): boolean => /^(boolean|number|integer)$/.test(type ?? "") && typeof value === "string";

/** The tools each harness brings itself, by their whole names. One that only begins like these may do anything. */
const OWN: Record<string, { [step in Step]?: string[] }> = {
  Claude: { run: ["Bash", "BashOutput", "PowerShell"], edit: ["Edit", "MultiEdit", "Write", "NotebookEdit"], read: ["Read", "NotebookRead"], find: ["Grep", "Glob", "LS"], search: ["WebFetch", "WebSearch"] },
  Copilot: { run: ["bash", "powershell"], edit: ["edit", "create", "str_replace_editor", "apply_patch"], read: ["view"], find: ["grep", "glob"], search: ["web_fetch", "web_search"] },
  OpenCode: { run: ["bash", "shell", "execute"], edit: ["edit", "multiedit", "write", "patch", "apply_patch"], read: ["read"], find: ["grep", "glob", "list"], search: ["webfetch", "websearch", "codesearch"] },
  Pi: { run: ["bash", "powershell"], edit: ["edit", "write"], read: ["read"], find: ["grep", "find", "ls"] },
  Qwen: { run: ["run_shell_command"], edit: ["edit", "write_file", "notebook_edit"], read: ["read_file", "read_many_files"], find: ["grep_search", "glob", "list_directory"], search: ["web_fetch", "web_search"] },
  Antigravity: { run: ["run_command"], edit: ["edit_file", "write_file"], read: ["read_file"], search: ["search_web", "read_url"] },
};

const stepOf = (harness: string, tool: string): Step => (Object.entries(OWN[harness] ?? {}).find(([, names]) => names.includes(tool))?.[0] ?? "other") as Step;

function called(harness: string, tool: string, input: unknown): { step: Step; what: string } {
  const step = stepOf(harness, tool);
  const args = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const pick = ["command", "cmd", "file_path", "filePath", "path", "absolute_path", "pattern", "query", "url", "description"].map((k) => args[k]).find((v) => typeof v === "string" && v)
    ?? (Array.isArray(args.command) ? args.command.join(" ") : undefined);
  const what = typeof pick === "string" ? pick : "";
  return { step, what: step === "other" ? (what ? `${tool}: ${what}` : tool) : what || tool };
}

/** What a tool call does, in the owner's words: a kind, and the one argument that says most. A tool that is not the harness's own has its name there. */
export function describe(harness: string, tool: string, input: unknown): { step: Step; what: string } {
  const { step, what } = called(harness, tool, input);
  return { step, what: cut(what) };
}

/** The same for an approval, whole. The phone has no word of its own for a look at the web, so that is named too. */
export function card(harness: string, tool: string, input: unknown): { step: Step; what: string } {
  const { step, what } = called(harness, tool, input);
  return { step, what: step === "search" ? called("", tool, input).what : what };
}

/** An approval as the card can hold it. What is left out is never left out without a word, and that comes first: who reads to the end of a long card? */
export function fit(what: string, detail = ""): { what: string; detail?: string } {
  if ([what, detail].filter(Boolean).join("\n\n").length <= CARD_CAP) return { what, ...(detail ? { detail } : {}) };
  const start = cut(what);
  return { what: start, detail: [LEFT_OUT, cut(detail, CARD_CAP - start.length - LEFT_OUT.length - 4)].filter(Boolean).join("\n\n") };
}

/** What the short forms below show, or may leave out. */
const SHORT = ["command", "description", "timeout", "code", "path", "file_path", "filePath", "old_string", "oldString", "new_string", "newString", "content", "patchText"];

/** What an approval is about, beyond its one line: what an edit writes, what a command is for, and otherwise all that the tool gets. */
export function detail(harness: string, tool: string, input: unknown): string {
  const a = (input ?? {}) as Record<string, unknown>;
  const step = Object.keys(a).some((k) => !SHORT.includes(k) && a[k] !== false && a[k] != null) ? "other" : stepOf(harness, tool);
  const [from, to] = [a.old_string ?? a.oldString, a.new_string ?? a.newString];
  if (step === "edit" && typeof from === "string") return `- ${from}\n+ ${to ?? ""}`;
  const text = step === "edit" ? a.content ?? a.patchText : step === "run" ? a.code ?? (a.command && (a.description ?? "")) : undefined;
  return typeof text === "string" ? text : JSON.stringify(a, null, 2);
}

/**
 * Reports a session to the agent side and brings back what the owner wants. It never throws, never makes the
 * harness wait, and is silent when Talkative is not there. The agent side may restart at any time: then the
 * bridge starts over with its journal, which is the last turn and whatever is still open.
 */
export class Bridge {
  private boot = "";
  private n = 0;
  private out: Event[] = [];
  private turn: Event[] = [];
  private readonly asks = new Map<string, Event>();
  private background: Event | null = null;
  private readonly lengths = new Map<string, number>();
  private hubInfo: { url: string; token: string } | null = null;
  private running = false;
  private known = false;
  /** another terminal has this session open and was used last: quiet until something happens in this one */
  private asleep = false;
  /** the last dialog at the desk was answered there or on the phone, and none has opened since */
  private quiet = false;
  private wake: (() => void) | null = null;
  /** counts the starts, so that a loop from before a stop ends */
  private life = 0;

  private readonly o: Ports;

  // written out: Copilot's Node drops types, and cannot turn them into code
  constructor(o: Ports) {
    this.o = o;
  }

  /** The agent side listens: an approval may wait for the phone. */
  get linked(): boolean {
    return this.known && this.n > 0;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const life = ++this.life;
    void this.loop(life, () => this.push());
    void this.loop(life, () => this.pull());
  }

  /** The session ends. Resolves once that is told, or could not be. `goesOn`: another bridge takes it over at once. */
  async stop(goesOn = false): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.life++;
    this.wake?.();
    if (goesOn || !this.known || !this.hubInfo) return;
    try {
      // a batch on its way has the next number: this one would be taken for a repeat of it
      const sent = await Promise.race([this.posting?.then(() => true) ?? true, this.o.sleep(1_000)]);
      this.out.push({ t: "bye" });
      while (sent && this.known && this.out.length) await this.post(1_000);
    } catch {}
    this.known = false;
  }

  // ---- what happens in the session ----

  /** The agent began to work. `by`: ids of `say` commands it began with. */
  began(turn: string, by: string[] = []): void {
    this.asleep = false;
    this.lengths.clear();
    this.turn = [];
    this.add({ t: "turn", turn, ...(by.length ? { by } : {}) });
  }

  /** The words of this `say` entered the running turn. */
  took(id: string, turn: string): void {
    this.add({ t: "took", id, turn });
  }

  /** The words of this `say` will not reach the agent. No reason when the owner took them back. */
  unsaid(id: string, why?: string): void {
    this.add({ t: "unsaid", id, ...(why ? { why } : {}) });
  }

  /** The next piece of a message. */
  text(turn: string, msg: string, add: string, done = false): void {
    const at = this.lengths.get(msg) ?? 0;
    if (!add && !done) return;
    this.lengths.set(msg, at + add.length);
    const last = this.turn.at(-1);
    // the journal keeps whole messages, not pieces
    if (last?.t === "text" && last.msg === msg) {
      last.add = String(last.add) + add;
      if (done) last.done = true;
    } else this.turn.push({ t: "text", turn, msg, at, add, ...(done ? { done } : {}) });
    this.send({ t: "text", turn, msg, at, add, ...(done ? { done } : {}) });
  }

  /** A message as it is now, for a harness that reports it whole each time. */
  whole(turn: string, msg: string, text: string, done = false): void {
    const at = this.lengths.get(msg) ?? 0;
    this.text(turn, msg, text.slice(at), done);
  }

  tool(turn: string, id: string, phase: "start" | "end", tool: string, input: unknown): void {
    this.add({ t: "tool", turn, id, phase, ...describe(this.o.session().harness, tool, input) });
  }

  done(turn: string, how: "ok" | "stopped" | "failed", error?: string): void {
    this.add({ t: "done", turn, how, ...(error ? { error: cut(error, 500) } : {}) });
  }

  /** All that still runs in the background. */
  jobs(jobs: { id: string; label: string }[]): void {
    if (JSON.stringify(this.background?.jobs ?? []) === JSON.stringify(jobs)) return;
    this.background = { t: "background", jobs };
    this.send(this.background);
  }

  /** `own`: not where the harness says that another program brought the tool, whatever that is called. */
  approval(id: string, tool: string, input: unknown, detail?: string, own = true): void {
    const { step, what } = card(own ? this.o.session().harness : "", tool, input);
    const e = { t: "approval", id, step, ...fit(what, detail) };
    this.asks.set(id, e);
    this.send(e);
  }

  question(id: string, questions: { id: string; text: string; options: string[] }[]): void {
    const e = { t: "question", id, questions };
    this.asks.set(id, e);
    this.send(e);
  }

  /** It waits for something the phone cannot give. */
  desk(id: string): void {
    const e = { t: "desk", id };
    this.asks.set(id, e);
    this.send(e);
  }

  /** An approval or a question is over, wherever it was answered. `allow`: how, if it is known. */
  over(id: string, allow?: boolean): void {
    if (!this.asks.delete(id)) return;
    this.send({ t: "over", id, ...(allow === undefined ? {} : { allow }) });
  }

  /** Nothing waits for an answer at the desk any more. */
  settled(): void {
    this.quiet = true;
    this.send({ t: "settled" });
  }

  /** A dialog opened at the desk. */
  waiting(): void {
    this.quiet = false;
  }

  /** The session has a new title, model or mode: tell of it although nothing happened. */
  changed(): void {
    this.send(null);
  }

  // ---- the agent side ----

  private add(e: Event): void {
    this.turn.push(e);
    this.send(e);
  }

  private stale = false;

  private send(e: Event | null): void {
    // without an agent side the journal is all that is kept
    if (this.known && e) this.out.push({ ...e });
    if (!e) this.stale = true;
    this.wake?.();
  }

  private async loop(life: number, step: () => Promise<void>): Promise<void> {
    let failures = 0;
    while (this.running && this.life === life) {
      try {
        await step();
        failures = 0;
      } catch {
        this.known = false;
        this.wake?.(); // the other loop may be waiting for something to send
        // where Talkative is set up, its agent side waits only a moment for the sessions after it started
        try { await this.o.sleep(failures++ < 30 || this.hubInfo ? RETRY_MS : IDLE_RETRY_MS); } catch { return; }
      }
    }
  }

  /** Send what there is, then wait for more. */
  private async push(): Promise<void> {
    if (!this.known && !this.asleep) return await this.hello();
    if (this.asleep || (!this.out.length && !this.stale)) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = null;
      return;
    }
    await (this.posting = this.post(10_000));
  }

  /** Start over with an agent side that does not know this session. */
  private async hello(): Promise<void> {
    const text = await this.o.hub();
    const hub = text ? JSON.parse(text) : null;
    if (typeof hub?.url !== "string" || typeof hub?.token !== "string" || hub.v !== VERSION) throw new Error("not set up");
    // the token goes to this machine and nowhere else, whatever the file says
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(hub.url)) throw new Error("not a local address");
    this.hubInfo = { url: hub.url, token: hub.token };
    this.boot = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    this.n = 0;
    this.most = BATCH;
    this.after = 0;
    // what is open comes early: the agent side takes for over what the first batch does not mention
    const open = [...(this.background ? [this.background] : []), ...this.asks.values()];
    this.out = [...this.turn.slice(0, 1), ...open, ...this.turn.slice(1), ...(this.quiet ? [{ t: "settled" }] : [])].map((e) => ({ ...e }));
    this.known = true;
    await (this.posting = this.post(10_000));
    this.polls?.();
  }

  private posting: Promise<void> | null = null;
  /** how many events go into the next batch */
  private most = BATCH;

  private async post(timeoutMs: number): Promise<void> {
    let [count, letters] = [0, 0];
    while (count < Math.min(this.most, this.out.length) && letters < BATCH_LETTERS) letters += JSON.stringify(this.out[count++]).length;
    const events = this.out.slice(0, count);
    this.stale = false;
    const r = await this.call("POST", "/v1/up", timeoutMs, JSON.stringify({ v: VERSION, boot: this.boot, n: this.n + 1, session: this.o.session(), events }));
    if (r.status === 410) return this.sleep();
    // it is older than this plugin, and does not know something in here. It says of which kind that is: half of the batch
    // each time, until there is only that one, and it is left out
    if (r.status === 400 && events.some((e) => r.text.startsWith(`${e.t}: `))) {
      // the first one has to name all that is open, or the agent side takes the rest for over
      const least = this.n === 0 ? Math.min(events.length - 1, 1 + this.asks.size + (this.background ? 1 : 0)) : 1;
      this.most = events.length > 1 ? Math.max(least, Math.ceil(events.length / 2)) : BATCH;
      if (events.length === 1) this.out.shift();
      this.stale = true;
      return;
    }
    if (r.status !== 200) throw new Error(`answered ${r.status}`);
    this.n++;
    this.out.splice(0, events.length);
  }

  private after = 0;
  private polls: (() => void) | null = null;

  /** The session belongs to another terminal now. */
  private sleep(): void {
    this.asleep = true;
    this.known = false;
  }

  private async pull(): Promise<void> {
    const { asleep } = this;
    if (asleep || !this.known || this.n === 0) {
      await Promise.race([new Promise<void>((resolve) => (this.polls = resolve)), this.o.sleep(asleep ? IDLE_RETRY_MS : RETRY_MS)]);
      this.polls = null;
      if (!asleep || !this.asleep) return;
    }
    const { boot } = this;
    const from = Date.now();
    const r = await this.call("GET", `/v1/down?id=${encodeURIComponent(this.o.session().id)}&boot=${boot}&after=${this.after}`, 40_000);
    if (boot !== this.boot) return;
    if (r.status === 410) return this.sleep();
    if (this.asleep) {
      // the other terminal is gone
      this.asleep = false;
      return this.wake?.();
    }
    if (r.status !== 200) throw new Error(`answered ${r.status}`);
    const { commands } = JSON.parse(r.text) as { commands: (Command & { n: number })[] };
    if (!Array.isArray(commands)) throw new Error("not the agent side");
    let news = false;
    for (const c of commands) {
      if (!(c.n > this.after)) continue;
      this.after = c.n;
      news = true;
      try { this.o.act(c); } catch {}
    }
    if (!news && Date.now() - from < POLL_AGAIN_MS) await this.o.sleep(POLL_AGAIN_MS);
  }

  private async call(method: string, path: string, timeoutMs: number, body?: string): Promise<{ status: number; text: string }> {
    const { url, token } = this.hubInfo!;
    return await this.o.http(url + path, {
      method, timeoutMs, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body }),
    });
  }
}
