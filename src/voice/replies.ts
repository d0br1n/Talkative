/** A reply counts as going on for this long after its last text: an agent can work for minutes between two. */
export const REPLY_GAP_MS = 3000;

interface Ended { session: string; first: string }

/** What of the sessions' replies the owner has heard, or is about to. */
export class Replies {
  /** replies that ended before any of them sounded */
  private readonly unheard = new Map<string, Ended>();
  private textAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The last sentence the agent said was a question: "top" may be its answer. */
  asking = false;

  /** `quiet`: called once the gap has passed. */
  constructor(private readonly o: { quiet: () => void; gapMs?: number }) {}

  private get gap(): number {
    return this.o.gapMs ?? REPLY_GAP_MS;
  }

  /** A sentence of one is on its way to the owner's ears. */
  said(sentence: string): void {
    this.asking = sentence.trimEnd().endsWith("?");
    this.textAt = performance.now();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(this.o.quiet, this.gap + 5);
    (this.timer as any).unref?.();
  }

  /** Whether one brought text just now. */
  get recent(): boolean {
    return performance.now() - this.textAt < this.gap;
  }

  ended(turnId: string, session: string, first: string): void {
    this.unheard.set(turnId, { session, first });
  }

  sounding(turnId: string): void {
    this.unheard.delete(turnId);
  }

  /** Those that were cut: none of their lines is still `coming`. */
  take(coming: (turnId: string) => boolean): Ended[] {
    const out: Ended[] = [];
    for (const [id, e] of this.unheard) {
      if (coming(id)) continue;
      this.unheard.delete(id);
      out.push(e);
    }
    return out;
  }

  clear(): void {
    this.unheard.clear();
  }
}
