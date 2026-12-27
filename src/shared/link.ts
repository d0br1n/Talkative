import { parseMessage, type FieldSpec } from "./validate";

export const LINK_VERSION = 2;

export type Verbosity = "brief" | "normal" | "full";
export type Effort = "default" | "low" | "medium" | "high";

/** What an agent does before it acts: `ask` the owner, `auto` lets its harness judge each action, `full` never asks. */
export const MODES = ["ask", "auto", "full"] as const;
export type Mode = (typeof MODES)[number];
/** The ones the app offers. Full access is only ever given in T3 Code. */
export const MODE_CHOICES = ["ask", "auto"] as const;
export type ModeChoice = (typeof MODE_CHOICES)[number];

export const SESSION_STATES = ["needsApproval", "needsAnswer", "working", "failed", "idle"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** One agent session the owner can talk to (T3 Code backend). */
export interface SessionInfo {
  id: string;
  title: string;
  project: string;
  /** The harness as the owner knows it: `Claude`, `Codex`. */
  harness: string;
  state: SessionState;
  /** The owner has talked to it: its finishing is announced. */
  followed: boolean;
}

/** A harness on the agent side's computer, and how its sessions in terminals are linked. */
export interface HarnessInfo {
  /** As in the ids of its sessions: `codex`. */
  id: string;
  name: string;
  /** Off: its sessions are not listed. */
  on: boolean;
  /** How many of its sessions are open and linked now. */
  sessions: number;
  /** What is still missing before one can be, in words for the owner. */
  step?: string;
}

/** One harness switched on or off. */
export interface HarnessSwitch { id: string; on: boolean }

export type AgentToVoice =
  | { t: "hello"; version: number; secret: string }
  /**
   * `model` and `effort` are the ones the agent host runs with: the voice adopts them (the agent is the source of truth).
   * `mode` is the focused session's; `nextMode` the one the owner chose, while the agent has to finish first.
   */
  | {
      t: "agent"; state: "starting" | "ready" | "restarting" | "crashed" | "unreachable" | "refused" | "unsupported"; detail?: string;
      model?: string; effort?: Effort; mode?: Mode; nextMode?: ModeChoice; backend?: "claude" | "t3";
    }
  /**
   * Every session, best first, and the focused one. Sent on every welcome and on every change. `waiting`: the ids
   * of every approval and question still open; one the voice has that is not among them is over.
   */
  | { t: "sessions"; sessions: SessionInfo[]; focus: string | null; projects: string[]; harnesses: string[]; waiting?: string[] }
  /** The agent side has the owner's words of this turn, or the settings with this id. Only with sessions. */
  | { t: "got"; turnId: string }
  /** `session` is the session's id. */
  | { t: "turnStart"; turnId: string; origin: "owner" | "agent"; session?: string }
  | { t: "blockStart"; turnId: string; block: number }
  | { t: "delta"; turnId: string; block: number; text: string }
  | { t: "blockEnd"; turnId: string; block: number }
  /** `summary` is one line that names the tool, like an approval's: `Bash: git push origin main`. */
  | { t: "tool"; turnId: string; phase: "start" | "end"; name: string; summary: string }
  | { t: "job"; phase: "start" | "end"; id: string; label: string; summary?: string }
  /** `refused`: the owner's words were not sent anywhere. */
  | { t: "turnEnd"; turnId: string; ok: boolean; error?: string; refused?: boolean }
  /** `summary` is one line, e.g. `Bash: git push origin main`; `detail` is what the tool gets, or a short form of it, at most 4,000 characters. */
  /** `session` is the session's title. `waits`: it has no deadline, and is never denied by a timeout. */
  | { t: "approval"; id: string; tool: string; summary: string; detail: string; session?: string; waits?: boolean }
  | { t: "approvalDone"; id: string; allow: boolean; by: "owner" | "timeout" }
  /** The agent of session `session` (an id) asks the owner; their next turn to it is the answer. */
  | { t: "question"; id: string; session: string; text: string; options: string[] }
  | { t: "questionDone"; id: string }
  /** A followed session that is not focused ended its work. `text` is its last message, unfiltered. It is sent until the voice has it: `id` tells a repeat. */
  | { t: "sessionEvent"; id: string; session: string; kind: "finished" | "failed"; text: string }
  /** One line for the owner, spoken and shown. `refused`: the id of the `newSession` that cannot be made, and why. */
  | { t: "notice"; text: string; refused?: string }
  /**
   * What the owner can set on this side, as it is in force. Sent on every welcome and on every change. An agent side
   * from before it never sends it, and a voice from before it drops it.
   * `id`: the last `setup` that was asked for, also after the restart it caused; `error`: why that was not done.
   * `note`: what the owner should know about `terminals`; `fixed`: it cannot be switched now.
   */
  | { t: "setup"; terminals: boolean; harnesses: HarnessInfo[]; note?: string; fixed?: boolean; id?: string; error?: string };

export type VoiceToAgent =
  | { t: "welcome"; version: number }
  /**
   * `session`: the one the owner was talking to when they started to speak. The agent refuses the turn if it is
   * not the focused one. `question`: the one they had been asked by then; only then are the words its answer.
   */
  | { t: "turn"; turnId: string; text: string; verbosity: Verbosity; session?: string; question?: string }
  | { t: "interrupt" }
  | { t: "newConversation" }
  /** `mode` only ever comes from a tap in the app: nothing spoken changes what an agent may do. `id`: answer with `got`. */
  | { t: "settings"; model?: string; effort?: Effort; mode?: ModeChoice; id?: string }
  | { t: "decide"; id: string; allow: boolean }
  | { t: "focus"; id: string }
  /**
   * Focus a session that starts with the next turn. What is missing comes from the focused session. The voice
   * makes up its `id`, a UUID: only a focus on that id confirms it, and only a notice that names it refuses it.
   */
  | { t: "newSession"; id: string; project?: string; harness?: string }
  /** Look which harnesses are ready now: the owner is about to choose one. When that changed, a `sessions` says so. */
  | { t: "harnesses" }
  /** The voice has it whole: `<turnId>/<block>` or `event/<id>`. What it does not have when the link drops is sent again. */
  | { t: "got"; what: string }
  /** Set this on the agent side. It saves it in its own config, applies it, and answers with a `setup` of this id. */
  | { t: "setup"; id: string; terminals?: boolean; harnesses?: HarnessSwitch[] };

export class LinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkError";
  }
}

const VERBOSITY = ["brief", "normal", "full"] as const;
const EFFORT = ["default", "low", "medium", "high"] as const;

/** Shared with the phone codec. */
export const SESSION: FieldSpec = {
  id: "string", title: "string", project: "string", harness: "string", state: SESSION_STATES, followed: "boolean",
};

export const HARNESS: FieldSpec = { id: "string", name: "string", on: "boolean", sessions: "number", "step?": "string" };
export const HARNESS_SWITCH: FieldSpec = { id: "string", on: "boolean" };

const AGENT_TO_VOICE: Record<AgentToVoice["t"], FieldSpec> = {
  hello: { version: "number", secret: "string" },
  agent: {
    state: ["starting", "ready", "restarting", "crashed", "unreachable", "refused", "unsupported"],
    "detail?": "string", "model?": "string", "effort?": EFFORT, "mode?": MODES, "nextMode?": MODE_CHOICES, "backend?": ["claude", "t3"],
  },
  sessions: { sessions: { each: SESSION }, focus: "string?", projects: "string[]", harnesses: "string[]", "waiting?": "string[]" },
  got: { turnId: "string" },
  turnStart: { turnId: "string", origin: ["owner", "agent"], "session?": "string" },
  blockStart: { turnId: "string", block: "number" },
  delta: { turnId: "string", block: "number", text: "string" },
  blockEnd: { turnId: "string", block: "number" },
  tool: { turnId: "string", phase: ["start", "end"], name: "string", summary: "string" },
  job: { phase: ["start", "end"], id: "string", label: "string", "summary?": "string" },
  turnEnd: { turnId: "string", ok: "boolean", "error?": "string", "refused?": "boolean" },
  approval: { id: "string", tool: "string", summary: "string", detail: "string", "session?": "string", "waits?": "boolean" },
  approvalDone: { id: "string", allow: "boolean", by: ["owner", "timeout"] },
  question: { id: "string", session: "string", text: "string", options: "string[]" },
  questionDone: { id: "string" },
  sessionEvent: { id: "string", session: "string", kind: ["finished", "failed"], text: "string" },
  notice: { text: "string", "refused?": "string" },
  setup: { terminals: "boolean", harnesses: { each: HARNESS }, "note?": "string", "fixed?": "boolean", "id?": "string", "error?": "string" },
};

const VOICE_TO_AGENT: Record<VoiceToAgent["t"], FieldSpec> = {
  welcome: { version: "number" },
  turn: { turnId: "string", text: "string", verbosity: VERBOSITY, "session?": "string", "question?": "string" },
  interrupt: {},
  newConversation: {},
  settings: { "model?": "string", "effort?": EFFORT, "mode?": MODE_CHOICES, "id?": "string" },
  decide: { id: "string", allow: "boolean" },
  focus: { id: "string" },
  newSession: { id: "string", "project?": "string", "harness?": "string" },
  harnesses: {},
  got: { what: "string" },
  setup: { id: "string", "terminals?": "boolean", "harnesses?": { each: HARNESS_SWITCH } },
};

const fail = (msg: string): never => {
  throw new LinkError(msg);
};

export function encodeLink(m: AgentToVoice | VoiceToAgent): string {
  return JSON.stringify(m);
}

export function decodeAgentToVoice(s: string): AgentToVoice {
  return parseMessage<AgentToVoice>(s, AGENT_TO_VOICE, fail);
}

export function decodeVoiceToAgent(s: string): VoiceToAgent {
  return parseMessage<VoiceToAgent>(s, VOICE_TO_AGENT, fail);
}
