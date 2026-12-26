/** How long the owner has to begin saying a phrase they try out. */
export const LISTEN_MS = 20_000;

export interface TryOut {
  phrase: string;
  /** the command being changed */
  id?: string;
  /** what the owner says next is still for it */
  open: boolean;
}

/**
 * The owner says a phrase to see what is heard: those words are for the phone, and for no agent. What counts is
 * when they began to speak. Words begun in a try-out stay out of the conversation, also when it is over by then.
 */
export class TryOuts {
  /** the one the phone waits for: it gets one answer */
  private current: TryOut | null = null;
  /** the one that the utterance under way began in */
  private under: TryOut | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly o: { answer(t: TryOut, text: string): void; ms?: number }) {}

  listen(phrase: string, id?: string): void {
    this.forget();
    const t: TryOut = { phrase, ...(id !== undefined && { id }), open: true };
    this.current = t;
    this.timer = setTimeout(() => {
      t.open = false;
      // else its end says what was heard
      if (this.under !== t) this.answer(t);
    }, this.o.ms ?? LISTEN_MS);
    (this.timer as any).unref?.();
  }

  /** The phone waits for none any more. */
  forget(): void {
    clearTimeout(this.timer);
    if (this.current) this.current.open = false;
    this.current = null;
  }

  /** Whether the utterance under way is one. */
  get saying(): boolean {
    return this.under !== null;
  }

  /**
   * An utterance begins. Until the phone has its answer no agent gets what is said, so one said again before that is
   * for a copy: it answers nothing, and its end does not end the real one.
   */
  begins(): void {
    this.under = this.current && (this.current.open ? this.current : { ...this.current });
  }

  /** The utterance under way is whole. Gives the try-out it is for; `answer` is owed once its words are known. */
  take(): TryOut | null {
    const t = this.under;
    this.under = null;
    if (t) t.open = false;
    if (t && t === this.current) clearTimeout(this.timer);
    return t;
  }

  /** No utterance is under way: one that was, was only a sound. The next one will do, if there is time for it. */
  quiet(): void {
    const t = this.under;
    this.under = null;
    if (t && !t.open) this.answer(t);
  }

  /** The microphone went off: there will be no words. */
  muted(): void {
    const t = this.current;
    if (t && (t.open || t === this.under)) this.answer(t);
    this.under = null;
  }

  /** What was heard, or nothing. Only for the one the phone still waits for. */
  answer(t: TryOut, text = ""): void {
    if (t !== this.current) return;
    this.forget();
    this.o.answer(t, text);
  }
}
