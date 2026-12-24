import type { AgentToVoice, SessionInfo } from "../shared/link.js";

const UNITS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
  "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = new Map([["twenty", 20], ["thirty", 30]]);
/** As many as the agent side ever lists. */
const MAX_NUMBER = 30;

/** Said around a name, and never what tells two sessions apart. */
const FILLER = new Set(["the", "a", "an", "my", "session", "please", "on", "in", "project"]);
/** Titles come from sentences and hold these; one of them alone is not a name ("ask me to …"). */
const PRONOUNS = new Set(["i", "me", "you", "it", "this", "that", "him", "her", "them", "they", "us", "we", "everyone", "someone"]);

/** The words of a text: lowercase, no accents or punctuation, number words as digits. */
export function words(text: string): string[] {
  const out: string[] = [];
  let tens = 0;
  for (const w of text.normalize("NFKD").replace(/[\p{M}'’]/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!w) continue;
    const unit = UNITS.indexOf(w);
    if (tens && unit >= 1 && unit <= 9) out[out.length - 1] = String(tens + unit);
    else out.push(String(TENS.get(w) ?? (unit >= 0 ? unit : w)));
    tens = TENS.get(w) ?? 0;
  }
  return out;
}

/** The words of a spoken name that count. */
const nameWords = (name: string): string[] => words(name).filter((w) => !FILLER.has(w));

/** The number a spoken name is ("two", "number two", "2"), or null. */
export function numberIn(name: string): number | null {
  const said = nameWords(name);
  if (said[0] === "number") said.shift();
  const n = said.length === 1 && /^\d+$/.test(said[0]!) ? Number(said[0]) : 0;
  return n >= 1 && n <= MAX_NUMBER ? n : null;
}

/** Whether two words of five letters or more differ by one letter: changed, missing or extra. */
function near(a: string, b: string): boolean {
  if (!/^\p{L}{5,}$/u.test(a) || !/^\p{L}{5,}$/u.test(b) || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [restA, restB] = [a.slice(i), b.slice(i)];
  return restA.slice(1) === restB.slice(1) || restA.slice(1) === restB || restA === restB.slice(1);
}

/**
 * Every entry a spoken name can mean: all its words are among the entry's, give or take a small
 * recognition error. It never ranks them: more than one is for the owner to settle.
 */
export function named<T>(name: string, entries: readonly T[], text: (entry: T) => string): T[] {
  const said = nameWords(name);
  if (said.every((w) => PRONOUNS.has(w))) return [];
  return entries.filter((e) => {
    // "OpenCode" is heard as one word or as two
    const own = [...words(text(e)), ...words(text(e).replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2"))];
    return said.every((w) => own.some((o) => o === w || near(w, o)));
  });
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((w, i) => w === b[i]);
const holds = (all: readonly string[], part: readonly string[]) => all.some((_, i) => same(all.slice(i, i + part.length), part));

/** Of several a name fits, the one it is the whole name of. */
export function whole<T>(name: string, found: T[], label: (entry: T) => string): T[] {
  if (found.length < 2) return found;
  const said = nameWords(name);
  const exact = found.filter((e) => same(said, nameWords(label(e))));
  return exact.length === 1 ? exact : found;
}

/** The sessions a spoken name can mean. */
export const fitting = (name: string, list: readonly SessionInfo[]): SessionInfo[] =>
  whole(name, named(name, list, (s) => `${s.title} ${s.project} ${s.harness}`), (s) => s.title);

/** The voice's mirror of the sessions on the agent side, and what a spoken name or number means in it. */
export class Sessions {
  list: readonly SessionInfo[] = [];
  focus: string | null = null;
  projects: readonly string[] = [];
  harnesses: readonly string[] = [];
  /** ids, in the order of the last list spoken */
  private spoken: string[] = [];

  update(m: Extract<AgentToVoice, { t: "sessions" }>): void {
    this.list = m.sessions;
    this.focus = m.focus;
    this.projects = m.projects;
    this.harnesses = m.harnesses;
  }

  get(id: string | null): SessionInfo | undefined {
    return this.list.find((s) => s.id === id);
  }

  get focused(): SessionInfo | undefined {
    return this.get(this.focus);
  }

  /** This list is being spoken: numbers mean its entries until the next one. */
  listed(list: readonly SessionInfo[]): void {
    this.spoken = list.map((s) => s.id);
  }

  find(name: string): SessionInfo[] {
    const n = numberIn(name);
    return n === null ? fitting(name, this.list) : this.numbered(n);
  }

  /**
   * A name inside words that may as well be an instruction: the whole title, two of its words or more in a row,
   * one before "session", or "number two". Nothing misheard is forgiven, and a project or harness is no name here.
   */
  strict(name: string): SessionInfo[] {
    const all = words(name);
    const n = numberIn(name);
    if (n !== null) return all.includes("number") ? this.numbered(n) : [];
    const said = nameWords(name);
    if (said.every((w) => PRONOUNS.has(w))) return [];
    const session = all.filter((w) => w !== "please").at(-1) === "session";
    const found = this.list.filter((s) => {
      const title = nameWords(s.title);
      return same(title, said) || ((said.length > 1 || session) && holds(title, said));
    });
    return whole(name, found, (s) => s.title);
  }

  private numbered(n: number): SessionInfo[] {
    const s = this.get(this.spoken[n - 1] ?? null);
    return s ? [s] : [];
  }
}
