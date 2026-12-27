import { fit } from "../../plugins/talkative/bridge/core";
import { plainChoice } from "../shared/choice";
import type { AgentToVoice, Effort, Mode, ModeChoice, SessionInfo, Verbosity } from "../shared/link";
import type { AgentHost } from "../agent/link-client";
import { isLive } from "../live/protocol";
import { T3Client, type T3ClientOptions, type T3Down } from "./client";
import { RpcLostError } from "./rpc";
import { busy, Directory } from "./directory";
import { spoken } from "./style";
import { cut, oneLine, Transcript } from "./transcript";
import { ENDED_RUN, LIVE_RUN, type ModelSelection, type T3Projection, type T3Thread } from "./wire";

const DETAIL_CAP = 4000;
/** Who did not do as asked, for a line to the owner. */
const place = (session: string): string => (isLive(session) ? "The session" : "T3 Code");
/** A finished run may be followed at once by a queued one, or by the agent waking up. */
const SETTLE_MS = 1000;
const KIND: Record<string, string> = {
  command: "Run", "file-read": "Read", "file-change": "Edit", "mcp-elicitation": "Tool", permission: "Permission", dynamic_tool_call: "Tool",
};
/** A failed run's reason comes on the other stream, just after. */
const REASON_MS = 300;
/** How often, and how far apart, to look for the run of words the owner stopped before they had one. */
const STOP_TRIES = 40;
const STOP_WAIT_MS = 300;
/** Titles are spoken, shown and sent in every list. */
const TITLE_CAP = 120;
/** How long a new session may wait for T3 Code to say which agents it has: less than the voice waits for the session. */
const REFRESH_MS = 5_000;
const EFFORTS = new Set<string>(["low", "medium", "high"]);

export const HOLDS_TEXT =
  "agent: T3 Code is set to show replies only when a turn ends, so you hear nothing until then: set its response streaming to paragraphs";

export const NEW_TOKEN_TEXT = "agent: issue a new token and give it to `bun src/main.ts t3` (deploy/README.md)";

/** T3 Code's runtime modes, as the app shows them. */
export const MODE: ReadonlyMap<string, Mode> = new Map([["approval-required", "ask"], ["auto-accept-edits", "ask"], ["auto", "auto"], ["full-access", "full"]]);
/** It takes no other mode while an agent is at work, nor, for some, while what it left in the background is. */
const NOT_NOW = /active turn|still running/i;

/** `asks`: by session, the mode of an owner who chose to be asked and whom T3 Code has not obeyed yet. */
export interface Saved { focus: string | null; followed: string[]; asks?: Record<string, string> }

/** A session that starts with the owner's next words. */
interface Draft {
  id: string;
  projectId: string;
  model: ModelSelection;
  /** T3 Code's runtime mode */
  mode: string;
  /** the message of a launch whose outcome is not known: T3 Code may list the thread yet */
  lost?: string;
}

interface Words { turnId: string; text: string; v: Verbosity }
/** A draft being launched, and what the owner said to it meanwhile. `first`: the turn that launched it, until it is ended. */
interface Launch { draft: Draft; first: string | null; parked: Words[]; stopped: boolean }

interface Ask { threadId: string; questions: { id: string; text: string; options: string[] }[]; answers: Record<string, string>; at: number }
type Approval = Extract<AgentToVoice, { t: "approval" }>;

export type ClientEvents = Pick<T3ClientOptions, "onUp" | "onDown" | "onConfig" | "onShell"> & {
  /** A line for the owner about a part of what is behind it, when the rest goes on. */
  onNotice?(text: string): void;
};
/** Where the sessions are: T3 Code, the terminals (`live/client.ts`), or both (`agent/sources.ts`). */
export type Client = Pick<T3Client, "start" | "stop" | "watch" | "projection" | "command" | "launch" | "send" | "refreshConfig" | "recheck"> & {
  /** Why this session, or with no id a new one, is out of reach although others are not. */
  away?(id?: string): string | null;
};

export interface ConnectorOptions {
  client: (o: ClientEvents) => Client;
  emit: (m: AgentToVoice) => void;
  /** The permission mode of sessions started by voice, when the session they start from has none to pass on. */
  mode: string;
  saved: Saved;
  save: (s: Saved) => void;
  settleMs?: number;
  stopWaitMs?: number;
  refreshMs?: number;
  now?: () => number;
  /** What the ids of the agents' own turns begin with: another one for each start, for the phone still has the old ones. */
  turnPrefix?: string;
}

/** The agent side with many sessions: one focused session talks to the voice, the others only report. */
export class Connector implements AgentHost {
  private readonly client: Client;
  private readonly dir = new Directory();
  private state: Extract<AgentToVoice, { t: "agent" }> = { t: "agent", state: "starting", backend: "t3" };
  private up = false;
  private focusId: string | null;
  /** the last one T3 Code knew */
  private savedFocus: string | null;
  private draft: Draft | null = null;
  /** shown as a session until T3 Code lists it */
  private placeholder: Draft | null = null;
  private launching: Launch | null = null;
  /** a voice is there to hear what is said */
  private linked = false;
  /** counts what the owner asked for, so that a slow answer to an older wish is dropped */
  private wish = 0;
  /** counts the owner's words, so that a stop does not hold back what they said after it */
  private sends = 0;
  private ended = false;
  private readonly followed: Set<string>;
  private transcript: Transcript | null = null;
  private unwatch: (() => void) | null = null;
  private agentTurns = 0;
  private lastSessions = "";
  private jobs = new Map<string, string>();

  private readonly approvals = new Map<string, { threadId: string; msg: Approval }>();
  private readonly asks = new Map<string, Ask>();
  /** by thread: the request the shell named last, and whether only T3 Code can answer it */
  private readonly named = new Map<string, { id: string; onlyInT3: boolean }>();
  /** what the owner decided on the phone, until T3 Code confirms it */
  private readonly decided = new Map<string, boolean>();
  /** threads whose requests are being read; true when they changed again meanwhile */
  private readonly reading = new Map<string, boolean>();

  /** by session: the runtime mode the owner chose, until T3 Code takes it */
  private readonly wishes = new Map<string, string>();
  /** sessions whose mode is being changed */
  private readonly changing = new Set<string>();

  /** followed sessions with work left when last seen */
  private readonly working = new Set<string>();
  /** sessions that had a run going while the owner was elsewhere, until its end is told */
  private readonly unheard = new Set<string>();
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  /** by session: the last run whose end the owner heard there */
  private readonly heard = new Map<string, string>();
  /** announcements the voice has not confirmed, by id */
  private readonly untold = new Map<string, Extract<AgentToVoice, { t: "sessionEvent" }>>();
  /** the owner came to the focused session while its last run's end was news */
  private newsHere = false;

  constructor(private readonly o: ConnectorOptions) {
    this.focusId = this.savedFocus = o.saved.focus;
    this.followed = new Set(o.saved.followed);
    for (const [id, mode] of Object.entries(o.saved.asks ?? {})) this.wishes.set(id, mode);
    this.client = o.client({
      onUp: () => this.onUp(),
      onDown: (why, detail) => this.onDown(why, detail),
      onNotice: (text) => this.notice(text),
      onConfig: (c) => {
        if (c.holdsText && !this.dir.config.holdsText) console.error(HOLDS_TEXT);
        this.dir.config = c;
        this.sessions();
      },
      onShell: (item) => {
        this.dir.apply(item);
        // it may only be archived: to be asked again holds if it comes back
        if (item.kind === "threadGone" && this.wishes.get(item.id) === "auto") this.forget(item.id);
        if (this.up) this.changed(item.kind === "thread" ? [item.thread.id] : undefined);
      },
    });
  }

  start(): void {
    this.o.emit(this.state);
    this.client.start();
  }

  stop(): void {
    this.ended = true;
    for (const t of this.settling.values()) clearTimeout(t);
    this.settling.clear();
    this.client.stop();
    this.leave();
  }

  /** Until the next welcome, what the agents say is left in T3 Code: the thread is read again then. */
  linkDown(): void {
    this.linked = false;
    this.transcript?.takeBack();
    // the owner can take an auto back now without a word reaching us
    for (const [id, mode] of this.wishes) if (mode === "auto") this.wishes.delete(id);
    const { nextMode, ...state } = this.state;
    if (nextMode === "auto") this.state = state;
  }

  got(what: string): void {
    const at = what.lastIndexOf("/");
    if (what.startsWith("event/")) this.untold.delete(what.slice(6));
    else this.transcript?.got(what.slice(0, at), Number(what.slice(at + 1)));
  }

  /** What a voice that just connected needs to know. The open turns and what they said meanwhile follow by themselves. */
  resend(): AgentToVoice[] {
    if (!this.linked) {
      this.linked = true;
      queueMicrotask(() => {
        this.transcript?.reopen();
        if (this.transcript && this.focusId) this.follow(this.focusId, this.transcript);
      });
    }
    const out: AgentToVoice[] = [this.state];
    if (this.up) out.push(this.sessionsMessage(), ...this.untold.values());
    for (const a of this.approvals.values()) out.push(a.msg);
    for (const [id, a] of this.asks) out.push(this.question(id, a));
    for (const [id, label] of this.jobs) out.push({ t: "job", phase: "start", id, label: oneLine(label) });
    return out;
  }

  // ---- what the owner does ----

  turn(turnId: string, text: string, v: Verbosity, session?: string, question?: string): void {
    this.o.emit({ t: "got", turnId });
    const messageId = crypto.randomUUID();
    const refuse = (why: string) => {
      this.o.emit({ t: "turnStart", turnId, origin: "owner" });
      this.o.emit({ t: "turnEnd", turnId, ok: false, error: why, refused: true });
      // the voice took its question for answered
      const asked = question === undefined ? undefined : this.asks.get(question);
      if (asked) this.o.emit(this.question(question!, asked));
    };
    if (session !== undefined && session !== this.focusId) return refuse("you switched sessions while saying that, so it wasn't sent");
    const away = this.away(this.focusId ?? undefined);
    if (away && this.focusId) return refuse(away);
    if (this.draft) return void this.launch(this.draft, { turnId, text, v });
    const id = this.focusId;
    // the session is being made: these words are for it too
    if (this.launching && this.launching.draft.id === id) return void this.launching.parked.push({ turnId, text, v });
    if (!id || !this.transcript) return refuse("no session is selected");
    const ask = question === undefined ? undefined : this.asks.get(question);
    if (ask?.threadId === id) return this.answer(question!, ask, turnId, text);
    const transcript = this.transcript;
    this.sends++;
    transcript.expect(messageId, turnId);
    this.client.send(id, messageId, spoken(text, v)).catch((e) => {
      const why = (e as Error).message;
      const lost = e instanceof RpcLostError;
      if (!(lost ? transcript.doubt(messageId, why) : transcript.refused(messageId, why))) this.undelivered(id, why, lost);
    });
    if ([...this.approvals.values()].some((a) => a.threadId === id)) this.notice("It will hear that once you've answered its approval.");
  }

  interrupt(): void {
    const id = this.focusId;
    const launch = this.launching;
    if (launch && launch.draft.id === id) {
      launch.stopped = true;
      for (const w of launch.parked.splice(0)) this.over(w.turnId, launch.draft.id);
      return;
    }
    const t = this.transcript;
    if (!id || !t) return;
    const { sends } = this;
    const waiting = t.onTheirWay();
    for (const m of waiting) void this.stopMessage(id, m);
    void (async () => {
      // one that just started is no longer queued, and is the live run by now
      for (const runId of t.queuedRuns()) await this.client.command({ type: "queued-run.cancel", threadId: id, runId }).catch(() => {});
      const live = t.known ? t.liveRun() : (await this.client.projection(id)).runs.filter((r) => LIVE_RUN.has(r.status)).at(-1)?.id;
      if (live) await this.stopRun(id, live, sends);
      // a terminal takes them back itself, however long they wait there
      else if (waiting.length && isLive(id)) await this.stopRun(id, "", sends);
    })().catch((e) => this.notice(`I couldn't stop it: ${(e as Error).message}`));
  }

  /** Nothing else that waits in the session starts in its place, except what the owner said since the stop: `sends` is the count at it. */
  private stopRun(threadId: string, runId: string, sends: number): Promise<void> {
    return this.client.command({ type: "run.interrupt", threadId, runId, ...(sends === this.sends ? { holdQueue: true } : {}) });
  }

  /** The owner stopped words that had no run yet: stop them wherever they turn up, whichever session has the focus by then. */
  private async stopMessage(threadId: string, messageId: string): Promise<void> {
    const { sends } = this;
    for (let i = 0; i < STOP_TRIES && !this.ended; i++) {
      const p = await this.client.projection(threadId).catch(() => null);
      const own = p?.runs.find((r) => r.userMessageId === messageId);
      const run = own ?? p?.runs.find((r) => r.id === p.messages.find((m) => m.id === messageId)?.runId);
      if (run && ENDED_RUN.has(run.status)) return;
      try {
        if (run?.status === "queued") return await this.client.command({ type: "queued-run.cancel", threadId, runId: run.id });
        if (run) return await this.stopRun(threadId, run.id, sends);
      } catch {} // it moved on between the look and the command: look again
      await new Promise((r) => setTimeout(r, this.o.stopWaitMs ?? STOP_WAIT_MS));
    }
  }

  decide(id: string, allow: boolean): void {
    const a = this.approvals.get(id);
    if (!a) return;
    this.decided.set(id, allow);
    this.client
      .command({ type: "runtime-request.respond", threadId: a.threadId, requestId: id, decision: allow ? "accept" : "decline" })
      .then(() => this.approvalOver(id, allow))
      .catch((e) => {
        this.decided.delete(id);
        if (!this.approvals.has(id)) return;
        this.notice(`${place(a.threadId)} didn't take that answer: ${(e as Error).message}`);
        this.o.emit(a.msg); // the card is live again
        void this.readRequests(a.threadId); // unless it was answered elsewhere
      });
  }

  focus(id: string): void {
    this.wish++;
    if (id === this.focusId) return this.sessions(true);
    if (this.launching?.draft.id === id) {
      // back to the session that is being made: its launch goes on to enter it
      this.leave();
      this.setFocus(id);
      return this.sessions();
    }
    const t = this.dir.threads.get(id);
    if (!t || !this.dir.visible(id, this.now()).includes(t)) return this.sessions(true);
    this.leave();
    this.draft = this.placeholder = null;
    this.enter(id);
  }

  newConversation(): void {
    void this.newSession(crypto.randomUUID());
  }

  async newSession(id: string, project?: string, harness?: string): Promise<void> {
    const away = this.away();
    if (away) return this.notice(`${away}.`, id);
    const wish = ++this.wish;
    const ready = this.dir.harnessNames();
    // for the next try: one may just have been installed
    if (!ready.length) this.harnesses();
    if (harness && !ready.includes(harness)) {
      await Promise.race([this.client.refreshConfig().catch(() => {}), new Promise((r) => setTimeout(r, this.o.refreshMs ?? REFRESH_MS))]);
      if (wish !== this.wish) return;
      const gone = this.away();
      if (gone) return this.notice(`${gone}.`, id);
    }
    const from = this.current();
    const projects = [...this.dir.projects.values()].filter((p) => !p.archived);
    const named = project ? projects.filter((p) => this.dir.project(p.id) === project) : projects;
    const here = from && this.dir.projects.get(from.projectId);
    // a terminal's project may be one of T3 Code's by the same name
    const same = here?.archived ? projects.filter((x) => x.title === here.title) : [];
    const only = named.length === 1 ? named[0] : named.find((x) => x === here);
    const p = !project && here ? (here.archived ? (same.length === 1 ? same[0] : undefined) : here) : only;
    if (!p) return this.notice(project ? `I can't tell which project ${project} is.` : projects.length ? "Which project? Say new session in, and its name." : "T3 Code has no projects yet.", id);
    const model = this.modelFor(harness, p.model, from?.model ?? null);
    if (!model) return this.notice(harness ? `${harness} isn't ready in T3 Code.` : "No agent is ready in T3 Code.", id);
    // full access is only ever given in T3 Code: it does not spread
    const like = from && MODE.get(this.wishes.get(from.id) ?? from.mode);
    const mode = (like && like !== "full" && this.modeFor(like, model.instanceId)) || this.o.mode;
    this.leave();
    this.draft = this.placeholder = { id, projectId: p.id, model, mode };
    this.focusId = this.draft.id;
    this.agent();
    this.sessions();
  }

  harnesses(): void {
    void this.client.recheck();
  }

  settings(model?: string, effort?: Effort, mode?: ModeChoice): void {
    if (mode) this.setMode(mode);
    if (mode && model === undefined && effort === undefined) return;
    const from = this.current();
    const provider = from && this.dir.provider(from.model.instanceId);
    if (!from || provider?.driver !== "claudeAgent") {
      this.notice(!from ? "Pick a session first." : isLive(from.id) ? "This session's model is changed in its terminal." : "The model can only be changed here for Claude sessions.");
      return this.agent(true);
    }
    const slug = model ? provider.models.find((m) => m.aliases.includes(model) || m.slug === model)?.slug : from.model.model;
    if (!slug) {
      this.notice(`T3 Code doesn't offer ${model}.`);
      return this.agent(true);
    }
    const options = (from.model.options ?? []).filter((x) => effort === undefined || x.id !== "effort");
    if (effort && effort !== "default") options.push({ id: "effort", value: effort });
    const next: ModelSelection = { instanceId: from.model.instanceId, model: slug, ...(options.length ? { options } : {}) };
    if (this.draft) {
      this.draft.model = next;
      return this.agent(true);
    }
    this.client
      .command({ type: "thread.model-selection.set", threadId: from.id, modelSelection: next })
      .then(() => {
        const t = this.dir.threads.get(from.id);
        if (t) t.model = next;
      })
      .catch((e) => this.notice(`T3 Code didn't change the model: ${(e as Error).message}`))
      .finally(() => this.agent(true));
  }

  /**
   * The owner chose what the focused session's agent may do without them. Auto is refused when it cannot be asked
   * for now, but to be asked is a wish that no outage and no restart may lose.
   */
  private setMode(choice: ModeChoice): void {
    const from = this.here();
    const mode = from && this.modeFor(choice, from.model.instanceId);
    const away = this.away(from?.id);
    if (away && (choice === "auto" || !mode)) return this.notice(`${away}, so the mode wasn't changed.`);
    if (!from || !mode) {
      this.notice(!from ? "Pick a session first." : isLive(from.id) ? "This session's mode is changed in its terminal." : `${this.dir.harness(from.model.instanceId)} has no ${choice} mode in T3 Code.`);
      return this.agent(true);
    }
    if (from === this.draft) this.draft.mode = mode;
    // a draft T3 Code has never seen starts in it
    if (from !== this.draft || this.draft.lost) {
      this.wishes.set(from.id, mode);
      this.save();
    }
    if (away) {
      // the phone goes on showing the session as it was, but no longer an auto to come
      const { nextMode, ...state } = this.state;
      this.state = { ...state, ...(state.mode !== undefined && state.mode !== "ask" ? { nextMode: "ask" } : {}) };
      this.o.emit(this.state);
      return this.notice(`${away}. The session will ask you again as soon as it is.`);
    }
    if (!this.grant(from.id)) this.agent(true);
  }

  /** What the owner chose for this session is done, or can no longer be. */
  private forget(id: string): void {
    if (this.wishes.delete(id)) this.save();
  }

  /** T3 Code's mode for a choice, if this provider has one. */
  private modeFor(choice: ModeChoice, instanceId: string): string | undefined {
    const has = this.dir.provider(instanceId)?.modes;
    const all = choice === "auto" ? ["auto"] : [this.o.mode, "auto-accept-edits", "approval-required"].filter((m) => MODE.get(m) === "ask");
    return all.find((m) => !has || has.includes(m));
  }

  /**
   * Give a session the mode the owner chose. If its agent is at work, its next change tries again. To be asked is
   * done only once T3 Code says so: that a session seems to ask proves nothing while an earlier auto may be on its
   * way. True when it was asked for.
   */
  private grant(id: string): boolean {
    if (this.changing.has(id)) return true; // the one under way looks again
    const next = (): string | undefined => {
      const [wish, t] = [this.wishes.get(id), this.dir.threads.get(id)];
      if (wish === undefined || !t) return undefined;
      const has = MODE.get(wish) === MODE.get(t.mode);
      if (has && wish === "auto") return void this.forget(id);
      return t.live ? undefined : has ? t.mode : wish;
    };
    if (this.away(id) || next() === undefined) return false;
    this.changing.add(id);
    void (async () => {
      for (let mode = next(); mode !== undefined; mode = next()) {
        const wish = this.wishes.get(id);
        const changed = () => this.wishes.get(id) !== wish;
        const again = () => {
          if (changed()) throw new RpcLostError("the owner chose another mode");
          return {};
        };
        try {
          await this.client.command({ type: "thread.runtime-mode.set", threadId: id, runtimeMode: mode }, undefined, again);
          const t = this.dir.threads.get(id);
          if (t) t.mode = mode;
          if (!changed()) this.forget(id);
        } catch (e) {
          const why = (e as Error).message;
          if (changed() && !this.away(id)) continue;
          if (e instanceof RpcLostError || NOT_NOW.test(why) || this.dir.threads.get(id)?.live) break; // the wish stays
          this.forget(id);
          this.notice(`T3 Code didn't change the mode: ${why}`);
        }
      }
      this.changing.delete(id);
      this.agent(true);
    })();
    return true;
  }

  // ---- the connection ----

  /** Why this session, or with no id a new one, cannot be reached now. */
  private away(id?: string): string | null {
    if (!this.up) return "T3 Code isn't connected";
    return this.client.away?.(id) ?? null;
  }

  private onUp(): void {
    this.up = true;
    const { focusId } = this;
    if (!this.draft && !this.launching && focusId && !this.unwatch) {
      if (this.dir.visible(focusId, this.now()).some((t) => t.id === focusId)) this.enter(focusId);
      else if (!this.away(focusId)) this.setFocus(null);
    }
    this.agent(true);
    this.changed();
    this.sessions(true); // a voice that connected meanwhile has no list
    for (const [id, a] of this.asks) this.o.emit(this.question(id, a)); // one refused while T3 Code was away was forgotten
    // what was settled while it was away no longer has a name in the shell
    for (const id of new Set([...this.approvals.values(), ...this.asks.values()].map((x) => x.threadId))) void this.readRequests(id);
  }

  private onDown(why: T3Down, detail: string): void {
    this.up = false;
    if (this.state.state === why) return;
    console.error(`agent: ${detail}`);
    if (why === "refused") console.error(NEW_TOKEN_TEXT);
    this.state = { ...this.state, state: why, detail };
    this.o.emit(this.state);
  }

  /** The state, with the focused session's model and effort. Sent when it changed, or when asked to. */
  private agent(force = false): void {
    if (!this.up) return;
    const from = this.here();
    const provider = from && this.dir.provider(from.model.instanceId);
    const mode = from ? MODE.get(from.mode) : undefined;
    const wish = from && from !== this.draft ? MODE.get(this.wishes.get(from.id) ?? "") : undefined;
    const alias = provider?.models.find((m) => m.slug === from!.model.model)?.aliases.find((a) => ["haiku", "sonnet", "opus"].includes(a));
    const effort = from?.model.options?.find((x) => x.id === "effort")?.value;
    const next = {
      t: "agent" as const, state: "ready" as const, backend: "t3" as const,
      ...(from ? { model: alias ?? from.model.model, effort: (EFFORTS.has(String(effort)) ? effort : "default") as Effort } : {}),
      ...(mode ? { mode } : {}),
      ...(mode && wish && wish !== mode ? { nextMode: wish as ModeChoice } : {}),
    };
    if (!force && JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    this.o.emit(next);
  }

  // ---- focus ----

  private current(): Draft | T3Thread | null {
    if (this.draft) return this.draft;
    return (this.focusId && this.dir.threads.get(this.focusId)) || null;
  }

  /** The focused session, also while it is being made and until T3 Code lists it. */
  private here(): Draft | T3Thread | null {
    return this.current() ?? [this.launching?.draft, this.placeholder].find((d) => d && d.id === this.focusId) ?? null;
  }

  private setFocus(id: string | null): void {
    this.focusId = this.savedFocus = id;
    if (id) this.followed.add(id);
    this.save();
  }

  private save(): void {
    const asks = [...this.wishes].filter(([, mode]) => MODE.get(mode) === "ask");
    this.o.save({ focus: this.savedFocus, followed: [...this.followed], ...(asks.length ? { asks: Object.fromEntries(asks) } : {}) });
  }

  private enter(id: string, expected?: { messageId: string; turnId: string }): void {
    const t = this.dir.threads.get(id);
    clearTimeout(this.settling.get(id));
    this.settling.delete(id);
    // a run that ended just before has not been announced, and is not old text either
    const wasWorking = this.unheard.delete(id) || !!t?.live;
    this.newsHere = wasWorking;
    if (t && !busy(t)) this.working.delete(id);
    this.transcript?.close();
    const transcript = new Transcript({
      wasWorking,
      heardRun: this.heard.get(id),
      session: id,
      emit: this.o.emit,
      agentTurnId: () => this.agentTurn(),
      lastError: () => this.dir.threads.get(id)?.lastError ?? "",
    });
    if (expected) transcript.expect(expected.messageId, expected.turnId);
    this.transcript = transcript;
    this.setFocus(id);
    if (t && busy(t)) this.working.add(id);
    this.agent();
    this.sessions();
    this.syncJobs();
    this.follow(id, transcript);
  }

  /** From a fresh snapshot: the transcript passes on what is new to it. */
  private follow(id: string, transcript: Transcript): void {
    this.unwatch?.();
    this.unwatch = this.client.watch(id, (item) => {
      if (this.transcript !== transcript || !this.linked) return;
      switch (item.kind) {
        case "snapshot": return transcript.snapshot(item.projection);
        case "run":
          if (item.run.status !== "failed") return transcript.run(item.run);
          return void setTimeout(() => this.transcript === transcript && this.linked && transcript.run(item.run), REASON_MS);
        case "message": return transcript.message(item.message);
        case "item": return transcript.item(item.item);
        case "request": return void this.readRequests(id);
      }
    });
  }

  /** Stop following the focused thread. Its agent goes on, and stays followed, unless it is `gone`. */
  private leave(gone?: string): void {
    this.unwatch?.();
    this.unwatch = null;
    const id = this.focusId;
    const t = id ? this.dir.threads.get(id) : undefined;
    const heardRun = this.transcript?.heardRun;
    if (id && heardRun) this.heard.set(id, heardRun);
    // a look so short that not even its snapshot came: what was news still is
    const missed = !!id && !!this.transcript && !this.transcript.known && this.newsHere;
    if (id && (missed || this.transcript?.liveRun())) this.unheard.add(id);
    if (id && this.transcript?.heardOut() && !t?.background.length && !t?.subagents) {
      // its last reply was heard here: that it finished is no news
      this.working.delete(id);
      clearTimeout(this.settling.get(id));
      this.settling.delete(id);
    }
    this.transcript?.close(gone);
    this.transcript = null;
    if (this.launching?.draft.id === id) this.release(this.launching);
    for (const [id, label] of this.jobs) this.o.emit({ t: "job", phase: "end", id, label });
    this.jobs.clear();
    if (missed && t) {
      this.working.add(t.id);
      if (!busy(t)) this.settle(t.id);
    }
  }

  /** Start the drafted session with these words. */
  private async launch(d: Draft, first: Words): Promise<void> {
    const launch: Launch = { draft: d, first: first.turnId, parked: [], stopped: false };
    const messageId = crypto.randomUUID();
    this.launching = launch;
    this.draft = null;
    let failed: Error | null = null;
    try {
      const title = oneLine(first.text, 60);
      await this.client.launch({ threadId: d.id, messageId, projectId: d.projectId, title, model: d.model, mode: d.mode, text: spoken(first.text, first.v) }, () => {
        // T3 Code never got it: a choice to be asked counts from the start, an auto only after the first work
        const wish = this.wishes.get(d.id);
        return wish && wish !== "auto" ? wish : d.mode;
      });
    } catch (e) {
      failed = e as Error;
    }
    if (this.launching === launch) this.launching = null;
    const here = this.focusId === d.id;
    const lost = failed instanceof RpcLostError;
    if (failed) {
      if (launch.first) this.over(launch.first, d.id, failed.message);
      else this.undelivered(d.id, failed.message, lost);
      for (const w of here ? launch.parked : []) this.over(w.turnId, d.id, failed.message);
      if (!here) return;
      // the next words try again, unless it turns out that this did reach T3 Code
      d.mode = this.wishes.get(d.id) ?? d.mode;
      if (!lost) this.forget(d.id);
      this.draft = lost ? { ...d, lost: messageId } : d;
      this.adopt();
      return this.agent();
    }
    if (here) this.enter(d.id, { messageId, turnId: launch.first ?? this.agentTurn() });
    else this.leftBehind(d.id);
    if (launch.stopped) await this.stopMessage(d.id, messageId);
    // what was said after a stop still counts; so does what was said before the owner moved on
    for (const w of launch.parked) {
      if (here && this.focusId === d.id) this.turn(w.turnId, w.text, w.v, d.id);
      else await this.client.send(d.id, crypto.randomUUID(), spoken(w.text, w.v)).catch((e) => this.undelivered(d.id, (e as Error).message, e instanceof RpcLostError));
    }
  }

  /** A session the owner started and has already left: they still want to hear how it ends. */
  private leftBehind(id: string): void {
    this.followed.add(id);
    this.working.add(id);
    this.unheard.add(id);
    this.save();
    const t = this.dir.threads.get(id);
    if (t) this.watchWork(t);
  }

  /** The owner left while their session was being made: nothing on the screen waits for these words. */
  private release(launch: Launch): void {
    if (launch.first) this.over(launch.first, launch.draft.id);
    launch.first = null;
    for (const w of launch.parked) this.over(w.turnId, launch.draft.id);
  }

  private agentTurn(): string {
    return `${this.o.turnPrefix ?? "agent"}-${++this.agentTurns}`;
  }

  /** The drafted session exists after all: its launch went through and only the answer was lost. */
  private adopt(): void {
    const d = this.draft;
    if (!d || !this.dir.threads.has(d.id)) return;
    this.draft = this.placeholder = null;
    this.enter(d.id, d.lost ? { messageId: d.lost, turnId: this.agentTurn() } : undefined);
  }

  /** A turn with nothing more to come. */
  private over(turnId: string, session: string, error?: string): void {
    this.o.emit({ t: "turnStart", turnId, origin: "owner", session });
    this.o.emit({ t: "turnEnd", turnId, ok: error === undefined, ...(error ? { error: oneLine(error, 300), refused: true } : {}) });
  }

  /** Words to a session the owner has left did not arrive, or may not have: no turn is open to say so. */
  private undelivered(id: string, why: string, unsure = false): void {
    this.notice(`What you said to ${this.dir.threads.get(id)?.title || "the new session"} ${unsure ? "may not have arrived" : "didn't arrive"}: ${why}`);
  }

  /** The harness asked for, else the focused session's, else what the project or T3 Code prefers. */
  private modelFor(harness: string | undefined, project: ModelSelection | null, from: ModelSelection | null): ModelSelection | null {
    const ready = this.dir.config.providers.filter((p) => p.ready && (harness === undefined || this.dir.harness(p.instanceId) === harness));
    const preferred = [from, project, this.dir.config.defaultModel].find((m) => m && ready.some((p) => p.instanceId === m.instanceId));
    if (preferred) return preferred;
    const first = ready.find((p) => p.models.length > 0);
    if (!first) return null;
    // some have dozens, and the first may be one the owner never uses: rather what they last used it with
    const last = this.dir.lastModel(first);
    return last ?? { instanceId: first.instanceId, model: (first.models.find((m) => m.isDefault) ?? first.models[0]!).slug };
  }

  // ---- what changed in T3 Code ----

  /** `ids`: only these threads changed; all of them when absent. */
  private changed(ids?: string[]): void {
    this.adopt();
    if (this.placeholder && this.dir.threads.has(this.placeholder.id)) this.placeholder = null;
    if (this.focusId && !this.placeholder && this.transcript) {
      const t = this.dir.threads.get(this.focusId);
      if (!t || t.archived) {
        this.leave("that session has ended");
        this.setFocus(null);
      }
    }
    for (const id of ids ?? this.dir.threads.keys()) {
      const t = this.dir.threads.get(id);
      if (!t) continue;
      this.watchWork(t);
      this.nameRequest(t);
      if (this.wishes.has(id)) this.grant(id);
    }
    // requests of threads that are gone
    for (const id of [...this.named.keys()]) if (!this.dir.threads.has(id)) this.named.delete(id);
    for (const [id, a] of [...this.approvals]) if (!this.dir.threads.has(a.threadId)) this.approvalOver(id, null);
    for (const [id, a] of [...this.asks]) if (!this.dir.threads.has(a.threadId)) this.askOver(id);
    if (!ids || ids.includes(this.focusId ?? "")) {
      this.syncJobs();
      this.agent();
    }
    this.sessions();
  }

  private info(): SessionInfo[] {
    const out = this.dir.visible(this.focusId, this.now()).map((t) => {
      const s = this.dir.info(t, this.followed.has(t.id));
      return { ...s, title: oneLine(s.title, TITLE_CAP) };
    });
    const d = this.placeholder;
    if (d) {
      out.unshift({ id: d.id, title: "New session", project: this.dir.project(d.projectId), harness: this.dir.harness(d.model.instanceId), state: "idle", followed: false });
    }
    return out;
  }

  private sessionsMessage(): Extract<AgentToVoice, { t: "sessions" }> {
    const sessions = this.info();
    const focus = sessions.some((s) => s.id === this.focusId) ? this.focusId : null;
    return { t: "sessions", sessions, focus, projects: this.dir.projectNames(), harnesses: this.dir.harnessNames(), waiting: [...this.approvals.keys(), ...this.asks.keys()] };
  }

  private sessions(force = false): void {
    if (!this.up) return;
    const m = this.sessionsMessage();
    const key = JSON.stringify(m);
    if (!force && key === this.lastSessions) return;
    this.lastSessions = key;
    this.o.emit(m);
  }

  private syncJobs(): void {
    const t = this.focusId ? this.dir.threads.get(this.focusId) : undefined;
    const now = new Map((t?.background ?? []).map((b) => [b.id, b.label]));
    for (const [id, label] of this.jobs) if (!now.has(id)) this.o.emit({ t: "job", phase: "end", id, label });
    for (const [id, label] of now) if (!this.jobs.has(id)) this.o.emit({ t: "job", phase: "start", id, label: oneLine(label) });
    this.jobs = now;
  }

  /** Announce a followed session once its work is over, unless it is the focused one or the owner stopped it. */
  private watchWork(t: T3Thread): void {
    if (!this.followed.has(t.id)) return;
    if (t.archived || (t.settled && t.id !== this.focusId)) {
      this.followed.delete(t.id);
      this.working.delete(t.id);
      return this.save();
    }
    if (t.live && t.id !== this.focusId) this.unheard.add(t.id);
    if (busy(t)) {
      this.working.add(t.id);
      clearTimeout(this.settling.get(t.id));
      this.settling.delete(t.id);
      return;
    }
    if (this.working.has(t.id) && !this.settling.has(t.id)) this.settle(t.id);
  }

  private settle(id: string): void {
    clearTimeout(this.settling.get(id));
    this.settling.set(id, setTimeout(() => {
      this.settling.delete(id);
      this.working.delete(id);
      void this.announce(id);
    }, this.o.settleMs ?? SETTLE_MS));
  }

  private async announce(id: string): Promise<void> {
    const t = this.dir.threads.get(id);
    if (!t || id === this.focusId || t.stopped || !["completed", "failed"].includes(t.status)) return;
    if (t.latestRun && t.latestRun === this.heard.get(id)) return;
    const failed = t.status === "failed";
    let text = failed ? t.lastError : "";
    if (!failed) {
      // the shell does not carry the last message
      let p: T3Projection | null = null;
      try {
        p = await this.client.projection(id);
      } catch (e) {
        if (e instanceof RpcLostError) return void this.working.add(id); // after the reconnect, then
      }
      text = p?.messages.filter((m) => m.role === "assistant" && m.text).at(-1)?.text ?? "";
      if (t.plan) text = `It has a plan for you to look at.\n\n${text}`;
    }
    this.unheard.delete(id);
    if (id === this.focusId) return;
    const event = { t: "sessionEvent" as const, id: crypto.randomUUID(), session: id, kind: failed ? ("failed" as const) : ("finished" as const), text: cut(text, DETAIL_CAP) };
    this.untold.set(event.id, event);
    this.o.emit(event);
  }

  // ---- approvals and questions ----

  /**
   * The shell names one request of a thread, without its details, and others may wait behind it. Read them
   * when the name changes, and until the named one is known: its details can arrive after its name.
   */
  private nameRequest(t: T3Thread): void {
    const was = this.named.get(t.id);
    const now = t.pending;
    if (now) this.named.set(t.id, { id: now.id, onlyInT3: now.onlyInT3 });
    else this.named.delete(t.id);
    if (now?.onlyInT3 && now.id !== was?.id) this.notice(`${t.title || "A session"} needs something you can only give in ${isLive(t.id) ? "its terminal" : "T3 Code"}.`);
    const known = !now || now.onlyInT3 || this.approvals.has(now.id) || this.asks.has(now.id) || this.decided.has(now.id);
    if (now?.id !== was?.id || !known) void this.readRequests(t.id);
  }

  /** A thread that is gone has no requests, and after a stop nobody asks for them. */
  private wanted(id: string): boolean {
    return !this.ended && this.up && this.dir.threads.has(id);
  }

  /** Bring one thread's requests in line with T3 Code. The shell names at most one and none of its details. */
  private async readRequests(threadId: string): Promise<void> {
    if (this.reading.has(threadId)) return void this.reading.set(threadId, true);
    this.reading.set(threadId, false);
    try {
      const p = await this.client.projection(threadId);
      this.applyRequests(threadId, p);
    } catch (e) {
      if (this.wanted(threadId) && !this.away(threadId)) {
        console.error(`agent: could not read a session's requests: ${(e as Error).message}`);
        setTimeout(() => this.wanted(threadId) && void this.readRequests(threadId), this.o.settleMs ?? SETTLE_MS);
      }
    } finally {
      const again = this.reading.get(threadId);
      this.reading.delete(threadId);
      if (again && this.wanted(threadId)) void this.readRequests(threadId);
    }
  }

  private applyRequests(threadId: string, p: T3Projection): void {
    const t = this.dir.threads.get(threadId);
    const pending = new Map(p.requests.filter((r) => r.status === "pending").map((r) => [r.id, r]));
    const over = (id: string) => p.requests.find((r) => r.id === id);
    for (const [id, a] of [...this.approvals]) {
      if (a.threadId === threadId && !pending.has(id)) this.approvalOver(id, over(id)?.decision?.startsWith("accept") ?? (over(id)?.decision ? false : null));
    }
    for (const [id, a] of [...this.asks]) if (a.threadId === threadId && !pending.has(id)) this.askOver(id);
    if (!t || !t.topLevel || t.archived) return;
    for (const r of pending.values()) {
      if (this.approvals.has(r.id) || this.asks.has(r.id) || this.decided.has(r.id)) continue;
      const raw = p.items.find((i) => i.raw.requestId === r.id)?.raw;
      // without its item it is still on its way: a later change reads it again
      if (r.kind === "user_input") this.ask(r.id, t, raw);
      else if (raw?.type === "approval_request") this.approve(r.id, t, r.kind, raw);
    }
  }

  private approve(id: string, t: T3Thread, kind: string, raw: any): void {
    const what = [raw.prompt, raw.reason].filter((x) => typeof x === "string" && x);
    const tool = KIND[kind] ?? "Tool";
    const card = fit(what[0] ?? "", what[1]);
    const msg: Approval = {
      t: "approval", id, tool, summary: oneLine(`${tool}: ${what[0] ?? raw.appName ?? "see T3 Code"}`),
      detail: [card.what, card.detail].filter(Boolean).join("\n\n"), session: oneLine(t.title || "Untitled", TITLE_CAP), waits: true,
    };
    this.approvals.set(id, { threadId: t.id, msg });
    this.o.emit(msg);
  }

  /** `allow` is null when nobody decided: its run was stopped, or its session is gone. */
  private approvalOver(id: string, allow: boolean | null): void {
    const decision = this.decided.get(id) ?? allow;
    this.decided.delete(id);
    if (this.approvals.delete(id)) this.o.emit({ t: "approvalDone", id, allow: decision ?? false, by: decision === null ? "timeout" : "owner" });
  }

  private ask(id: string, t: T3Thread, raw: any): void {
    const questions = (Array.isArray(raw?.questions) ? raw.questions : [])
      .filter((q: any) => typeof q?.id === "string" && typeof q?.question === "string")
      .map((q: any) => ({
        id: q.id as string, text: q.question as string,
        options: (Array.isArray(q.options) ? q.options : []).map((x: any) => String(x?.label ?? "")).filter(Boolean),
      }));
    if (!questions.length) return;
    const a: Ask = { threadId: t.id, questions, answers: {}, at: 0 };
    this.asks.set(id, a);
    this.o.emit(this.question(id, a));
  }

  private question(id: string, a: Ask): AgentToVoice {
    const q = a.questions[a.at]!;
    return { t: "question", id, session: a.threadId, text: q.text, options: q.options };
  }

  private askOver(id: string): void {
    if (this.asks.delete(id)) this.o.emit({ t: "questionDone", id });
  }

  /** The owner's words are the answer to the question that waits. They go to T3 Code once all are answered. */
  private answer(id: string, a: Ask, turnId: string, text: string): void {
    const q = a.questions[a.at]!;
    a.answers[q.id] = plainChoice(text, q.options) ?? text;
    if (++a.at < a.questions.length) {
      this.over(turnId, a.threadId);
      return this.o.emit(this.question(id, a));
    }
    // what the agent says next answers these words, not the ones before its question
    this.transcript?.takeOver(turnId);
    this.asks.delete(id);
    this.decided.set(id, true);
    this.o.emit({ t: "questionDone", id });
    this.client
      .command({ type: "runtime-request.respond", threadId: a.threadId, requestId: id, answers: a.answers })
      .catch((e) => {
        this.notice(`${place(a.threadId)} didn't take that answer: ${(e as Error).message}`);
        this.decided.delete(id);
        void this.readRequests(a.threadId); // still pending: it is asked again
      });
  }

  /** `refused`: the id of the new session that cannot be made. */
  private notice(text: string, refused?: string): void {
    this.o.emit({ t: "notice", text: oneLine(text, 300), ...(refused !== undefined ? { refused } : {}) });
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }
}
