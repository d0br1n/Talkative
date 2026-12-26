import {
  HARNESS, HARNESS_SWITCH, MODE_CHOICES, MODES, SESSION,
  type Effort, type HarnessInfo, type HarnessSwitch, type Mode, type ModeChoice, type SessionInfo, type Verbosity,
} from "./link";
import { parseMessage, type FieldSpec } from "./validate";

/**
 * 2 adds `sessions`, `focus` and approvals without a deadline. 3 adds `setup`, both ways, and what a relay needs:
 * `move` and `token`. The voice still serves a phone that says 1 or 2.
 */
export const PHONE_PROTOCOL = 3;
/** Largest data-channel message we will send, from sidetone. */
export const MAX_PHONE_MESSAGE_BYTES = 60000;

export const PHONE_MODELS = ["haiku", "sonnet", "opus"] as const;
export type PhoneModel = (typeof PHONE_MODELS)[number];
const VERBOSITY = ["brief", "normal", "full"] as const;
const EFFORT = ["default", "low", "medium", "high"] as const;
const COMMANDS = ["stop", "new conversation", "quiet"] as const;

/** How the phone reaches this computer. `local`: it does not, only programs on this computer do. */
export const CONNECTIONS = ["tailscale", "relay", "network", "local"] as const;
export type Connection = (typeof CONNECTIONS)[number];

/** The ways the phone can choose between. */
export const WAYS = ["tailscale", "relay"] as const;
export type Way = (typeof WAYS)[number];
/**
 * One that is not in use. `ready`: choosing it is enough. When not, `text` says why, and a relay can still be chosen
 * by sending its address, key and secret along.
 */
export interface WayInfo { id: Way; ready: boolean; text?: string }

/** What a note of `setup` is about. */
export const SETUP_ITEMS = ["voice", "speech", "terminals", "connection", "unpair"] as const;
export type SetupItem = (typeof SETUP_ITEMS)[number];
/** `locked`: it cannot be changed from the phone now, and `text` says why. */
export interface SetupNote { what: SetupItem; text: string; locked: boolean }
/** One of several to choose from. */
export interface Engine { id: string; name: string }

/** What one of the owner's own voice commands does: words for the agent, a new session, or another session. */
export const PHRASE_KINDS = ["say", "new", "switch"] as const;
export type PhraseKind = (typeof PHRASE_KINDS)[number];
/** One of the owner's own voice commands: words that stand for something else when nothing more is said. */
export interface Phrase {
  /** A UUID that the phone made up: saving the same one again replaces it. */
  id: string;
  /** As the owner wrote it. */
  phrase: string;
  /** What the speech recognition made of it when the owner said it, where that was something else. */
  heard: string[];
  does: PhraseKind;
  /** `say`: what the agent gets. */
  text?: string;
  /** `new`: exact names. What is missing comes from the focused session. */
  project?: string;
  harness?: string;
  /** `switch`: the session's id, and its title when it was chosen. */
  session?: string;
  title?: string;
}
/** What can be said without setting it up, and what that does, in words for the owner. */
export interface BuiltInPhrase { phrase: string; does: string }

export type ToPhone =
  | { t: "heard"; text: string }
  /** The words of the last `heard` are a command of the owner's own, and stand for this: the agent gets it instead. */
  | { t: "meant"; text: string }
  | { t: "blockStart" | "blockEnd"; turnId: string; block: number }
  | { t: "delta"; turnId: string; block: number; text: string }
  | { t: "sentence"; turnId: string; index: number; text: string }
  /** `turnId: "voice"` marks one of the voice's own system lines, not an agent turn. */
  | { t: "speaking"; turnId: string; index: number }
  | { t: "narration"; text: string }
  | { t: "status"; agent: "ready" | "restarting" | "down"; thinking: boolean; jobs: number; audio: boolean }
  | { t: "error"; text: string }
  /**
   * The settings in force, sent on join and after every phone `settings`. Without `mode` there is none to choose.
   * `nextMode`: the owner's choice, in force once the agent has finished what it is doing.
   */
  | { t: "settings"; verbosity: Verbosity; model: string; effort: Effort; mode?: Mode; nextMode?: ModeChoice }
  /** `expiresAt` is epoch milliseconds; without it the approval waits until it is answered. `session` is its session's title. */
  | { t: "approval"; id: string; tool: string; summary: string; detail: string; expiresAt?: number; session?: string }
  | { t: "approvalDone"; id: string; allow: boolean; by: "owner" | "timeout" }
  /**
   * Protocol 2: every session and the focused one. Never sent in the single-Claude mode.
   * `projects` and `harnesses`: what a `newSession` can name, now. A voice from before it does not send them, and
   * an app from before it takes no notice.
   */
  | { t: "sessions"; sessions: SessionInfo[]; focus: string | null; projects?: string[]; harnesses?: string[] }
  /**
   * Protocol 3: the computer's own settings, always the ones in force. Sent after `hello`, when one changes, and as
   * the answer to a `setup` from the phone: then `id` is that one's, and `error` says why it was not done, or not all.
   * Without `terminals` it is not known now, and a note says why. `newer`: the version on this computer that runs
   * after the next restart.
   */
  | {
      t: "setup"; id?: string; error?: string;
      voice: string; voices: Engine[]; speech: string; speeches: Engine[];
      terminals?: boolean; harnesses: HarnessInfo[];
      connection: Connection; ways?: WayInfo[]; version: string; newer?: string; notes: SetupNote[];
    }
  /**
   * Protocol 3: join this room as well, by the other way. It follows a `setup` of this `id` that asks for it. The
   * computer stays where it is until the phone has come there and said hello, and for a minute at most. Then the
   * `setup` with this `id` follows: on the new way, or with an `error` on the old one, which then stays the one in use.
   * `key`: the pair key for a relay, 32 bytes in base64. It takes the place of the one before.
   */
  | { t: "move"; id: string; to: Way; address: string; room: string; token: string; key?: string }
  /** Protocol 3, by a relay only: use this room token from now on. The one in use lapses 30 days after it was made. */
  | { t: "token"; token: string }
  /**
   * Every voice command there is now. Sent after `hello`, when they change, and as the answer to a `savePhrase` or
   * `dropPhrase`: then `request` is that one's, and `error` says why nothing was changed. A voice from before it never
   * sends it, and an app from before it drops it.
   */
  | { t: "phrases"; own: Phrase[]; builtIn: BuiltInPhrase[]; request?: string; error?: string }
  /**
   * What was heard after the `listen` of this `phrase`; empty when it was no words. `fits`: the command would run by it
   * as it is. `problem`: why these words cannot be one.
   */
  | { t: "listened"; phrase: string; text: string; fits: boolean; problem?: string };

export type FromPhone =
  | { t: "hello"; protocol: number }
  | { t: "mic"; on: boolean }
  | { t: "audio"; on: boolean }
  /** A typed turn, used by the fake phone and tests. */
  | { t: "said"; text: string }
  | { t: "decide"; id: string; allow: boolean }
  | { t: "settings"; verbosity?: Verbosity; model?: PhoneModel; effort?: Effort; mode?: ModeChoice }
  | { t: "command"; name: (typeof COMMANDS)[number] }
  | { t: "log"; level: "info" | "error"; text: string }
  | { t: "focus"; id: string }
  /**
   * Go on in a new session: it starts with the owner's next words. Only for a voice whose `sessions` said what it can
   * name, and by exactly those names. What is missing comes from the focused session.
   */
  | { t: "newSession"; project?: string; harness?: string }
  /** The owner is about to choose one: look which harnesses are ready now. When that changed, a `sessions` says so. */
  | { t: "harnesses" }
  /**
   * Keep this voice command, new or changed, and answer with a `phrases` of this `request`. Only for a voice that sent
   * `phrases`, like the two below.
   */
  | ({ t: "savePhrase"; request: string } & Phrase)
  | { t: "dropPhrase"; request: string; id: string }
  /**
   * The owner tries out a phrase: what they say next goes to the phone as `listened`, and to no agent. `id` is the
   * command being changed. Without `phrase` they no longer do.
   */
  | { t: "listen"; phrase?: string; id?: string }
  /**
   * Protocol 3: change what is named, and answer with a `setup` of this `id`, also when nothing is. The answer comes
   * once it is in force, which can take a minute. Whatever else it holds, and is not in `SETUP_CHANGE`, refuses all of it.
   */
  | ({ t: "setup"; id: string } & SetupChange);

export interface SetupChange {
  voice?: string;
  speech?: string;
  /** Sessions in terminals. */
  terminals?: boolean;
  harnesses?: HarnessSwitch[];
  /** The other way to reach this computer. Nothing else may come with it, except these for a relay: all three or none. */
  connection?: Way;
  relayAddress?: string;
  relayKey?: string;
  relaySecret?: string;
  /** Forget this phone. Nothing else may come with it. */
  unpair?: boolean;
}

/** All that a phone may set on the computer. Never: addresses to listen on, a stored secret, installing, full access. */
export const SETUP_CHANGE: FieldSpec = {
  "voice?": "string", "speech?": "string", "terminals?": "boolean", "harnesses?": { each: HARNESS_SWITCH }, "unpair?": "boolean",
  "connection?": WAYS, "relayAddress?": "string", "relayKey?": "string", "relaySecret?": "string",
};

export class PhoneProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhoneProtocolError";
  }
}

const ENGINE: FieldSpec = { id: "string", name: "string" };

export const PHRASE: FieldSpec = {
  id: "string", phrase: "string", heard: "string[]", does: PHRASE_KINDS, "text?": "string", "project?": "string", "harness?": "string",
  "session?": "string", "title?": "string",
};

const TO_PHONE: Record<string, FieldSpec> = {
  heard: { text: "string" },
  meant: { text: "string" },
  blockStart: { turnId: "string", block: "number" },
  blockEnd: { turnId: "string", block: "number" },
  delta: { turnId: "string", block: "number", text: "string" },
  sentence: { turnId: "string", index: "number", text: "string" },
  speaking: { turnId: "string", index: "number" },
  narration: { text: "string" },
  status: { agent: ["ready", "restarting", "down"], thinking: "boolean", jobs: "number", audio: "boolean" },
  error: { text: "string" },
  settings: { verbosity: VERBOSITY, model: "string", effort: EFFORT, "mode?": MODES, "nextMode?": MODE_CHOICES },
  approval: { id: "string", tool: "string", summary: "string", detail: "string", "expiresAt?": "number", "session?": "string" },
  approvalDone: { id: "string", allow: "boolean", by: ["owner", "timeout"] },
  sessions: { sessions: { each: SESSION }, focus: "string?", "projects?": "string[]", "harnesses?": "string[]" },
  setup: {
    "id?": "string", "error?": "string", voice: "string", voices: { each: ENGINE }, speech: "string", speeches: { each: ENGINE },
    "terminals?": "boolean", harnesses: { each: HARNESS }, connection: CONNECTIONS, "ways?": { each: { id: WAYS, ready: "boolean", "text?": "string" } }, version: "string", "newer?": "string",
    notes: { each: { what: SETUP_ITEMS, text: "string", locked: "boolean" } },
  },
  move: { id: "string", to: WAYS, address: "string", room: "string", token: "string", "key?": "string" },
  token: { token: "string" },
  phrases: { own: { each: PHRASE }, builtIn: { each: { phrase: "string", does: "string" } }, "request?": "string", "error?": "string" },
  listened: { phrase: "string", text: "string", fits: "boolean", "problem?": "string" },
};

const FROM_PHONE: Record<FromPhone["t"], FieldSpec> = {
  hello: { protocol: "number" },
  mic: { on: "boolean" },
  audio: { on: "boolean" },
  said: { text: "string" },
  decide: { id: "string", allow: "boolean" },
  settings: { "verbosity?": VERBOSITY, "model?": PHONE_MODELS, "effort?": EFFORT, "mode?": MODE_CHOICES },
  command: { name: COMMANDS },
  log: { level: ["info", "error"], text: "string" },
  focus: { id: "string" },
  newSession: { "project?": "string", "harness?": "string" },
  harnesses: {},
  listen: { "phrase?": "string", "id?": "string" },
  // the rest is checked where it is done, which can say no: a message dropped here is never answered
  savePhrase: { request: "string" },
  dropPhrase: { request: "string" },
  setup: { id: "string" },
};

const fail = (msg: string): never => {
  throw new PhoneProtocolError(msg);
};

/** A string cut through an emoji ends in half of it, and Swift drops a whole message that has one. */
const wellFormed = (_key: string, v: unknown): unknown => (typeof v === "string" ? v.toWellFormed() : v);

export function encodePhone(m: ToPhone | FromPhone): string {
  const s = JSON.stringify(m, wellFormed);
  if (new TextEncoder().encode(s).length > MAX_PHONE_MESSAGE_BYTES) {
    throw new PhoneProtocolError(`message exceeds ${MAX_PHONE_MESSAGE_BYTES} bytes`);
  }
  return s;
}

export function decodeToPhone(s: string): ToPhone {
  return parseMessage<ToPhone>(s, TO_PHONE, fail);
}

export function decodeFromPhone(s: string): FromPhone {
  return parseMessage<FromPhone>(s, FROM_PHONE, fail);
}
