import { olderLine } from "./session-lines.js";

/** After hours without a phone there can be much more news than anybody listens to. */
const MAX_NEWS = 3;

interface Waiting {
  turnId: string;
  text: string;
  /** waits for the reply being heard too, not only for the owner */
  afterReply: boolean;
  /** what it is about, when that can end first */
  key?: string;
  /** it only says how much news there was that is not said */
  older?: number;
}

export interface AnnouncementPorts {
  say(turnId: string, text: string): void;
  /** Take back a line that has not begun to sound. */
  unsay(turnId: string): void;
  /** Whether a line has yet to begin to sound. */
  coming(turnId: string): boolean;
  ownerBusy(): boolean;
  replying(): boolean;
}

/**
 * Lines nobody asked for, about any session. They wait while the owner talks, and until what the owner
 * said is acted on: a change of session right after would cut them. News also waits for the reply being
 * heard; what needs the owner does not, because that reply may be what waits for it. A line counts as
 * said once it sounds: one that was cut before goes back in line.
 */
export class Announcements {
  private queue: Waiting[] = [];
  private going: Waiting[] = [];
  private count = 0;

  constructor(private readonly o: AnnouncementPorts) {}

  get waiting(): boolean {
    return this.queue.length > 0;
  }

  add(text: string, afterReply: boolean, key?: string): void {
    this.queue.push({ turnId: `voice-${++this.count}`, text, afterReply, ...(key !== undefined && { key }) });
    this.release();
  }

  /** One about what the owner just did: said in its place among the other lines, and again if it is cut before it sounds. */
  now(text: string): void {
    const w = { turnId: `voice-${++this.count}`, text, afterReply: false };
    this.going.push(w);
    this.o.say(w.turnId, w.text);
  }

  /** What these are about is over. */
  drop(about: (key: string) => boolean): void {
    const stays = (w: Waiting) => w.key === undefined || !about(w.key);
    for (const w of this.going) if (!stays(w)) this.o.unsay(w.turnId);
    this.queue = this.queue.filter(stays);
    this.going = this.going.filter(stays);
  }

  /** A line of this turn begins to sound. True when it is one of these. */
  sounding(turnId: string): boolean {
    const i = this.going.findIndex((w) => w.turnId === turnId);
    if (i < 0) return false;
    this.going.splice(i, 1);
    // it is in line twice when the phone left and came back while it was being made
    this.o.unsay(turnId);
    return true;
  }

  /** The mouth is about to be stopped, or nobody is there to hear it. */
  putBack(): void {
    const cut = this.going.filter((w) => this.o.coming(w.turnId));
    for (const w of cut) this.o.unsay(w.turnId);
    this.queue.unshift(...cut);
    this.going = [];
  }

  /** Say what no longer has to wait. Called whenever that may have changed. */
  release(): void {
    if (!this.queue.length || this.o.ownerBusy()) return;
    const replying = this.o.replying();
    const now = this.queue.filter((w) => !w.afterReply || !replying);
    this.queue = this.queue.filter((w) => w.afterReply && replying);
    this.going.push(...now);
    for (const w of now) this.o.say(w.turnId, w.text);
  }

  /** The phone was away: of the news, only the newest is said, after how much there was before it. */
  shorten(): void {
    const old = this.queue.filter((w) => w.afterReply).slice(0, -MAX_NEWS);
    if (!old.length) return;
    const older = old.reduce((n, w) => n + (w.older ?? 1), 0);
    const line: Waiting = { turnId: `voice-${++this.count}`, text: olderLine(older), afterReply: true, older };
    this.queue = this.queue.flatMap((w) => (w === old[0] ? [line] : old.includes(w) ? [] : [w]));
  }

  /** Take every line that has not begun to sound: none of them is said here any more. */
  take(): string[] {
    const left = [...this.going.filter((w) => this.o.coming(w.turnId)), ...this.queue];
    this.queue = [];
    this.going = [];
    return left.map((w) => w.text);
  }
}
