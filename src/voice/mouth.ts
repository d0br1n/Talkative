// Portions adapted from crsmithdev/sidetone, Copyright (c) 2026 Chris Smith, MIT License.
//
// What the voice says, from a sentence to the sound of it. One queue of
// sentences, played in order and never overlapping. The engine takes one
// request at a time, so the next sentence is made once the current one is
// made, while it plays: the gap between sentences is the playback, not the
// synthesis. A stop drops the whole queue, not just the sentence in flight:
// cutting only the one playing lets the queue drain into the gap, and the
// voice keeps talking a sentence at a time.
import type { ToPhone } from "../shared/phone.js";

/** The part that plays one sound. The room and a test differ only here. */
export interface Speaker {
  /** Play one clip of 48 kHz mono Int16. Resolves when it ends or `stop()` cuts it. */
  play(pcm48k: Int16Array): Promise<void>;
  stop(): void;
}

export interface Tts {
  synth(text: string): Promise<Int16Array>;
}

export interface PhonePort {
  send(m: ToPhone): void;
}

export interface MouthOptions {
  tts: Tts;
  speaker: Speaker;
  phone: PhonePort;
  /** True from the first sentence played until the queue runs dry or is stopped; the ear's barge-in watches it. */
  onSpeaking?: (on: boolean) => void;
  /** A sentence could not be made, and is skipped. Called for the first one, until one can be made again. */
  onFailed?: (e: Error) => void;
}

interface Queued {
  turnId: string;
  index: number;
  text: string;
  /** null when synthesis failed: the sentence is skipped */
  pcm: Promise<Int16Array | null> | null;
}

export class Mouth {
  private queue: Queued[] = [];
  private pumping = false;
  private playing = false;
  /** a sentence taken off the queue and not yet finished, in this generation */
  private active = false;
  /** the turn of the sentence being made, until it plays */
  private making: string | null = null;
  /** the turn of the sentence being made or played */
  private current: string | null = null;
  private speaking = false;
  /** the last sentence could not be made */
  private failing = false;
  /** bumped by every stop, so a sentence made or played before it is not carried on after */
  private generation = 0;

  constructor(private readonly o: MouthOptions) {}

  /** Queue one sentence of a reply. */
  say(turnId: string, index: number, text: string): void {
    this.queue.push({ turnId, index, text, pcm: null });
    // a sentence is playing, so this one may be made now, ahead of its turn
    if (this.playing) this.prefetch();
    void this.pump();
  }

  /** Stop at once: the sentence playing and everything queued behind it. */
  stop(): void {
    this.generation++;
    this.queue = [];
    this.active = false;
    this.making = this.current = null;
    this.o.speaker.stop();
    this.setSpeaking(false);
  }

  /** Whether anything is queued, being made, or playing. */
  get busy(): boolean {
    return this.active || this.queue.length > 0;
  }

  /** Whether a sentence of this turn has yet to start playing. */
  coming(turnId: string): boolean {
    return this.making === turnId || this.queue.some((q) => q.turnId === turnId);
  }

  /** Whether it makes, plays or queues anything of a turn like this. */
  has(like: (turnId: string) => boolean): boolean {
    return (this.current !== null && like(this.current)) || this.queue.some((q) => like(q.turnId));
  }

  /** Take back what is still queued of a turn. */
  forget(turnId: string): void {
    this.queue = this.queue.filter((q) => q.turnId !== turnId);
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) {
        const generation = this.generation;
        this.active = true;
        this.making = this.current = next.turnId;
        const pcm = await this.made(next);
        if (generation !== this.generation) continue;
        this.making = null;
        if (!pcm) continue;
        this.prefetch();
        this.playing = true;
        this.setSpeaking(true);
        this.o.phone.send({ t: "speaking", turnId: next.turnId, index: next.index });
        try {
          await this.o.speaker.play(pcm);
        } catch {
          // a transport that dropped is not this loop's problem
        } finally {
          this.playing = false;
        }
      }
    } finally {
      this.pumping = false;
      this.active = false;
      this.current = null;
      this.setSpeaking(false);
    }
  }

  private made(q: Queued): Promise<Int16Array | null> {
    return (q.pcm ??= this.o.tts.synth(q.text).then((pcm) => {
      this.failing = false;
      return pcm;
    }, (e) => {
      if (!this.failing) this.o.onFailed?.(e as Error);
      this.failing = true;
      return null;
    }));
  }

  private prefetch(): void {
    const next = this.queue[0];
    if (next) void this.made(next);
  }

  private setSpeaking(on: boolean): void {
    if (on === this.speaking) return;
    this.speaking = on;
    this.o.onSpeaking?.(on);
  }
}
