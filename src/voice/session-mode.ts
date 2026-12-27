// Talking to one of many sessions: which one, how that changes, and what each
// of them asks. The conversation hands over what it hears once the agent side
// has sent its sessions; what goes to an agent and what is said goes back
// through the ports.
import { plainChoice } from "../shared/choice.js";
import type { AgentToVoice, SessionInfo, VoiceToAgent } from "../shared/link.js";
import type { Phrase, ToPhone } from "../shared/phone.js";
import { LINES } from "./lines.js";
import { Questions, type Question, type QuestionPorts } from "./questions.js";
import { choose, matchSessionCommand, standsFor, type Choice, type Place, type SessionCommand } from "./session-commands.js";
import { goneLine, listLines, questionLine, talkingTo, whichLine } from "./session-lines.js";
import { Sessions } from "./sessions.js";

/** How long a change of focus may go unanswered before the owner hears that it failed. */
export const SWITCH_TIMEOUT_MS = 10_000;

/** Sent to the phone when a session it picked cannot be focused. */
export const FOCUS_NOT_SENT = "Not connected to the agent; the session wasn't changed.";

/** Room for the names a new session can have, in characters: the whole list of sessions goes in one message with them. */
const NAMES_CAP = 20_000;

/** What the owner knew when they began to say something. */
export interface Moment {
  /** the last question they had heard: their words can be its answer */
  question: string | null;
  /** how often the focus had moved, or failed to, without their voice */
  moves: number;
}

export interface SessionPorts extends QuestionPorts {
  send(m: VoiceToAgent): boolean;
  phone(m: ToPhone): void;
  /** The phone's, from its hello. */
  protocol(): number;
  /** Why words cannot reach the agent now, or null. */
  down(): string | null;
  say(text: string): void;
  /** Say that their words were not sent: a line they must hear. */
  refuse(line: string): void;
  /** The owner's own command that these words are. */
  own(text: string): Phrase | undefined;
  /** Tell of this question in another session, once the owner is not talking. */
  announce(q: Question, line: string): void;
  /** Send words to the focused session. `question`: the id of the one they answer. */
  turn(text: string, session: string, question?: string): void;
  /** Stop speaking: the focus may change. */
  cut(): void;
  /** The focus is on this one now: what others say is not for the owner's ears. */
  moved(focus: string | null): void;
  /** Tell of replies that ended and were cut before any of them was heard. */
  unheard(): void;
  switchTimeoutMs?: number;
}

/** A change of focus the agent side has not confirmed. */
interface Switch {
  to: string;
  isNew: boolean;
  /** words for the new focus: sent now they could still reach the old one, if the change fails */
  held: string[];
  timer: ReturnType<typeof setTimeout>;
}

export class SessionMode {
  /** Off until the agent side sends its sessions. */
  on = false;
  private readonly sessions = new Sessions();
  private switching: Switch | null = null;
  private choice: Choice | null = null;
  /** the focus was said since the link came up */
  private introduced = false;
  /** a phone is there to hear it */
  private listener = false;
  /** the last introduction had no listener: it is said again to the next one */
  private missed = false;
  private lastToPhone = "";

  private readonly questions: Questions;
  private moves = 0;

  constructor(private readonly o: SessionPorts) {
    this.questions = new Questions(o);
  }

  // ---- the owner ----

  /** What the owner knows now. */
  get moment(): Moment {
    return { question: this.questions.heard, moves: this.moves };
  }

  /** Take words that plainly name an option of the question the owner had heard. They may sound like a command. */
  answer(text: string, knew: Moment): boolean {
    const q = this.on && !this.switching ? this.questions.of(this.sessions.focus) : undefined;
    if (!q || knew.moves !== this.moves || !this.questions.answers(q, knew.question) || plainChoice(text, q.options) === null) return false;
    this.choice = null;
    this.words(text, knew);
    return true;
  }

  /** `knew`: the moment they began to say it. */
  heard(text: string, knew = this.moment): void {
    this.listener = true;
    // words begun before the voice asked are no answer to it
    const choice = knew.moves === this.moves ? this.choice : null;
    this.choice = null;
    let c = (choice && choose(text, choice, this.sessions)) ?? matchSessionCommand(text, this.sessions);
    const own = c ? undefined : this.o.own(text);
    if (own?.does === "say") {
      this.o.phone({ t: "meant", text: own.text! });
      return this.words(own.text!, knew);
    }
    if (own) c = standsFor(own, this.sessions);
    if (!c) return this.words(text, knew);
    const down = this.o.down();
    if (down) return c.do === "list" || c.do === "who" ? this.o.say(down) : this.astray(down);
    this.act(c, knew);
  }

  /** The owner asked for another session and does not get it: what they are already saying was begun for that one. */
  private astray(line: string): void {
    this.moves++;
    this.o.refuse(line);
  }

  private act(c: SessionCommand, knew: Moment): void {
    switch (c.do) {
      case "list": return this.sessions.list.length ? this.list(this.sessions.list) : this.o.say(LINES.noSessions);
      case "who": return this.sessions.focus === null ? this.o.say(LINES.noSession) : this.introduce();
      // named outright: wherever the focus was, these words are for it
      case "focus": return this.switchTo(c.id, c.then, { ...knew, moves: this.moves });
      case "choose":
        this.astray(LINES.severalSessions);
        return this.offer(c.among, c.then);
      case "unknown": return this.astray(LINES.unknownSession);
      case "new": return this.newSession(c);
      case "which": {
        const all = c.kind === "project" ? this.sessions.projects : this.sessions.harnesses;
        this.choice = { kind: c.kind, names: c.names.length ? c.names : all, place: c.place };
        return this.astray(whichLine(c.kind, c.names, all, c.place.exact ? c.place[c.kind] : undefined));
      }
    }
  }

  /** What is missing comes from the focused session. */
  newSession({ project, harness }: Place = {}, byPhone = false): void {
    const down = this.o.down();
    if (down) return this.astray(down);
    if (byPhone) this.moves++;
    const id = crypto.randomUUID();
    this.change({ t: "newSession", id, ...(project !== undefined && { project }), ...(harness !== undefined && { harness }) }, id, true);
  }

  /** The phone started one. */
  started(place: Place): void {
    if (!this.on) return this.o.phone({ t: "error", text: LINES.newSessionFailed });
    this.newSession(place, true);
  }

  /** The phone picked a session. */
  picked(id: string): void {
    if (!this.on) return;
    const down = this.o.down();
    if (!down && this.sessions.get(id)) {
      if (id !== this.target) this.moves++;
      return this.switchTo(id);
    }
    this.o.phone({ t: "error", text: down ? FOCUS_NOT_SENT : LINES.unknownSession });
    this.tellPhone(true);
  }

  /** The owner said a command of the voice's: what it had asked them is not answered. */
  unasked(): void {
    this.choice = null;
  }

  /** The owner said stop: words that wait for a new focus are not sent either. */
  stop(): void {
    if (this.switching) this.switching.held = [];
  }

  /** The owner made a sound that brought the agent nothing: a question it cut is asked again. */
  resume(): void {
    const q = this.on && !this.switching ? this.questions.of(this.sessions.focus) : undefined;
    if (!q) return;
    if (!this.listener && !this.questions.answers(q, this.questions.heard)) this.missed = true;
    this.questions.askAgain(q);
  }

  /** The mouth is about to be stopped. */
  cutting(): void {
    this.questions.cutting();
  }

  /** Every question still open, by id: the others are over. */
  waiting(ids: ReadonlySet<string>): void {
    this.questions.only(ids);
  }

  /** A line of this turn starts to sound. */
  sounding(turnId: string): void {
    this.questions.sounding(turnId);
  }

  /** The audio went off: questions are read on the phone. */
  silent(): void {
    this.questions.shown();
  }

  /** Whether what this session says is for the owner's ears now. */
  speaks(session: string | undefined): boolean {
    return !this.on || session === undefined || session === this.target;
  }

  /** The session the owner's words are for: the focus, or the one it is moving to. */
  private get target(): string | null {
    return this.switching ? this.switching.to : this.sessions.focus;
  }

  /** The focused agent cannot go on until the owner answers it. */
  get blocked(): boolean {
    const state = this.on ? this.sessions.focused?.state : undefined;
    return state === "needsApproval" || state === "needsAnswer";
  }

  info(id: string): SessionInfo | undefined {
    return this.sessions.get(id);
  }

  private words(text: string, knew: Moment): void {
    // meant for the session that had the focus then
    if (knew.moves !== this.moves && (this.switching || this.sessions.focus !== null)) return this.o.refuse(LINES.notSent);
    if (this.switching) return void this.switching.held.push(text);
    const down = this.o.down();
    if (down) return this.o.refuse(down);
    const { focus } = this.sessions;
    if (focus === null) {
      if (!this.sessions.list.length) return this.o.refuse(LINES.noSessions);
      this.o.refuse(LINES.whichSession);
      return this.offer(this.sessions.list);
    }
    const q = this.questions.of(focus);
    // said before the question was heard: the agent waits for its answer, and could not take them
    if (q && !this.questions.answers(q, knew.question)) {
      this.o.refuse(LINES.askedFirst);
      return this.questions.missed(q);
    }
    if (q) this.questions.forget(q.id);
    this.o.turn(text, focus, q?.id);
    if (q) this.resume();
  }

  /** Speak these sessions; the next utterance may be the number or the name of one. */
  private offer(among: readonly SessionInfo[], then?: string): void {
    this.list(among);
    this.choice = { among, ...(then !== undefined && { then }) };
  }

  private list(list: readonly SessionInfo[]): void {
    this.sessions.listed(list);
    for (const line of listLines(list)) this.o.say(line);
  }

  // ---- the focus ----

  private switchTo(id: string, words?: string, knew = this.moment): void {
    const there = this.target === id;
    // words for a session that cannot be focused must not go to the one that is
    if (!there && !this.change({ t: "focus", id }, id)) return;
    if (words !== undefined) this.words(words, knew);
    else if (there && !this.switching) this.introduce();
  }

  /** Ask the agent side for another focus. False when it cannot be asked. */
  private change(m: VoiceToAgent, to: string, isNew = false): boolean {
    const unsent = this.settle();
    this.choice = null;
    // before the agent side ends the old session's turns: their last words stay unsaid
    this.o.cut();
    if (unsent) this.o.refuse(LINES.notSent);
    if (!this.o.send(m)) {
      this.astray(LINES.notConnected);
      return false;
    }
    const timer = setTimeout(() => this.failed(isNew ? LINES.newSessionFailed : LINES.switchFailed), this.o.switchTimeoutMs ?? SWITCH_TIMEOUT_MS);
    (timer as any).unref?.();
    this.switching = { to, isNew, held: [], timer };
    return true;
  }

  /** The change under way is over. True when words waited for it. */
  private settle(): boolean {
    const s = this.switching;
    this.switching = null;
    clearTimeout(s?.timer);
    return !!s?.held.length;
  }

  private failed(line: string): void {
    // what the owner is saying was begun for the session that did not come
    this.moves++;
    const unsent = this.settle();
    this.o.say(line);
    if (unsent) this.o.refuse(LINES.notSent);
    this.introduce();
    this.o.unheard();
    this.tellPhone(true);
  }

  /** Say who the owner is talking to, and what it asks. `held`: words said for it before this. */
  private introduce(isNew = false, held: string[] = []): void {
    const { focus, focused } = this.sessions;
    if (focus === null) return;
    this.introduced = true;
    this.missed = !this.listener;
    this.o.say(talkingTo(focused, isNew));
    const q = this.questions.of(focus);
    if (q && held.length) this.o.refuse(LINES.askedFirst);
    if (q) return this.questions.ask(q);
    for (const text of held) this.words(text, this.moment);
  }

  /** The focus left `was`: what it asked and the owner never heard is told like another session's. */
  private leave(was: string | null): void {
    if (was === null || was === this.sessions.focus || !this.questions.left(was)) return;
    this.announce(this.questions.of(was)!);
  }

  // ---- the agent side ----

  update(m: Extract<AgentToVoice, { t: "sessions" }>): void {
    const { focus: was, focused: before } = this.sessions;
    this.sessions.update(m);
    this.on = true;
    this.questions.keep((id) => !!this.sessions.get(id));
    this.tellPhone();
    const { focus } = this.sessions;
    const s = this.switching;
    if (s && focus === s.to) {
      this.settle();
      this.o.moved(focus);
      this.introduce(s.isNew, s.held);
      this.leave(was);
      return this.o.unheard();
    }
    if (s) {
      if (was !== focus) this.leave(was);
      if (!s.isNew && !this.sessions.get(s.to)) this.failed(LINES.unknownSession);
      // else it was sent before the change got there
      return;
    }
    if (was !== null && was !== focus) {
      // not by the owner's voice or phone: the session left, or another hand moved the focus
      this.moves++;
      this.o.cut();
      this.o.moved(focus);
      if (before && !this.sessions.get(was)) this.o.say(goneLine(before));
      if (focus === null) this.o.say(LINES.noSession);
    }
    if (was !== focus || !this.introduced) this.introduce();
    if (was !== focus) {
      this.leave(was);
      this.o.unheard();
    }
  }

  /** The agent side cannot make this new session, and says why. True when it is the one waited for. */
  refused(id: string, why: string): boolean {
    if (this.switching?.to !== id) return false;
    this.failed(why);
    return true;
  }

  asks(q: Question): void {
    if (!this.questions.add(q)) return;
    if (q.session !== this.target) this.announce(q);
    // else it is asked once the change is confirmed, or after the ones before it
    else if (!this.switching && this.questions.of(q.session) === q) {
      if (!this.listener) this.missed = true;
      this.questions.ask(q);
    }
  }

  private announce(q: Question): void {
    if (this.questions.announce(q)) this.o.announce(q, questionLine(this.sessions.get(q.session)));
  }

  /** This question is over. */
  forget(id: string): void {
    this.questions.forget(id);
    this.resume();
  }

  /** The link dropped: nothing under way is confirmed any more, and what is still asked is sent again. */
  linkDown(): void {
    this.introduced = false;
    this.choice = null;
    this.questions.reset();
    if (this.switching) this.moves++;
    if (this.settle()) this.o.refuse(LINES.notSent);
  }

  /** A fresh agent host: what it asks, it asks again. */
  restarted(): void {
    this.questions.reset();
  }

  /** The single-Claude agent side is back. */
  off(): void {
    if (!this.on) return;
    this.settle();
    this.sessions.update({ t: "sessions", sessions: [], focus: null, projects: [], harnesses: [] });
    this.tellPhone();
    this.linkDown();
    this.on = false;
  }

  // ---- the phone ----

  /** A phone is in the room. */
  joined(): void {
    this.listener = true;
    if (!this.on) return;
    this.tellPhone(true);
    if (this.missed && this.introduced && !this.switching) this.introduce();
  }

  left(): void {
    this.listener = false;
  }

  private tellPhone(force = false): void {
    if (!this.on || this.o.protocol() < 2) return;
    const { list, focus, projects, harnesses } = this.sessions;
    const m: ToPhone = { t: "sessions", sessions: [...list], focus, projects: within(NAMES_CAP, projects), harnesses: [...harnesses] };
    const same = JSON.stringify(m);
    if (!force && same === this.lastToPhone) return;
    this.lastToPhone = same;
    this.o.phone(m);
  }
}

/** As many of these, from the first, as fit in `cap` characters. */
function within(cap: number, names: readonly string[]): string[] {
  let left = cap;
  return names.filter((n) => (left -= n.length) >= 0);
}
