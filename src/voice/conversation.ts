// The voice side's conversation: frames from the room in, turns to the agent
// out, the agent's streamed replies spoken sentence by sentence, and the phone
// told everything. Speech and the agent meet only here.
import type { AgentToVoice, Effort, Mode, ModeChoice, VoiceToAgent, Verbosity } from "../shared/link.js";
import type { FromPhone, ToPhone } from "../shared/phone.js";
import { AgentPhase } from "./agent-phase.js";
import { Announcements } from "./announcements.js";
import { PendingApprovals } from "./approvals.js";
import { matchCommand, type Command } from "./commands.js";
import { DEFAULT_EAR_SETTINGS, Ear, type EarSettings } from "./ear.js";
import { HeldLines, type Cuttable } from "./held.js";
import { LINES } from "./lines.js";
import { Mouth, type PhonePort, type Speaker, type Tts } from "./mouth.js";
import type { Phrases } from "./phrases.js";
import { Replies } from "./replies.js";
import { SentenceCollector } from "./sentences.js";
import { approvalLine, eventLine, unmarked, failedLine, saidLine } from "./session-lines.js";
import { SessionMode, type Moment } from "./session-mode.js";
import { TryOuts } from "./try-out.js";
import { ClosedTurns } from "./turns.js";
import { speakable } from "./speakable.js";

export type { PhonePort, Speaker, Tts };

export interface Stt {
  transcribe(pcm16k: Int16Array): Promise<string>;
}

export interface AgentPort {
  /** False when the link is not up and the message was not sent. */
  send(m: VoiceToAgent): boolean;
}

/** The agent host's default approval timeout; the phone shows the deadline. */
export const APPROVAL_TIMEOUT_MS = 1_800_000;
/** How long the owner's words may go unacknowledged before they are told. */
export const GOT_TIMEOUT_MS = 5000;

export interface VoiceConversationOptions {
  stt: Stt;
  tts: Tts;
  speaker: Speaker;
  agent: AgentPort;
  phone: PhonePort;
  verbosity?: Verbosity;
  /** Keep the one the owner chose for the next start. */
  saveVerbosity?: (v: Verbosity) => void;
  ear?: Partial<EarSettings>;
  /** Epoch-ms clock for approval deadlines. */
  now?: () => number;
  approvalTimeoutMs?: number;
  /** The model and effort the agent host starts with. */
  model: string;
  effort: Effort;
  /** How long the agent side may take to say it has the owner's words. */
  gotTimeoutMs?: number;
  /** How long the agent side may take to change session. */
  switchTimeoutMs?: number;
  /** How long after its last text a reply still holds back news of other sessions. */
  replyGapMs?: number;
  /** Before the number in the ids of the owner's turns: a voice that restarted must not use the old ones again. */
  turnPrefix?: string;
  /** Where the phone's `log` messages go; dropped when absent. */
  phoneLog?: { write(level: "info" | "error", text: string): void };
  /** The owner's own voice commands; without it there are none, and the phone hears of none. */
  phrases?: Phrases;
  /** How long the owner has to begin saying a phrase they try out. */
  listenMs?: number;
}

/** An owner who is back later than this had left, or no longer knows what they were saying. */
const CUT_OFF_MS = 300_000;

interface Turn extends Cuttable {
  origin: "owner" | "agent";
  /** the session it belongs to, in session mode */
  session?: string;
  collector: SentenceCollector;
  /** the next sentence index */
  sentences: number;
  /** its first sentence, and whether anything of it was heard */
  first?: string;
  sounded?: boolean;
}

/** Sent to the phone when a decision cannot reach the agent. */
export const DECIDE_NOT_SENT = "Not connected to the agent; your answer wasn't sent.";

/** Sent to the phone when a settings change cannot reach the agent. */
export const SETTINGS_NOT_SENT = "Not connected to the agent; the change wasn't made.";
/** The same when the owner wants to be asked again: that is not given up. */
export const ASK_NOT_SENT = "Not connected to the agent; asking is turned on again once it is.";

/** Sent to the phone when the microphone went off before the end of what was being said. */
export const MUTED = "Muted before the end of your turn, so your last words weren't sent.";

/** System lines go to the mouth under this turn id, announcements under one of their own that begins with it. */
const VOICE_TURN = "voice";
const isReply = (turnId: string) => !turnId.startsWith(VOICE_TURN) && !turnId.startsWith("question-");

/** One message to the phone may be 60,000 bytes, and a character can take six of them. */
const PIECE = 9_000;
function* pieces(text: string): Generator<string> {
  for (let at = 0, end: number; at < text.length; at = end) {
    end = at + PIECE;
    // not between the two halves of an emoji
    if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
    yield text.slice(at, end);
  }
}

const approvalKey = (id: string) => `approval ${id}`;
const questionKey = (id: string) => `question ${id}`;

export class VoiceConversation {
  private readonly ear: Ear;
  private readonly mouth: Mouth;
  private verbosity: Verbosity;
  private model: string;
  private effort: Effort;
  /** The focused session's, as the agent side last said; none without sessions. */
  private mode: Mode | undefined;
  private nextMode: ModeChoice | undefined;
  /** The owner chose to be asked: the id of that choice, until the agent side says it has it. */
  private ask: string | null = null;
  private asks = 0;
  /** The last link may have lost it. */
  private askAgain = false;

  private readonly turns = new Map<string, Turn>();
  /** owner turns sent and not ended: the status's `thinking` */
  private readonly ownerTurns = new Set<string>();
  /** turns a link drop closed here */
  private readonly closed = new ClosedTurns();
  private readonly jobs = new Set<string>();
  private sentTurns = 0;
  private linkUp = false;
  private everUp = false;
  /** settings went to the agent: its states until the restart they cause still carry the old values */
  private settingsInFlight = false;
  private readonly agentPhase = new AgentPhase();
  /** a phone is there: what the voice announces waits for one */
  private here = false;
  /** when it went in the middle of the owner's words */
  private cutOffAt = -Infinity;
  private audio = true;
  private mic = true;
  private lines = 0;
  /** what would start speaking while the owner is mid-utterance waits here */
  private readonly gate: HeldLines;
  private readonly approvals: PendingApprovals;
  /** one of many sessions, once the agent side sends them */
  private readonly sessions: SessionMode;
  private readonly announcements: Announcements;
  private readonly replies: Replies;
  private backend: "claude" | "t3" | undefined;
  /** what the phone said in its hello; it may not have said it yet */
  private protocol = 1;
  /** when the owner began the utterance under way */
  private began: Moment = { question: null, moves: 0 };
  private readonly tryOuts: TryOuts;
  /** whether the built-in commands the phone last got were those with sessions; undefined until its hello */
  private toldSessions: boolean | undefined;
  /** the turns the utterance under way cut */
  private barged: Turn[] = [];
  /** the news of sessions that came, by id */
  private readonly told = new Set<string>();
  /** turns the agent side has not said it has */
  private readonly unsure = new Map<string, ReturnType<typeof setTimeout>>();
  /** what the agent got from the owner: turns, and stops */
  private reached = 0;
  /** how often the owner tapped Stop: that takes back what they had just said */
  private taps = 0;
  /** the voice's own lines for a phone with the audio off, until they go out together */
  private unspoken: string[] = [];
  /** utterances being transcribed or acted on */
  private transcribing = 0;
  private lastStatus = "";
  /** transcriptions in the order their utterances ended */
  private hearing: Promise<void> = Promise.resolve();

  constructor(private readonly o: VoiceConversationOptions) {
    this.verbosity = o.verbosity ?? "normal";
    this.model = o.model;
    this.effort = o.effort;
    this.approvals = new PendingApprovals({
      phone: o.phone, now: o.now ?? Date.now, timeoutMs: o.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS,
      protocol: () => this.protocol,
    });
    this.mouth = new Mouth({
      tts: o.tts,
      speaker: o.speaker,
      phone: { send: (m) => this.sounding(m) },
      onSpeaking: (on) => {
        this.ear.speaking = on;
        if (!on) this.announcements.release();
      },
      onFailed: (e) => this.fail(`could not speak: ${e.message}`),
    });
    this.ear = new Ear({
      ...DEFAULT_EAR_SETTINGS,
      ...o.ear,
      onUtterance: (pcm) => this.onUtterance(pcm),
      onSpeechStart: () => {
        this.began = this.sessions.moment;
        this.tryOuts.begins();
      },
      onBargeIn: () => (this.barged = this.bargeIn()),
    });
    this.gate = new HeldLines(this.mouth, () => this.ear.inUtterance);
    const coming = (turnId: string) => this.coming(turnId);
    const unsay = (turnId: string) => {
      this.gate.forget(turnId);
      this.mouth.forget(turnId);
    };
    this.replies = new Replies({ quiet: () => this.announcements.release(), gapMs: o.replyGapMs });
    this.announcements = new Announcements({
      say: (turnId, text) => (this.audio ? this.gate.say({ turnId, index: 0, text }, true) : this.say(text)),
      unsay,
      coming,
      ownerBusy: () => !this.here || this.ear.inUtterance || this.transcribing > 0,
      replying: () => this.replying(),
    });
    this.tryOuts = new TryOuts({
      answer: ({ phrase, id }, text) => o.phone.send(o.phrases!.tryOut(text, phrase, id)),
      ms: o.listenMs,
    });
    this.sessions = new SessionMode({
      send: (m) => this.linkUp && o.agent.send(m),
      phone: (m) => o.phone.send(m),
      protocol: () => this.protocol,
      down: () => this.down(),
      say: (text) => this.say(text),
      refuse: (line) => this.announcements.now(line),
      own: (text) => o.phrases?.match(text),
      announce: (q, line) => this.announcements.add(line, false, questionKey(q.id)),
      aside: (turnId, text) => this.aside(turnId, text),
      coming,
      unsay,
      turn: (text, session, question) => this.sendTurn(text, { session, ...(question !== undefined && { question }) }),
      cut: () => {
        this.gate.dropReplies();
        this.cut();
      },
      moved: (focus) => this.moved(focus),
      unheard: () => this.tellUnheard(),
      switchTimeoutMs: o.switchTimeoutMs,
      turnPrefix: o.turnPrefix,
    });
  }

  // ---- the room ----

  /** One 48 kHz mono frame of the owner's microphone. */
  onFrame(frame48k: Int16Array): void {
    this.phoneHere();
    if (!this.mic) return;
    this.ear.push(frame48k);
    if (this.ear.inUtterance) return;
    this.tryOuts.quiet();
    // the sound that cut these was no utterance
    if (this.barged.length) this.resume(this.takeBarged());
    if (this.gate.waiting) this.gate.release();
    if (this.announcements.waiting) this.announcements.release();
  }

  private onUtterance(pcm16k: Int16Array): void {
    this.transcribing++;
    // what they knew when they began: a question or a change of focus since then is not what they meant
    const knew = this.began;
    const barged = this.takeBarged();
    const tryOut = this.tryOuts.take();
    const { taps } = this;
    // each link catches its own errors, so one bad utterance never stops the ones after it
    this.hearing = this.hearing.then(async () => {
      let text: string;
      try {
        text = (await this.o.stt.transcribe(pcm16k)).trim();
      } catch (e) {
        if (this.taps === taps) this.resume(barged);
        this.fail(`transcription failed: ${(e as Error).message}`);
        if (tryOut) this.tryOuts.answer(tryOut);
        else this.announcements.now(LINES.notSent);
        return;
      }
      const { reached } = this;
      try {
        if (tryOut) {
          this.tryOuts.answer(tryOut, text);
          if (matchCommand(text, true) === "stop") this.command("stop");
        } else if (text && taps !== this.taps && matchCommand(text, true) !== "stop") {
          this.o.phone.send({ t: "heard", text });
          this.announcements.now(LINES.notSent);
        } else if (text) this.heard(text, knew);
      } catch (e) {
        this.fail((e as Error).message);
      }
      if (this.reached === reached && this.taps === taps) this.resume(barged);
      else this.replies.clear();
    }).finally(() => {
      this.transcribing--;
      this.announcements.release();
    });
  }

  private fail(text: string): void {
    console.error(`voice: ${text}`);
    try {
      this.o.phone.send({ t: "error", text });
    } catch {}
  }

  /** The voice is talking and the owner talks over it: stop the voice, not the agent. Returns the turns it cut. */
  private bargeIn(): Turn[] {
    const cut = [...this.turns.values()].filter((t) => t.voiced && !t.silenced);
    for (const turn of cut) turn.silenced = true;
    this.cut();
    return cut;
  }

  /** Cut what sounds and all that is queued. News that had not begun goes back in line. */
  private cut(): void {
    this.sessions.cutting();
    this.announcements.putBack();
    this.mouth.stop();
    // after the lines this cut makes room for; no frame may come to do it, with the mic off
    queueMicrotask(() => this.announcements.release());
  }

  private takeBarged(): Turn[] {
    const cut = this.barged;
    this.barged = [];
    return cut;
  }

  /** The owner's sound brought the agent nothing, so it goes on, and its runs are long: so does what the voice says of it. */
  private resume(cut: Turn[]): void {
    if (!this.sessions.on) return;
    for (const turn of cut) turn.silenced = false;
    this.sessions.resume();
    this.tellUnheard();
  }

  private heard(text: string, knew = this.sessions.moment): void {
    this.o.phone.send({ t: "heard", text });
    const command = matchCommand(text, !this.sessions.on || knew.question !== null || this.replies.asking);
    // "Continue" may be an option of the question
    if (command !== "stop" && this.sessions.answer(text, knew)) return;
    if (command) {
      this.sessions.unasked();
      this.command(command);
    } else if (this.sessions.on) this.sessions.heard(text, knew);
    else this.alone(text);
  }

  /** Without sessions the owner's words are for the one agent, and none of their own commands can go to another. */
  private alone(text: string): void {
    const own = this.o.phrases?.match(text);
    if (own && own.does !== "say") return this.say(this.down() ?? (own.does === "new" ? LINES.newSessionFailed : LINES.unknownSession));
    if (own) this.o.phone.send({ t: "meant", text: own.text! });
    this.sendTurn(own?.text ?? text);
  }

  private settings(m: Extract<FromPhone, { t: "settings" }>): void {
    if (this.t3) return this.sessionSettings(m);
    const change: { model?: string; effort?: Effort } = {};
    if (m.model !== undefined && m.model !== this.model) change.model = m.model;
    if (m.effort !== undefined && m.effort !== this.effort) change.effort = m.effort;
    if (change.model !== undefined || change.effort !== undefined) {
      // the coordinator restarts and resumes its session: that restart is not announced
      if (!this.linkUp || !this.o.agent.send({ t: "settings", ...change })) {
        this.o.phone.send({ t: "error", text: SETTINGS_NOT_SENT });
        this.sendSettings();
        return;
      }
      this.agentPhase.askedRestart();
      this.settingsInFlight = true;
      if (change.model !== undefined) this.model = change.model;
      if (change.effort !== undefined) this.effort = change.effort;
    }
    if (m.verbosity !== undefined) this.setVerbosity(m.verbosity);
    this.sendSettings();
  }

  /** They act on the focused session, or not at all: the agent's next state says which. No restart follows. */
  private sessionSettings({ verbosity, model, effort, mode }: Extract<FromPhone, { t: "settings" }>): void {
    if (verbosity !== undefined) this.setVerbosity(verbosity);
    if (model !== undefined || effort !== undefined || mode !== undefined) {
      const m: VoiceToAgent = {
        t: "settings", ...(model !== undefined && { model }), ...(effort !== undefined && { effort }), ...(mode !== undefined && { mode }),
      };
      if (mode !== undefined) this.ask = mode === "ask" ? `ask-${++this.asks}` : null;
      if (mode === "ask") m.id = this.ask!;
      if (!this.linkUp || !this.o.agent.send(m)) this.o.phone.send({ t: "error", text: mode === "ask" ? ASK_NOT_SENT : SETTINGS_NOT_SENT });
    }
    this.sendSettings();
  }

  private setVerbosity(v: Verbosity): void {
    if (v === this.verbosity) return;
    this.verbosity = v;
    try {
      this.o.saveVerbosity?.(v);
    } catch (e) {
      console.error(`voice: the reply length couldn't be saved: ${(e as Error).message}`);
    }
  }

  /** The choice to be asked that the last link may have lost goes out once on this one, before any words. */
  private askIfNeeded(): void {
    if (this.ask !== null && this.askAgain) this.o.agent.send({ t: "settings", mode: "ask", id: this.ask });
    this.askAgain = false;
  }

  private sendSettings(): void {
    const { verbosity, model, effort, mode, nextMode } = this;
    this.o.phone.send({ t: "settings", verbosity, model, effort, ...(mode && { mode }), ...(nextMode && { nextMode }) });
  }

  private command(c: Command, byPhone = false): void {
    switch (c) {
      case "stop":
        this.reached++;
        if (byPhone) {
          // before it counts: what the owner said until now ends here, and is taken back like one being transcribed
          if (this.ear.pausing) this.ear.part();
          this.taps++;
        }
        this.silenceAll();
        this.replies.clear();
        this.cut();
        this.sessions.stop();
        if (!this.o.agent.send({ t: "interrupt" })) this.announcements.now(LINES.notStopped);
        this.announcements.release();
        return;
      case "new conversation":
        if (this.sessions.on) return this.sessions.newSession({}, byPhone);
        this.silenceAll();
        this.mouth.stop();
        if (this.linkUp && this.o.agent.send({ t: "newConversation" })) {
          this.agentPhase.askedRestart();
          this.closed.clear();
          this.say(LINES.newConversation);
        } else this.say(LINES.notConnected);
        return;
      case "audio off":
      case "audio on":
        this.setAudio(c === "audio on");
        return;
      case "continue":
        // nothing spoken approves anything: approvals are made in the app
        this.say(this.approvals.size > 0 ? LINES.approveOnPhone : LINES.nothingWaiting);
        return;
    }
  }

  private sendTurn(text: string, to: { session?: string; question?: string } = {}): void {
    const turnId = `${this.o.turnPrefix ?? "o"}-${this.sentTurns + 1}`;
    const down = this.down();
    if (!down) this.askIfNeeded();
    if (down || !this.o.agent.send({ t: "turn", turnId, text, verbosity: this.verbosity, ...to })) {
      const line = down ?? LINES.notConnected;
      if (to.session === undefined) this.say(line);
      else this.announcements.now(line);
      return;
    }
    if (to.session !== undefined) this.unsure.set(turnId, setTimeout(() => this.maybeLost([turnId]), this.o.gotTimeoutMs ?? GOT_TIMEOUT_MS));
    this.sentTurns++;
    this.reached++;
    this.replies.asking = false;
    this.ownerTurns.add(turnId);
    if (to.session !== undefined) this.turn(turnId).session = to.session;
    this.status();
  }

  /** The agent side never said it has these words: a dead connection takes them without a word. */
  private maybeLost(turnIds: string[]): void {
    for (const id of turnIds) {
      clearTimeout(this.unsure.get(id));
      this.unsure.delete(id);
    }
    if (turnIds.length) this.announcements.now(LINES.maybeLost);
  }

  /** Why the agent cannot take words now, or null when it can. */
  private down(): string | null {
    return this.linkUp ? this.agentPhase.down : LINES.notConnected;
  }

  private setAudio(on: boolean): void {
    this.audio = on;
    if (!on) {
      const waiting = this.here ? this.announcements.take() : [];
      this.gate.clear();
      this.replies.clear();
      this.sessions.silent();
      this.mouth.stop();
      for (const line of waiting) this.say(line);
    }
    this.status();
  }

  // ---- the agent ----

  /** `asked`: the owner changed what the agent side runs on, and it restarts for that. That is no news to them. */
  onAgentConnection(up: boolean, asked = false): void {
    if (up === this.linkUp) return;
    this.linkUp = up;
    if (up) {
      // not ready yet: the agent's state, sent on every welcome, says what it is (and whether it is back)
      this.agentPhase.linkUp(this.everUp && !asked ? "drop" : "first");
      this.askAgain = true;
      this.everUp = true;
      this.status();
      return;
    }
    this.agentPhase.linkDown();
    this.settingsInFlight = false;
    // the agent cannot finish what was open, and its jobs went with it as far as we can tell
    this.closed.close([...this.turns.keys(), ...this.ownerTurns]);
    this.turns.clear();
    this.ownerTurns.clear();
    this.jobs.clear();
    this.status();
    if (!asked) this.say(LINES.lost);
    this.maybeLost([...this.unsure.keys()]);
    this.sessions.linkDown();
    this.announcements.release();
  }

  onAgent(m: AgentToVoice): void {
    if (this.closed.ignores(m)) return;
    switch (m.t) {
      case "hello":
        return;
      case "agent":
        this.agentState(m);
        return;
      case "got":
        clearTimeout(this.unsure.get(m.turnId));
        this.unsure.delete(m.turnId);
        if (m.turnId === this.ask) this.ask = null;
        return;
      case "turnStart": {
        // a stop may have silenced it before its start arrived
        const turn = this.turn(m.turnId);
        turn.origin = m.origin;
        turn.session = m.session ?? turn.session;
        if (this.t3 && m.origin === "owner" && !this.ownerTurns.has(m.turnId)) {
          // open since before the link dropped, or since another voice
          this.ownerTurns.add(m.turnId);
          this.status();
        }
        return;
      }
      case "blockStart":
        this.o.phone.send({ t: "blockStart", turnId: m.turnId, block: m.block });
        return;
      case "delta": {
        for (const text of pieces(m.text)) this.o.phone.send({ t: "delta", turnId: m.turnId, block: m.block, text });
        const turn = this.turn(m.turnId);
        this.speakUnits(m.turnId, turn, turn.collector.push(m.text));
        return;
      }
      case "blockEnd": {
        this.o.phone.send({ t: "blockEnd", turnId: m.turnId, block: m.block });
        // the next block's text follows with no space: what is left here is a sentence of its own
        const turn = this.turns.get(m.turnId);
        if (turn) this.speakUnits(m.turnId, turn, turn.collector.flush());
        if (this.sessions.on) this.o.agent.send({ t: "got", what: `${m.turnId}/${m.block}` });
        return;
      }
      case "tool":
        // the agent's summary already names the tool ("Bash: git push")
        if (m.phase === "start") this.o.phone.send({ t: "narration", text: m.summary });
        return;
      case "job":
        if (m.phase === "start") this.jobs.add(m.id);
        else this.jobs.delete(m.id);
        this.status();
        return;
      case "turnEnd": {
        const turn = this.turns.get(m.turnId);
        if (turn) this.speakUnits(m.turnId, turn, turn.collector.flush());
        this.turns.delete(m.turnId);
        this.ownerTurns.delete(m.turnId);
        if (turn) this.heardOf(m.turnId, turn, m.ok);
        if (!m.ok) {
          if (m.error) this.o.phone.send({ t: "error", text: m.error });
          if (m.refused) this.announcements.now(LINES.notSent);
          // a session's run can fail long after its first words
          else if (this.sessions.on) this.sessions.speaks(turn?.session) && this.announcements.now(failedLine(m.error));
          // a failure is never silent: unless the owner cut it, or it said something already. Without an error it
          // ended with another one, which has told it, or by the owner's stop
          else if (m.error && !turn?.silenced && !turn?.sentences && this.sessions.speaks(turn?.session)) this.say(LINES.turnFailed);
        }
        this.status();
        this.announcements.release();
        return;
      }
      case "approval":
        this.approval(m);
        return;
      case "approvalDone": {
        const was = this.approvals.done(m.id);
        this.announcements.drop((key) => key === approvalKey(m.id));
        this.o.phone.send({ t: "approvalDone", id: m.id, allow: m.allow, by: m.by });
        if (was === "here") this.say(m.by === "timeout" ? LINES.timedOut : m.allow ? LINES.approved : LINES.denied);
        return;
      }
      case "sessions":
        if (m.waiting) this.stillWaiting(new Set(m.waiting));
        this.sessions.update(m);
        if (this.o.phrases?.retitle(m.sessions) && this.toldSessions !== undefined) this.tellPhrases();
        this.tellBuiltIn();
        this.status();
        // a reply that waits for the owner's answer no longer holds the news back
        this.announcements.release();
        return;
      case "question":
        this.sessions.asks(m);
        return;
      case "questionDone":
        this.announcements.drop((key) => key === questionKey(m.id));
        this.sessions.forget(m.id);
        return;
      case "sessionEvent":
        this.o.agent.send({ t: "got", what: `event/${m.id}` });
        if (this.told.has(m.id)) return; // our receipt was lost
        this.told.add(m.id);
        this.announcements.add(eventLine(this.sessions.info(m.session), m.kind, m.text), true);
        return;
      case "notice":
        this.o.phone.send({ t: "narration", text: m.text });
        if (m.refused !== undefined && this.sessions.refused(m.refused, unmarked(m.text))) return;
        // with the audio off that was all, when there was a phone to show it
        if (this.audio || !this.here) this.announcements.add(unmarked(m.text), false);
        return;
    }
  }

  /** What was settled while the link was down ended without a word to the voice. */
  private stillWaiting(ids: ReadonlySet<string>): void {
    const over = new Set(this.approvals.only(ids).map(approvalKey));
    if (over.size) this.announcements.drop((key) => over.has(key));
    this.sessions.waiting(ids);
  }

  private agentState(m: Extract<AgentToVoice, { t: "agent" }>): void {
    const { state, detail } = m;
    const alone = m.backend === "claude" && this.backend === "t3";
    if (alone) {
      // what was in force was a session's, perhaps of another harness: a Claude of its own has its own
      this.model = m.model ?? this.o.model;
      this.effort = m.effort ?? this.o.effort;
    }
    if (m.backend) this.backend = m.backend;
    if (m.backend === "claude") this.sessions.off();
    this.tellBuiltIn();
    // out of T3 Code's reach the agent side goes on with the turns it had
    if (state === "starting" || state === "restarting" || state === "crashed") this.closed.clear();
    // a restarted coordinator does not end the jobs it dropped
    if (state === "restarting" || state === "crashed") this.jobs.clear();
    // only a fresh agent host says starting: nothing there can answer the old approvals
    if (state === "starting") {
      this.approvals.dropAll();
      this.announcements.drop((key) => key.startsWith(approvalKey("")));
      this.sessions.restarted();
    }
    const moded = alone || m.mode !== this.mode || m.nextMode !== this.nextMode;
    this.mode = m.mode;
    this.nextMode = m.nextMode;
    if (m.mode !== undefined) this.askIfNeeded();
    if (state === "starting" && !this.t3) {
      // a fresh host starts with its configured values: bring it to the ones in force, and its
      // restart for them is not announced
      const model = m.model ?? this.o.model;
      const effort = m.effort ?? this.o.effort;
      if (this.model !== model || this.effort !== effort) {
        this.agentPhase.askedRestart();
        if (this.o.agent.send({ t: "settings", model: this.model, effort: this.effort })) this.settingsInFlight = true;
      }
      if (moded) this.sendSettings();
    } else this.adopt(m, moded);
    const { line, report } = this.agentPhase.update(state, detail);
    this.status();
    if (report) {
      console.error(`voice: ${state === "crashed" ? "the agent can't start" : `T3 Code is ${state}`}: ${report}`);
      this.o.phone.send({ t: "error", text: report });
    }
    if (!line) return;
    if (this.t3) this.announcements.now(line);
    else this.say(line);
  }

  /** Its sessions are T3 Code's: each has its own model and effort, and neither they nor a new session restart anything. */
  private get t3(): boolean {
    return this.sessions.on || this.backend === "t3";
  }

  /**
   * The agent host is the source of truth for its model and effort (a voice that restarted
   * starts from its config): take them and tell the phone when they changed. A state sent before
   * the restart our own settings asked for still carries the old ones, so those wait for it.
   */
  private adopt(m: Extract<AgentToVoice, { t: "agent" }>, changed: boolean): void {
    if (this.settingsInFlight) {
      if (m.state !== "restarting") return;
      this.settingsInFlight = false;
    }
    if (m.model !== undefined && m.model !== this.model) {
      this.model = m.model;
      changed = true;
    }
    if (m.effort !== undefined && m.effort !== this.effort) {
      this.effort = m.effort;
      changed = true;
    }
    if (changed) this.sendSettings();
  }

  private approval(m: Extract<AgentToVoice, { t: "approval" }>): void {
    // a re-send after a reconnect replaces the entry by id, keeps its deadline, and is not announced again
    if (!this.approvals.add(m)) return;
    this.announcements.add(m.session === undefined ? LINES.needApproval : approvalLine(m.session), false, approvalKey(m.id));
  }

  // ---- the phone ----

  onPhone(m: FromPhone): void {
    if (m.t !== "hello") this.phoneHere();
    switch (m.t) {
      case "hello":
        this.protocol = m.protocol;
        this.tryOuts.forget();
        this.onPhoneJoined(true);
        return;
      case "mic":
        this.mic = m.on;
        // mute is also how the owner takes back what was not meant for the agent: it is dropped, but not in silence
        if (!m.on && this.ear.pausing && !this.tryOuts.saying) this.o.phone.send({ t: "narration", text: MUTED });
        if (!m.on) this.unhear();
        return;
      case "audio":
        this.setAudio(m.on);
        return;
      case "said": {
        const text = m.text.trim();
        if (text) this.heard(text);
        return;
      }
      case "settings":
        this.settings(m);
        return;
      case "command":
        if (m.name === "quiet") {
          this.bargeIn();
          this.replies.clear();
        } else this.command(m.name, true);
        return;
      case "log":
        this.o.phoneLog?.write(m.level, m.text);
        return;
      case "decide":
        // a card whose end the phone missed (it timed out, or a fresh agent host dropped it while
        // the phone was away) would wait forever: end it there, and the agent never knew it
        if (!this.approvals.has(m.id)) {
          if (this.backend !== "claude" && !(this.linkUp && this.agentPhase.phase === "ready")) {
            // the agent side has not said yet what waits: this may
            this.o.phone.send({ t: "error", text: DECIDE_NOT_SENT });
            return;
          }
          this.o.phone.send({ t: "approvalDone", id: m.id, allow: false, by: "timeout" });
          return;
        }
        // it stays pending either way: the agent still holds the request
        if (this.o.agent.send({ t: "decide", id: m.id, allow: m.allow })) this.approvals.answered(m.id);
        else this.o.phone.send({ t: "error", text: DECIDE_NOT_SENT });
        return;
      case "focus":
        this.sessions.picked(m.id);
        return;
      case "newSession":
        this.sessions.started(m);
        return;
      case "harnesses":
        if (this.linkUp) this.o.agent.send({ t: "harnesses" });
        return;
      case "savePhrase":
        this.tellPhrases(m.request, this.o.phrases?.save(m));
        return;
      case "dropPhrase":
        this.tellPhrases(m.request, this.o.phrases?.drop(m.id));
        return;
      case "listen":
        if (m.phrase === undefined) {
          this.ear.part(false);
          this.tryOuts.forget();
        } else if (this.o.phrases) {
          // a recording stays open for a while after any sound: the phrase must not become the end of it
          this.ear.part();
          this.tryOuts.listen(m.phrase, m.id);
        }
        return;
    }
  }

  /** `request`: the change this answers, and `error` why it was not made. */
  private tellPhrases(request?: string, error?: string): void {
    const { phrases } = this.o;
    if (!phrases) return;
    this.toldSessions = this.sessions.on;
    this.o.phone.send({
      t: "phrases", own: [...phrases.own], builtIn: phrases.builtIn(this.sessions.on),
      ...(request !== undefined && { request }), ...(error !== undefined && { error }),
    });
  }

  /** The agent side may be of the other kind now, with other commands built in. */
  private tellBuiltIn(): void {
    if (this.toldSessions !== undefined && this.toldSessions !== this.sessions.on) this.tellPhrases();
  }

  /** The phone is in the room (or said hello): bring it up to date with the status and every pending approval. */
  onPhoneJoined(hello = false): void {
    this.approvals.resend();
    this.status(true);
    this.sessions.joined();
    if (hello) this.tellPhrases();
    // last: the phone takes it for the end of what is pending
    this.sendSettings();
    this.phoneHere();
  }

  /** Anything from the phone tells: one that only published its microphone again was gone, and does not join. */
  private phoneHere(): void {
    if (this.here) return;
    this.here = true;
    if (this.now() - this.cutOffAt < CUT_OFF_MS) {
      // with the audio off the line itself is shown
      if (this.audio) this.o.phone.send({ t: "narration", text: LINES.cutOff });
      this.announcements.now(LINES.cutOff);
    }
    this.cutOffAt = -Infinity;
    this.announcements.shorten();
    this.announcements.release();
  }

  /** The phone went away: a half-recorded utterance will never end, so drop it. What was to be announced waits for the next one. */
  onPhoneGone(): void {
    this.here = false;
    // in a try-out they were for no agent
    if (this.ear.hasWords && !this.tryOuts.saying) this.cutOffAt = this.now();
    this.announcements.putBack();
    this.tryOuts.forget();
    this.toldSessions = undefined;
    this.sessions.left(); // first: nobody hears what is asked again
    this.unhear();
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private unhear(): void {
    this.ear.reset();
    this.tryOuts.muted();
    this.resume(this.takeBarged());
    this.gate.release();
    this.announcements.release();
  }

  // ---- speaking ----

  private newTurn(origin: "owner" | "agent"): Turn {
    return { origin, collector: new SentenceCollector(), sentences: 0, voiced: false, silenced: false };
  }

  /** The turn a message belongs to, made on the spot if its start never came. */
  private turn(turnId: string): Turn {
    let turn = this.turns.get(turnId);
    if (!turn) {
      turn = this.newTurn(this.ownerTurns.has(turnId) ? "owner" : "agent");
      this.turns.set(turnId, turn);
    }
    return turn;
  }

  /** Each unit from the collector, filtered to what may be said; the phone gets every sentence. */
  private speakUnits(turnId: string, turn: Turn, units: string[]): void {
    for (const unit of units) {
      const { speak } = speakable(unit);
      if (!speak) continue;
      const index = turn.sentences++;
      this.o.phone.send({ t: "sentence", turnId, index, text: speak });
      turn.first ??= speak;
      if (!this.audio || turn.silenced || !this.sessions.speaks(turn.session)) continue;
      if (this.sessions.on && isReply(turnId)) this.replies.said(speak);
      // a reply nobody asked for never talks over the owner; with many sessions runs are long, and none does
      this.gate.say({ turn, turnId, index, text: speak }, turn.origin === "agent" || this.sessions.on);
    }
  }

  /** A text that is no agent's reply, shown and spoken like one nobody asked for. */
  private aside(turnId: string, text: string): Turn {
    const turn = this.newTurn("agent");
    this.o.phone.send({ t: "blockStart", turnId, block: 0 });
    for (const piece of pieces(text)) this.o.phone.send({ t: "delta", turnId, block: 0, text: piece });
    this.o.phone.send({ t: "blockEnd", turnId, block: 0 });
    this.speakUnits(turnId, turn, [...turn.collector.push(text), ...turn.collector.flush()]);
    return turn;
  }

  /** The mouth tells the phone what starts to sound. */
  private sounding(m: ToPhone): void {
    if (m.t !== "speaking") return this.o.phone.send(m);
    this.sessions.sounding(m.turnId);
    this.replies.sounding(m.turnId);
    const turn = this.turns.get(m.turnId);
    if (turn) turn.sounded = true;
    // an announcement is one of the voice's lines to the phone
    const own = this.announcements.sounding(m.turnId);
    this.o.phone.send(own ? { t: "speaking", turnId: VOICE_TURN, index: this.lines++ } : m);
  }

  /** Whether anything of a turn has yet to begin to sound. */
  private coming(turnId: string): boolean {
    return this.gate.coming(turnId) || this.mouth.coming(turnId);
  }

  /**
   * Whether the owner is listening to a reply. One that waits for them may never end, and does not count; nor does
   * one that has gone quiet, whose agent may work for minutes.
   */
  private replying(): boolean {
    if (this.sessions.blocked) return false;
    if (this.mouth.has(isReply)) return true;
    return this.replies.recent && [...this.turns.values()].some((t) => t.voiced && !t.silenced && this.sessions.speaks(t.session));
  }

  /** A reply ended. Its lines may still be cut before any of them is heard. */
  private heardOf(turnId: string, turn: Turn, ok: boolean): void {
    if (!this.sessions.on || !this.audio || !ok || turn.silenced || turn.sounded) return;
    if (turn.first !== undefined && turn.session !== undefined) this.replies.ended(turnId, turn.session, turn.first);
  }

  /** Tell of replies cut before they were heard. The agent side takes them for heard. */
  private tellUnheard(): void {
    for (const { session, first } of this.replies.take((turnId) => this.coming(turnId))) {
      const s = this.sessions.info(session);
      if (s) this.announcements.add(s.state === "idle" || s.state === "failed" ? eventLine(s, "finished", first) : saidLine(s, first), true);
    }
  }

  /** A line in the voice's own words, held like an unprompted reply. */
  private say(line: string): void {
    if (!this.audio) return this.show(line);
    this.gate.say({ turnId: VOICE_TURN, index: this.lines++, text: line }, true);
  }

  /** The phone keeps only the last narration, so lines said together go out as one. */
  private show(line: string): void {
    if (this.unspoken.push(line) > 1) return;
    queueMicrotask(() => this.o.phone.send({ t: "narration", text: this.unspoken.splice(0).join(" ") }));
  }

  private silenceAll(): void {
    // an owner turn sent and not yet started is silenced too: its start keeps the flag
    for (const id of this.ownerTurns) this.turn(id);
    for (const turn of this.turns.values()) turn.silenced = true;
    this.gate.clear();
  }

  /** The owner went to another session: the turns of the others stay unsaid. */
  private moved(focus: string | null): void {
    for (const id of this.ownerTurns) this.turn(id);
    for (const turn of this.turns.values()) if (focus === null || turn.session !== focus) turn.silenced = true;
    this.replies.asking = false;
    this.ask = null; // it was for the other one
  }

  private status(force = false): void {
    const agent = this.down() ? "down" : this.agentPhase.phase === "ready" ? "ready" : "restarting";
    // an agent that waits for the owner is not thinking: it is their turn
    const thinking = this.ownerTurns.size > 0 && !this.sessions.blocked;
    const s: ToPhone = { t: "status", agent, thinking, jobs: this.jobs.size, audio: this.audio };
    const key = JSON.stringify(s);
    if (!force && key === this.lastStatus) return;
    this.lastStatus = key;
    this.o.phone.send(s);
  }
}
