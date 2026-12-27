import type { AgentToVoice } from "../shared/link.js";
import type { Cuttable } from "./held.js";
import { questionText } from "./session-lines.js";

export type Question = Extract<AgentToVoice, { t: "question" }>;

export interface QuestionPorts {
  /** Show and speak a text of its own, like a reply nobody asked for. */
  aside(turnId: string, text: string): Cuttable;
  /** Whether something of this turn has yet to start sounding. */
  coming(turnId: string): boolean;
  /** Take back what has not begun to sound. */
  unsay(turnId: string): void;
  /** Before the number in their ids: the phone still shows those of a voice that restarted. */
  turnPrefix?: string;
}

/** One question is not the next one of the same request, which has the same id. */
const key = (q: Question): string => JSON.stringify([q.id, q.text, q.options]);

/**
 * What the sessions ask, and what of it the owner has heard. The agent side takes the words sent with a
 * question's id as its answer, so words said before it was heard must not be sent with it.
 */
export class Questions {
  /** by the question's id, oldest first */
  private readonly open = new Map<string, Question>();
  /** those announced for sessions out of focus: one sent again is not announced twice */
  private readonly announced = new Map<string, string>();
  /** the last one put to the owner; `heard` once it began to sound, or was shown with the audio off */
  private asked: { turnId: string; key: string; turn: Cuttable; heard: boolean; cut: boolean } | null = null;
  private count = 0;

  constructor(private readonly o: QuestionPorts) {}

  /** False when it is only sent again. */
  add(q: Question): boolean {
    const known = this.open.get(q.id);
    this.open.set(q.id, q);
    return !known || key(known) !== key(q);
  }

  /** The oldest one this session waits on: the others are asked after it. */
  of(session: string | null): Question | undefined {
    return [...this.open.values()].find((q) => q.session === session);
  }

  /** It is over: done, or its answer is on its way. */
  forget(id: string): void {
    const q = this.open.get(id);
    const a = this.asked;
    if (q && a?.key === key(q) && !a.heard) this.cut();
    this.open.delete(id);
    this.announced.delete(id);
  }

  /** Forget those of sessions that are gone. */
  keep(has: (session: string) => boolean): void {
    for (const q of [...this.open.values()]) if (!has(q.session)) this.forget(q.id);
  }

  /** The agent side sends what is still asked again. */
  reset(): void {
    this.open.clear();
    this.asked = null;
  }

  /** Whether to tell the owner of one in another session: once each. */
  announce(q: Question): boolean {
    const first = this.announced.get(q.id) !== key(q);
    this.announced.set(q.id, key(q));
    return first;
  }

  ask(q: Question): void {
    const { turnPrefix } = this.o;
    const turnId = `question-${turnPrefix === undefined ? "" : `${turnPrefix}-`}${++this.count}`;
    const turn = this.o.aside(turnId, questionText(q.text, q.options));
    this.asked = { turnId, key: key(q), turn, heard: !this.o.coming(turnId), cut: false };
  }

  /** Ask it unless the owner has heard it, or is about to. */
  askAgain(q: Question): void {
    const a = this.asked;
    if (a?.key !== key(q) || (!a.heard && !this.o.coming(a.turnId))) this.ask(q);
  }

  /** Words came that were said before this was heard. It is asked again, and answered once it sounds. */
  missed(q: Question): void {
    const a = this.asked;
    if (a?.key === key(q) && (a.heard || this.o.coming(a.turnId))) return;
    // not cut and yet never sounded: it cannot be spoken, and is on the phone
    const unspeakable = a?.key === key(q) && !a.cut;
    this.ask(q);
    if (unspeakable) this.asked!.heard = true;
  }

  /** The mouth is about to be stopped. */
  cutting(): void {
    if (this.asked && !this.asked.heard && this.o.coming(this.asked.turnId)) this.asked.cut = true;
  }

  /** The agent side has these open: the others are over. */
  only(ids: ReadonlySet<string>): void {
    for (const id of [...this.open.keys()]) if (!ids.has(id)) this.forget(id);
  }

  /** A line of this turn starts to sound. */
  sounding(turnId: string): void {
    if (this.asked?.turnId === turnId) this.asked.heard = true;
  }

  /** The audio went off: what was asked is on the phone. */
  shown(): void {
    if (this.asked) this.asked.heard = true;
  }

  /** The last question the owner has heard, while it still waits for them. */
  get heard(): string | null {
    const a = this.asked;
    return a?.heard && [...this.open.values()].some((q) => key(q) === a.key) ? a.key : null;
  }

  /** `heard`: what that was when the owner began to speak. */
  answers(q: Question, heard: string | null): boolean {
    return key(q) === heard;
  }

  /** The focus left this session: what is still held of its question is not said. True when it was never heard. */
  left(session: string): boolean {
    const q = this.of(session);
    const known = q !== undefined && this.asked?.key === key(q);
    if (known && !this.asked!.heard) this.cut();
    return q !== undefined && !(known && this.asked!.heard);
  }

  private cut(): void {
    this.asked!.turn.silenced = true;
    this.o.unsay(this.asked!.turnId);
  }
}
