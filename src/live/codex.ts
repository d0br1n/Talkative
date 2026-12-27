// Codex: the sessions in terminals all run on one daemon of the owner's, behind a Unix socket. No code of ours runs
// inside them: the agent side joins the daemon as one more client, next to the terminals.
// Written against Codex 0.180, whose daemon OpenAI calls experimental. What was found by trying is said where it counts.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { cut, titleOf } from "../../plugins/talkative/bridge/core";
import type { Mode } from "../shared/link";
import { NOTE } from "../t3/style";
import type { LiveClient } from "./client";
import { LIVE_VERSION, POLL_MS, type LiveCommand, type LiveEvent, type LiveSession, type Step } from "./protocol";

const LOOK_MS = 2_000;
const MAX_RETRY_MS = 30_000;
const CALL_MS = 10_000;
/** A daemon that restarts (it updates itself) gets its terminals back within this time. */
const GRACE_MS = 10_000;
/** Codex unloads a session a minute after its terminal has quit: until then it looks as if it were open. */
const UNLOAD_MS = 70_000;
/** Long, and nothing the owner hears. */
const UNHEARD = [
  "item/commandExecution/outputDelta", "item/reasoning/textDelta", "item/reasoning/summaryTextDelta", "item/reasoning/summaryPartAdded",
  "item/fileChange/patchUpdated", "turn/diff/updated", "thread/tokenUsage/updated", "account/rateLimits/updated",
];

/** Something we rely on is not there: this is not the Codex we know. */
class Unknown extends Error {}

/** The daemon said no. */
class Refused extends Error {}

/** It said nothing: it may still do what it was asked. */
class Unsure extends Error {}

const need = (ok: boolean, what: string): void => {
  if (!ok) throw new Unknown(what);
};

interface Heard {
  notice(method: string, params: any): void;
  asked(id: number | string, method: string, params: any): void;
  closed(): void;
}

/** One connection: JSON-RPC in WebSocket messages. */
class Daemon {
  private n = 0;
  private readonly waits = new Map<number, { take: (result: any) => void; fail: (e: Error) => void }>();

  private constructor(private readonly ws: WebSocket, private readonly callMs: number) {}

  static open(path: string, heard: Heard, callMs: number): Promise<Daemon> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws+unix://${path}`);
      const daemon = new Daemon(ws, callMs);
      const timer = setTimeout(() => ws.close(), callMs);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve(daemon);
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        clearTimeout(timer);
        reject(new Error("no connection"));
        for (const w of daemon.waits.values()) w.fail(new Unsure("Codex went away"));
        daemon.waits.clear();
        heard.closed();
      };
      ws.onmessage = (m) => {
        let o: any;
        try { o = JSON.parse(String(m.data)); } catch { return; }
        if (typeof o?.method === "string") return o.id === undefined ? heard.notice(o.method, o.params ?? {}) : heard.asked(o.id, o.method, o.params ?? {});
        const w = daemon.waits.get(o?.id);
        daemon.waits.delete(o?.id);
        // one that is about to restart refuses everything, which says nothing about its version
        if (o?.error) w?.fail(new (o.error.data?.reason === "serverShuttingDown" ? Error : Refused)(String(o.error.message)));
        else w?.take(o?.result);
      };
    });
  }

  /** `take` gets the result before anything that the daemon says next. */
  call(method: string, params: object, take: (result: any) => void = () => {}): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.n;
      const timer = setTimeout(() => {
        this.waits.delete(id);
        reject(new Unsure("Codex didn't answer"));
      }, this.callMs);
      this.waits.set(id, {
        take: (result) => {
          clearTimeout(timer);
          try {
            take(result);
            resolve(result);
          } catch (e) {
            reject(e);
          }
        },
        fail: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** For what we cannot do without. */
  async must(method: string, params: object): Promise<any> {
    try {
      return await this.call(method, params);
    } catch (e) {
      throw e instanceof Refused ? new Unknown(`${method}: ${e.message}`) : e;
    }
  }

  say(message: object): void {
    this.ws.send(JSON.stringify(message));
  }

  /** At once: one that hangs never answers a polite goodbye, and the socket would stay. */
  close(): void {
    (this.ws as WebSocket & { terminate(): void }).terminate(); // Bun's own
  }
}

/** `thread`: the session's own, or a subagent's. `by`: what answers it, or null when only the terminal can. */
interface Ask { rpc: number | string; thread: string; by: "decide" | "answer" | null; allow?: boolean }

interface Session {
  thread: string;
  info: LiveSession;
  boot: string;
  n: number;
  /** what Codex says; it is joined while this is so */
  busy: boolean;
  joined: boolean;
  turn: string | null;
  /** the turn before: what still comes of it is old */
  last: string;
  lengths: Map<string, number>;
  /** this turn's commands, by item */
  commands: Set<string>;
  /** the file changes under way, its subagents' too */
  changes: Map<string, { what: string; diff: string }>;
  /** the owner's words that entered no turn yet, and the turn they were sent into, if any */
  words: Map<string, string | null>;
  /** words that must not be acted on any more, taken back by a stop or given up on, and the turn they began, once known */
  dropped: Map<string, string | null>;
  asks: Map<string, Ask>;
  /** what runs on in the background, as JSON */
  jobs: string;
  /** since when it is not on the daemon */
  missing: number;
  /** the connection was lost: what it does may have changed */
  stale: boolean;
  /** when it was found again after that */
  back: number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * How many others are connected to this socket: with none, no terminal has a session open. Codex does not tell when a
 * terminal quits; it unloads the session a minute later. Null where the system does not say (it is not Linux).
 */
function othersOn(path: string): number | null {
  try {
    const rows = readFileSync("/proc/net/unix", "utf8").split("\n").map((l) => l.trim().split(/\s+/));
    return Math.max(0, rows.filter((r) => r[7] === path && r[5] === "03").length - 1);
  } catch {
    return null;
  }
}

/**
 * Whether a person has it open in a terminal. `source` and `originator` do not tell: the daemon stamps both on every
 * thread it makes, also for `codex exec --remote` and other programs. Its terminals alone say `user`; titles, side
 * chats and reviews have names of their own, and a subagent has a parent.
 */
export function atDesk(t: any): boolean {
  need("threadSource" in t && "parentThreadId" in t, "threads that do not say whose they are");
  return t.threadSource === "user" && t.parentThreadId === null && t.ephemeral !== true && t.canAcceptDirectInput !== false && (t.source === "vscode" || t.source === "cli");
}

/** What it may do unasked. `never` within a sandbox is Codex's own judgement of what the sandbox lets through. */
export function modeOf(policy: unknown, reviewer: unknown, sandbox: unknown): Mode {
  if (policy === "never") return sandbox === "dangerFullAccess" ? "full" : "auto";
  return reviewer === "auto_review" || reviewer === "guardian_subagent" ? "auto" : "ask";
}

/** Codex names a session after its first words, all on one line. */
const nameOf = (text: unknown): string => titleOf(String(text ?? "").split(NOTE)[0]!);

const ACTION: Record<string, Step> = { read: "read", listFiles: "find", search: "find" };

/** `whole`: for a command that seems only to read, Codex names what it reads and leaves out the rest, a `tee` or an `awk` too. */
function commandOf(c: any, whole = false): { step: Step; what: string } {
  const actions: any[] = c.commandActions ?? [];
  const short = whole && c.command && actions.some((a) => a.type !== "unknown") ? "" : actions.map((a) => a.command).join(" && ");
  // without the shell it is wrapped in
  const what = short || String(c.command ?? "").replace(/^\S*sh -l?c '([\s\S]*)'$/, "$1");
  const steps = new Set(actions.map((a) => ACTION[a.type] ?? "run"));
  return { step: steps.size === 1 ? [...steps][0]! : "run", what };
}

/** What an item does, or null when it is no step of the agent's work. */
function stepOf(i: any): { step: Step; what: string } | null {
  switch (i.type) {
    case "commandExecution": return { ...commandOf(i), what: cut(commandOf(i).what) };
    case "fileChange": return { step: "edit", what: cut((i.changes ?? []).map((c: any) => c.path).join(", ")) };
    case "webSearch": return { step: "search", what: cut(i.query ?? "") };
    case "mcpToolCall": return { step: "other", what: cut(`${i.server}: ${i.tool}`) };
    case "dynamicToolCall":
    case "collabAgentToolCall": return { step: "other", what: cut(String(i.tool)) };
    default: return null;
  }
}

const none = () => null;

/** `items`: only the commands of these. */
async function endCommands(daemon: Daemon, threadId: string, items?: Set<string>): Promise<void> {
  // twice: one may just be starting
  for (const wait of [0, 500]) {
    await sleep(wait);
    const r = await daemon.call("thread/backgroundTerminals/list", { threadId }).catch(none);
    const left = (r?.data ?? []).filter((j: any) => !items || items.has(j.itemId));
    await Promise.all(left.map((j: any) => daemon.call("thread/backgroundTerminals/terminate", { threadId, processId: j.processId }).catch(none)));
  }
}

async function haltSubagent(daemon: Daemon, threadId: string): Promise<void> {
  const r = await daemon.call("thread/turns/list", { threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded" }).catch(none);
  const turn = r?.data?.[0];
  if (turn?.status !== "inProgress") return;
  await daemon.call("turn/interrupt", { threadId, turnId: turn.id }).catch(none);
  await endCommands(daemon, threadId); // its turn does not list the one that runs
}

export interface CodexOptions {
  client: Pick<LiveClient, "up" | "down">;
  /** Codex's folder: `~/.codex`, or `$CODEX_HOME`. */
  home: string;
  lookMs?: number;
  graceMs?: number;
  /** How long Codex may take to answer. */
  callMs?: number;
  /** Other connections to the socket, or null when that cannot be known. */
  others?: (path: string) => number | null;
}

/**
 * Joins the daemon when there is one, and never starts it. A thread is joined only while its agent works: whoever is
 * joined to a thread keeps it loaded, so a session would outlive its terminal, and joining one at rest makes Codex look
 * for work to go on with. At rest, the notices that every client gets are enough.
 */
export class Codex {
  private readonly sessions = new Map<string, Session>();
  /** Threads that are nobody's terminal. For a subagent's: the thread that a person has open. */
  private readonly apart = new Map<string, string>();
  /** sessions whose terminal has quit, and until when they may still be loaded */
  private readonly left = new Map<string, number>();
  private readonly looking = new Set<string>();
  private daemon: Daemon | null = null;
  private path = "";
  /** tells this daemon from the next one on the same path */
  private which = "";
  private timer: ReturnType<typeof setInterval> | null = null;
  private atIt = false;
  private failures = 0;
  private retryAt = 0;
  /** the daemon we do not understand, until another takes its place */
  private refused = "";
  private complained = false;
  /** tells this run's cards and batches from those of any other */
  private readonly run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  private boots = 0;
  private links = 0;

  constructor(private readonly o: CodexOptions) {}

  start(): void {
    this.timer ??= setInterval(() => void this.look(), this.o.lookMs ?? LOOK_MS);
    void this.look();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.daemon?.close();
    this.sessions.clear();
  }

  /** There is a daemon that we do not understand. */
  get unknown(): boolean {
    return this.refused !== "" && this.refused === this.which;
  }

  // ---- the daemon ----

  private async look(): Promise<void> {
    if (this.atIt) return;
    this.atIt = true;
    try {
      if (this.daemon) await this.list();
      else await this.connect();
    } catch (e) {
      this.trouble(e);
    } finally {
      this.atIt = false;
    }
    if (!this.daemon) for (const s of [...this.sessions.values()]) this.miss(s);
  }

  private async connect(): Promise<void> {
    let path: string, which: string;
    const now = Date.now();
    try {
      // the real path: the one in Codex's folder can be too long for a socket
      path = realpathSync(join(this.o.home, "app-server-control", "app-server-control.sock"));
      const at = statSync(path);
      which = `${at.ino}-${at.ctimeMs}`;
    } catch {
      return; // no daemon
    }
    if (which === this.refused || (which === this.which && now < this.retryAt)) return;
    this.which = which;
    let daemon: Daemon | null = null;
    try {
      const link = ++this.links;
      daemon = await Daemon.open(path, {
        notice: (method, params) => this.guard(() => link === this.links && this.notice(method, params)),
        asked: (id, method, params) => this.guard(() => link === this.links && this.asked(id, method, params)),
        closed: () => link === this.links && this.lost(),
      }, this.o.callMs ?? CALL_MS);
      await daemon.must("initialize", {
        clientInfo: { name: "talkative", title: "Talkative", version: String(LIVE_VERSION) },
        // for ending a stopped turn's command, and for the turn so far when joining
        capabilities: { experimentalApi: true, optOutNotificationMethods: UNHEARD },
      });
      daemon.say({ method: "initialized" });
      this.path = path;
      this.daemon = daemon;
      if (!this.timer) return daemon.close(); // stopped meanwhile
      await this.list();
      this.failures = 0;
    } catch (e) {
      daemon?.close();
      this.daemon = null;
      this.retryAt = now + Math.min(MAX_RETRY_MS, (this.o.lookMs ?? LOOK_MS) * 2 ** ++this.failures);
      throw e;
    }
  }

  private guard(f: () => unknown): void {
    try {
      f();
    } catch (e) {
      this.trouble(e);
    }
  }

  /** A daemon that is gone or busy is no news. One that speaks otherwise is, once. */
  private trouble(e: unknown): void {
    if (!(e instanceof Unknown)) return;
    this.refused = this.which;
    this.daemon?.close();
    for (const s of [...this.sessions.values()]) this.gone(s);
    if (this.complained) return;
    this.complained = true;
    console.error(`agent: this version of Codex isn't supported (${e.message}): its sessions are left out`);
  }

  private lost(): void {
    this.daemon = null;
    this.apart.clear();
    for (const s of this.sessions.values()) {
      s.joined = false;
      s.stale = true;
      // they come again with new numbers
      for (const id of [...s.asks.keys()]) this.over(s, id);
    }
  }

  /** Which threads there are now. */
  private async list(): Promise<void> {
    const daemon = this.daemon!;
    const { data } = (await daemon.must("thread/loaded/list", {})) ?? {};
    need(Array.isArray(data), "no list of threads");
    const nobody = (this.o.others ?? othersOn)(this.path) === 0;
    for (const s of [...this.sessions.values()]) {
      if (!data.includes(s.thread)) {
        this.miss(s);
        continue;
      }
      s.missing = 0;
      if (s.stale) {
        const t = (await daemon.call("thread/read", { threadId: s.thread }).catch(() => null))?.thread;
        if (!t) continue;
        s.stale = false;
        s.back = Date.now();
        // a turn that ended meanwhile is found by joining, too
        s.busy = t.status?.type === "active" || s.turn !== null;
      }
      if (!nobody) s.back = 0;
      // Work goes on without its terminal, and is worth hearing to its end. A daemon that restarted has its threads
      // before its terminals are back.
      else if (!s.busy && Date.now() - s.back > this.grace) {
        this.left.set(s.thread, Date.now() + UNLOAD_MS);
        this.gone(s);
        continue;
      }
      if (s.busy) void this.join(s); // one that failed
      else if (s.jobs !== "[]") void this.background(s);
    }
    for (const known of [this.apart, this.left]) for (const id of known.keys()) if (!data.includes(id)) known.delete(id);
    if (!nobody) await Promise.all(data.filter((id: string) => Date.now() >= (this.left.get(id) ?? 0)).map((id: string) => this.meet(id)));
  }

  /** Not there: over, unless the daemon restarts. That closes every session, and its terminals open them again. */
  private miss(s: Session): void {
    s.missing ||= Date.now();
    s.stale = true;
    if (Date.now() - s.missing > this.grace) this.gone(s);
  }

  private get grace(): number {
    return this.o.graceMs ?? GRACE_MS;
  }

  // ---- sessions ----

  /** A thread we may not know yet. */
  private async meet(id: string): Promise<void> {
    if (this.sessions.has(id) || this.apart.has(id) || this.looking.has(id) || !this.daemon) return;
    this.looking.add(id);
    try {
      const daemon = this.daemon;
      const thread = (await daemon.call("thread/read", { threadId: id }).catch(() => null))?.thread;
      if (!thread || daemon !== this.daemon) return; // it closed meanwhile
      need(typeof thread.cwd === "string" && typeof thread.status?.type === "string" && /^[\w-]{1,100}$/.test(thread.id), "threads of another shape");
      if (!atDesk(thread)) return void this.apart.set(id, thread.parentThreadId ? String(thread.sessionId) : "");
      const busy = thread.status.type === "active";
      // what it did before is no news
      const before = busy ? null : await daemon.call("thread/turns/list", { threadId: id, limit: 1, sortDirection: "desc", itemsView: "notLoaded" }).catch(() => null);
      if (daemon !== this.daemon || this.sessions.has(id)) return;
      const s: Session = {
        thread: id, boot: `${this.run}-${++this.boots}`, n: 0, busy, joined: false, turn: null, last: before?.data?.[0]?.id ?? "",
        info: { id: `live-codex-${id}`, harness: "Codex", title: nameOf(thread.name ?? thread.preview), cwd: thread.cwd, ...(thread.model ? { model: thread.model } : {}) },
        lengths: new Map(), commands: new Set(), changes: new Map(), words: new Map(), dropped: new Map(), asks: new Map(), jobs: "[]", missing: 0, stale: false, back: 0,
      };
      this.sessions.set(id, s);
      this.tell(s);
      void this.orders(s);
      if (busy) await this.join(s);
    } finally {
      this.looking.delete(id);
    }
  }

  private closed(s: Session): void {
    s.joined = false;
    s.busy = false;
    this.miss(s);
  }

  private gone(s: Session): void {
    if (this.sessions.get(s.thread) !== s) return;
    this.sessions.delete(s.thread);
    this.tell(s, { t: "bye" });
  }

  private tell(s: Session, ...events: LiveEvent[]): void {
    this.o.client.up({ v: LIVE_VERSION, boot: s.boot, n: ++s.n, session: { ...s.info }, events });
  }

  /** The commands for a session, for as long as there is one. */
  private async orders(s: Session): Promise<void> {
    let after = 0;
    while (this.sessions.get(s.thread) === s) {
      const got = await this.o.client.down(s.info.id, s.boot, after, POLL_MS);
      if (!got) return;
      for (const { n, command } of got) {
        after = n;
        void this.act(s, command).catch(() => {});
      }
    }
  }

  /** Hear all that happens in it, from the turn it is in. */
  private async join(s: Session): Promise<void> {
    if (s.joined || !this.daemon) return;
    s.joined = true;
    try {
      await this.daemon.call("thread/resume", { threadId: s.thread, excludeTurns: true, initialTurnsPage: { limit: 1, sortDirection: "desc", itemsView: "full" } }, (r) => {
        need(Array.isArray(r?.initialTurnsPage?.data), "no turns when joining");
        s.busy = r.thread?.status?.type === "active";
        this.settings(s, r);
        const turn = r.initialTurnsPage.data[0];
        if (turn) this.catchUp(s, turn);
        this.leave(s);
      });
    } catch (e) {
      s.joined = false;
      this.trouble(e);
    }
  }

  private leave(s: Session): void {
    if (!s.joined || s.busy || s.turn !== null) return;
    s.joined = false;
    void this.daemon?.call("thread/unsubscribe", { threadId: s.thread }).catch(() => {});
    void this.background(s);
  }

  private settings(s: Session, r: any): void {
    if (typeof r.model === "string") s.info.model = r.model;
    if (r.approvalPolicy !== undefined) s.info.mode = modeOf(r.approvalPolicy, r.approvalsReviewer, (r.sandbox ?? r.sandboxPolicy)?.type);
    this.tell(s);
  }

  /** Commands that were left running: Codex calls them background terminals. */
  private async background(s: Session): Promise<void> {
    const r = await this.daemon?.call("thread/backgroundTerminals/list", { threadId: s.thread }).catch(() => null);
    if (!Array.isArray(r?.data) || this.sessions.get(s.thread) !== s) return;
    const jobs = r.data.map((j: any) => ({ id: String(j.processId), label: cut(String(j.command), 80) }));
    if (JSON.stringify(jobs) === s.jobs) return;
    s.jobs = JSON.stringify(jobs);
    this.tell(s, { t: "background", jobs });
  }

  // ---- what happens in a session ----

  private notice(method: string, p: any): void {
    const id = p.threadId ?? p.thread?.id;
    const s = this.sessions.get(id);
    const above = this.sessions.get(this.apart.get(id) ?? "");
    if (above) return this.subagent(above, id, method, p);
    if (!s) {
      const fresh = method === "thread/started" || (method === "thread/status/changed" && p.status?.type !== "notLoaded");
      if (fresh && typeof id === "string") void this.meet(id).catch((e) => this.trouble(e));
      return;
    }
    switch (method) {
      case "thread/status/changed":
        if (p.status?.type === "notLoaded") return this.closed(s);
        s.busy = p.status?.type === "active";
        if (s.busy) void this.join(s);
        else this.leave(s);
        return;
      case "thread/closed": return this.closed(s);
      case "thread/archived":
      case "thread/deleted": return this.gone(s);
      case "thread/name/updated":
        s.info.title = nameOf(p.threadName) || s.info.title;
        return this.tell(s);
      case "thread/settings/updated": return this.settings(s, p.threadSettings ?? {});
      case "turn/started": return s.joined ? this.catchUp(s, p.turn) : undefined;
      case "turn/completed":
        if (s.turn !== null) this.ended(s, p.turn);
        return this.leave(s);
      case "item/started":
      case "item/completed":
        if (this.inTurn(s, p.turnId)) this.item(s, p.item, method === "item/completed");
        return;
      case "item/agentMessage/delta":
        if (this.inTurn(s, p.turnId)) this.text(s, p.itemId, s.lengths.get(p.itemId) ?? 0, String(p.delta ?? ""));
        return;
      case "serverRequest/resolved": return this.over(s, this.card(p.requestId));
    }
  }

  /** A subagent's work is its own, but the person at the terminal is asked for it. */
  private subagent(s: Session, thread: string, method: string, p: any): void {
    if (method === "serverRequest/resolved") this.over(s, this.card(p.requestId));
    else if (method === "item/started") this.changing(s, p.item, false);
    else if (method === "item/completed") this.changing(s, p.item, true);
    else if (method === "turn/completed" || method === "thread/closed") this.asksOver(s, thread);
  }

  /** A review has turns of its own inside the one it runs in: they count as that one. */
  private inTurn(s: Session, turn: string): boolean {
    return s.turn !== null && turn !== s.last;
  }

  /** A turn as it is now, seen from its beginning or in the middle. */
  private catchUp(s: Session, t: any): void {
    need(typeof t?.id === "string" && typeof t.status === "string" && Array.isArray(t.items), "turns of another shape");
    if (t.id === s.last) return;
    if (t.id !== s.turn && !this.began(s, t)) return;
    const over = t.status !== "inProgress";
    for (const i of t.items) this.item(s, i, over || typeof i.completedAtMs === "number");
    if (over) this.ended(s, t);
  }

  private began(s: Session, t: any): boolean {
    const said: string[] = t.items.flatMap((i: any) => (i.type === "userMessage" && i.clientId ? [i.clientId] : []));
    // the words themselves may come a moment after their turn
    for (const [id, turn] of [...s.words, ...s.dropped]) if (turn === t.id && !said.includes(id)) said.push(id);
    if (said.some((id) => s.dropped.delete(id))) {
      // it began in the moment the owner took the words back
      s.last = t.id;
      void this.halt(s, t.id);
      return false;
    }
    s.turn = t.id;
    s.lengths.clear();
    s.commands = new Set(); // a stop may still be at the old ones
    const by = said.filter((id) => s.words.delete(id));
    if (!s.info.title) s.info.title = nameOf(t.items.find((i: any) => i.type === "userMessage")?.content?.find((c: any) => c.type === "text")?.text);
    this.tell(s, { t: "turn", turn: t.id, ...(by.length ? { by } : {}) });
    return true;
  }

  private ended(s: Session, t: any): void {
    const turn = s.turn!;
    const how = t?.status === "interrupted" ? "stopped" : t?.status === "failed" ? "failed" : "ok";
    this.asksOver(s, s.thread);
    // Codex drops the words that wait in a turn that is stopped or fails
    const lost = [...s.words].filter(([, into]) => into === turn).map(([id]) => id);
    for (const id of lost) s.words.delete(id);
    for (const [id, into] of s.dropped) if (into === turn) s.dropped.delete(id);
    this.tell(
      s,
      { t: "done", turn, how, ...(how === "failed" && t.error?.message ? { error: cut(String(t.error.message), 500) } : {}) },
      ...lost.map((id): LiveEvent => ({ t: "unsaid", id, ...(how === "stopped" ? {} : { why: "Codex's turn ended before it saw this" }) })),
    );
    s.turn = null;
    s.last = turn;
    s.commands = new Set(); // what it left running is meant to run on
  }

  private item(s: Session, i: any, done: boolean): void {
    const turn = s.turn!;
    if (i.type === "userMessage") {
      if (s.words.delete(i.clientId)) this.tell(s, { t: "took", id: i.clientId, turn });
      else if (s.dropped.delete(i.clientId)) void this.halt(s, turn);
      return;
    }
    if (i.type === "agentMessage" || i.type === "plan") {
      if (i.text) this.text(s, i.id, 0, i.text, done);
      return;
    }
    const step = stepOf(i);
    if (!step) return;
    if (i.type === "commandExecution") s.commands.add(i.id);
    this.changing(s, i, done);
    this.tell(s, { t: "tool", turn, id: i.id, phase: done ? "end" : "start", ...step });
  }

  /** A request to change a file does not say which: its item did. */
  private changing(s: Session, i: any, done: boolean): void {
    if (i?.type !== "fileChange") return;
    if (done) s.changes.delete(i.id);
    else s.changes.set(i.id, { what: stepOf(i)!.what, diff: (i.changes ?? []).map((c: any) => `${c.path}\n${c.diff ?? ""}`).join("\n") });
  }

  private text(s: Session, msg: string, at: number, add: string, done = false): void {
    s.lengths.set(msg, at + add.length);
    this.tell(s, { t: "text", turn: s.turn!, msg, at, add, ...(done ? { done } : {}) });
  }

  // ---- what it asks ----

  /** Codex numbers its requests anew on each connection. */
  private card(rpc: number | string): string {
    return `codex-${this.run}-${this.links}-${rpc}`;
  }

  /**
   * The terminal is asked too. What we cannot show is answered there, and the owner hears that it waits: an answer
   * from here, even an error, would be the answer.
   */
  private asked(rpc: number | string, method: string, p: any, late = false): void {
    const thread = String(p.threadId);
    if (!this.sessions.has(thread) && !this.apart.has(thread) && !late) {
      // a subagent that just began
      void this.meet(thread).then(() => this.asked(rpc, method, p, true)).catch((e) => this.trouble(e));
      return;
    }
    const s = this.sessions.get(thread) ?? this.sessions.get(this.apart.get(thread) ?? "");
    if (!s) return;
    const id = this.card(rpc);
    if (s.asks.has(id)) return;
    const card = (step: Step, what: string, detail: string) => {
      s.asks.set(id, { rpc, thread, by: "decide" });
      this.tell(s, { t: "approval", id, step, what, ...(detail ? { detail } : {}) });
    };
    const desk = () => {
      s.asks.set(id, { rpc, thread, by: null });
      this.tell(s, { t: "desk", id });
    };
    switch (method) {
      case "item/commandExecution/requestApproval": {
        // input for a running command, or more rights than the card would say
        if ((p.kind ?? "command") !== "command" || p.additionalPermissions) return desk();
        if (Array.isArray(p.availableDecisions) && !p.availableDecisions.includes("accept")) return desk();
        const host = p.networkApprovalContext?.host;
        if (host) return card("other", cut(`connect to ${host}`), String(p.reason ?? ""));
        const { what } = commandOf(p, true);
        return card("run", what, String(p.reason ?? ""));
      }
      case "item/fileChange/requestApproval": {
        const change = s.changes.get(p.itemId);
        // a wider right than this one change
        if (!change || p.grantRoot) return desk();
        return card("edit", change.what, [p.reason, change.diff].filter(Boolean).join("\n"));
      }
      case "item/tool/requestUserInput": {
        const all: any[] = p.questions ?? [];
        // an MCP server's tool is asked for in this way too, without what it gets
        if (!all.length || all.some((q) => q.isSecret || /^(mcp_tool_call_approval|codex-mcp-)/.test(String(q.id)))) return desk();
        s.asks.set(id, { rpc, thread, by: "answer" });
        const questions = all.map((q) => ({ id: String(q.id), text: String(q.question), options: (q.options ?? []).map((o: any) => String(o.label)) }));
        return this.tell(s, { t: "question", id, questions });
      }
      case "item/permissions/requestApproval":
      case "mcpServer/elicitation/request": return desk();
    }
  }

  private asksOver(s: Session, thread: string): void {
    for (const [id, ask] of [...s.asks]) if (ask.thread === thread) this.over(s, id);
  }

  private over(s: Session, id: string): void {
    const ask = s.asks.get(id);
    if (!ask) return;
    s.asks.delete(id);
    this.tell(s, { t: "over", id, ...(ask.allow === undefined ? {} : { allow: ask.allow }) });
  }

  // ---- what the owner wants ----

  private async act(s: Session, c: LiveCommand): Promise<void> {
    switch (c.t) {
      case "say": return this.say(s, c.id, c.text);
      case "stop": {
        // `keep`: sent again by itself, and what waits by now was said after it
        const lost = c.keep ? [] : [...s.words];
        if (!c.keep) s.words.clear();
        for (const [id, into] of lost) s.dropped.set(id, into);
        if (lost.length) this.tell(s, ...lost.map(([id]): LiveEvent => ({ t: "unsaid", id })));
        // or the turn they are just beginning
        const turn = s.turn !== null && s.turn === c.turn ? s.turn : lost.find(([, into]) => into !== null && into !== s.turn)?.[1];
        if (turn) await this.halt(s, turn);
        return;
      }
      case "decide":
      case "answer": {
        const ask = s.asks.get(c.id);
        if (!ask || !this.daemon || ask.by !== c.t) return;
        ask.allow = c.t === "answer" || c.allow;
        // this one only: never `acceptForSession`, never a rule. `cancel`, the desk's no, would end the turn
        const result = c.t === "decide"
          ? { decision: c.allow ? "accept" : "decline" }
          : { answers: Object.fromEntries(Object.entries(c.answers).map(([id, a]) => [id, { answers: [a] }])) };
        this.daemon.say({ id: ask.rpc, result });
      }
    }
  }

  private async say(s: Session, id: string, text: string): Promise<void> {
    const words = { threadId: s.thread, clientUserMessageId: id, input: [{ type: "text", text }] };
    s.words.set(id, s.turn);
    try {
      if (!this.daemon) throw new Error("Codex isn't running");
      if (s.turn !== null) {
        try {
          await this.daemon.call("turn/steer", { ...words, expectedTurnId: s.turn });
          return;
        } catch (e) {
          // the turn ended by itself just now. If the words were taken back meanwhile, that is that
          if (!(e instanceof Refused) || !s.words.has(id)) throw e;
        }
      }
      s.words.set(id, null);
      await this.daemon.call("turn/start", words, (r) => {
        if (s.words.has(id)) s.words.set(id, r?.turn?.id ?? null);
        else if (s.dropped.has(id) && r?.turn?.id) {
          s.dropped.set(id, r.turn.id); // it may be too early to stop it: once more when it is seen to begin
          void this.halt(s, r.turn.id);
        }
      });
    } catch (e) {
      if (!(e instanceof Unsure)) s.dropped.delete(id);
      // a Codex that hangs may get to them later, and the owner hears now that they failed
      else if (s.words.get(id) === null) s.dropped.set(id, null);
      const { message } = e as Error;
      const why = message.includes("NotSteerable") ? "Codex takes no words during a review or while it compacts" : cut(message, 200);
      if (s.words.delete(id)) this.tell(s, { t: "unsaid", id, why });
    }
  }

  /** The brake. Codex ends only the turn: its command and its subagents would run on, and so would a goal once the next turn is over. */
  private async halt(s: Session, turn: string): Promise<void> {
    const daemon = this.daemon;
    if (!daemon) return;
    const { thread: threadId, commands } = s;
    // a turn that is only beginning has none: those at work are from before
    const helpers = turn === s.turn ? [...this.apart].filter(([, above]) => above === threadId).map(([id]) => id) : [];
    await Promise.all([
      daemon.call("turn/interrupt", { threadId, turnId: turn }).catch(none),
      // as the terminal does for Esc
      daemon.call("thread/goal/get", { threadId }).then((r) => r?.goal?.status === "active" && daemon.call("thread/goal/set", { threadId, status: "paused" })).catch(none),
    ]);
    await Promise.all([endCommands(daemon, threadId, commands), ...helpers.map((id) => haltSubagent(daemon, id))]);
    if (this.daemon === daemon) await this.background(s);
  }
}
