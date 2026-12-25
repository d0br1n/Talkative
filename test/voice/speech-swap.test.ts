import { expect, test } from "bun:test";
import type { SpeechWorkerOptions } from "../../src/voice/speech";
import { SpeechSwap } from "../../src/voice/speech-swap";

const OPTIONS: SpeechWorkerOptions = { python: "p", stt: "s1", tts: "t1", cwd: ".", env: { A: "1" } };

/** A worker that does what the test says. Its answers name its engines. */
class Fake {
  stopped = false;
  ready = Promise.withResolvers<void>();
  asked: { text: string; done: ReturnType<typeof Promise.withResolvers<string>> }[] = [];
  constructor(readonly o: SpeechWorkerOptions) {}
  start = () => this.ready.promise;
  stop = () => {
    this.stopped = true;
    this.ready.reject(new Error("speech worker stopped"));
    this.ready.promise.catch(() => {});
  };
  retire = async () => {
    await Promise.all(this.asked.map((a) => a.done.promise));
    this.stop();
  };
  transcribe = () => {
    const done = Promise.withResolvers<string>();
    this.asked.push({ text: this.o.stt, done });
    return done.promise;
  };
  synth = async () => new Int16Array([this.o.tts === "t1" ? 1 : 2]);
  engines = async () => ({ stt: [this.o.stt], tts: [this.o.tts] });
}

async function rig() {
  const made: Fake[] = [];
  const swap = new SpeechSwap(OPTIONS, (o) => (made.push(new Fake(o)), made.at(-1)!));
  made[0]!.ready.resolve();
  await swap.start();
  return { swap, made };
}

test("the old engines serve until the new ones are ready, and finish what they were asked", async () => {
  const { swap, made } = await rig();
  const order: string[] = [];
  const heard = swap.transcribe(new Int16Array(1));
  const change = swap.change({ tts: "t2" }, () => void order.push(`save while ${swap.engines.tts}`));
  await Bun.sleep(1);
  expect(made[1]!.o).toMatchObject({ stt: "s1", tts: "t2", env: { A: "1", TALKATIVE_OFFLINE: "1" } });
  expect(await swap.synth("x")).toEqual(new Int16Array([1]));
  made[1]!.ready.resolve();
  await change;
  expect(order).toEqual(["save while t1"]);
  expect(swap.engines).toEqual({ stt: "s1", tts: "t2" });
  expect(await swap.synth("x")).toEqual(new Int16Array([2]));
  // the owner's words were with the old one
  expect(made[0]!.stopped).toBe(false);
  made[0]!.asked[0]!.done.resolve("words");
  expect(await heard).toBe("words");
  await Bun.sleep(1);
  expect(made.map((m) => m.stopped)).toEqual([true, false]);
});

test("one that does not start, or cannot be saved, is stopped and changes nothing", async () => {
  const { swap, made } = await rig();
  const change = swap.change({ tts: "t2" }, () => {});
  made[1]!.ready.reject(new Error("model not found"));
  await expect(change).rejects.toThrow("model not found");
  const unsaved = swap.change({ stt: "s2" }, () => { throw new Error("disk full"); });
  made[2]!.ready.resolve();
  await expect(unsaved).rejects.toThrow("disk full");
  expect(swap.engines).toEqual({ stt: "s1", tts: "t1" });
  expect(made.map((m) => m.stopped)).toEqual([false, true, true]);
});

test("stopping ends the one that is loading too, and nothing is saved", async () => {
  const { swap, made } = await rig();
  let saved = 0;
  const change = swap.change({ tts: "t2" }, () => void saved++);
  await Bun.sleep(1);
  swap.stop();
  await expect(change).rejects.toThrow("stopped");
  expect(made.map((m) => m.stopped)).toEqual([true, true]);
  // ready in the same moment
  const late = await rig();
  const c = late.swap.change({ tts: "t2" }, () => void saved++);
  late.made[1]!.ready.resolve();
  late.swap.stop();
  await expect(c).rejects.toThrow("stopping");
  expect(saved).toBe(0);
});
