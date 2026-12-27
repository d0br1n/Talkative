// The owner's own voice commands: words that, said alone, stand for something else. Which there are, whether what
// was heard is one, and why some words cannot be one. They come from the phone, and have a file of their own.
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { homeDir, writeSecretFile } from "../config";
import type { SessionInfo } from "../shared/link";
import { PHRASE, type BuiltInPhrase, type Phrase, type ToPhone } from "../shared/phone";
import { badField } from "../shared/validate";
import { COMMANDS, matchCommand, MISHEARD_STOP } from "./commands";
import { FIXED, openingOf } from "./session-commands";
import { words } from "./sessions";

const MAX_WORDS = 8;
const MAX_LENGTH = 60;
const MAX_HEARD = 5;
const MAX_TEXT = 2_000;
const MAX_PHRASES = 50;
/** One message to the phone carries them all, with what is built in, and may be 60,000. */
const MAX_BYTES = 45_000;

const quoted = (text: string): string => `“${text.replace(/[\s.,;:!?…]+$/, "")}”`;

/** Why a command was not kept, or why words cannot be one, for the owner. */
export const SAYS = {
  notUnderstood: "This computer didn't understand that. Nothing was changed.",
  notSaved: "That couldn't be saved on this computer. Its log says why.",
  noWords: "A command needs at least one word.",
  tooLong: `A command can have ${MAX_WORDS} words and ${MAX_LENGTH} characters at most.`,
  builtIn: (text: string) => `${quoted(text)} is built in.`,
  mishearing: (text: string) => `${quoted(text)} is what a quick “stop” sounds like.`,
  opening: (opening: string) => `“${opening}” begins a command that is built in. Begin with other words.`,
  ordinary: (text: string) => `${quoted(text)} is something you may say as an answer. Choose other words.`,
  taken: (text: string, by: string) =>
    words(text).join("") === words(by).join("") ? `You have ${quoted(by)} already.` : `${quoted(text)} is heard as ${quoted(by)}, which you have already.`,
  tooManyHeard: `At most ${MAX_HEARD} other ways to hear a command can be kept.`,
  noText: "Write what the agent should get.",
  longText: `The text for the agent can have ${MAX_TEXT.toLocaleString("en")} characters at most.`,
  noSession: "Choose a session to switch to.",
  tooMany: `There can be ${MAX_PHRASES} commands at most. Delete one first.`,
  noRoom: "There is no room for that much text. Make it shorter, or delete a command.",
} as const;

/** What answers a question, or is said in passing: one that is only such words would run when it is not meant. */
const ORDINARY = new Set((
  "yes yeah yep yup no nope nah ok okay k sure fine right correct exactly true false good great perfect nice cool thanks thank you please " +
  "do dont it that this these those the a an one ones i im id ill we lets its is go ahead on continue proceed approve approved allow accept " +
  "confirm agree agreed deny denied reject decline refuse cancel never mind not now later wait maybe always once first second third last both " +
  "all none neither either number option um uh hm hmm well oh hello hi hey bye alright nevermind goodbye thankyou of course sounds got " +
  "absolutely definitely sorry hold"
).split(" "));

const WITH_BOTH: BuiltInPhrase[] = [
  { phrase: "Audio off", does: "Stops reading aloud. You still see everything in the app." },
  { phrase: "Audio on", does: "Reads aloud again." },
  { phrase: "Continue", does: "Says whether something waits for your approval. You approve it in the app." },
];
const STOP: BuiltInPhrase = { phrase: "Stop", does: "Stops the voice, and what the agent is doing." };
const WITH_SESSIONS: BuiltInPhrase[] = [
  STOP,
  { phrase: "What's running", does: "Reads out your sessions, and what each one is doing." },
  { phrase: "Who am I talking to", does: "Says which session you are in." },
  { phrase: "Switch to …", does: "Goes to the session with that name, or “number two” of the last list." },
  { phrase: "Tell … to …", does: "Goes to that session and tells it the rest. Needs its title, or two words of it." },
  { phrase: "New session", does: "Starts a new session. You can add “in” and a project, and “with” and an agent." },
  ...WITH_BOTH,
];
const ALONE: BuiltInPhrase[] = [
  STOP,
  { phrase: "New conversation", does: "Starts over. The agent forgets what was said before." },
  ...WITH_BOTH,
];

/**
 * Whether these words are the phrase and nothing more. Words are joined and split by the recogniser, so the spaces do
 * not count, and it repeats short clips, the last time often not to the end. That broken one has to begin with a word:
 * "ships" is not "ship" said twice.
 */
export function says(said: readonly string[], phrase: readonly string[]): boolean {
  const [all, one] = [said.join(""), phrase.join("")];
  if (!one || all.length < one.length || all !== one.repeat(Math.ceil(all.length / one.length)).slice(0, all.length)) return false;
  let broken = all.length % one.length;
  for (const w of said.toReversed()) if (broken > 0) broken -= w.length;
  return broken === 0;
}

/**
 * What was heard, once: a short clip that came back repeated would else be learnt as the repetition. One that breaks off
 * may be none: "test the test" is not "test the" said again. There it is the part about as long as the phrase.
 */
function once(text: string, phrase: string): string {
  const said = words(text);
  const length = words(phrase).join("").length;
  const off = (part: readonly string[]) => Math.abs(part.join("").length - length);
  const parts = said.map((_, i) => said.slice(0, i + 1)).filter((part) => says(said, part));
  const best = parts.find((part) => said.join("").length % part.join("").length === 0 && part.length < said.length)
    ?? parts.reduce((a, b) => (off(b) < off(a) ? b : a), said);
  return best.length < said.length ? best.join(" ") : text;
}

/** Why these words are the voice's or the agent's, whoever wants them. Never undefined for what a built-in command takes. */
function reserved(text: string): string | undefined {
  const said = words(text);
  if (says(said, [MISHEARD_STOP])) return SAYS.mishearing(text);
  if (matchCommand(text) || [...COMMANDS, ...FIXED.keys()].some((c) => says(said, words(c)))) return SAYS.builtIn(text);
  const opening = openingOf(said);
  if (opening) return SAYS.opening(opening);
  return said.every((w) => ORDINARY.has(w) || /^\d+$/.test(w)) ? SAYS.ordinary(text) : undefined;
}

const tooLong = (text: string): string | undefined =>
  words(text).length > MAX_WORDS || [...text].length > MAX_LENGTH ? SAYS.tooLong : undefined;

const tidy = (s: string | undefined): string => (s ?? "").toWellFormed().trim();
const line = (s: string): string => tidy(s).replace(/\s+/g, " ");

/** Only what a command of its kind has. What the phrase already covers needs no place in `heard`. */
function clean(p: Phrase): Phrase {
  const phrase = line(p.phrase);
  const heard: string[] = [];
  for (const h of p.heard.map(line)) if (![phrase, ...heard].some((f) => says(words(h), words(f)))) heard.push(h);
  const [text, project, harness, session, title] = [p.text, p.project, p.harness, p.session, p.title].map(tidy);
  return {
    id: tidy(p.id), phrase, heard, does: p.does,
    ...(p.does === "say" && { text }),
    ...(p.does === "new" && { ...(project && { project }), ...(harness && { harness }) }),
    ...(p.does === "switch" && { session, ...(title && { title }) }),
  };
}

export class Phrases {
  private list: readonly Phrase[] = [];

  constructor(private readonly path = join(homeDir(), "phrases.json")) {
    this.load();
  }

  get own(): readonly Phrase[] {
    return this.list;
  }

  /** What can be said without setting it up. */
  builtIn(sessions: boolean): BuiltInPhrase[] {
    return sessions ? WITH_SESSIONS : ALONE;
  }

  /** The command that this is, when it is all that was said. */
  match(text: string): Phrase | undefined {
    // without the spaces a phrase can be the same as words that are not the owner's to give; "/review" is the harness's
    return /^\s*\//.test(text) || reserved(text) ? undefined : this.saidIn(words(text));
  }

  /** What to tell the owner who tries out a phrase, for the command `id` when there is one already. */
  tryOut(heard: string, phrase: string, id?: string): Extract<ToPhone, { t: "listened" }> {
    if (!words(heard).length) return { t: "listened", phrase, text: "", fits: false };
    const text = says(words(heard), words(phrase)) ? heard : once(heard, phrase);
    const said = words(text);
    const saved = this.list.find((p) => p.id === id);
    // what was learnt of another phrase does not count for this one
    const learnt = saved && says(words(phrase), words(saved.phrase)) ? saved.heard : [];
    const kept = reserved(text) ?? this.taken(text, id);
    if (!kept && !this.problem(line(phrase), id) && [phrase, ...learnt].some((f) => says(said, words(f)))) return { t: "listened", phrase, text, fits: true };
    // or what is wrong with the phrase itself: it is not kept, whatever is heard
    const problem = kept ?? tooLong(text) ?? this.problem(line(phrase), id);
    return { t: "listened", phrase, text, fits: false, ...(problem !== undefined && { problem }) };
  }

  /** Keep this one, new or in place of the one with its id. Gives why not, for the owner. */
  save(given: unknown): string | undefined {
    const next = this.with(given);
    return typeof next === "string" ? next : this.write(next);
  }

  /** One that is gone already is no error: the phone may ask twice. */
  drop(id: unknown): string | undefined {
    if (typeof id !== "string") return SAYS.notUnderstood;
    const next = this.list.filter((p) => p.id !== tidy(id));
    return next.length === this.list.length ? undefined : this.write(next);
  }

  /** The sessions have these titles now: a command that switches to one is shown by it, also once it is gone. True when that changed one. */
  retitle(sessions: readonly SessionInfo[]): boolean {
    const next = this.list.map((p) => {
      const title = p.does === "switch" && tidy(sessions.find((s) => s.id === p.session)?.title);
      return title && title !== p.title ? { ...p, title } : p;
    });
    if (next.every((p, i) => p === this.list[i]) || Buffer.byteLength(JSON.stringify(next)) > MAX_BYTES) return false;
    this.write(next);
    this.list = next; // also when that failed: it is not tried again at every change of the sessions
    return true;
  }

  /** The list with this one in it, or why it cannot be. */
  private with(given: unknown): readonly Phrase[] | string {
    if (badField(given, PHRASE)) return SAYS.notUnderstood;
    const p = clean(given as Phrase);
    if (!p.id) return SAYS.notUnderstood;
    for (const form of [p.phrase, ...p.heard]) {
      const why = this.problem(form, p.id);
      if (why) return why;
    }
    if (p.heard.length > MAX_HEARD) return SAYS.tooManyHeard;
    if (p.does === "say" && !p.text) return SAYS.noText;
    if ([...(p.text ?? "")].length > MAX_TEXT) return SAYS.longText;
    if (p.does === "switch" && !p.session) return SAYS.noSession;
    const at = this.list.findIndex((o) => o.id === p.id);
    const next = at < 0 ? [...this.list, p] : this.list.with(at, p);
    if (next.length > MAX_PHRASES) return SAYS.tooMany;
    return Buffer.byteLength(JSON.stringify(next)) > MAX_BYTES ? SAYS.noRoom : next;
  }

  /** Why these words cannot be the command `id`, or one more way to hear it. */
  private problem(text: string, id?: string): string | undefined {
    if (!words(text).length) return SAYS.noWords;
    return tooLong(text) ?? reserved(text) ?? this.taken(text, id);
  }

  /** The same words as another one's: only one of the two could run. */
  private taken(text: string, id?: string): string | undefined {
    const by = this.saidIn(words(text), id, true);
    return by && SAYS.taken(text, by.phrase);
  }

  /** `either`: also one that is these words said more than once. */
  private saidIn(said: readonly string[], but?: string, either = false): Phrase | undefined {
    return this.list.find((p) => p.id !== but && [p.phrase, ...p.heard].map(words).some((f) => says(said, f) || (either && says(f, said))));
  }

  // ---- the file ----

  private write(next: readonly Phrase[]): string | undefined {
    try {
      writeSecretFile(this.path, `${JSON.stringify({ phrases: next }, null, 2)}\n`);
    } catch (e) {
      console.error(`voice: the voice commands couldn't be saved: ${(e as Error).message}`);
      return SAYS.notSaved;
    }
    this.list = next;
    return undefined;
  }

  /** Something wrong in the file costs the commands it is about, never the voice. */
  private load(): void {
    let text: string | null = null;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    }
    const given = text === null ? null : entries(text);
    let bad = 0;
    for (const p of given ?? []) {
      const next = this.with(p);
      // a second one with the same id would take the place of the first
      if (typeof next === "string" || next.length === this.list.length) bad++;
      else this.list = next;
    }
    if (given && !bad) return;
    const aside = `${this.path.replace(/\.json$/, "")}.broken.json`;
    // not what is wrong with it: that would quote what the owner wrote
    const which = given ? `${bad} of the ${given.length} voice commands` : "the voice commands";
    console.error(`voice: ${which} in ${this.path} can't be used. The file is kept as ${aside}`);
    try {
      if (text === null) return renameSync(this.path, aside);
      writeSecretFile(aside, text);
      this.write(this.list);
    } catch (e) {
      console.error(`voice: it couldn't be kept: ${(e as Error).message}`);
    }
  }
}

/** What the file lists, or null when it is no such file. */
function entries(text: string): unknown[] | null {
  try {
    const { phrases } = JSON.parse(text);
    return Array.isArray(phrases) ? phrases : null;
  } catch {
    return null;
  }
}
