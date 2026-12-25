// Antigravity CLI: links the session that `agy` beside this file has started to Talkative.
// What happens in the session comes from Antigravity's hooks (hook.sh) and from the JSON it gives a script for the
// window's title (title.sh). Words for the running turn go back as answers of a hook. Antigravity has nothing of the
// kind for a session at rest or for an approval: those are typed in the terminal, after a look at the screen.
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { Bridge, cut, titleOf, type Command, type Ports, type Session } from "../bridge/core.ts";
import { dialogOf, isBusy, lettersOf, promptOf, replyOf, squeeze, type Dialog, type Screen } from "./screen.ts";

/** The terminal Antigravity runs in. */
export interface Desk {
  screen: Screen;
  /** Keys for Antigravity, as if they were typed here. */
  keys(s: string): void;
  /** Keep what is typed here from Antigravity, until `release`. */
  hold(): void;
  release(): void;
  /** For this long, and for what is kept back now, a key that answers a dialog was meant for the one that is gone: it reaches nobody. */
  deafen(ms: number): void;
  /** When something was typed here last. */
  typedAt(): number;
  /** End these commands, and what they have started. */
  end(commands: string[]): void;
}

/** What a hook is told. */
export interface Hook {
  hookEventName: string;
  conversationId: string;
  rootConversationId: string;
  lastUserInput?: string;
  transcriptPath?: string;
  toolCall?: { id: string; name: string; args?: Record<string, any> };
  terminationReason?: string;
  error?: string;
}

/** What a hook answers. `taken`: whether Antigravity's hook was still there to hear it. */
export interface Answer { say: object; taken?(ok: boolean): void }

/** What the script for the window's title is told. */
export interface Title {
  agent_state?: string;
  conversation_id?: string;
  conversation_title?: string;
  cycle_mode?: string;
  model?: { display_name?: string } | null;
  tool_confirmation_pending?: boolean;
  transcript_path?: string;
  vim?: object;
  task_count?: number;
  subagents?: { name?: string; role?: string; status?: string }[];
}

interface Say { id: string; text: string }
interface Call { id: string; name: string; args: Record<string, any>; turn: string; ask: "none" | "open" | "over"; lostAt: number }
/** A subagent: the turn that has started it, and the commands it runs, by the id of the call. */
interface Helper { turn: string; commands: Map<string, string> }

/** Esc in a form that cannot be taken for the beginning of another key. */
const ESCAPE = "\x1b[27u";
/** Sends what is in the prompt. Enter would do so too, but in a dialog that opens in this moment it is a yes. */
const SUBMIT = "\x1bm";
const UP = "\x1b[A";
const DOWN = "\x1b[B";
/** Empties one line of the prompt, and goes to the end of the one before. */
const WIPE = "\x15\x7f";
const WIPE_VIM = `${ESCAPE}ggdG`;

const WAITS = {
  /** for the prompt to be free */
  ready: 3_000,
  /** for a key to show on the screen */
  key: 1_000,
  /** for the mark of a dialog to move: all of it has to be over before the desk gets its keys back, and hooks go on */
  mark: 500,
  /** for words that were sent to begin a turn */
  take: 6_000,
  /** a dialog that is gone, or that nobody can read, for this long */
  gone: 250,
  unread: 900,
  /** between two tries to stop */
  stop: 500,
  /** the state of the turn before may still be reported in the next one */
  stale: 400,
  /** a key from the desk has had its effect by then, even if Antigravity hangs a little */
  still: 2_000,
  /** a dialog that was just answered is gone by then */
  settle: 150,
  /** a key from the desk may have taken the terminal to another conversation, and its state says so a moment later */
  moved: 700,
  /** it says so for this long: then the terminal is there */
  away: 400,
  /** the phone's key is still on its way through Antigravity: another one behind it would answer the next dialog */
  stuck: 5_000,
  /** for an answer from the phone, when the desk goes on typing */
  desk: 15_000,
  /** somebody was about to answer a dialog that the phone has just answered, and the next one is in its place */
  deaf: 700,
};

const STOPPED_HERE = "the agent was stopped at its terminal";
const HALF_TYPED = "somebody has begun to type in its terminal";
const NOT_FREE = "something else is open in its terminal";
const NOT_TAKEN = "Antigravity didn't take it. Something may be open in its terminal";
const GONE = "that session has ended";

const ASKS = "ask_question";
const MODES: Record<string, Session["mode"]> = { auto: "auto" };

const LETTER = /[\p{L}\p{N}]/u;

const DENIED: Answer = { say: { decision: "deny", reason: "The user stopped this." } };
/** The turn that is about to begin is none that anybody asks for now. */
const NOT_NOW: Answer = { say: { injectSteps: [{ errorMessage: { userMessage: "Stopped from the phone." } }], terminationBehavior: "terminate" } };

/** What follows these letters in a text that begins with them, whatever marks and spaces are between. */
export function after(text: string, letters: string): string | null {
  let n = 0;
  let i = 0;
  for (const ch of text) {
    if (n >= letters.length) break;
    i += ch.length;
    if (!LETTER.test(ch)) continue;
    if (!letters.startsWith(ch, n)) return null;
    n += ch.length;
  }
  return n >= letters.length ? text.slice(i) : null;
}

/** This without the marks at its beginning that were told already, after the last letter. */
export function untold(rest: string, tail: string): string {
  const marks = /^[^\p{L}\p{N}]*/u.exec(rest)![0];
  let at = 0;
  for (const ch of squeeze(tail)) {
    const i = marks.indexOf(ch, at);
    if (i < 0) return rest;
    at = i + ch.length;
  }
  return rest.slice(at);
}

/** What is left to say of a message, of which the screen has already shown the beginning in its own way. */
export function restOf(message: string, said: string): string {
  const rest = after(message, said);
  if (rest !== null) return rest;
  // it was drawn in other words, as a formula or a link is: go on where the last of them stand, near the same place
  const all = lettersOf(message);
  for (const n of [20, 12, 7, 4]) {
    const end = said.slice(-n);
    const ends = [];
    for (let at = all.indexOf(end); at >= 0; at = all.indexOf(end, at + 1)) ends.push(at + end.length);
    const [near] = ends.filter((e) => Math.abs(e - said.length) < 200).sort((a, b) => Math.abs(a - said.length) - Math.abs(b - said.length));
    if (near) return after(message, all.slice(0, near)) ?? "";
  }
  return after(message, all.slice(0, said.length)) ?? "";
}

/** The part of a message that will not change any more while the rest is being written. */
export function settledPart(text: string): string {
  // marks in the last paragraph may still turn into a style, and its last word may grow
  const last = text.lastIndexOf("\n\n") + 1;
  const mark = text.slice(last).search(/[[*`_~$\\<]/);
  const whole = mark < 0 ? text : text.slice(0, last + mark);
  return /^[\s\S]*(?:\s|[\u3001-\u9fff\uac00-\ud7af])/.exec(whole)?.[0] ?? "";
}

/** Words from the phone, without anything that a terminal takes for a key or an order: Antigravity draws them as they are. */
const plainly = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "").trim();

/** As it goes into the prompt: no keys, and nothing that is a command there. */
export function typable(text: string): string {
  const clean = plainly(text);
  // a list of files stays open behind an `@` at the end
  return `${clean.startsWith("/") ? '"' : ""}${clean}${/(^|\s)@\S*$/.test(clean) ? " " : ""}`;
}

/** Antigravity's names, as the bridge knows them. */
function plain(c: { name: string; args: Record<string, any> }): [string, object] {
  const a = c.args;
  const input = { command: a.CommandLine, path: a.Path, query: a.query, url: a.Url ?? a.Uri, description: a.ToolName ? `${a.ServerName} ${a.ToolName}` : a.toolSummary ?? a.Role };
  return [c.name === "search_web" ? "websearch" : c.name === "read_url" ? "webfetch" : c.name, input];
}

const detailOf = (a: Record<string, any>): string => (typeof a.Target === "string" ? `- ${a.Target}\n+ ${a.Replacement ?? ""}` : String(a.Content ?? ""));

/** Which question of the call this dialog shows. */
function questionOf(d: Dialog, c: Call): any {
  const m = /^Question (\d+)\/(\d+): ([\s\S]*)$/.exec(d.head);
  const all: any[] = Array.isArray(c.args.questions) ? c.args.questions : [];
  const q = m && +m[2]! === all.length ? all[+m[1]! - 1] : undefined;
  return q && squeeze(m![3]!) === squeeze(String(q.question)) ? q : undefined;
}

/** The path has to stand there as it is, and each line of the change has to be one of the call's. */
function changesFile(d: Dialog, a: Record<string, any>): boolean {
  const rows = d.head.split("\n");
  if (!/^(Allow creation of this file|Accept this file edit)\?$/.test(rows.pop()!.trim())) return false;
  const path = squeeze(String(a.Path));
  let shown = "";
  while (rows.length && shown.length < path.length) shown += squeeze(rows.shift()!);
  if (!shown.startsWith(path) || !/^(\+\d+)?(-\d+)?$/.test(shown.slice(path.length))) return false;
  const linesOf = (text: unknown) => (typeof text === "string" ? text.split("\n").map(squeeze) : null);
  const [added, removed] = [linesOf(a.Replacement ?? a.Content), linesOf(a.Target)];
  // a long line is cut in a narrow window
  const known = (all: string[] | null, row: string) => !all || all.some((l) => l.startsWith(squeeze(row)));
  const changes = rows.flatMap((r) => {
    const m = /^ *\d+ +([+-])(?: {2}(.*))?$/.exec(r);
    return m ? [known(m[1] === "+" ? added : removed, m[2] ?? "")] : [];
  });
  return changes.length > 0 && !changes.includes(false);
}

/**
 * Whether this dialog asks about this call and nothing else: the whole of what the call does has to stand there.
 * Dialogs of other tools were not seen, and are left to whoever sits there.
 */
export function asksAbout(d: Dialog, c: { name: string; args: Record<string, any> }): boolean {
  const head = squeeze(d.head);
  switch (c.name) {
    case "run_command": return head === squeeze(`Requesting permission for: ${c.args.CommandLine} Run this command?`);
    case "read_file": return ["", "Reason: outside workspace"].some((why) => head === squeeze(`Read: ${c.args.Path} ${why} Allow access to this file?`));
    case "write_file": case "edit_file": return changesFile(d, c.args);
    case ASKS: return !!questionOf(d, c as Call);
    default: return false;
  }
}

/** The key for a yes to this one call, or for a no. None when it is not clear which one that is. */
export function keyFor(d: Dialog, allow: boolean): string | null {
  const fit = d.choices.filter((c) => (allow ? /^Yes\b/.test(c.label) && !/always|conversation|persist|session|\ball\b/i.test(c.label) : /^No\b/.test(c.label)));
  return fit.length === 1 ? fit[0]!.key : null;
}

const holdsWords = (transcript = ""): boolean => !!statSync(transcript, { throwIfNoEntry: false })?.size;

/** The new lines of the file in which Antigravity keeps the conversation. */
class Transcript {
  private at = 0;
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  read(): any[] {
    let fd: number;
    try { fd = openSync(this.path, "r"); } catch { return []; }
    try {
      const { size } = fstatSync(fd);
      // rewritten, as a rewind may do
      if (size < this.at) this.at = size;
      const bytes = Buffer.alloc(size - this.at);
      const n = readSync(fd, bytes, 0, bytes.length, this.at);
      // only whole lines: a character may be cut in two
      const whole = bytes.lastIndexOf(0x0a, n - 1) + 1;
      this.at += whole;
      return bytes.toString("utf8", 0, whole).split("\n").flatMap((l) => {
        try { return [JSON.parse(l)]; } catch { return []; }
      });
    } finally {
      closeSync(fd);
    }
  }
}

export class Link {
  private session: Session;
  private bridge: Bridge | null = null;
  /** Antigravity's id for the conversation: none before its first words */
  private own = "";
  private hooked = false;
  /** the hooks are off: the session is not listed, until one says a word after all */
  private unheard = false;
  private over = false;
  private state = "";
  private stateAt = 0;
  private title: Title = {};
  private hookAt = 0;
  /** since when the terminal shows another conversation, or 0 */
  private awayAt = 0;
  /** since when the screen shows a prompt and no work, or 0 */
  private restingAt = 0;
  private count = 0;

  private turn: string | null = null;
  private turnAt = 0;
  private how: { how: "ok" | "stopped" | "failed"; error?: string } | null = null;
  /** the running turn was stopped from the phone */
  private stopping = false;
  /** the turns that were, and the last turn of all */
  private readonly halted = new Set<string>();
  private last = "";
  /** what the user said last, here or on the phone */
  private request = "";
  /** what the turn began with: an Up in the prompt brings it back */
  private sent = "";
  /** the user's last words in the conversation, as Antigravity has them */
  private input = "";
  /** the turn began without new ones: a subagent has woken it, or its first hook did not know them yet */
  private blind = false;
  /** what the owner asked for on the phone in this turn */
  private asked: string[] = [];
  /** stopped, but still in the conversation without a mark: the agent has to hear that it no longer counts */
  private notes: string[] = [];

  /** words that wait for the next step, or for the prompt */
  private held: Say[] = [];
  /** words that were typed and sent, and have begun no turn yet */
  private typed: Say | null = null;
  /** of those, the ones the owner took back in that moment, and when */
  private refused: { text: string; at: number }[] = [];
  /** the last of them that a hook has kept from the model */
  private dropped: { input: string; at: number } | null = null;
  /** words of the running turn that no hook has seen in the conversation yet */
  private unseen: string | null = null;
  private typing = false;

  private transcript: Transcript | null = null;
  /** the message that is being written: its id, the letters of what was told of it, and what came after the last one */
  private message: { id: string; said: string; tail: string } | null = null;
  /** the model is at work on a message */
  private writing = false;
  /** it has called a tool since it was asked last */
  private called = false;
  private before: { place: string; letters: string } | null = null;

  private readonly calls = new Map<string, Call>();
  private readonly helpers = new Map<string, Helper>();
  private unread: { id: string; since: number; told: boolean } | null = null;
  /** keys for a dialog are on their way: no other one may open until they have arrived */
  private pressing: Promise<void> | null = null;

  private readonly desk: Desk;
  private readonly ports: Pick<Ports, "hub" | "http" | "sleep">;
  private readonly waits: typeof WAITS;
  /** every call is allowed in this session */
  private readonly full: boolean;

  constructor(o: { desk: Desk; ports: Pick<Ports, "hub" | "http" | "sleep">; cwd: string; full?: boolean; waits?: Partial<typeof WAITS> }) {
    this.desk = o.desk;
    this.ports = o.ports;
    this.full = !!o.full;
    this.waits = { ...WAITS, ...o.waits };
    this.session = this.fresh("", o.cwd);
  }

  // ---- what Antigravity tells ----

  /** A hook waits for this. Every tool passes here before its dialog can open. */
  async hook(h: Hook): Promise<Answer> {
    this.hooked = true;
    this.unheard = false;
    // no dialog may open while a key is on its way to another one, whoever asks for it
    if (h.hookEventName === "PreToolUse") await this.pressing;
    if (this.over) return { say: {} };
    if (h.conversationId !== h.rootConversationId) return this.help(h);
    if (h.hookEventName === "PreInvocation" && this.typed && this.own && h.conversationId !== this.own && this.isIn(h, this.typed.text)) return this.astray(h, this.typed.text);
    this.converse(h.conversationId);
    if (h.conversationId !== this.own) return { say: {} };
    this.hookAt = Date.now();
    if (h.transcriptPath && h.transcriptPath !== this.transcript?.path) {
      this.transcript = new Transcript(h.transcriptPath);
      this.transcript.read();
    }
    switch (h.hookEventName) {
      case "PreInvocation": return this.step(h);
      case "PreToolUse": return this.call(h);
      case "PostToolUse": {
        const c = this.calls.get(h.toolCall?.id ?? "");
        if (!c) break;
        this.calls.delete(c.id);
        this.closed(c, true);
        if (c.name !== ASKS) this.bridge?.tool(c.turn, c.id, "end", ...plain(c));
        this.jobs();
        break;
      }
      case "PostInvocation": {
        if (this.recalled(h)) return { say: { terminationBehavior: "terminate" } };
        this.written();
        this.writing = false;
        this.arrived(h);
        // the agent would end here: words that wait go on with the turn, instead of waiting for the prompt
        if (this.turn !== null && !this.stopping && !this.called && this.held.length) return this.hand({ terminationBehavior: "force_continue" });
        break;
      }
      case "Stop":
        this.written();
        if (this.turn === null) break;
        this.how = this.stopping || h.terminationReason === "USER_CANCELED" ? { how: "stopped" }
          : h.terminationReason === "ERROR" || h.error ? { how: "failed", error: h.error || "the request to the model failed" } : { how: "ok" };
        this.done();
    }
    return { say: {} };
  }

  /** Antigravity's state, a moment later. */
  tell(t: Title): void {
    if (this.over) return;
    this.title = t;
    this.state = t.agent_state ?? "";
    this.stateAt = Date.now();
    if (this.passed(t.transcript_path)) {
      this.unheard = true;
      return void this.shut();
    }
    if (!this.bridge && !this.unheard && !["authenticating", "initializing", ""].includes(this.state)) this.open(t.conversation_id ?? "");
    // a conversation gets its id with its first words, or when Antigravity lists it. One that is taken up has words in it
    // already, and is at rest
    if (this.bridge && !this.own && t.conversation_id && (this.state !== "idle" || !holdsWords(t.transcript_path))) this.own = t.conversation_id;
    this.awayAt = this.away ? this.awayAt || this.stateAt : 0;
    const model = t.model?.display_name || this.session.model;
    const mode = MODES[t.cycle_mode ?? ""] ?? (this.full ? "full" : "ask");
    const title = (t.conversation_id === this.own && t.conversation_title) || this.session.title;
    if (model !== this.session.model || mode !== this.session.mode || title !== this.session.title) {
      Object.assign(this.session, { model, mode, title });
      this.bridge?.changed();
    }
    this.jobs();
    this.look();
  }

  /** The screen has changed, or some time has passed. */
  look(): void {
    if (this.over || !this.bridge) return;
    const now = Date.now();
    // what was stopped, or said to be refused, may still wait behind this
    if (isBusy(this.desk.screen)) for (const r of this.refused) r.at = now;
    if (this.away && now - this.awayAt > this.waits.away) return this.move(this.title.conversation_id!);
    if (this.turn === null && this.own && !this.title.conversation_id && now - this.hookAt > 1_500 && this.stateAt > this.hookAt && this.state === "idle") return this.move("");
    // no hook tells of an Esc. The state does, but one from the first moment may be older than the turn, and the owner
    // may have turned it off with the title: then a prompt that has been at rest for a while decides
    const atRest = !isBusy(this.desk.screen) && !!promptOf(this.desk.screen);
    this.restingAt = atRest ? this.restingAt || now : 0;
    if (this.turn !== null && !this.away) {
      const told = this.state === "idle" && this.stateAt > this.hookAt && this.stateAt - this.turnAt > this.waits.stale;
      if (told || (atRest && now - Math.max(this.restingAt, this.hookAt) > 3 * this.waits.stale)) this.done();
    }
    if (this.writing) this.stream();
    this.watch();
    if (this.turn === null && this.held.length) void this.type();
  }

  /** The session ends. */
  async end(): Promise<void> {
    if (this.over) return;
    this.over = true;
    await this.shut();
  }

  // ---- the conversation ----

  private fresh(id: string, cwd: string): Session {
    // before its first words a conversation has no id: it keeps this one while it is open here
    return { id: `live-antigravity-${id || crypto.randomUUID()}`, harness: "Antigravity", title: "", cwd, mode: this.full ? "full" : "ask" };
  }

  private open(id: string): void {
    this.own = id;
    const was = this.session;
    // an object of its own: the one before still says goodbye under its id
    const mine = (this.session = { ...this.fresh(id, was.cwd), model: was.model, mode: was.mode, title: (id && this.title.conversation_id === id && this.title.conversation_title) || "" });
    const here = new Bridge({
      ...this.ports, session: () => ({ ...mine }),
      // words for a conversation that is gone are not for the next one
      act: (c) => void (this.bridge === here && this.act(c)),
    });
    this.bridge = here;
    here.start();
  }

  /** The terminal shows another conversation than this one. */
  private get away(): boolean {
    return !!this.bridge && !!this.title.conversation_id && this.title.conversation_id !== this.own;
  }

  /** Something happens in this conversation. */
  private converse(id: string): void {
    if (id === this.own && this.bridge) return;
    if (!this.bridge) return this.open(id);
    // one that goes on by itself after the terminal has left it
    if (this.own !== "" && this.title.conversation_id === this.own) return;
    if (this.own === "") {
      this.own = id;
      return;
    }
    this.move(id);
  }

  /** The terminal has gone on to this conversation, whatever still happens in the one before. */
  private move(id: string): void {
    this.letGo(GONE);
    this.done();
    void this.shut();
    // a hook may know it before the title does, or the owner has turned that off
    if (this.title.conversation_id !== id) this.title = { ...this.title, conversation_id: id, conversation_title: "" };
    this.open(id);
  }

  /** Words that were typed here have arrived in another conversation: the terminal went there in that moment. */
  private astray(h: Hook, words: string): Answer {
    this.move(h.conversationId);
    // they stay in that conversation, and nobody there has asked for them
    this.notes.push(words);
    this.input = h.lastUserInput ?? "";
    this.hookAt = Date.now();
    return NOT_NOW;
  }

  /** A whole answer has come and gone, and no hook has said a word: they are off, and nobody would hear how a turn ends. */
  private passed(path?: string): boolean {
    if (this.hooked || !path) return false;
    if (path === this.transcript?.path) return this.state === "idle" && this.transcript.read().some((s) => s.type === "PLANNER_RESPONSE");
    this.transcript = new Transcript(path);
    this.transcript.read();
    return false;
  }

  private async shut(): Promise<void> {
    const was = this.bridge;
    this.letGo(GONE);
    if (this.typed) was?.unsaid(this.typed.id, GONE);
    this.bridge = null;
    this.transcript = null;
    [this.turn, this.how, this.typed, this.message, this.unread, this.before] = [null, null, null, null, null, null];
    [this.stopping, this.writing] = [false, false];
    this.awayAt = 0;
    [this.unseen, this.dropped] = [null, null];
    [this.asked, this.notes, this.refused] = [[], [], []];
    this.calls.clear();
    this.helpers.clear();
    await was?.stop();
  }

  // ---- a turn ----

  private begin(h: Hook): void {
    this.turn = `${this.session.id}-${Date.now().toString(36)}-${++this.count}`;
    this.turnAt = Date.now();
    [this.how, this.stopping, this.asked, this.unseen] = [null, false, [], null];
    // Antigravity writes down what it had of a reply that was stopped, and only after that
    this.transcript?.read();
    this.sent = h.lastUserInput ?? "";
    this.blind = this.sent === this.input;
    this.input = this.sent;
    this.session.title ||= titleOf(this.sent);
    const isIn = !!this.typed && this.isIn(h, this.typed.text);
    const by = isIn || this.blind ? this.typed : null;
    if (by) {
      this.typed = null;
      this.asked.push(by.text);
      if (!isIn) this.unseen = by.text;
    }
    this.bridge?.began(this.turn, by ? [by.id] : []);
  }

  /** Whether the user's last words are these. In plan mode Antigravity puts its command before them. */
  private isIn = (h: Hook, words: string): boolean => ["", "/plan"].some((mode) => squeeze(h.lastUserInput ?? "") === mode + squeeze(typable(words)));

  /** Words that were typed while a turn began by itself have entered it. */
  private arrived(h: Hook): void {
    this.input = h.lastUserInput ?? "";
    if (this.unseen && this.isIn(h, this.unseen)) this.unseen = null;
    if (!this.typed || this.turn === null || !this.isIn(h, this.typed.text)) return;
    this.asked.push(this.typed.text);
    this.bridge?.took(this.typed.id, this.turn);
    this.typed = null;
  }

  /** Words that were taken back have begun this turn after all, and its first hook did not know. */
  private recalled(h: Hook): boolean {
    const at = this.blind && this.turn !== null && !this.stopping ? this.refused.findIndex((r) => this.isIn(h, r.text)) : -1;
    if (at < 0) return false;
    this.asked.push(this.refused.splice(at, 1)[0]!.text);
    this.halt();
    return true;
  }

  private halt(): void {
    this.stopping = true;
    this.halted.add(this.turn!);
    void this.brake(this.turn!);
  }

  /** The model is about to be asked: the moment to hand words over, or to stop. */
  private step(h: Hook): Answer {
    // the same words, said again later, are not the ones that were taken back
    this.refused = this.refused.filter((r) => Date.now() - r.at < this.waits.desk);
    const back = this.refused.findIndex((r) => this.isIn(h, r.text));
    if (back >= 0) this.notes.push(this.refused.splice(back, 1)[0]!.text);
    if (this.turn === null && back >= 0) {
      this.input = h.lastUserInput ?? "";
      this.dropped = { input: this.input, at: Date.now() };
      return NOT_NOW;
    }
    if (this.turn === null) {
      const { dropped } = this;
      this.begin(h);
      // something else had waited behind them, such as word from a subagent, and takes them along: that needs an Esc
      if (dropped?.input === this.input && !this.typed && !this.unseen && Date.now() - dropped.at < this.waits.still && this.desk.typedAt() < dropped.at) {
        this.halt();
        return { say: {} };
      }
    } else this.arrived(h);
    if (this.stopping) return { say: { terminationBehavior: "terminate" } };
    this.written();
    [this.writing, this.called] = [true, false];
    this.request = this.held.at(-1)?.text ?? h.lastUserInput ?? "";
    const now = replyOf(this.desk.screen, this.request);
    this.before = now && { place: now.place, letters: lettersOf(now.text) };
    return this.hand({});
  }

  /** A subagent goes on by itself when the turn that has started it is stopped: then the hooks let nothing more happen in it. */
  private help(h: Hook): Answer {
    if (h.rootConversationId !== this.own) return { say: {} };
    let it = this.helpers.get(h.conversationId);
    if (!it) this.helpers.set(h.conversationId, (it = { turn: this.turn ?? this.last, commands: new Map() }));
    const { id = "", name, args } = h.toolCall ?? {};
    const halted = this.halted.has(it.turn);
    switch (h.hookEventName) {
      case "PreToolUse":
        if (halted) return DENIED;
        if (name === "run_command") it.commands.set(id, String(args?.CommandLine));
        break;
      case "PostToolUse": it.commands.delete(id); break;
      case "PreInvocation": case "PostInvocation":
        if (halted) return { say: { terminationBehavior: "terminate" } };
        break;
      case "Stop": this.helpers.delete(h.conversationId);
    }
    return { say: {} };
  }

  /** All that waits, into the conversation. */
  private hand(more: object): Answer {
    const [says, notes, turn] = [this.held.splice(0), this.notes.splice(0), this.turn!];
    if (!says.length && !notes.length) return { say: more };
    const injectSteps = [...notes.map((words) => ({ systemMessage: { systemMessage: takenBack(words) } })), ...says.map((s) => ({ userMessage: s.text }))];
    return {
      say: { ...more, injectSteps },
      taken: (ok) => {
        if (!ok) {
          this.notes.unshift(...notes);
          // a stop has already taken back those of a turn that is over
          if (this.turn === turn && !this.stopping) this.held.unshift(...says);
          else for (const s of says) this.bridge?.unsaid(s.id);
          return;
        }
        for (const s of says) {
          if (this.turn === turn) {
            this.asked.push(s.text);
            this.bridge?.took(s.id, turn);
          } else {
            this.notes.push(s.text);
            this.bridge?.unsaid(s.id);
          }
        }
      },
    };
  }

  private call(h: Hook): Answer {
    // a turn begins before its first tool: this one is late, and its turn is the one that was stopped
    if (this.stopping || this.recalled(h) || (this.turn === null && this.halted.has(this.last))) return DENIED;
    this.written();
    [this.writing, this.called] = [false, true];
    const { id, name, args } = h.toolCall ?? { id: "", name: "" };
    if (this.turn === null) this.begin(h);
    else this.arrived(h);
    const c: Call = { id, name, args: args ?? {}, turn: this.turn!, ask: "none", lostAt: 0 };
    this.calls.set(id, c);
    if (name !== ASKS) this.bridge?.tool(c.turn, id, "start", ...plain(c));
    return { say: {} };
  }

  private done(): void {
    const { turn, how, stopping } = this;
    if (turn === null) return;
    this.turn = null;
    this.last = turn;
    this.writing = false;
    this.message = null;
    this.bridge?.done(turn, how?.how ?? "stopped", how?.error);
    for (const c of this.calls.values()) this.closed(c, how ? undefined : false);
    if (stopping) {
      this.notes.push(...this.asked);
      // Esc ends the command it waits for, and leaves the ones that went to the background
      this.endCommands(turn);
    } else if (!how) this.letGo(STOPPED_HERE); // a stop at the desk is one for these words too
    [this.how, this.stopping, this.asked] = [null, false, []];
    this.jobs();
    if (this.held.length) void this.type();
  }

  /** End the commands of this turn's subagents, and with `own` those of the turn itself. */
  private endCommands(turn: string, own = true): void {
    const all = [...this.helpers.values()].flatMap((it) => (it.turn === turn ? [...it.commands.values()] : []));
    if (own) for (const c of this.calls.values()) if (c.turn === turn && c.name === "run_command" && !c.args.IsDaemon) all.push(String(c.args.CommandLine));
    if (all.length) this.desk.end(all);
  }

  /** What goes on although the turn is over. */
  private jobs(): void {
    // a call that was cut off is never heard of again
    if (this.turn === null && this.state === "idle" && this.stateAt > this.hookAt && !this.title.task_count) this.calls.clear();
    const commands = [...this.calls.values()].filter((c) => c.turn !== this.turn).map((c) => ({ id: c.id, label: cut(String(c.args.toolSummary || c.args.CommandLine || c.name), 80) }));
    const agents = (this.title.subagents ?? []).flatMap((a, i) => (a.status === "completed" ? [] : [{ id: `agent-${i}`, label: cut(titleOf(a.role ?? "") || a.name || "a subagent", 80) }]));
    this.bridge?.jobs(this.turn === null ? [...commands, ...agents] : commands);
  }

  // ---- what the agent says ----

  /** Read it off the screen, word by word: Antigravity writes a message down only when it is complete. */
  private stream(): void {
    // until a hook has seen what it answers, it may be words that were taken back
    if (this.turn === null || this.stopping || this.away || (this.blind && this.refused.length)) return;
    const now = replyOf(this.desk.screen, this.request);
    if (!now) return;
    let text: string | null = settledPart(now.text);
    if (this.before?.place === now.place) text = after(text, this.before.letters);
    const rest = text === null ? null : after(text, this.message?.said ?? "");
    if (!rest || !LETTER.test(rest)) return;
    this.message ??= { id: `${this.turn}-${++this.count}`, said: "", tail: " " };
    const add = untold(rest, this.message.tail);
    this.bridge?.text(this.turn, this.message.id, /\s$/.test(this.message.tail) ? add.trimStart() : add);
    this.message.said += lettersOf(add);
    this.message.tail = /[^\p{L}\p{N}]*$/u.exec(add)![0];
  }

  /** Complete what the screen has shown with what was written down. */
  private written(): void {
    for (const s of this.transcript?.read() ?? []) {
      if (s.type !== "PLANNER_RESPONSE" || typeof s.content !== "string" || !s.content.trim() || this.turn === null || this.stopping) continue;
      const { id, said, tail } = this.message ?? { id: `${this.turn}-${++this.count}`, said: "", tail: "" };
      this.message = null;
      const rest = said ? untold(restOf(s.content, said), tail) : s.content;
      this.bridge?.text(this.turn, id, /\s$/.test(tail) ? rest.trimStart() : rest, true);
    }
  }

  // ---- words from the phone ----

  private act(c: Command): void {
    switch (c.t) {
      case "say":
        this.held.push({ id: c.id, text: plainly(c.text) });
        if (this.turn === null) void this.type();
        return;
      case "stop":
        // one that is sent again by itself: what waits by now was said after it
        if (!c.keep) this.letGo();
        if (!c.keep && this.typed) {
          this.refused.push({ text: this.typed.text, at: Date.now() });
          this.bridge?.unsaid(this.typed.id);
          this.typed = null;
        }
        if (this.turn !== null && (c.turn === this.turn || !c.turn) && !this.stopping) {
          if (this.unseen) this.refused.push({ text: this.unseen, at: Date.now() });
          this.halt();
        }
        return;
      case "decide": {
        const call = this.calls.get(c.id);
        if (call?.ask === "open" && call.name !== ASKS) void this.press(call, (d) => this.decide(call, d, c.allow));
        return;
      }
      case "answer": {
        const call = this.calls.get(c.id);
        if (call?.ask === "open" && call.name === ASKS) void this.press(call, (d) => this.answer(call, d, c.answers));
      }
    }
  }

  private letGo(why?: string): void {
    for (const s of this.held.splice(0)) this.bridge?.unsaid(s.id, why);
  }

  private async until<T>(look: () => T | null | false | undefined, ms: number): Promise<T | null> {
    for (const end = Date.now() + ms; ; await this.ports.sleep(10)) {
      const got = look();
      if (got) return got;
      if (Date.now() >= end || this.over) return null;
    }
  }

  /** Why nothing can be typed now, or null. */
  private notFree(): string | null {
    const p = promptOf(this.desk.screen);
    if (!p) return NOT_FREE;
    return p.empty ? null : HALF_TYPED;
  }

  /** The first of the words that wait begin a turn, and take the others along. */
  private async type(): Promise<void> {
    if (this.typing || this.typed || this.pressing) return;
    this.typing = true;
    const { desk, bridge } = this;
    const waits = (s: Say) => this.turn === null && this.held[0] === s;
    try {
      const s = this.held[0];
      if (!s) return;
      const from = Date.now();
      const free = await this.until(() => {
        if (!waits(s)) return true;
        // the turn before it may still be on the screen, or a subagent at work
        return !this.notFree() && !this.away && Date.now() - desk.typedAt() > this.waits.moved && (!isBusy(desk.screen) || Date.now() - from > this.waits.unread);
      }, this.waits.ready);
      if (!waits(s) || this.bridge !== bridge) return;
      if (!free) return this.letGo(this.notFree() ?? HALF_TYPED);
      const words = typable(s.text);
      // what somebody types now comes after these words, not into them
      desk.hold();
      try {
        desk.keys(`\x1b[200~${words}\x1b[201~`);
        const there = await this.until(() => {
          const p = promptOf(desk.screen);
          if (!p) return false;
          const shown = squeeze(p.text);
          // in a small window only the end of them has room
          return p.cut ? !!shown && squeeze(words).endsWith(shown) : shown === squeeze(words) || /^\[Pasted text #\d+ [+\d]+ (chars|lines)\]$/.test(p.text);
        }, this.waits.key);
        // taken back, or a turn that began by itself takes them at its next step, or the conversation is another one
        if (!there || !waits(s) || this.bridge !== bridge || this.away) {
          await this.wipe(words);
          if (waits(s) && this.bridge === bridge) this.letGo(NOT_TAKEN);
          return;
        }
        this.held.shift();
        // the same words from a while ago would have begun their turn by now
        this.refused = this.refused.filter((r) => Date.now() - r.at < this.waits.still);
        this.typed = s;
        desk.keys(SUBMIT);
        const sent = await this.until(() => !promptOf(desk.screen)?.text, this.waits.key);
        if (!sent) {
          await this.wipe(words);
          this.refused = this.refused.filter((r) => r.text !== s.text);
          if (this.typed === s) {
            this.typed = null;
            bridge?.unsaid(s.id, NOT_TAKEN);
          }
          return;
        }
      } finally {
        desk.release();
      }
      void this.taken(s);
    } finally {
      this.typing = false;
    }
  }

  /** Words that were sent begin a turn, or enter one that has begun by itself. Hooks of the owner's come before ours, and may be slow. */
  private async taken(s: Say): Promise<void> {
    const { bridge } = this;
    for (let restAt = Date.now(); this.typed === s && Date.now() - restAt < this.waits.take; await this.ports.sleep(50)) if (isBusy(this.desk.screen)) restAt = Date.now();
    if (this.typed !== s) return;
    this.typed = null;
    this.refused.push({ text: s.text, at: Date.now() });
    bridge?.unsaid(s.id, NOT_TAKEN);
  }

  /** Take words that were not sent out of the prompt again. It was empty before, and the desk is held: nothing else is in it. */
  private async wipe(words: string): Promise<void> {
    const { desk } = this;
    for (let i = 0; i < 3; i++) {
      desk.hold();
      if (!(await this.until(() => promptOf(desk.screen), this.waits.key)) || !promptOf(desk.screen)?.text) return;
      desk.keys(this.title.vim ? WIPE_VIM : WIPE.repeat(words.split("\n").length + 1));
      if (await this.until(() => promptOf(desk.screen)?.empty, this.waits.key)) return;
    }
  }

  /** Stop is the brake: until the turn is over, the hooks let nothing more happen in it. */
  private async brake(turn: string): Promise<void> {
    const { screen } = this.desk;
    let before = "";
    let drawn = -1;
    // an Esc does not reach those
    this.endCommands(turn, false);
    for (let i = 0; this.turn === turn && !this.over; i++) {
      await this.pressing;
      if (this.turn !== turn) return;
      const d = this.away ? null : dialogOf(screen);
      // some dialogs stay open at an Esc: one that has not changed since then gets a no
      const no = d && d.head === before && Date.now() - this.desk.typedAt() > this.waits.stop ? keyFor(d, false) : null;
      before = d?.head ?? "";
      // each Esc closes one thing. At rest a second one would open Antigravity's history, and one that has had no
      // effect yet may still be on its way. In another conversation it would stop that one, and in the owner's editor
      // it is a key of that
      const takes = !this.away && screen.paste && !screen.lent && screen.drawn !== drawn && (i === 0 || isBusy(screen) || !promptOf(screen));
      if (no) this.desk.keys(no);
      else if (takes) {
        drawn = screen.drawn;
        this.desk.keys(ESCAPE);
      }
      // nobody there hears an Esc: then the command itself has to go
      if (i === (screen.lent ? 0 : 5)) this.endCommands(turn);
      await this.until(() => this.turn !== turn, this.waits.stop);
    }
  }

  // ---- dialogs ----

  private shown(c: Call): Dialog | null {
    const d = this.away ? null : dialogOf(this.desk.screen);
    return d && asksAbout(d, c) ? d : null;
  }

  /** Which dialog is open here, and which is gone. */
  private watch(): void {
    if (this.pressing) return;
    const now = Date.now();
    const d = this.away ? null : dialogOf(this.desk.screen);
    const about = d ? [...this.calls.values()].filter((c) => c.ask !== "over" && asksAbout(d, c)) : [];
    // the same command twice, and only one of them is meant
    const open = about.length === 1 && (about[0]!.name === ASKS || (keyFor(d!, true) && keyFor(d!, false))) ? about[0]! : null;
    if (open?.ask === "none") {
      open.ask = "open";
      if (open.name === ASKS) this.bridge?.question(open.id, open.args.questions.map((q: any) => ({ id: String(q.question), text: String(q.question), options: (q.options ?? []).map(String) })));
      else this.bridge?.approval(open.id, ...plain(open), detailOf(open.args));
    }
    for (const c of this.calls.values()) {
      if (c.ask !== "open") continue;
      if (c === open) c.lostAt = 0;
      else if (!c.lostAt) c.lostAt = now;
      else if (now - c.lostAt > this.waits.gone) this.closed(c);
    }
    // it asks for something, and nobody can tell from here what
    const question = this.state === "tool_use" && [...this.calls.values()].some((c) => c.name === ASKS);
    const asking = !open && (this.title.tool_confirmation_pending || question);
    if (!asking) {
      if (this.unread?.told) this.bridge?.over(this.unread.id);
      this.unread = null;
    } else if (!this.unread) this.unread = { id: `desk-${this.session.id}-${++this.count}`, since: now, told: false };
    else if (!this.unread.told && now - this.unread.since > this.waits.unread) {
      this.unread.told = true;
      this.bridge?.desk(this.unread.id);
    }
  }

  private closed(c: Call, allow?: boolean): void {
    if (c.ask === "open") this.bridge?.over(c.id, allow);
    c.ask = "over";
  }

  /**
   * Press keys in the dialog of this call, and only there. The screen may show one that has just been answered here,
   * and then the key would answer the next one. So the desk has to be still for a while, and then the mark of this
   * dialog is moved, there and back: once both show, all keys from before have had their effect, and it is still open.
   * Meanwhile nothing else can open or close it: what is typed here waits, and so does every hook that comes before
   * another dialog.
   */
  private async press(c: Call, act: (d: Dialog) => Promise<boolean>): Promise<void> {
    const still = () => Date.now() - this.desk.typedAt() > this.waits.still;
    await this.until(() => c.ask !== "open" || this.stopping || (!this.pressing && !this.typing && still()), this.waits.desk);
    if (c.ask !== "open" || this.stopping || this.pressing || this.typing) return;
    let done!: () => void;
    this.pressing = new Promise((resolve) => (done = resolve));
    this.desk.hold();
    let ok = false;
    try {
      const was = still() ? this.shown(c) : null;
      const d = was && (await this.proved(c, was));
      if (d) {
        ok = await act(d);
        if (!ok) this.desk.deafen(this.waits.stuck);
      } else if (was) await this.tidy();
    } finally {
      this.desk.release();
      this.pressing = null;
      done();
    }
    // still open, and the phone's answer had no effect: whoever sits there has to give it
    if (!ok && this.shown(c)) this.closed(c);
    this.look();
  }

  /** The dialog of this call, once it has shown that it is open and takes keys. */
  private async proved(c: Call, was: Dialog): Promise<Dialog | null> {
    // in a dialog for an approval, up from the top goes to its last choice, the no. A question has an end there
    const down = c.name === ASKS && was.selected === 0;
    /** `null` when it is gone, or does not do it */
    const moved = async (key: string, to: (selected: number) => boolean) => {
      let lostAt = 0;
      this.desk.keys(key);
      const now = await this.until(() => {
        const d = this.shown(c);
        if (d) return to(d.selected) ? d : null;
        lostAt ||= Date.now();
        return Date.now() - lostAt > this.waits.gone ? "gone" : null;
      }, this.waits.mark);
      return now === "gone" ? null : now;
    };
    if (!(await moved(down ? DOWN : UP, (n) => n !== was.selected))) return null;
    await this.ports.sleep(this.waits.settle);
    return this.shown(c) ? await moved(down ? UP : DOWN, (n) => n === was.selected) : null;
  }

  /** A key that came too late for its dialog has moved something in what is there now: put that back, by sight. */
  private async tidy(): Promise<void> {
    const { screen } = this.desk;
    for (let i = 0; i < 5; i++) {
      const [d, p] = [dialogOf(screen), promptOf(screen)];
      const last = d?.selected === (d?.choices.length ?? 0) - 1 && !d?.head.startsWith("Question");
      const key = d?.selected ? (last ? DOWN : UP) : !d && p?.text && squeeze(p.text) === squeeze(this.sent) ? DOWN : null;
      if (!key) return;
      this.desk.keys(key);
      await this.until(() => dialogOf(screen)?.selected !== d?.selected || promptOf(screen)?.text !== p?.text, this.waits.gone);
    }
  }

  private async decide(c: Call, d: Dialog, allow: boolean): Promise<boolean> {
    const key = keyFor(d, allow);
    if (!key) return false;
    this.desk.keys(key);
    // after a no the turn is over, and nothing else opens
    if (allow) this.desk.deafen(this.waits.deaf);
    const gone = !!(await this.until(() => !this.shown(c), this.waits.key));
    if (gone) this.closed(c, allow);
    return gone;
  }

  private async answer(c: Call, d: Dialog, answers: Record<string, string>): Promise<boolean> {
    const { desk } = this;
    for (let i = 0; i <= c.args.questions.length; i++) {
      const q = questionOf(d, c);
      const said = answers[q?.question] ?? "";
      if (!q || !said) return false;
      const page = d.head;
      // each page takes its time
      desk.hold();
      const at = d.choices.findIndex((x) => squeeze(x.label) === squeeze(said));
      const own = d.choices.find((x) => /^Write-in/.test(x.label));
      const choice = at >= 0 ? d.choices[at]! : own;
      if (!choice) return false;
      desk.keys(choice.key);
      if (at < 0) {
        if (!(await this.until(() => this.shown(c)?.field === "", this.waits.key))) return false;
        const words = said.replace(/\s+/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim();
        desk.keys(`\x1b[200~${words}\x1b[201~`);
        if (!(await this.until(() => squeeze(this.shown(c)?.field ?? "") === squeeze(words), this.waits.key))) return false;
        desk.keys("\r");
      } else if (q.is_multi_select) {
        const marked = await this.until(() => {
          const now = this.shown(c);
          return now?.choices[at]?.checked ? now : null;
        }, this.waits.key);
        if (!marked) return false;
        desk.keys(/enter Submit/.test(marked.keys) ? "\r" : "\x1b[C");
      }
      const next = await this.until(() => {
        const now = this.shown(c);
        return !now ? "gone" : now.head !== page ? now : null;
      }, this.waits.key);
      if (next === "gone") {
        desk.deafen(this.waits.deaf);
        this.closed(c, true);
        return true;
      }
      if (!next) return false;
      d = next;
    }
    return false;
  }
}

/** Antigravity leaves a request that was stopped in the conversation without a mark, and the agent would act on it. */
const takenBack = (words: string): string =>
  `The user stopped this request: "${cut(words.split("\n\n[")[0]!, 500)}". Do not act on it and do not go on with that work, although it is still in the conversation. It counts again only if they ask for it once more after that.`;
