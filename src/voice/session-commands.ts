import type { SessionInfo } from "../shared/link.js";
import type { Phrase } from "../shared/phone.js";
import { fitting, named, numberIn, whole, words, type Sessions } from "./sessions.js";

/** Where a new session goes, in the owner's words or by its exact names. `exact`: nothing that only sounds like them will do. */
export type Place = { project?: string; harness?: string; exact?: boolean };

export type SessionCommand =
  | { do: "list" }
  | { do: "who" }
  /** Focus this session, and send it `then`. */
  | { do: "focus"; id: string; then?: string }
  /** The name fits several. */
  | { do: "choose"; among: SessionInfo[]; then?: string }
  /** The name fits none. */
  | { do: "unknown" }
  | ({ do: "new" } & Place)
  /** The project or harness of a new session fits these: several, or none. `place` is what was said of both. */
  | { do: "which"; kind: "project" | "harness"; names: string[]; place: Place };

/** Whole utterances. */
export const FIXED: ReadonlyMap<string, "list" | "who"> = new Map<string, "list" | "who">([
  ["whats running", "list"], ["list sessions", "list"], ["which sessions", "list"], ["who needs me", "list"],
  ["who am i talking to", "who"], ["which session is this", "who"],
]);
/** What the recogniser makes of "switch" when its first sound is weak. Only a command when a strict name follows. */
const MISHEARD_SWITCH = new Set(["twitch to", "which to", "witch to"]);
/** What the others begin with, before a name or the like. */
const OPENINGS = ["switch to", "talk to", "new session", "tell", "ask", ...MISHEARD_SWITCH].map((o) => o.split(" "));
/** A longer name that nobody has is an instruction: "switch to the staging branch and rerun the tests". */
const MAX_UNKNOWN_NAME = 4;

/** The opening of a session command that these words begin with. */
export const openingOf = (said: readonly string[]): string | undefined =>
  OPENINGS.find((o) => o.every((w, i) => w === said[i]))?.join(" ");

/** What the owner asks of the voice in session mode; null for words that are the agent's. */
export function matchSessionCommand(utterance: string, s: Sessions): SessionCommand | null {
  const said = words(utterance);
  const fixed = FIXED.get(said.join(" "));
  if (fixed) return { do: fixed };
  const verb = openingOf(said);
  if (!verb) return null;
  const name = said.slice(2);
  if (verb === "switch to" || verb === "talk to") {
    return to(s.find(name.join(" "))) ?? (name.length <= MAX_UNKNOWN_NAME ? { do: "unknown" } : null);
  }
  if (MISHEARD_SWITCH.has(verb)) return to(s.strict(name.join(" ")));
  if (verb === "new session") return newSession(name, s);
  return tell(utterance, s);
}

function to(found: SessionInfo[], then?: string): SessionCommand | null {
  if (!found.length) return null;
  const rest = then === undefined ? {} : { then };
  return found.length === 1 ? { do: "focus", id: found[0]!.id, ...rest } : { do: "choose", among: found, ...rest };
}

/** "tell X to Y". A title may hold a "to" of its own, so the longest strict name wins. */
function tell(utterance: string, s: Sessions): SessionCommand | null {
  const rest = /^\W*(?:tell|ask)\s+(.+)$/is.exec(utterance)?.[1];
  if (!rest) return null;
  for (const m of [...rest.matchAll(/\s+to\s+/gi)].reverse()) {
    const then = rest.slice(m.index + m[0].length).trim();
    const c = words(then).length > 0 ? to(s.strict(rest.slice(0, m.index)), then) : null;
    if (c) return c;
  }
  return null;
}

function newSession(said: string[], s: Sessions): SessionCommand | null {
  if (said.length === 0) return { do: "new" };
  const readings = places(said);
  if (readings.length === 0) return null;
  const found = readings.map((place) => resolve(place, s));
  const sure = found.find((c) => c.do === "new");
  if (sure) return sure;
  const known = readings.some((p) => fits(p.project, s.projects).length > 0 || fits(p.harness, s.harnesses).length > 0);
  return known || said.length - 1 <= MAX_UNKNOWN_NAME ? found.at(-1)! : null;
}

const fits = (name: string | undefined, all: readonly string[]): string[] =>
  name === undefined ? [] : whole(name, named(name, all, (n) => n), (n) => n);

/** The names given for a new session, as exact ones, or what to ask about them. */
export function resolve(place: Place, s: Sessions): SessionCommand & { do: "new" | "which" } {
  const find = (name: string | undefined, all: readonly string[]) =>
    !place.exact ? fits(name, all) : name !== undefined && all.includes(name) ? [name] : [];
  const project = find(place.project, s.projects);
  if (place.project !== undefined && project.length !== 1) return { do: "which", kind: "project", names: project, place };
  const harness = find(place.harness, s.harnesses);
  if (place.harness !== undefined && harness.length !== 1) return { do: "which", kind: "harness", names: harness, place };
  return { do: "new", ...(project[0] !== undefined && { project: project[0] }), ...(harness[0] !== undefined && { harness: harness[0] }) };
}

/** What a command of the owner's own stands for when it is no text: by id and by exact names, so what is gone is never guessed. */
export function standsFor(p: Phrase, s: Sessions): SessionCommand {
  if (p.does === "new") return resolve({ project: p.project, harness: p.harness, exact: true }, s);
  const there = s.get(p.session ?? null);
  return there ? { do: "focus", id: there.id } : { do: "unknown" };
}

/** Every way to read "in X", "with Y", "in X with Y" and "with Y in X": a name may hold the other word. */
function places(said: string[]): Place[] {
  const [first, ...rest] = said;
  const [kind, other, word] = first === "in" ? (["project", "harness", "with"] as const) : first === "with" ? (["harness", "project", "in"] as const) : [];
  if (!kind || rest.length === 0) return [];
  const out: Place[] = [{ [kind]: rest.join(" ") }];
  rest.forEach((w, i) => {
    if (w === word && i > 0 && i < rest.length - 1) out.push({ [kind]: rest.slice(0, i).join(" "), [other]: rest.slice(i + 1).join(" ") });
  });
  return out;
}

/** What was just asked about; the next utterance alone may answer it. */
export type Choice = { among: readonly SessionInfo[]; then?: string } | { kind: "project" | "harness"; names: readonly string[]; place: Place };

/** The choice an utterance makes, or null when it is about something else. */
export function choose(utterance: string, c: Choice, s: Sessions): SessionCommand | null {
  if ("kind" in c) {
    const [name, ...more] = fits(utterance, c.names);
    return name !== undefined && !more.length ? resolve({ ...c.place, [c.kind]: name }, s) : null;
  }
  const n = numberIn(utterance);
  const found = n === null ? fitting(utterance, c.among) : c.among.slice(n - 1, n);
  return found.length === 1 ? to([...found], c.then) : null;
}
