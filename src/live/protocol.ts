// What a bridge inside a harness and the agent side say to each other, over loopback HTTP.
// `plugins/talkative/bridge/core.ts` holds the bridge's end and imports nothing from here: a plugin is
// installed on its own. `test/live/bridge.test.ts` runs the two against each other.
import { MODES, type Mode } from "../shared/link";
import { badField, type FieldSpec } from "../shared/validate";

export const LIVE_VERSION = 1;
/** The longest a poll for commands is held open. */
export const POLL_MS = 25_000;
export const MAX_BATCH_BYTES = 1_048_576;

const PREFIX = "live-";
/** Whether this session is one in a terminal, not T3 Code's. */
export const isLive = (id: string): boolean => id.startsWith(PREFIX);
/** The harness in a session's id: `codex`. */
export const harnessIn = (id: string): string => id.slice(PREFIX.length).split("-")[0]!;

export const STEPS = ["run", "edit", "read", "find", "search", "other"] as const;
/** What a tool does, whatever its harness calls it. */
export type Step = (typeof STEPS)[number];

/** A session as its bridge describes it, with every batch. */
export interface LiveSession {
  /** `live-<harness>-<the harness's own id>` */
  id: string;
  /** As the owner says it: `Claude`, `Codex`. */
  harness: string;
  title: string;
  cwd: string;
  model?: string;
  mode?: Mode;
  /** A process that lives as long as the session, for a bridge that is not always there to poll. */
  pid?: number;
}

export type LiveEvent =
  /** The agent began to work. `by`: the ids of the words sent from here that it began with. */
  | { t: "turn"; turn: string; by?: string[] }
  /** Words sent from here entered the running turn. */
  | { t: "took"; id: string; turn: string }
  /** Words sent from here will never reach the agent: refused, or taken back by a stop (no `why`). */
  | { t: "unsaid"; id: string; why?: string }
  /** `add` belongs at character `at` of the message, so that a repeat changes nothing. */
  | { t: "text"; turn: string; msg: string; at: number; add: string; done?: boolean }
  | { t: "tool"; turn: string; id: string; phase: "start" | "end"; step: Step; what: string }
  | { t: "done"; turn: string; how: "ok" | "stopped" | "failed"; error?: string }
  /** All the work it left in the background, each time that changes. */
  | { t: "background"; jobs: { id: string; label: string }[] }
  | { t: "approval"; id: string; step: Step; what: string; detail?: string }
  | { t: "question"; id: string; questions: { id: string; text: string; options: string[] }[] }
  /** It waits for something only the terminal can give. `over` ends it. */
  | { t: "desk"; id: string }
  /** An approval or a question is over. `allow`: how it was answered, if anyone knows. */
  | { t: "over"; id: string; allow?: boolean }
  /** Nothing waits at the desk any more: what Claude Code's hook asked there (`claude.ts`) was answered. */
  | { t: "settled" }
  /** The session ended. */
  | { t: "bye" };

export type LiveCommand =
  | { t: "say"; id: string; text: string }
  /**
   * End this turn, and take back all words that have not entered one. `keep`: it is a stop from before, sent again by
   * itself now that its turn is known, and the words that wait were said after it.
   */
  | { t: "stop"; turn: string; keep?: boolean }
  | { t: "decide"; id: string; allow: boolean }
  /** By the question's id. */
  | { t: "answer"; id: string; answers: Record<string, string> };

/** `boot` names one run of a bridge; `n` counts its batches from 1. */
export interface Batch { v: number; boot: string; n: number; session: LiveSession; events: LiveEvent[] }

const EVENTS: Record<LiveEvent["t"], FieldSpec> = {
  turn: { turn: "string", "by?": "string[]" },
  took: { id: "string", turn: "string" },
  unsaid: { id: "string", "why?": "string" },
  text: { turn: "string", msg: "string", at: "number", add: "string", "done?": "boolean" },
  tool: { turn: "string", id: "string", phase: ["start", "end"], step: STEPS, what: "string" },
  done: { turn: "string", how: ["ok", "stopped", "failed"], "error?": "string" },
  background: { jobs: { each: { id: "string", label: "string" } } },
  approval: { id: "string", step: STEPS, what: "string", "detail?": "string" },
  question: { id: "string", questions: { each: { id: "string", text: "string", options: "string[]" } } },
  desk: { id: "string" },
  over: { id: "string", "allow?": "boolean" },
  settled: {},
  bye: {},
};
const SESSION: FieldSpec = { id: "string", harness: "string", title: "string", cwd: "string", "model?": "string", "mode?": MODES, "pid?": "number" };
const BATCH: FieldSpec = { v: "number", boot: "string", n: "number" };

export class LiveError extends Error {}

/** Null for an event of a kind we do not know: a newer bridge may have more to say. Throws when one we know is wrong. */
function toEvent(w: any): LiveEvent | null {
  const spec = typeof w?.t === "string" && Object.hasOwn(EVENTS, w.t) ? EVENTS[w.t as LiveEvent["t"]] : undefined;
  if (!spec) return null;
  const bad = badField(w, spec);
  if (bad) throw new LiveError(`${w.t}: ${bad}`);
  return w;
}

export function toBatch(text: string): Batch {
  let w: any;
  try { w = JSON.parse(text); } catch { throw new LiveError("malformed JSON"); }
  const bad = badField(w, BATCH) ?? badField(w.session, SESSION);
  if (bad) throw new LiveError(bad);
  if (w.v !== LIVE_VERSION) throw new LiveError(`version ${w.v}, this agent side speaks ${LIVE_VERSION}`);
  if (!/^live-[A-Za-z0-9._-]{1,150}$/.test(w.session.id)) throw new LiveError("bad session id");
  if (!Array.isArray(w.events)) throw new LiveError("missing field events");
  return { v: w.v, boot: w.boot, n: w.n, session: w.session, events: w.events.map(toEvent).filter((e: LiveEvent | null) => e !== null) };
}
