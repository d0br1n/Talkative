import type { Stt } from "./conversation";
import type { Tts } from "./mouth";
import { SpeechWorker, type SpeechWorkerOptions } from "./speech";

export interface Engines { stt: string; tts: string }

type Worker = Pick<SpeechWorker, "start" | "stop" | "retire" | "transcribe" | "synth" | "engines">;

/**
 * The speech worker in use. Other engines are loaded beside it, in a worker of their own, and take over once they are
 * ready: nobody waits for them, nothing half said is lost, and one that does not load changes nothing.
 */
export class SpeechSwap implements Stt, Tts {
  private now: Worker;
  private next: Worker | null = null;
  private stopped = false;

  constructor(private o: SpeechWorkerOptions, private readonly make: (o: SpeechWorkerOptions) => Worker = (o) => new SpeechWorker(o)) {
    this.now = make(o);
  }

  /** The ones in use. */
  get engines(): Engines {
    return { stt: this.o.stt, tts: this.o.tts };
  }

  installed(): Promise<{ stt: string[]; tts: string[] }> {
    return this.now.engines();
  }

  start(): Promise<void> {
    return this.now.start();
  }

  stop(): void {
    this.stopped = true;
    this.next?.stop();
    this.now.stop();
  }

  transcribe(pcm16k: Int16Array): Promise<string> {
    return this.now.transcribe(pcm16k);
  }

  synth(text: string): Promise<Int16Array> {
    return this.now.synth(text);
  }

  /** `save` runs once they are ready and before they are used: when it throws, the old ones stay. One change at a time. */
  async change(to: Partial<Engines>, save: () => void): Promise<void> {
    // a choice on the phone downloads nothing
    const o = { ...this.o, ...to, env: { ...this.o.env, TALKATIVE_OFFLINE: "1" } };
    const next = (this.next = this.make(o));
    try {
      await next.start();
      if (this.stopped) throw new Error("the voice side is stopping");
      save();
    } catch (e) {
      next.stop();
      throw e;
    } finally {
      this.next = null;
    }
    const old = this.now;
    this.now = next;
    this.o = o;
    void old.retire();
  }
}
