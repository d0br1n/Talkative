// OpenCode 1, in its terminal. What links its sessions is the same as for OpenCode 2 (`tui.ts`, `session.ts`): here its
// terminal is put into the words of version 2.
// Version 1 has one server per terminal, unless it is joined to another by `opencode attach`. What is said while it works
// is in the conversation at once, and stays there after a stop.
import { randomBytes } from "node:crypto";
import { sleep } from "../bridge/node";
import type { Field, Form, Happening, Now, Permission } from "./session";
import type { Context } from "./tui";

interface Failure { name: string; data?: { message?: string } }
interface Choice { providerID: string; modelID: string; variant?: string }
interface Info { id: string; parentID?: string; title: string; directory: string; model?: { id: string } }
interface Message {
  id: string; sessionID: string; role: "user" | "assistant"; time: { created: number; completed?: number };
  /** of what the user said */
  agent?: string; model?: Choice;
  /** of what the agent says: the message it answers, and whether it only sums up what was said */
  parentID?: string; summary?: unknown; error?: Failure;
}
interface Part {
  id: string; messageID: string; sessionID: string; type: string;
  text?: string; synthetic?: boolean; ignored?: boolean; time?: { end?: number };
  tool?: string; callID?: string; state?: { status: "pending" | "running" | "completed" | "error"; input: unknown };
}
interface Asked { id: string; sessionID: string; permission: string; patterns: string[]; tool?: { messageID: string; callID: string } }
interface Question { question: string; options: { label: string }[]; multiple?: boolean }
interface Questions { id: string; sessionID: string; questions: Question[] }
interface Said { info: Message; parts: Part[] }
type Result<T = unknown> = Promise<{ data?: T; error?: unknown; response?: { status: number } }>;

/** The part of version 1's terminal API that is used here. All of it is there since 1.14.49, which the repository's package.json asks for. */
export interface Api {
  client: {
    session: {
      prompt(o: { sessionID: string; messageID: string; agent?: string; model?: Choice; variant?: string; parts: object[] }): Result;
      abort(o: { sessionID: string }): Result;
      deleteMessage(o: { sessionID: string; messageID: string }): Result;
      status(): Result<Record<string, { type: string }>>;
      messages(o: { sessionID: string; limit: number }): Result<Said[]>;
    };
    part: { delete(o: { sessionID: string; messageID: string; partID: string }): Result; update(o: { sessionID: string; messageID: string; partID: string; part: Part }): Result };
    permission: { reply(o: { requestID: string; reply: "once" | "reject"; message?: string }): Result };
    question: { reply(o: { requestID: string; answers: string[][] }): Result; reject(o: { requestID: string }): Result };
    /** what the client is made of: not in its types */
    client?: { getConfig?(): { baseUrl?: string } };
  };
  event: { on(type: string, handler: (e: { id?: string; properties: any }) => void): () => void };
  state: {
    session: {
      get(id: string): Info | undefined;
      status(id: string): { type: string } | undefined;
      messages(id: string): readonly Message[];
      permission(id: string): readonly Asked[];
      question(id: string): readonly Questions[];
    };
    part(message: string): readonly Part[];
  };
  route: { current: { name: string; params?: { sessionID?: string } } };
  renderer: Context["renderer"] & { height: number };
  keymap: { registerLayer(o: { commands: object[] }): void };
  theme: { current: { backgroundPanel: unknown } };
  ui: { DialogAlert(o: { title: string; message: string }): unknown; dialog: { replace(render: () => unknown): void; setSize(size: "medium" | "large"): void } };
  lifecycle: { onDispose(end: () => Promise<void>): void };
}

/** Words of the phone that are in the conversation, or on their way, and that the agent has not seen yet. */
interface Waiting {
  id: string; sessionID: string; text: string; times: number;
  /** they are being taken out: for good, or to be said once more */
  back?: boolean; again?: boolean;
  /** since when they are in it, by OpenCode's clock */
  at?: number;
  seen(): void;
  refused(why: string): void;
}

/** One run: from the first prompt until OpenCode rests. */
interface Run {
  /** what the user said that the agent has seen, and of that what came from the phone */
  said: Set<string>;
  ours: Set<string>;
  /** the agent said or did something */
  spoke: boolean;
  stopped: boolean;
  /** nothing of it was heard, and it is being looked up */
  missed?: boolean;
  /** what it was asked is marked, or out of the conversation */
  noted?: boolean;
  last?: Message;
  error?: Failure;
  ending?: ReturnType<typeof setTimeout>;
  over: Promise<void>;
  end(): void;
}

/** At a stop OpenCode says that it rests, and only then puts its last message in order and says it again. */
const TIDY_MS = 1_000;
/** OpenCode's terminal passes events on in batches, a moment after the answers to its requests. */
const LATE_MS = 200;
/** How long to wait, and how often, for what OpenCode refuses while it works. */
const AGAIN_MS = 100;
const AGAIN_TIMES = 100;
const SAY_TIMES = 3;

const STOPPED = "<system-reminder>\nThe user stopped this request. Do not act on it and do not go on with that work, although it is still in the conversation. It counts again only if they ask for it once more after this.\n</system-reminder>";

const TYPES = [
  "server.connected", "session.created", "session.updated", "session.status", "session.error", "message.updated", "message.removed", "message.part.updated",
  "message.part.delta", "permission.asked", "permission.replied", "question.asked", "question.replied", "question.rejected",
];

let [lastAt, count] = [0, 0];
/** An id as OpenCode makes them: it puts what was said in order by these. */
export function newId(kind: "msg" | "prt", now = Date.now()): string {
  count = now === lastAt ? count + 1 : 1;
  lastAt = now;
  const at = (BigInt(now) * 0x1000n + BigInt(count)) & 0xffffffffffffn;
  return `${kind}_${at.toString(16).padStart(12, "0")}${randomBytes(7).toString("hex")}`;
}

const wrong = (e: any): string => e?.data?.message ?? e?.message ?? e?.name ?? "OpenCode didn't take it";
const permission = (p: Asked): Permission => ({ id: p.id, sessionID: p.sessionID, action: p.permission, resources: p.patterns, ...(p.tool ? { source: { messageID: p.tool.messageID, id: p.tool.callID } } : {}) });
const field = (q: Question, i: number): Field => ({ key: String(i), type: q.multiple ? "multiselect" : "string", description: q.question, options: q.options.map(({ label }) => ({ value: label, label })) });
const form = (q: Questions): Form => ({ id: q.id, sessionID: q.sessionID, title: "", fields: q.questions.map(field) });

/** Version 1's terminal, as version 2 describes one. `shared`: other terminals may be joined to the same server. */
export class Old {
  readonly shared: boolean;
  private tell: (e: Happening) => void = () => {};
  private count = 0;
  private readonly runs = new Map<string, Run>();
  /** by the id they have in OpenCode */
  private readonly waiting = new Map<string, Waiting>();
  /** subagents, and whose they are */
  private readonly parents = new Map<string, string>();
  /** what the agent said: the texts of each message, in order */
  private readonly texts = new Map<string, string[]>();
  /** texts that are being written, as they were told from their first word */
  private readonly pieces = new Map<string, string>();
  /** texts and tool calls, as far as they were told. `holed`: pieces of it were missed, and its end brings the rest */
  private readonly told = new Map<string, "begun" | "holed" | "ended">();

  constructor(private readonly api: Api) {
    // the terminal's own server has no address
    this.shared = !/^http:\/\/opencode\.internal\b/.test(api.client.client?.getConfig?.().baseUrl ?? "http://opencode.internal");
  }

  readonly context = (): Context => {
    const { api } = this;
    const { session } = api.state;
    return {
      client: {
        session: {
          prompt: (o) => this.prompt(o),
          interrupt: ({ sessionID }) => this.interrupt(sessionID),
          inbox: { cancel: ({ inboxID }) => this.takeBack(inboxID) },
          form: {
            reply: async ({ sessionID, formID, answer }) => {
              const asked = session.question(sessionID).find((q) => q.id === formID)?.questions ?? [];
              const answers = asked.map((_, i) => [answer[i] ?? []].flat().map(String));
              const { error } = await api.client.question.reply({ requestID: formID, answers });
              if (error) throw new Error(wrong(error));
            },
            cancel: ({ formID }) => api.client.question.reject({ requestID: formID }),
          },
        },
        permission: { reply: ({ requestID, decision, message }) => api.client.permission.reply({ requestID, reply: decision, ...(message ? { message } : {}) }) },
      },
      renderer: api.renderer,
      data: {
        listen: (on) => {
          this.tell = (details) => on({ details });
          const off = TYPES.map((type) => api.event.on(type, (e) => {
            // an error here would cost the terminal the other events of its batch
            try { this.hear(type, e.properties, e.id); } catch {}
          }));
          return () => off.forEach((f) => f());
        },
        session: {
          get: (id) => this.info(id),
          root: (id) => this.root(id),
          family: (id) => [...this.parents.keys()].filter((x) => this.root(x) === id),
          status: (id) => (this.runs.has(id) || this.join(id) ? "running" : "idle"),
          message: { list: (id) => this.messages(id) },
          permission: { list: (id) => session.permission(id).map(permission) },
          form: { list: (id) => session.question(id).map(form) },
        },
        job: { list: () => [] },
      },
      keymap: {
        layer: (make) => {
          const { commands } = make() as { commands: { id: string; title: string; group: string; slash: { name: string }; run(): void }[] };
          api.keymap.registerLayer({ commands: commands.map((c) => ({ namespace: "palette", name: c.id, title: c.title, category: c.group, slashName: c.slash.name, run: c.run })) });
        },
      },
      ui: {
        dialog: {
          // its dialogs begin a quarter down the screen, where the code would not fit
          show: (render) => api.ui.dialog.replace(() => Object.assign(render() as object, { marginTop: -Math.max(0, Math.floor(api.renderer.height / 4) - 1), backgroundColor: api.theme.current.backgroundPanel })),
          set: ({ size }) => api.ui.dialog.setSize(size),
          alert: async (o) => api.ui.dialog.replace(() => api.ui.DialogAlert(o)),
        },
        router: {
          current: () => {
            const { name, params } = api.route.current;
            return { type: name === "home" || name === "session" ? name : "plugin", ...(name === "session" ? { sessionID: params?.sessionID } : {}) };
          },
        },
        tabs: { enabled: () => false, list: () => [] },
      },
    };
  };

  // ---- the session as it is ----

  private info(id: string): ReturnType<Context["data"]["session"]["get"]> {
    const s = this.api.state.session.get(id);
    if (!s) return undefined;
    // it has no title of its own yet
    const title = /^(New|Child) session - \d{4}-/.test(s.title) ? "" : s.title;
    const model = s.model?.id ?? this.asked(id)?.model?.modelID;
    return { title, location: { directory: s.directory }, ...(model ? { model: { id: model } } : {}) };
  }

  private root(id: string): string {
    const parent = this.parents.get(id) ?? this.api.state.session.get(id)?.parentID;
    return parent ? this.root(parent) : id;
  }

  /** What the user said last. */
  private asked = (id: string): Message | undefined => this.api.state.session.messages(id).findLast((m) => m.role === "user");

  private messages(id: string): Now["messages"] {
    return this.api.state.session.messages(id).filter((m) => m.role === "assistant" && !m.summary).map((m) => {
      const parts = this.api.state.part(m.id).filter(isText);
      for (const p of parts) {
        this.place(p);
        if (p.time?.end) this.told.set(p.id, "ended");
      }
      return { type: "assistant", id: m.id, time: m.time, content: parts.map(({ text }) => ({ type: "text", text })) };
    });
  }

  /** Where a text stands in its message. */
  private place(p: Part): number {
    const all = this.texts.get(p.messageID) ?? [];
    this.texts.set(p.messageID, all);
    return all.includes(p.id) ? all.indexOf(p.id) : all.push(p.id) - 1;
  }

  // ---- what happens in it ----

  /** `id`: the same in all terminals that are joined to this server, so that one can go on where another stopped. */
  private emit(type: string, data: { sessionID: string; [key: string]: unknown }, id = `run-${Date.now().toString(36)}-${++this.count}`): void {
    this.tell({ type, id, created: Date.now(), data });
  }

  private hear(type: string, p: any, id?: string): void {
    const { sessionID } = p;
    switch (type) {
      case "server.connected": return void this.refresh().catch(() => {});
      case "session.created":
      case "session.updated":
        if (p.info.parentID) this.parents.set(p.info.id, p.info.parentID);
        return this.emit(type, { sessionID: p.info.id });
      case "session.status": return p.status.type === "idle" ? this.rest(sessionID) : this.begin(sessionID, id);
      case "session.error": {
        const run = this.runs.get(sessionID);
        if (run) run.error = p.error;
        return;
      }
      case "message.updated": return p.info.role === "user" ? this.heard(p.info) : this.answered(p.info);
      case "message.removed": {
        const w = this.waiting.get(p.messageID);
        if (w && !w.back && !w.again) this.gone(p.messageID, w);
        return;
      }
      case "message.part.updated": return this.part(p.part);
      case "message.part.delta": {
        const run = this.runs.get(sessionID);
        const ordinal = this.texts.get(p.messageID)?.indexOf(p.partID) ?? -1;
        if (!run || ordinal < 0 || p.field !== "text" || this.told.get(p.partID) === "holed") return;
        run.spoke = true;
        if (this.pieces.has(p.partID)) this.pieces.set(p.partID, this.pieces.get(p.partID) + p.delta);
        return this.emit("session.text.delta", { sessionID, assistantMessageID: p.messageID, ordinal, delta: p.delta });
      }
      case "permission.asked": return this.emit(type, { ...permission(p) });
      case "permission.replied": return this.emit(type, p);
      case "question.asked": return this.emit("form.created", { sessionID, form: form(p) });
      case "question.replied": return this.emit("form.replied", { sessionID, id: p.requestID });
      case "question.rejected": return this.emit("form.cancelled", { sessionID, id: p.requestID });
    }
  }

  /** The user said something. OpenCode has it, and its agent sees it with its next step. */
  private heard(m: Message): void {
    const w = this.waiting.get(m.id);
    if (!w || w.at !== undefined) return;
    w.at = m.time.created;
    w.seen();
  }

  private begin(sessionID: string, id?: string, joined = false): void {
    // the one before is over: only its last message was still awaited
    if (this.runs.get(sessionID)?.ending) this.finish(sessionID);
    if (this.runs.has(sessionID)) return;
    let end = () => {};
    const over = new Promise<void>((resolve) => (end = resolve));
    const before = joined ? this.asked(sessionID)?.id : undefined;
    this.runs.set(sessionID, { said: new Set(before ? [before] : []), ours: new Set(), spoke: joined, stopped: false, over, end });
    if (joined) return;
    this.emit("session.execution.started", { sessionID }, id);
    // it reads the conversation after it said that it works
    for (const [message, w] of this.waiting) if (w.sessionID === sessionID && w.at !== undefined && !w.again) this.taken(message, w);
  }

  /** A run that began before this terminal came to the session. */
  private join(sessionID: string): boolean {
    if ((this.api.state.session.status(sessionID)?.type ?? "idle") === "idle") return false;
    this.begin(sessionID, undefined, true);
    return true;
  }

  /** The agent has seen these words. */
  private taken(message: string, w: Waiting): void {
    this.waiting.delete(message);
    const run = this.runs.get(w.sessionID)!;
    run.said.add(message);
    run.ours.add(message);
    this.emit("session.inbox.delivered", { sessionID: w.sessionID, inboxID: w.id });
  }

  /** The agent begins a message, or ends it. */
  private answered(m: Message): void {
    const run = this.runs.get(m.sessionID);
    if (!run) return;
    const fresh = run.last?.id !== m.id;
    run.last = m;
    if (fresh) {
      run.error = undefined;
      if (m.parentID) {
        run.said.add(m.parentID);
        // it answers the last of what it has seen
        const last = this.waiting.get(m.parentID)?.at ?? this.api.state.session.messages(m.sessionID).find((x) => x.id === m.parentID)?.time.created ?? 0;
        for (const [message, w] of this.waiting) if (w.sessionID === m.sessionID && w.at !== undefined && (w.again ? message === m.parentID : w.at <= last)) this.taken(message, w);
      }
      if (!m.summary) this.texts.set(m.id, this.texts.get(m.id) ?? []);
      this.emit("session.step.started", { sessionID: m.sessionID });
    }
    if (m.time.completed && run.ending) this.finish(m.sessionID);
  }

  private part(p: Part): void {
    const { sessionID, messageID } = p;
    const run = this.runs.get(sessionID);
    if (isText(p) && !this.texts.has(messageID)) {
      // the user's own words, for a session without a title
      if (p.text && this.api.state.session.messages(sessionID).some((m) => m.id === messageID && m.role === "user")) this.emit("session.inbox.enqueued", { sessionID, item: { type: "user", payload: { text: p.text } } });
      return;
    }
    if (!run || this.told.get(p.id) === "ended") return;
    if (isText(p)) {
      const text = { sessionID, assistantMessageID: messageID, ordinal: this.place(p) };
      if (p.text) run.spoke = true;
      if (!this.told.has(p.id) && !p.text) {
        this.pieces.set(p.id, "");
        this.emit("session.text.started", text);
      }
      this.told.set(p.id, p.time?.end ? "ended" : this.told.get(p.id) ?? "begun");
      if (p.time?.end) {
        const said = this.pieces.get(p.id) ?? "";
        this.pieces.delete(p.id);
        // pieces are missing and nobody told us: what follows them was said, and is not said again
        this.emit("session.text.ended", { ...text, text: p.text!.startsWith(said.trimEnd()) ? p.text : said });
      }
    } else if (p.type === "tool" && p.state && p.state.status !== "pending") {
      run.spoke = true;
      const call = { sessionID, assistantMessageID: messageID, id: p.callID };
      if (!this.told.has(p.id)) {
        this.emit("session.tool.input.started", { ...call, name: p.tool });
        this.emit("session.tool.called", { ...call, input: p.state.input });
      }
      const over = p.state.status !== "running";
      this.told.set(p.id, over ? "ended" : "begun");
      if (over) this.emit(p.state.status === "error" ? "session.tool.failed" : "session.tool.success", call);
    }
  }

  private rest(sessionID: string): void {
    const run = this.runs.get(sessionID);
    if (!run || run.ending || run.missed) return;
    if (this.shared && !run.last && !run.error) {
      // it says once more that it works before it rests: the rest of this run was while the connection was gone
      run.missed = true;
      return void this.from(sessionID, [...run.said][0]).then((all) => {
        if (this.runs.get(sessionID) !== run) return;
        this.replay(all ?? []);
        this.finish(sessionID);
      });
    }
    if (!run.last || run.last.time.completed) return this.finish(sessionID);
    run.ending = setTimeout(() => this.finish(sessionID), TIDY_MS);
  }

  private finish(sessionID: string): void {
    const run = this.runs.get(sessionID);
    if (!run) return;
    clearTimeout(run.ending);
    this.runs.delete(sessionID);
    const error = run.last?.error ?? run.error;
    const stopped = run.stopped || error?.name === "MessageAbortedError";
    this.emit(`session.execution.${stopped ? "interrupted" : error ? "failed" : "succeeded"}`, { sessionID, ...(error ? { error: { message: wrong(error) } } : {}) });
    run.end();
    if (!this.runs.size) [this.texts, this.told, this.pieces].forEach((all) => all.clear());
    // OpenCode would keep them for whatever is typed next: a stop at the desk is one for these words too
    if (stopped && !run.stopped) for (const [message, w] of this.waiting) if (w.sessionID === sessionID && w.at !== undefined) void this.takeBack(w.id, message);
  }

  /**
   * The terminal lost its server for a while (`opencode attach`), and what happened meanwhile.
   * Plugins are told only since 1.16 that it is back: before, the words said meanwhile are missing from the reply.
   */
  private async refresh(): Promise<void> {
    for (const [id, how] of this.told) if (how === "begun") this.told.set(id, "holed");
    const shown = this.api.route.current.params?.sessionID;
    const sessions = new Set([...this.runs.keys(), ...[...this.waiting.values()].map((w) => w.sessionID), ...(shown ? [shown] : [])]);
    // the last that was heard in each, before there is anything new
    const before = [...sessions].map((id) => [id, this.runs.get(id), this.api.state.session.messages(id).findLast((m) => m.role === "assistant")?.id] as const);
    for (const [sessionID, run, last] of before) {
      const start = run ? run.last?.id ?? [...run.said].at(-1) : last ?? [...this.waiting].find(([, w]) => w.sessionID === sessionID)?.[0];
      let over = await this.rests(sessionID);
      // words whose run came and went are seen to by `late`
      if (!run && over) continue;
      let all = await this.from(sessionID, start);
      if (!all || (run && this.runs.get(sessionID) !== run)) continue;
      if (!run) {
        // it began meanwhile, and may be over by the time that is known
        for (const { info } of all) if (info.role === "user") this.heard(info);
        this.begin(sessionID);
        if ((over = await this.rests(sessionID))) all = (await this.from(sessionID, start)) ?? all;
      }
      this.replay(all.filter((m) => run || m.info.id !== last));
      if (over) this.finish(sessionID);
    }
  }

  /** Whether OpenCode has nothing to do in this session. False also when it does not answer. */
  private async rests(sessionID: string): Promise<boolean> {
    const { data } = await this.api.client.session.status().catch(() => ({ data: undefined }));
    return !!data && (data[sessionID]?.type ?? "idle") === "idle";
  }

  /** The conversation from this message on, as OpenCode has it: empty when it is not there. Null when OpenCode does not answer. */
  private async from(sessionID: string, message?: string): Promise<Said[] | null> {
    const { data } = await this.api.client.session.messages({ sessionID, limit: 100 }).catch(() => ({ data: undefined }));
    const i = data?.findIndex((m) => m.info.id === message) ?? -1;
    return data ? data.slice(i < 0 ? data.length : i) : null;
  }

  /** Tell what was missed of a run. */
  private replay(all: Said[]): void {
    for (const { info, parts } of all) {
      if (info.role === "user") continue;
      this.answered(info);
      for (const p of parts) {
        if (!isText(p) || p.time?.end || this.told.has(p.id)) this.part(p);
        else {
          // OpenCode does not say how far it has come
          this.place(p);
          this.told.set(p.id, "holed");
        }
      }
    }
  }

  // ---- what the owner wants ----

  /** Resolves once the words are in the conversation. */
  private prompt({ sessionID, id, text }: { sessionID: string; id: string; text: string }, times = 1): Promise<void> {
    const message = newId("msg");
    // without these it would take the first agent and its model, not the ones in use: the one that only plans might then write
    const { agent, model } = this.asked(sessionID) ?? {};
    const as = { ...(agent ? { agent } : {}), ...(model ? { model: { providerID: model.providerID, modelID: model.modelID } } : {}), ...(model?.variant ? { variant: model.variant } : {}) };
    return new Promise((resolve, reject) => {
      const w: Waiting = { id, sessionID, text, times, seen: resolve, refused: (why) => reject(new Error(why)) };
      this.waiting.set(message, w);
      // the answer comes when the run is over
      const answered = (e?: unknown) => this.late(message, e);
      this.api.client.session.prompt({ sessionID, messageID: message, ...as, parts: [{ type: "text", text }] }).then(({ error }) => answered(error), answered).catch(() => {});
    });
  }

  /**
   * Words that came in while a run was ending may be in no run: OpenCode does nothing about them. They are said once more.
   * `error`: OpenCode refused them, or the connection broke, perhaps after they had arrived.
   */
  private async late(message: string, error?: unknown): Promise<void> {
    const w = this.waiting.get(message);
    if (!w) return;
    const waits = () => this.waiting.get(message) === w && !w.back;
    for (let i = 0; error && w.at === undefined; i++) {
      await sleep(LATE_MS);
      const all = await this.from(w.sessionID, message);
      if (!waits()) return;
      if (all?.length) this.heard(all[0]!.info);
      else if (w.at === undefined && (all || i === AGAIN_TIMES)) {
        this.waiting.delete(message);
        return w.refused(wrong(error));
      }
    }
    let since: Said[] | null = null;
    // a run that has begun meanwhile sees them by itself
    do {
      await sleep(LATE_MS);
      if (!waits()) return;
      since = this.runs.has(w.sessionID) || !(await this.rests(w.sessionID)) ? null : await this.from(w.sessionID, message);
      if (!waits()) return;
    } while (!since || this.runs.has(w.sessionID));
    // somebody took them out while this terminal could not hear it
    if (!since.length) return this.gone(message, w);
    this.heard(since[0]!.info);
    if (since.some((m) => since.some((x) => x.info.id === m.info.parentID))) {
      // their run came and went, and this terminal did not hear it: words are never said twice
      this.begin(w.sessionID);
      this.replay(since);
      return this.finish(w.sessionID);
    }
    w.again = true;
    await this.remove(w.sessionID, message);
    if (!waits()) return;
    if (w.times === SAY_TIMES) return this.gone(message, w);
    this.waiting.delete(message);
    await this.prompt(w, w.times + 1).catch(() => this.gone(message, w));
  }

  private gone(message: string, w: Waiting): void {
    this.waiting.delete(message);
    this.emit("session.inbox.cancelled", { sessionID: w.sessionID, inboxID: w.id });
  }

  /** These words are not to reach the agent any more. */
  private async takeBack(id: string, message = [...this.waiting].find(([, w]) => w.id === id)?.[0]): Promise<void> {
    const w = message && this.waiting.get(message);
    if (!w || w.back) return;
    w.back = true;
    await this.remove(w.sessionID, message);
    this.gone(message, w);
  }

  /** Take something the user said out of the conversation: what it says at once, and all of it when OpenCode rests. */
  private async remove(sessionID: string, messageID: string): Promise<void> {
    for (let i = 0; i < AGAIN_TIMES; i++) {
      try {
        for (const p of [...this.api.state.part(messageID)]) await this.api.client.part.delete({ sessionID, messageID, partID: p.id });
        const { error, response } = await this.api.client.session.deleteMessage({ sessionID, messageID });
        if (!error || response?.status === 404) return;
      } catch {}
      await sleep(AGAIN_MS);
    }
  }

  private async interrupt(sessionID: string): Promise<void> {
    const run = this.runs.get(sessionID);
    if (run) run.stopped = true;
    await this.api.client.session.abort({ sessionID });
    if (!run) return;
    // it has stopped by now. Early in a run 1.14.49 never completes its message: that is not waited for
    await Promise.race([run.over, sleep(LATE_MS)]);
    if (run.ending && this.runs.get(sessionID) === run) this.finish(sessionID);
    await Promise.race([run.over, sleep(2 * TIDY_MS)]);
    // another stop has seen to it
    if (run.noted) return;
    run.noted = true;
    // what was stopped stays in the conversation without a mark, and the agent would act on it with the next words
    for (const messageID of run.said) {
      if (!run.spoke && run.ours.has(messageID)) await this.remove(sessionID, messageID);
      else {
        const partID = newId("prt");
        await this.api.client.part.update({ sessionID, messageID, partID, part: { id: partID, messageID, sessionID, type: "text", text: STOPPED, synthetic: true } });
      }
    }
  }
}

const isText = (p: Part): boolean => p.type === "text" && !p.synthetic && !p.ignored;
