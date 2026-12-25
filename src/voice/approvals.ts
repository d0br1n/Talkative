import type { AgentToVoice } from "../shared/link.js";
import type { ToPhone } from "../shared/phone.js";
import type { PhonePort } from "./mouth.js";

type Card = Extract<ToPhone, { t: "approval" }>;

interface Pending {
  card: Card;
  /** none: it waits until it is answered */
  expiresAt?: number;
  /** the owner's answer went to the agent */
  answered: boolean;
}

/** The deadline shown for one that waits, on a phone that needs one. */
const WAITS_SHOWN_MS = 24 * 3_600_000;

/**
 * The approvals the phone shows. Each card keeps the deadline it was first
 * given; one whose deadline passes, or that a fresh agent host can no longer
 * answer, is ended on the phone as timed out. Expiry runs on a timer per card
 * and again on every access, so an injected clock is enough in tests. One that
 * waits (T3 Code's) has no deadline here, whatever the phone is shown.
 */
export class PendingApprovals {
  private readonly cards = new Map<string, Pending>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly o: { phone: PhonePort; now: () => number; timeoutMs: number; /** the phone's, as of now */ protocol: () => number },
  ) {}

  /** The agent side has these open: the cards that wait and are not among them are over. */
  only(ids: ReadonlySet<string>): string[] {
    const over = [...this.cards].filter(([id, c]) => c.expiresAt === undefined && !ids.has(id)).map(([id]) => id);
    for (const id of over) this.timeOut(id);
    return over;
  }

  /** Store (or, re-sent after a reconnect, replace) a card and show it. True when the id is new. */
  add(m: Extract<AgentToVoice, { t: "approval" }>): boolean {
    this.expire();
    const known = this.cards.get(m.id);
    const expiresAt = m.waits ? undefined : (known?.expiresAt ?? this.o.now() + this.o.timeoutMs);
    const card: Card = { t: "approval", id: m.id, tool: m.tool, summary: m.summary, detail: m.detail };
    if (m.session !== undefined) card.session = m.session;
    const pending = { card, expiresAt, answered: false };
    this.cards.set(m.id, pending);
    this.show(pending);
    if (known) return false;
    if (expiresAt === undefined) return true;
    const timer = setTimeout(() => this.expire(), Math.max(0, expiresAt - this.o.now()));
    (timer as any).unref?.();
    this.timers.set(m.id, timer);
    return true;
  }

  has(id: string): boolean {
    this.expire();
    return this.cards.has(id);
  }

  get size(): number {
    this.expire();
    return this.cards.size;
  }

  /** The owner's answer is on its way to the agent, which ends it. */
  answered(id: string): void {
    const p = this.cards.get(id);
    if (p) p.answered = true;
  }

  /**
   * The agent ended it: null when it was not pending here. One that waits can also end `elsewhere`:
   * answered in T3 Code, or gone with its run.
   */
  done(id: string): "here" | "elsewhere" | null {
    const p = this.cards.get(id);
    if (!p || !this.remove(id)) return null;
    return p.answered || p.expiresAt !== undefined ? "here" : "elsewhere";
  }

  /** Every pending card, again (a phone joined). */
  resend(): void {
    this.expire();
    for (const p of this.cards.values()) this.show(p);
  }

  /** Nobody can answer these any more (a fresh agent host): end each on the phone. */
  dropAll(): void {
    for (const id of [...this.cards.keys()]) this.timeOut(id);
  }

  /** End every card whose deadline has passed. */
  expire(): void {
    const t = this.o.now();
    for (const [id, p] of [...this.cards]) if (p.expiresAt !== undefined && t >= p.expiresAt) this.timeOut(id);
  }

  private show(p: Pending): void {
    // a protocol 1 phone cannot show a card without a deadline
    const expiresAt = p.expiresAt ?? (this.o.protocol() < 2 ? this.o.now() + WAITS_SHOWN_MS : undefined);
    this.o.phone.send(expiresAt === undefined ? p.card : { ...p.card, expiresAt });
  }

  private timeOut(id: string): void {
    if (this.remove(id)) this.o.phone.send({ t: "approvalDone", id, allow: false, by: "timeout" });
  }

  private remove(id: string): boolean {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    return this.cards.delete(id);
  }
}
