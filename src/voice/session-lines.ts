import { LINES } from "./lines.js";
import type { SessionInfo, SessionState } from "../shared/link.js";
import { SentenceCollector } from "./sentences.js";
import { isCodeToken, speakable } from "./speakable.js";

/** What the voice says about sessions. Titles and messages are other people's text: only their plain words are said. */

const MAX_TITLE_WORDS = 8;
/** A longer list is not listened to. */
const MAX_LISTED = 5;
const NUMBERS = ["One", "Two", "Three", "Four", "Five"];
const DOING: Record<SessionState, string> = {
  needsApproval: ", needs your approval", needsAnswer: ", has a question", working: ", working", failed: ", failed", idle: "",
};

/** The text without markdown's marks. The words of links and inline code stay. */
export function unmarked(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ")
    .replace(/^\s*([-+*]|\d+\.)\s+/gm, "")
    .replace(/[*_#>|~`\p{C}]+/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?])/g, "$1")
    .trim();
}

/** What may be said of a name: no markdown, code or paths, and not all of a long one. Empty when nothing is left. */
function sayable(name: string): string {
  const prose = name
    .replace(/(```|~~~)[\s\S]*?(\1|$)/g, " ")
    // code that a cut-off title never closes, too
    .replace(/`[^`]*(`|$)/g, " ")
    .split(/\s+/)
    .filter((t) => !isCodeToken(t))
    .join(" ");
  const said = unmarked(prose).split(" ").slice(0, MAX_TITLE_WORDS).join(" ").replace(/[\s.,;:!?…-]+$/, "");
  return /[\p{L}\p{N}]/u.test(said) ? said : "";
}

export const spokenTitle = (title: string): string => sayable(title) || "an untitled session";

/** ", on Claude": nothing when there is no name to say. */
const part = (word: string, name: string) => (sayable(name) ? `, ${word} ${sayable(name)}` : "");
const named = (s: SessionInfo) => `${spokenTitle(s.title)}${part("on", s.harness)}`;

/** `isNew`: nothing was said to it yet, so its title says nothing either. */
export function talkingTo(s: SessionInfo | undefined, isNew = false): string {
  if (!s) return "You're talking to an untitled session.";
  if (isNew) return `You're talking to a new session${part("on", s.harness)}${part("in", s.project)}.`;
  const doing = s.state === "working" ? " It's working." : s.state === "needsApproval" ? " It needs your approval." : "";
  return `You're talking to ${named(s)}.${doing}`;
}

/** One line per session, numbered, then how many were left out. */
export function listLines(list: readonly SessionInfo[]): string[] {
  const lines = list.slice(0, MAX_LISTED).map((s, i) => `${NUMBERS[i]}: ${named(s)}${part("in", s.project)}${DOING[s.state]}.`);
  if (list.length > MAX_LISTED) lines.push(`And ${list.length - MAX_LISTED} more.`);
  return lines;
}

export const goneLine = (s: SessionInfo) => `${spokenTitle(s.title)} is gone from the list.`;
export const approvalLine = (title: string) => `${spokenTitle(title)} needs your approval on your phone.`;
export const questionLine = (s: SessionInfo | undefined) => `${s ? spokenTitle(s.title) : "A session"} has a question.`;

export function eventLine(s: SessionInfo | undefined, kind: "finished" | "failed", text: string): string {
  const line = `${s ? spokenTitle(s.title) : "A session"} ${kind === "failed" ? "failed" : "is done"}.`;
  const first = firstSentence(text);
  return first ? `${line} ${first}` : line;
}

/** Of the news that came while the phone was away, what is not read out. */
export const olderLine = (n: number) => `You missed ${n} older ${n === 1 ? "update" : "updates"}. Here are the newest.`;

/** What an agent said that is still at work. */
export function saidLine(s: SessionInfo, text: string): string {
  return `${spokenTitle(s.title)} says: ${firstSentence(text) || "it's on your phone."}`;
}

/** Longer reasons are for the screen. */
const REASON_CAP = 120;

export function failedLine(error = ""): string {
  const why = firstSentence(error);
  return why && why.length <= REASON_CAP ? `It failed: ${why}` : LINES.turnFailed;
}

/** The first sentence that is prose. What speakable leaves out is on no screen here, so it is passed over. */
function firstSentence(text: string): string {
  const c = new SentenceCollector();
  for (const unit of [...c.push(text), ...c.flush()]) {
    const { speak, removed } = speakable(unit);
    if (speak && removed === 0) return unmarked(speak);
  }
  return "";
}

export function questionText(text: string, options: readonly string[]): string {
  if (options.length === 0) return text;
  const names = options.map(unmarked);
  return `${text}\n\n${names.length === 1 ? "The option is" : "The options are"} ${series(names, "or")}.`;
}

/** "A", "A, or B", "A, B, or C". */
function series(names: readonly string[], word: "and" | "or"): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")}, ${word} ${names.at(-1)}`;
}

/**
 * The project or harness of a new session: the ones the name fits, or, when it fits none, the ones there are. `gone`:
 * the owner did not say its name, a command of theirs has it.
 */
export function whichLine(kind: "project" | "harness", fits: readonly string[], all: readonly string[], gone = ""): string {
  const said = (names: readonly string[]) => names.slice(0, MAX_LISTED).map(sayable).filter(Boolean);
  if (fits.length) return `Which ${kind}: ${series(said(fits), "or")}?`;
  const known = said(all);
  return `${sayable(gone) ? `${sayable(gone)} isn't available now.` : `I don't know that ${kind}.`}${known.length ? ` I know ${series(known, "and")}.` : ""}`;
}
