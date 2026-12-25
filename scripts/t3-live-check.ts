// Times the wait for the first sentence through T3 Code, next to the same prompts through our own `claude -p`.
// It uses the owner's subscription and leaves one session behind in T3 Code.
//   bun scripts/t3-live-check.ts --project <name in T3 Code> [--turns 8]
// Needs `bun src/main.ts t3 --url <url>` first. Stop `agent` while it runs.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnClaude } from "../src/agent/claude";
import { Coordinator } from "../src/agent/coordinator";
import { flag } from "../src/cli";
import { loadConfig, t3TokenPath } from "../src/config";
import type { AgentToVoice } from "../src/shared/link";
import { openConnector } from "../src/t3/setup";
import { SentenceCollector } from "../src/voice/sentences";

const PROMPTS = [
  "Why would a shop charge a card only after stock is reserved?", "What is an idempotency key for?", "When is a queue better than a direct call?",
  "What does optimistic locking protect against?", "Why keep database migrations small?", "What makes a test flaky?",
  "Why do caches need an expiry?", "What is a dead letter queue?", "When would you denormalise a table?", "What does a circuit breaker do?",
];

/** Watches what a host emits, and times each turn as the voice would hear it. */
class Timer {
  private readonly waits: { on: (m: AgentToVoice) => boolean; done: () => void }[] = [];
  private turn = "";
  private at = 0;
  private collector = new SentenceCollector();
  sentence = 0;
  ok = false;

  emit = (m: AgentToVoice): void => {
    if (m.t === "notice") console.log(`  notice: ${m.text}`);
    if (m.t === "delta" && m.turnId === this.turn && !this.sentence && this.collector.push(m.text).length) this.sentence = performance.now() - this.at;
    if (m.t === "blockEnd" && m.turnId === this.turn && !this.sentence && this.collector.flush().length) this.sentence = performance.now() - this.at;
    if (m.t === "turnEnd" && m.turnId === this.turn) this.ok = m.ok;
    for (const w of [...this.waits]) if (w.on(m)) { this.waits.splice(this.waits.indexOf(w), 1); w.done(); }
  };

  until(on: (m: AgentToVoice) => boolean, ms = 45_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timed out")), ms);
      this.waits.push({ on, done: () => { clearTimeout(t); resolve(); } });
    });
  }

  async ask(host: { turn(id: string, text: string, v: "normal"): void }, id: string, text: string): Promise<number | null> {
    this.turn = id;
    this.collector = new SentenceCollector();
    this.sentence = 0;
    const over = this.until((m) => m.t === "turnEnd" && m.turnId === id);
    this.at = performance.now();
    host.turn(id, text, "normal");
    await over;
    return this.ok && this.sentence ? Math.round(this.sentence) : null;
  }
}

const args = process.argv.slice(2);
const turns = Math.min(Number(flag(args, "turns") ?? 8), PROMPTS.length);
const config = loadConfig();
if (!config.agent.t3) throw new Error("no T3 Code in the config: run `bun src/main.ts t3 --url <url>` first");

const viaT3 = new Timer();
const t3 = openConnector({ t3: config.agent.t3 }, {
  tokenPath: t3TokenPath(), statePath: join(mkdtempSync(join(tmpdir(), "t3-check-")), "state.json"), livePath: "", emit: viaT3.emit,
});
const direct = new Timer();
const claude = new Coordinator({ spawn: spawnClaude, cwd: config.agent.project, model: config.agent.model, effort: config.agent.effort, emit: direct.emit });

const listed = viaT3.until((m) => m.t === "sessions");
t3.start();
t3.resend(); // it speaks only once a voice is there
claude.start();
await listed;
const made = viaT3.until((m) => m.t === "sessions" && m.focus !== null);
void t3.newSession(crypto.randomUUID(), flag(args, "project"), "Claude");
await made;
const model = viaT3.until((m) => m.t === "agent" && m.model === config.agent.model);
t3.settings(config.agent.model, config.agent.effort);
await model;
// the first turn of each starts its process: not what a conversation feels like
await Promise.all([viaT3.ask(t3, "o-0", "Say hello."), direct.ask(claude, "o-0", "Say hello.")]);

const times: { t3: number[]; direct: number[] } = { t3: [], direct: [] };
for (let i = 0; i < turns; i++) {
  // one after the other, taking turns at going first, so neither gets the quieter machine
  const ask = { t3: () => viaT3.ask(t3, `o-${i + 1}`, PROMPTS[i]!), direct: () => direct.ask(claude, `o-${i + 1}`, PROMPTS[i]!) };
  for (const via of i % 2 ? (["direct", "t3"] as const) : (["t3", "direct"] as const)) {
    const ms = await ask[via]();
    if (ms === null) console.log(`  turn ${i + 1} through ${via} failed or said nothing`);
    else times[via].push(ms);
  }
}
const show = (name: string, ms: number[]) => {
  const s = [...ms].sort((a, b) => a - b);
  console.log(`${name.padEnd(18)} n=${s.length}  median ${s[Math.floor(s.length / 2)]} ms  fastest ${s[0]}  slowest ${s.at(-1)}`);
};
console.log(`first sentence ready, ${config.agent.model}, effort ${config.agent.effort}, idle session:`);
show("through T3 Code", times.t3);
show("through claude -p", times.direct);
t3.stop();
claude.stop();
process.exit(0);
