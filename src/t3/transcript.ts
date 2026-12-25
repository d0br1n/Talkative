import type { AgentToVoice } from "../shared/link";
import { ENDED_RUN, LIVE_RUN, type T3Item, type T3Message, type T3Projection, type T3Run } from "./wire";

const SUMMARY_CAP = 120;

/** The start of a text, never ending in half an emoji: a phone drops a message with one. */
export const cut = (s: string, cap: number): string => (s.length > cap ? s.slice(0, cap).replace(/[\uD800-\uDBFF]$/, "") : s);

/** One line, capped. */
export function oneLine(s: string, cap = SUMMARY_CAP): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > cap ? cut(flat, cap - 1) + "…" : flat;
}

interface Turn { id: string; origin: "owner" | "agent"; blocks: number; open: boolean }
interface Run { turn: Turn | null; status: string; ended: boolean; mine: boolean }
/** `got`: the voice has it, or never needed it. */
interface Sent { text: string; done: boolean; turn: Turn | null; block: number; run: string; got: boolean }

/** What the owner sees of a step, or null for the steps they need not hear about. */
function describe(item: T3Item): { name: string; summary: string } | null {
  if (item.providerTurnId === null) return null; // T3 Code's own steps: preparing the workspace, checkpoints
  const r = item.raw;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  switch (item.type) {
    case "command_execution": return { name: "Run", summary: oneLine(`Run: ${text(r.input) || text(r.title)}`) };
    case "file_change": return { name: "Edit", summary: oneLine(`Edit: ${text(r.fileName)}`) };
    case "web_search": return { name: "Search", summary: oneLine(`Search: ${text(r.query) || text(r.title) || "the web"}`) };
    case "file_search": return { name: "Find", summary: oneLine(`Find: ${text(r.pattern) || text(r.query) || text(r.title) || "files"}`) };
    default: return null;
  }
}

/**
 * The focused thread as turns on the link. A run is a turn, except that words the owner sends into a
 * running run start a new turn on it. T3 Code repeats itself (a run completes twice, every message
 * arrives whole each time), so what was sent is remembered and only what is new goes out.
 */
export class Transcript {
  private readonly runs = new Map<string, Run>();
  private readonly sent = new Map<string, Sent>();
  private readonly steps = new Map<string, "running" | "done">();
  /** the owner's messages whose run is not known yet: message id to turn id */
  private readonly awaiting = new Map<string, string>();
  private readonly ownMessages = new Set<string>();
  /** turns whose queued run was cancelled: T3 Code does that before it steers the message into the live run */
  private readonly limbo = new Map<string, { turn: Turn; timer: ReturnType<typeof setTimeout> }>();
  /** the owner's messages whose answer from T3 Code was lost, and why: the next snapshot tells */
  private readonly doubtful = new Map<string, string>();
  private based = false;
  private lastEnded: string | null = null;

  constructor(
    private readonly o: {
      session: string;
      emit: (m: AgentToVoice) => void;
      /** The id for a turn the owner did not start. */
      agentTurnId: () => string;
      /** Why the thread's last run failed. */
      lastError: () => string;
      /** Its agent was at work when the owner came: a reply that ended just before is news to them, unless they heard this run end. */
      wasWorking?: boolean;
      heardRun?: string;
      limboMs?: number;
    },
  ) {}

  /** The owner's message is on its way: its run, or the run it steers, becomes this turn. */
  expect(messageId: string, turnId: string): void {
    this.awaiting.set(messageId, turnId);
    this.ownMessages.add(messageId);
  }

  /** T3 Code did not take it. False when the owner has left and nothing here can say so. */
  refused(messageId: string, why: string): boolean {
    if (!this.ownMessages.has(messageId)) return false;
    const turnId = this.awaiting.get(messageId);
    // one that reached a run was taken after all
    if (turnId === undefined) return true;
    this.awaiting.delete(messageId);
    this.o.emit({ t: "turnStart", turnId, origin: "owner", session: this.o.session });
    this.o.emit({ t: "turnEnd", turnId, ok: false, error: oneLine(why, 300), refused: true });
    return true;
  }

  /** Whether T3 Code took it is not known. False when the owner has left. */
  doubt(messageId: string, why: string): boolean {
    if (!this.ownMessages.has(messageId)) return false;
    if (this.awaiting.has(messageId)) this.doubtful.set(messageId, why);
    return true;
  }

  /** The owner's messages that reached no run yet. */
  onTheirWay(): string[] {
    return [...this.awaiting.keys()];
  }

  /** The runs here are T3 Code's: a snapshot came. */
  get known(): boolean {
    return this.based;
  }

  /** The voice came back and has forgotten the turns that are open. */
  reopen(): void {
    for (const r of this.runs.values()) {
      if (r.turn?.open) this.o.emit({ t: "turnStart", turnId: r.turn.id, origin: r.turn.origin, session: this.o.session });
    }
  }

  /** The voice has this block whole. */
  got(turnId: string, block: number): void {
    for (const s of this.sent.values()) if (s.turn?.id === turnId && s.block === block) s.got = true;
  }

  /** The link dropped: what the voice did not confirm counts as unsent, and its run as not over yet. */
  takeBack(): void {
    for (const [id, s] of this.sent) {
      if (s.got) continue;
      this.sent.delete(id);
      const run = this.runOf(s.run);
      run.ended = false;
      if (!run.turn?.open) run.turn = null;
    }
  }

  /** The last run the owner was here to hear the end of. */
  get heardRun(): string | null {
    return this.lastEnded;
  }

  /** The rest of the live run belongs to this turn: the owner answered its question. */
  takeOver(turnId: string): void {
    const run = this.liveRun();
    if (run) return void this.begin(run, turnId, "owner");
    this.o.emit({ t: "turnStart", turnId, origin: "owner", session: this.o.session });
    this.o.emit({ t: "turnEnd", turnId, ok: true });
  }

  /** Runs of the owner's own messages that wait behind the live one. */
  queuedRuns(): string[] {
    return [...this.runs].filter(([, r]) => r.mine && r.status === "queued").map(([id]) => id);
  }

  liveRun(): string | null {
    return [...this.runs].filter(([, r]) => LIVE_RUN.has(r.status)).at(-1)?.[0] ?? null;
  }

  /** The agent's work ended while the owner was here, so they heard it. */
  heardOut(): boolean {
    return this.lastEnded !== null && this.liveRun() === null;
  }

  /** The whole thread. The first one is where the owner came in: only their own new messages count from it. */
  snapshot(p: T3Projection): void {
    if (this.based) return this.catchUp(p);
    this.based = true;
    const mine = new Set(p.runs.filter((r) => this.awaiting.has(r.userMessageId)).map((r) => r.id));
    const last = lastRun(p);
    const late = this.o.wasWorking && last && ENDED_RUN.has(last.status) && !mine.has(last.id) && last.id !== this.o.heardRun ? last : undefined;
    const news = late && p.messages.filter((m) => m.runId === late.id && m.role === "assistant" && m.text).at(-1);
    for (const i of p.items) if (!mine.has(i.runId)) this.steps.set(i.id, i.status === "running" ? "running" : "done");
    for (const m of p.messages) if (!mine.has(m.runId) && m !== news) this.note(m);
    for (const r of p.runs) {
      if (mine.has(r.id)) this.run({ ...r, status: "running" });
      else if (r !== late) this.runOf(r.id).ended = ENDED_RUN.has((this.runOf(r.id).status = r.status));
    }
    for (const m of p.messages) if (mine.has(m.runId) || this.awaiting.has(m.id)) this.message(m);
    for (const r of p.runs) if (mine.has(r.id)) this.run(r);
    if (news) this.message({ ...news, streaming: false });
    if (late) this.run(late);
    this.settleDoubts(p);
  }

  /** A message T3 Code does not have after the reconnect never got there. */
  private settleDoubts(p: T3Projection): void {
    for (const [id, why] of this.doubtful) if (!p.messages.some((m) => m.id === id)) this.refused(id, why);
    this.doubtful.clear();
  }

  /**
   * After a drop: what was going on when it dropped, what is going on now, and the last run. Runs that
   * began and ended meanwhile before that one are only noted: catching up on them all would take minutes.
   */
  private catchUp(p: T3Projection): void {
    const listed = new Set(p.runs.map((r) => r.id));
    for (const m of p.messages) if (!listed.has(m.runId) && !this.sent.has(m.id)) this.note(m);
    for (const r of p.runs) {
      const messages = p.messages.filter((m) => m.runId === r.id);
      const known = this.runs.get(r.id);
      const mine = messages.some((m) => this.awaiting.has(m.id));
      const news = known ? !known.ended : !ENDED_RUN.has(r.status) || r === lastRun(p) || mine;
      if (!news) {
        for (const m of messages) if (!this.sent.has(m.id)) this.note(m);
        continue;
      }
      if (!ENDED_RUN.has(r.status)) this.run(r);
      for (const m of messages) this.message(m);
      if (ENDED_RUN.has(r.status)) this.run(r);
    }
    this.settleDoubts(p);
  }

  run(r: T3Run): void {
    const known = this.runOf(r.id);
    if (known.ended) return;
    const was = known.status;
    known.status = r.status;
    known.mine = this.ownMessages.has(r.userMessageId);
    const mine = this.awaiting.get(r.userMessageId);
    if (mine !== undefined) {
      this.awaiting.delete(r.userMessageId);
      this.begin(r.id, mine, "owner");
    }
    if (!ENDED_RUN.has(r.status)) return;
    known.ended = true;
    this.lastEnded = r.id;
    const turn = known.turn;
    if (r.status === "cancelled" && was === "queued" && known.mine && turn?.open) {
      const timer = setTimeout(() => {
        this.limbo.delete(r.userMessageId);
        this.end(turn);
      }, this.o.limboMs ?? 2000);
      known.turn = null;
      return void this.limbo.set(r.userMessageId, { turn, timer });
    }
    const failed = r.status === "failed";
    // a failure the owner cannot see otherwise gets a turn of its own to fail
    if (turn?.open) this.end(turn, failed ? this.o.lastError() || "the agent's turn failed" : undefined);
    else if (failed) this.end(this.begin(r.id, this.o.agentTurnId(), "agent"), this.o.lastError() || "the agent's turn failed");
  }

  message(m: T3Message): void {
    if (m.role === "user") {
      if (!m.runId) return;
      const parked = this.limbo.get(m.id);
      if (parked && !this.runOf(m.runId).ended) {
        clearTimeout(parked.timer);
        this.limbo.delete(m.id);
        const run = this.runOf(m.runId);
        if (run.turn?.open) this.end(run.turn);
        run.turn = parked.turn;
        return;
      }
      const turnId = this.awaiting.get(m.id);
      if (turnId === undefined) return;
      this.awaiting.delete(m.id);
      this.begin(m.runId, turnId, "owner");
      return;
    }
    if (m.role !== "assistant" || !m.text) return;
    let s = this.sent.get(m.id);
    if (s?.done && s.text === m.text) return;
    const had = s?.text ?? "";
    if (m.text !== had) {
      const turn = this.turnFor(m.runId);
      const grows = m.text.startsWith(had);
      if (!s || s.turn !== turn || !grows || s.done) {
        // a new message, text rewritten behind what was said, or a turn that changed under it
        if (s?.turn?.open && !s.done) this.o.emit({ t: "blockEnd", turnId: s.turn.id, block: s.block });
        s = { text: had, done: false, turn, block: turn.blocks++, run: m.runId, got: false };
        this.sent.set(m.id, s);
        this.o.emit({ t: "blockStart", turnId: turn.id, block: s.block });
      }
      const from = grows ? had.length : commonStart(had, m.text);
      const text = m.text.slice(from);
      s.text = m.text;
      if (text) this.o.emit({ t: "delta", turnId: turn.id, block: s.block, text });
    }
    if (!m.streaming && s && !s.done) {
      s.done = true;
      if (s.turn?.open) this.o.emit({ t: "blockEnd", turnId: s.turn.id, block: s.block });
      // text that came after its run ended has a turn nobody else would end
      if (s.turn?.open && this.runs.get(m.runId)?.ended) this.end(s.turn);
    }
  }

  item(i: T3Item): void {
    const step = describe(i);
    const was = this.steps.get(i.id);
    if (!step || was === "done") return;
    const over = i.status !== "running" && i.status !== "pending" && i.status !== "waiting";
    // a step of a run that is over has no turn to belong to
    if (this.runs.get(i.runId)?.ended) return void this.steps.set(i.id, "done");
    const turnId = this.turnFor(i.runId).id;
    if (!was) this.o.emit({ t: "tool", turnId, phase: "start", ...step });
    if (over) this.o.emit({ t: "tool", turnId, phase: "end", ...step });
    this.steps.set(i.id, over ? "done" : "running");
  }

  /** End what is open here. The owner went elsewhere, and the agent goes on; or, with `gone`, the session is over. */
  close(gone?: string): void {
    // nobody is left to take these
    if (gone) for (const messageId of this.onTheirWay()) this.refused(messageId, gone);
    for (const turnId of this.awaiting.values()) {
      this.o.emit({ t: "turnStart", turnId, origin: "owner", session: this.o.session });
      this.o.emit({ t: "turnEnd", turnId, ok: true });
    }
    this.awaiting.clear();
    this.doubtful.clear();
    this.ownMessages.clear();
    for (const { turn, timer } of this.limbo.values()) {
      clearTimeout(timer);
      this.end(turn);
    }
    this.limbo.clear();
    for (const r of this.runs.values()) if (r.turn?.open) this.end(r.turn);
  }

  private runOf(run: string): Run {
    let r = this.runs.get(run);
    if (!r) this.runs.set(run, (r = { turn: null, status: "", ended: false, mine: false }));
    return r;
  }

  /** Known, and not to be said. */
  private note(m: T3Message): void {
    if (m.role === "assistant") this.sent.set(m.id, { text: m.text, done: !m.streaming, turn: null, block: -1, run: m.runId, got: true });
  }

  private begin(run: string, turnId: string, origin: "owner" | "agent"): Turn {
    const known = this.runOf(run);
    if (known.turn?.open) this.end(known.turn);
    const turn: Turn = { id: turnId, origin, blocks: 0, open: true };
    known.turn = turn;
    this.o.emit({ t: "turnStart", turnId, origin, session: this.o.session });
    return turn;
  }

  private turnFor(run: string): Turn {
    const turn = this.runs.get(run)?.turn;
    return turn?.open ? turn : this.begin(run, this.o.agentTurnId(), "agent");
  }

  private end(turn: Turn, error?: string): void {
    turn.open = false;
    this.o.emit({ t: "turnEnd", turnId: turn.id, ok: error === undefined, ...(error ? { error: oneLine(error, 300) } : {}) });
  }
}

/** The last run that ran: T3 Code cancels a queued one when it steers its message into the live run. */
const lastRun = (p: T3Projection): T3Run | undefined => p.runs.findLast((r) => r.status !== "cancelled" && r.status !== "queued");

/** How much two texts share from the start, in whole words: what follows is spoken. */
function commonStart(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  while (i > 0 && !/\s/.test(b[i - 1]!)) i--;
  return i;
}
