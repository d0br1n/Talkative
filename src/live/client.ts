import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fit } from "../../plugins/talkative/bridge/core";
import type { Mode } from "../shared/link";
import type { Client, ClientEvents } from "../t3/connector";
import { RpcLostError } from "../t3/rpc";
import type { T3Item, T3Message, T3Project, T3Projection, T3Request, T3Run, T3Thread, ThreadItem } from "../t3/wire";
import { harnessIn, type Batch, type LiveCommand, type LiveEvent, type LiveSession, type Step } from "./protocol";

/** A bridge polls all the time: one that has not for this long is gone. */
const GONE_MS = 45_000;
const SWEEP_MS = 5_000;
/** Bridges look for a restarted agent side every two seconds: wait for them before saying which sessions there are. */
const SETTLE_MS = 3_000;
/** How long a bridge may take to pick up a command. */
const PICKUP_MS = 10_000;
/** A subagent's dialog opens at the desk only when the phone's time is over. */
const AGENT_ASK_MS = 30_000;
/** Turns kept per session: enough for whoever comes to it. */
const KEEP_TURNS = 20;
const MAX_SESSIONS = 100;

const TYPE: Record<Step, string> = { run: "command_execution", edit: "file_change", find: "file_search", search: "web_search", read: "", other: "" };
/** T3 Code's names, which the connector puts into words. */
const KIND: Record<Step, string> = { run: "command", edit: "file-change", read: "file-read", find: "file-read", search: "dynamic_tool_call", other: "dynamic_tool_call" };
const MODE: Record<Mode, string> = { ask: "approval-required", auto: "auto", full: "full-access" };
/** A request the phone cannot answer. */
const DESK = "desk";
const ENDED = { ok: "completed", stopped: "interrupted", failed: "failed" } as const;

interface Order { n: number; command: LiveCommand; handed: boolean; done(): void; fail(e: Error): void }

interface Live {
  info: LiveSession;
  boot: string;
  /** the last batch */
  n: number;
  /** the project's folder */
  project: string;
  runs: T3Run[];
  messages: T3Message[];
  items: T3Item[];
  requests: T3Request[];
  background: { id: string; label: string }[];
  lastError: string;
  orders: Order[];
  ordered: number;
  /** the turn that was last stopped from the phone */
  stopped: string;
  /** the poll that waits for a command; null ends it for a bridge that no longer has the session */
  poll: ((c: { n: number; command: LiveCommand }[] | null) => void) | null;
  seenAt: number;
  changedAt: number;
  endedAt: number;
  askedAt: number;
  /** the last one told, as JSON */
  told: string;
  /** words sent from here that entered no turn yet, whether or not a bridge has them */
  waiting: Set<string>;
  /** requests that something else than the bridge waits with, by id. `atDesk`: its dialog is open there too */
  direct: Map<string, { end(a: Answer | null): void; atDesk: boolean }>;
  /** the desk has answered its last dialog, and none was asked here since */
  quiet: boolean;
  /** the permission mode, where the bridge itself is not told */
  mode?: Mode;
}

/** The owner's answer on the phone. */
export type Answer = { allow: boolean } | { answers: Record<string, string> };

/** A worktree has a file there. An empty folder is none: a sandbox leaves those behind. */
const isRepository = (dir: string): boolean => existsSync(join(dir, ".git", "HEAD")) || (statSync(join(dir, ".git"), { throwIfNoEntry: false })?.isFile() ?? false);

/** The nearest folder up from here that is a repository, or this one. A home folder kept in git is no project. */
export function projectOf(cwd: string, isRepo = isRepository, home = homedir()): string {
  for (let d = cwd; d !== dirname(d) && d !== home; d = dirname(d)) if (isRepo(d)) return basename(d);
  return basename(cwd) || "home";
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export interface LiveClientOptions extends Pick<ClientEvents, "onUp" | "onConfig" | "onShell"> {
  /** A session came or went, also one that is left out. */
  onOpen?: () => void;
  settleMs?: number;
  pickupMs?: number;
  agentAskMs?: number;
  now?: () => number;
  alive?: (pid: number) => boolean;
}

/**
 * The sessions open in terminals, as the connector knows T3 Code's: threads with runs, messages and requests.
 * Bridges report to it through the server, or are part of the agent side; both use `up` and `down`.
 */
export class LiveClient implements Client {
  private readonly sessions = new Map<string, Live>();
  private readonly watches = new Map<string, Set<(item: ThreadItem) => void>>();
  /** those that have reported, by the name their sessions go by, and as in their ids */
  private readonly harnesses = new Map<string, string>();
  /** those whose sessions the connector does not hear of, as in their ids */
  private off: ReadonlySet<string> = new Set();
  private ready = false;
  private settle: ReturnType<typeof setTimeout> | null = null;
  private sweep: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly o: LiveClientOptions) {}

  start(): void {
    this.settle = setTimeout(() => {
      this.ready = true;
      this.config();
      const all = [...this.sessions.values()].filter((s) => !this.leftOut(s.info.id));
      for (const s of all) s.told = JSON.stringify(this.thread(s));
      this.o.onShell({ kind: "snapshot", projects: all.map(projectItem), threads: all.map((s) => this.thread(s)) });
      this.o.onUp();
    }, this.o.settleMs ?? SETTLE_MS);
    this.sweep = setInterval(() => this.tick(), SWEEP_MS);
    (this.sweep as any).unref?.();
  }

  stop(): void {
    if (this.settle) clearTimeout(this.settle);
    if (this.sweep) clearInterval(this.sweep);
    for (const s of this.sessions.values()) {
      s.poll?.([]);
      for (const o of s.orders.splice(0)) o.fail(new RpcLostError("the agent side stopped"));
    }
  }

  // ---- which harnesses ----

  /**
   * Leave out the sessions of these. Their bridges are not told, and go on reporting: the sessions are back at once,
   * as they are by then, when that is taken back.
   */
  leaveOut(harnesses: readonly string[]): void {
    const changed = [...this.sessions.values()].filter((s) => this.leftOut(s.info.id) !== harnesses.includes(harnessIn(s.info.id)));
    this.off = new Set(harnesses);
    // before the sessions that are back: it holds the name of their harness
    this.config();
    for (const s of changed) {
      s.told = "";
      if (!this.leftOut(s.info.id)) {
        this.tell(s);
        continue;
      }
      // what waits for the phone is for the desk now
      this.release(s, new RpcLostError("its harness was turned off"));
      if (this.ready) this.o.onShell({ kind: "threadGone", id: s.info.id });
    }
  }

  /** Nobody reports the sessions of this one any more. */
  forget(harness: string): void {
    for (const s of [...this.sessions.values()]) if (harnessIn(s.info.id) === harness) this.gone(s);
  }

  /** The harness of every open session. */
  open(): { id: string; name: string }[] {
    return [...this.sessions.values()].map((s) => ({ id: harnessIn(s.info.id), name: s.info.harness }));
  }

  private leftOut(id: string): boolean {
    return this.off.has(harnessIn(id));
  }

  private release(s: Live, why: Error): void {
    for (const o of s.orders.splice(0)) o.fail(why);
    for (const d of s.direct.values()) d.end(null);
  }

  // ---- the bridges ----

  /** False when this bridge must start over: what it reports next would not fit what is known here. */
  up(b: Batch): boolean {
    let s = this.sessions.get(b.session.id);
    const fresh = !s || s.boot !== b.boot;
    if (fresh && b.n !== 1) return false;
    if (s && !fresh) {
      s.seenAt = this.now();
      if (b.n <= s.n) return true; // sent again
      if (b.n > s.n + 1) return false;
    }
    // a session that comes back brings its last turn along, which is no news
    const past = new Set(s ? [] : b.events.flatMap((e) => (e.t === "done" ? [e.turn] : [])));
    if (!s) {
      if (this.sessions.size >= MAX_SESSIONS) return true;
      s = {
        info: b.session, boot: b.boot, n: 0, project: projectOf(b.session.cwd), runs: [], messages: [], items: [], requests: [], background: [],
        lastError: "", orders: [], ordered: 0, stopped: "", poll: null, seenAt: 0, changedAt: this.now(), endedAt: 0, askedAt: 0, told: "", waiting: new Set(), direct: new Map(), quiet: false,
      };
      this.sessions.set(b.session.id, s);
      this.o.onOpen?.();
    }
    if (s.info.cwd !== b.session.cwd) s.project = projectOf(b.session.cwd);
    s.info = b.session;
    s.n = b.n;
    s.seenAt = this.now();
    if (!this.harnesses.has(s.info.harness)) {
      this.harnesses.set(s.info.harness, harnessIn(s.info.id));
      this.config();
    }
    if (fresh && s.boot !== b.boot) this.reboot(s, b);
    for (const e of b.events) {
      if (e.t === "bye") {
        this.gone(s);
        return true;
      }
      this.apply(s, e, e.t === "turn" && past.has(e.turn));
    }
    this.trim(s);
    this.tell(s);
    return true;
  }

  // ---- what a session tells by another way than its bridge ----

  /** Another bridge than this one reports this session. */
  taken(id: string, boot: string): boolean {
    const s = this.sessions.get(id);
    return !!s && s.boot !== boot;
  }

  /** How long a dialog may be kept from the desk for the phone's answer. */
  get agentAskMs(): number {
    return this.o.agentAskMs ?? AGENT_ASK_MS;
  }

  knows(id: string): boolean {
    return this.sessions.has(id) && !this.leftOut(id);
  }

  tellMode(id: string, mode: Mode): void {
    const s = this.sessions.get(id);
    if (!s) return;
    s.mode = mode;
    this.tell(s);
  }

  tellJobs(id: string, jobs: { id: string; label: string }[]): void {
    const s = this.sessions.get(id);
    if (!s) return;
    this.apply(s, { t: "background", jobs });
    this.tell(s);
  }

  /**
   * Put a request to the owner. Null when it was answered at the desk (`signal`), or the session ended.
   * `atDesk`: its dialog is open there. `again`: it was asked before the agent side restarted.
   */
  async ask(id: string, e: Extract<LiveEvent, { t: "approval" | "question" | "desk" }>, signal: AbortSignal, { atDesk = true, again = false } = {}): Promise<Answer | null> {
    const s = this.sessions.get(id);
    // answered at the desk while nobody was here
    if (!s || this.leftOut(id) || signal.aborted || (again && atDesk && s.quiet)) return null;
    if (atDesk) s.quiet = false;
    const over = (a: Answer | null) => {
      s.direct.delete(e.id);
      this.apply(s, { t: "over", id: e.id, ...(a && "allow" in a ? { allow: a.allow } : a ? { allow: true } : {}) });
      this.tell(s);
    };
    const answer = new Promise<Answer | null>((resolve) => s.direct.set(e.id, { end: resolve, atDesk }));
    const gone = () => s.direct.get(e.id)?.end(null);
    signal.addEventListener("abort", gone);
    this.apply(s, e);
    this.tell(s);
    const a = await answer;
    signal.removeEventListener("abort", gone);
    if (this.sessions.get(id) === s) over(a);
    return a;
  }

  /** The bridge started over, perhaps with its harness: what it does not mention any more is over. */
  private reboot(s: Live, b: Batch): void {
    s.boot = b.boot;
    // or the next words would go to the terminal that had the session, and then to this one too
    s.poll?.(null);
    const turns = new Set(b.events.flatMap((e) => (e.t === "turn" ? [e.turn] : [])));
    const asks = new Set(b.events.flatMap((e) => (e.t === "approval" || e.t === "question" || e.t === "desk" ? [e.id] : [])));
    const entered = new Set(b.events.flatMap((e) => (e.t === "turn" ? (e.by ?? []) : e.t === "took" ? [e.id] : [])));
    for (const r of s.runs) if (r.status === "running" && !turns.has(r.id)) this.apply(s, { t: "done", turn: r.id, how: "stopped" });
    for (const r of s.requests) if (r.status === "pending" && !asks.has(r.id) && !s.direct.has(r.id)) this.apply(s, { t: "over", id: r.id });
    // what no bridge has had yet is for this one
    const kept = new Set(s.orders.flatMap((o) => (!o.handed && o.command.t === "say" ? [o.command.id] : [])));
    for (const id of [...s.waiting]) if (!entered.has(id) && !kept.has(id)) this.apply(s, { t: "unsaid", id, why: "the session's terminal restarted" });
    s.background = [];
    // they may have arrived: words are never said twice
    const [said, rest] = [s.orders.filter((o) => o.handed && o.command.t === "say"), s.orders.filter((o) => !o.handed || o.command.t !== "say")];
    s.orders = rest;
    for (const o of said) o.fail(new RpcLostError("the session's terminal restarted"));
  }

  /** The commands for a bridge, as soon as there are any. Null when it must start over. `after`: the last one it has. */
  async down(id: string, boot: string, after: number, waitMs: number, signal?: AbortSignal): Promise<{ n: number; command: LiveCommand }[] | null> {
    const s = this.sessions.get(id);
    if (!s || s.boot !== boot) return null;
    s.seenAt = this.now();
    for (const o of s.orders.filter((x) => x.n <= after)) o.done();
    s.orders = s.orders.filter((x) => x.n > after);
    s.poll?.([]); // an older poll of the same bridge
    const hand = () => s.orders.map((o) => ((o.handed = true), { n: o.n, command: o.command }));
    if (s.orders.length) return hand();
    return await new Promise((resolve) => {
      const answer = (c: { n: number; command: LiveCommand }[] | null) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", none);
        if (s.poll === answer) s.poll = null;
        s.seenAt = this.now();
        resolve(c);
      };
      const none = () => answer([]);
      const timer = setTimeout(none, waitMs);
      signal?.addEventListener("abort", none);
      s.poll = answer;
    });
  }

  /** Hand a command to the bridge. Resolves once it has it. */
  private order(threadId: string, command: LiveCommand): Promise<void> {
    const s = this.sessions.get(threadId);
    if (!s) return Promise.reject(new Error("that session has ended"));
    return new Promise((resolve, reject) => {
      const order: Order = {
        n: ++s.ordered, command, handed: false,
        done: () => {
          clearTimeout(timer);
          resolve();
        },
        fail: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      const timer = setTimeout(() => {
        s.orders = s.orders.filter((o) => o !== order);
        // one that went out may have arrived
        reject(order.handed ? new RpcLostError("its terminal didn't answer") : new Error("its terminal didn't answer"));
      }, this.o.pickupMs ?? PICKUP_MS);
      s.orders.push(order);
      if (s.poll) {
        order.handed = true;
        s.poll([{ n: order.n, command }]);
      }
    });
  }

  private apply(s: Live, e: Exclude<LiveEvent, { t: "bye" }>, past = false): void {
    s.changedAt = this.now();
    const run = (id: string) => s.runs.find((r) => r.id === id);
    switch (e.t) {
      case "turn": {
        if (run(e.turn)) return;
        // it can only do one thing at a time: the end of the one before was lost
        for (const r of s.runs) if (r.status === "running") this.apply(s, { t: "done", turn: r.id, how: "ok" });
        const r = { id: e.turn, status: "running", userMessageId: e.by?.[0] ?? "" };
        s.runs.push(r);
        // its end may come in the same batch: the connector announces only work it has seen begin
        if (!past) this.tell(s);
        this.pass(s, { kind: "run", run: { ...r } });
        for (const id of e.by ?? []) this.entered(s, id, e.turn);
        return;
      }
      case "took": return this.entered(s, e.id, e.turn);
      case "unsaid": {
        s.waiting.delete(e.id);
        if (e.why) s.lastError = e.why;
        const r = { id: `unsaid-${e.id}`, status: e.why ? "failed" : "cancelled", userMessageId: e.id };
        if (run(r.id)) return;
        s.runs.push(r);
        // the reason first: the connector reads it off the session when the run fails
        this.tell(s);
        return this.pass(s, { kind: "run", run: { ...r } });
      }
      case "text": {
        const r = run(e.turn);
        if (!r) return;
        let m = s.messages.find((x) => x.id === e.msg);
        if (!m) s.messages.push((m = { id: e.msg, role: "assistant", runId: e.turn, text: "", streaming: true }));
        const text = m.text.slice(0, e.at) + e.add;
        // a repeat of an earlier part
        if (text.length < m.text.length && m.text.startsWith(text)) return;
        m.text = text;
        if (e.done) m.streaming = false;
        return this.pass(s, { kind: "message", message: { ...m } });
      }
      case "tool": {
        const status = e.phase === "end" ? "completed" : "running";
        let i = s.items.find((x) => x.id === e.id);
        if (i?.status === "completed") return;
        if (!i) {
          const type = TYPE[e.step];
          s.items.push((i = { id: e.id, runId: e.turn, type, status, providerTurnId: e.turn, raw: { type, input: e.what, fileName: e.what, query: e.what, pattern: e.what } }));
        }
        i.status = status;
        return this.pass(s, { kind: "item", item: { ...i } });
      }
      case "done": {
        const r = run(e.turn);
        if (!r || r.status !== "running") return;
        for (const m of s.messages) {
          if (m.runId !== r.id || !m.streaming) continue;
          m.streaming = false;
          this.pass(s, { kind: "message", message: { ...m } });
        }
        for (const i of s.items) {
          if (i.runId !== r.id || i.status !== "running") continue;
          i.status = "completed";
          this.pass(s, { kind: "item", item: { ...i } });
        }
        r.status = ENDED[e.how];
        // kept until the next one: the connector reads it a moment after the failure
        if (e.how === "failed") s.lastError = e.error || "the agent's turn failed";
        s.endedAt = this.now();
        if (e.how === "failed") this.tell(s);
        return this.pass(s, { kind: "run", run: { ...r } });
      }
      case "background":
        s.background = e.jobs;
        return;
      case "approval": {
        const { what, detail } = fit(e.what, e.detail);
        return this.asked(s, e.id, KIND[e.step], { type: "approval_request", requestId: e.id, prompt: what, reason: detail });
      }
      case "question":
        return this.asked(s, e.id, "user_input", {
          type: "user_input", requestId: e.id,
          questions: e.questions.map((q) => ({ id: q.id, question: q.text, options: q.options.map((label) => ({ label })) })),
        });
      case "settled":
        s.quiet = true;
        for (const [id, d] of [...s.direct]) if (d.atDesk) this.apply(s, { t: "over", id });
        return;
      case "desk": return this.asked(s, e.id, DESK, {});
      case "over": {
        const r = s.requests.find((x) => x.id === e.id);
        if (!r || r.status !== "pending") return;
        r.status = "resolved";
        r.decision = e.allow === undefined ? null : e.allow ? "accept" : "decline";
        s.direct.get(e.id)?.end(null);
        s.direct.delete(e.id);
        return this.pass(s, { kind: "request", request: { ...r } });
      }
    }
  }

  private entered(s: Live, id: string, turn: string): void {
    s.waiting.delete(id);
    if (s.messages.some((m) => m.id === id)) return;
    const message = { id, role: "user", runId: turn, text: "", streaming: false };
    s.messages.push(message);
    this.pass(s, { kind: "message", message });
  }

  private asked(s: Live, id: string, kind: string, raw: object): void {
    if (s.requests.some((r) => r.id === id)) return;
    const r: T3Request = { id, kind, status: "pending", decision: null };
    s.requests.push(r);
    s.items.push({ id: `ask-${id}`, runId: "", type: "", status: "completed", providerTurnId: null, raw });
    s.askedAt = this.now();
    this.pass(s, { kind: "request", request: { ...r } });
  }

  private pass(s: Live, item: ThreadItem): void {
    for (const on of this.watches.get(s.info.id) ?? []) on(item);
  }

  private trim(s: Live): void {
    const old = s.runs.slice(0, -KEEP_TURNS).filter((r) => r.status !== "running");
    if (!old.length) return;
    const ids = new Set(old.map((r) => r.id));
    s.runs = s.runs.filter((r) => !ids.has(r.id));
    s.messages = s.messages.filter((m) => !ids.has(m.runId));
    const over = new Set(s.requests.filter((r) => r.status !== "pending").slice(0, -KEEP_TURNS).map((r) => r.id));
    s.requests = s.requests.filter((r) => !over.has(r.id));
    s.items = s.items.filter((i) => !ids.has(i.runId) && !over.has(i.raw.requestId));
  }

  private thread(s: Live): T3Thread {
    const last = s.runs.findLast((r) => !r.id.startsWith("unsaid-"));
    const asks = s.requests.filter((r) => r.status === "pending");
    // one the owner can answer comes first: the connector reads the others only when the named one changes
    const ask = asks.find((r) => r.kind !== DESK) ?? asks[0];
    return {
      id: s.info.id, projectId: projectId(s), title: s.info.title || `${s.info.harness} session`,
      model: { instanceId: instanceId(s.info.harness), model: s.info.model ?? "" }, mode: MODE[s.info.mode ?? s.mode!] ?? "",
      topLevel: true, archived: false, settled: false, snoozedAt: 0, snoozedUntil: 0,
      live: last?.status === "running", status: last?.status ?? "idle", latestRun: last?.id ?? "", stopped: last?.status === "interrupted",
      background: s.background, subagents: 0, pending: ask ? { id: ask.id, kind: ask.kind, onlyInT3: ask.kind === DESK, at: s.askedAt } : null,
      lastError: s.lastError, endedAt: s.endedAt, plan: false, updatedAt: s.changedAt,
    };
  }

  /** Tell the connector how the session is now. */
  private tell(s: Live): void {
    if (!this.ready || this.leftOut(s.info.id)) return;
    const thread = this.thread(s);
    const now = JSON.stringify({ ...thread, updatedAt: 0 });
    if (now === s.told) return;
    s.told = now;
    this.o.onShell({ kind: "project", project: projectItem(s) });
    this.o.onShell({ kind: "thread", thread });
  }

  private config(): void {
    if (!this.ready) return;
    this.o.onConfig({
      // not ready: none of them can be asked for a new session
      providers: [...this.harnesses].filter(([, id]) => !this.off.has(id)).map(([h]) => ({ instanceId: instanceId(h), driver: "live", name: h, ready: false, models: [], modes: [] })),
      defaultModel: null, holdsText: false,
    });
  }

  private gone(s: Live): void {
    this.sessions.delete(s.info.id);
    s.poll?.([]);
    this.release(s, new Error("that session has ended"));
    if (this.ready && !this.leftOut(s.info.id)) this.o.onShell({ kind: "threadGone", id: s.info.id });
    this.o.onOpen?.();
  }

  private tick(): void {
    for (const s of [...this.sessions.values()]) {
      if (s.poll || this.now() - s.seenAt < GONE_MS) continue;
      if (s.info.pid !== undefined && (this.o.alive ?? alive)(s.info.pid)) continue;
      this.gone(s);
    }
  }

  // ---- the connector ----

  /** These are always in reach; new ones are not made from here. */
  away(id?: string): string | null {
    return id === undefined ? "New sessions start in your terminal" : null;
  }

  watch(id: string, on: (item: ThreadItem) => void): () => void {
    const all = this.watches.get(id) ?? new Set();
    this.watches.set(id, all);
    // the snapshot comes before anything newer
    let based = false;
    const held: ThreadItem[] = [];
    const pass = (item: ThreadItem) => void (based ? on(item) : held.push(item));
    all.add(pass);
    queueMicrotask(() => {
      if (!all.has(pass)) return;
      based = true;
      const s = this.sessions.get(id);
      on({ kind: "snapshot", projection: s ? projection(s) : { runs: [], messages: [], items: [], requests: [] } });
    });
    return () => {
      all.delete(pass);
      if (!all.size) this.watches.delete(id);
    };
  }

  async projection(id: string): Promise<T3Projection> {
    const s = this.sessions.get(id);
    if (!s) throw new Error("that session has ended");
    return projection(s);
  }

  async send(threadId: string, messageId: string, text: string): Promise<void> {
    const s = this.sessions.get(threadId);
    s?.waiting.add(messageId);
    try {
      await this.order(threadId, { t: "say", id: messageId, text });
    } catch (e) {
      s?.waiting.delete(messageId);
      throw e;
    }
  }

  async command(c: Record<string, unknown>): Promise<void> {
    const threadId = String(c.threadId);
    switch (c.type) {
      case "run.interrupt": {
        const [s, turn] = [this.sessions.get(threadId), String(c.runId)];
        // the connector repeats it for the words that began the turn. A bridge would take back what was said since
        if (s && turn && !c.holdQueue && s.stopped === turn) return;
        if (s) s.stopped = turn;
        try {
          return await this.order(threadId, { t: "stop", turn, ...(c.holdQueue ? {} : { keep: true }) });
        } catch (e) {
          if (s) s.stopped = "";
          throw e;
        }
      }
      case "queued-run.cancel": return;
      case "runtime-request.respond": {
        const id = String(c.requestId);
        const direct = this.sessions.get(threadId)?.direct.get(id);
        if (direct) return direct.end(c.answers ? { answers: c.answers as Record<string, string> } : { allow: c.decision === "accept" });
        if (this.sessions.get(threadId)?.requests.find((r) => r.id === id)?.status !== "pending") throw new Error("it was answered in the terminal");
        return this.order(threadId, c.answers ? { t: "answer", id, answers: c.answers as Record<string, string> } : { t: "decide", id, allow: c.decision === "accept" });
      }
      default: throw new Error("that is changed in the session's own terminal");
    }
  }

  async launch(): Promise<void> {
    throw new Error("New sessions start in your terminal");
  }

  async refreshConfig(): Promise<void> {}

  async recheck(): Promise<void> {}

  private now(): number {
    return (this.o.now ?? Date.now)();
  }
}

const instanceId = (harness: string): string => `live:${harness}`;
const projectId = (s: Live): string => `live:${s.project}`;
/** Archived, so that it names its sessions and is never offered for a new one. */
const projectItem = (s: Live): T3Project => ({ id: projectId(s), title: s.project, root: "", model: null, archived: true });

const projection = (s: Live): T3Projection => ({
  runs: s.runs.map((r) => ({ ...r })), messages: s.messages.map((m) => ({ ...m })), items: s.items.map((i) => ({ ...i })), requests: s.requests.map((r) => ({ ...r })),
});
