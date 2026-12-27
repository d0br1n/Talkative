// One session that is open in an OpenCode 2 terminal, linked to Talkative. OpenCode's own events say what happens in it.
import { Bridge, card, cut, detail, isUnclear, plainValue, titleOf, type Command, type Ports, type Session } from "../bridge/core";

/** What OpenCode's server tells its terminals. */
export interface Happening { type: string; id?: string; created?: number; data: any }

export interface Permission { id: string; sessionID: string; action: string; resources: string[]; message?: string; source?: { messageID: string; id: string } }
export interface Field { key: string; type: string; title?: string; description?: string; options?: { value: string; label: string }[]; when?: unknown }
export interface Form { id: string; sessionID: string; title: string; fields: Field[] }
type Answer = Record<string, string | number | boolean | string[]>;

/** The part of OpenCode's client that is used here. Its package is there only inside OpenCode. */
export interface Client {
  session: {
    prompt(o: { sessionID: string; id: string; text: string }): Promise<unknown>;
    interrupt(o: { sessionID: string }): Promise<unknown>;
    inbox: { cancel(o: { sessionID: string; inboxID: string }): Promise<unknown> };
    form: { reply(o: { sessionID: string; formID: string; answer: Answer }): Promise<unknown>; cancel(o: { sessionID: string; formID: string }): Promise<unknown> };
  };
  permission: { reply(o: { sessionID: string; requestID: string; decision: "once" | "reject"; message?: string }): Promise<unknown> };
}

/** A session as its terminal knows it at this moment. */
export interface Now {
  running: boolean;
  outcome?: "succeeded" | "failed" | "interrupted";
  permissions: Permission[];
  forms: Form[];
  messages: { type: string; id: string; time: { created: number }; content?: { type: string; text?: string }[] }[];
}

/** The words a run begins with are told right after its start. */
const OPEN_MS = 100;
/** A terminal that is set to accept everything answers at once: that is not worth a card on the phone. */
const ASK_MS = 250;
/** How long new words wait to hear what became of those that were taken back. */
const KNOWN_MS = 1_000;

const UNTOLD = "OpenCode didn't say more. Its terminal shows it.";

const HOW = { succeeded: "ok", failed: "failed", interrupted: "stopped" } as const;

/** What was said, as the value this field takes. */
export function valueOf(f: Field, said: string): string | number | boolean | string[] {
  const option = (s: string) => f.options?.find((o) => o.label.toLowerCase() === s.trim().toLowerCase())?.value;
  switch (f.type) {
    case "boolean": return plainValue("boolean", said);
    case "number": case "integer": return plainValue("number", said);
    case "multiselect": {
      const whole = option(said);
      if (whole !== undefined) return [whole];
      const parts = said.split(/,|\band\b/i).filter((s) => s.trim()).map(option);
      return parts.length && parts.every((p) => p !== undefined) ? (parts as string[]) : [said];
    }
    default: return option(said) ?? said;
  }
}

export class OpenSession {
  private readonly bridge: Bridge;
  private turn: string | null = null;
  /** it began with words from the phone */
  private asked = false;
  /** the last run that was stopped from the phone */
  private stopped = "";
  /** the last interrupt, until it is through */
  private halt: Promise<unknown> = Promise.resolve();
  private since = 0;
  /** by OpenCode's clock */
  private heardAt = 0;
  /** a run that has begun and is not told yet */
  private opening: { turn: string; by: string[]; timer: ReturnType<typeof setTimeout> } | null = null;
  /** a run that began with words the owner had taken back: it is being stopped, and not told */
  private hushed = false;
  /** words handed to OpenCode that have entered no run yet, by the id they have there */
  private readonly says = new Map<string, string>();
  /** the ones the owner took back, until OpenCode says what became of them: then this is called */
  private readonly dropped = new Map<string, () => void>();
  /** one after the other, so that they arrive in order */
  private line: Promise<unknown> = Promise.resolve();
  private readonly tools = new Map<string, { name: string; input: unknown }>();
  /** the texts that were heard from their first word */
  private readonly texts = new Set<string>();
  private readonly asks = new Map<string, { sessionID: string; form?: Form; timer?: ReturnType<typeof setTimeout> }>();

  constructor(private readonly id: string, private readonly session: Session, private readonly client: () => Client, ports: Pick<Ports, "hub" | "http" | "sleep">) {
    this.bridge = new Bridge({ ...ports, session: () => ({ ...this.session }), act: (c) => this.act(c) });
    this.bridge.start();
  }

  /** The terminal has left it. Resolves once that is told, or could not be. `goesOn`: another terminal has it open and takes over. */
  async close(goesOn = false): Promise<void> {
    if (this.opening) clearTimeout(this.opening.timer);
    for (const a of this.asks.values()) clearTimeout(a.timer);
    await this.bridge.stop(goesOn);
  }

  /** The agent works in it. */
  get works(): boolean {
    return this.turn !== null || this.opening !== null;
  }

  is(o: { title?: string; model?: string; cwd: string }): void {
    const title = o.title || this.session.title;
    if (title === this.session.title && o.model === this.session.model && o.cwd === this.session.cwd) return;
    Object.assign(this.session, { title, model: o.model, cwd: o.cwd });
    this.bridge.changed();
  }

  jobs(jobs: { id: string; label: string }[]): void {
    this.bridge.jobs(jobs.map((j) => ({ id: j.id, label: cut(j.label, 80) })));
  }

  /** What was already going on when this terminal came, or went on while it could not hear its server. */
  catchUp(now: Now): void {
    const said = now.messages.filter((m) => m.type === "assistant");
    const missed = this.heardAt > 0 && said.some((m) => m.time.created > this.heardAt);
    if (this.turn === null && !this.opening && !this.hushed && (now.running || missed)) this.open(`run-${Date.now().toString(36)}`, this.heardAt || Date.now());
    this.begin();
    if (this.turn !== null) {
      for (const m of said) {
        if (m.time.created < this.since) continue;
        (m.content ?? []).filter((c) => c.type === "text").forEach((c, i) => this.bridge.whole(this.turn!, `${m.id}-${i}`, c.text ?? "", !now.running));
      }
      if (!now.running) this.end(HOW[now.outcome ?? "interrupted"]);
    }
    const open = new Set([...now.permissions, ...now.forms].map((x) => x.id));
    for (const id of [...this.asks.keys()]) if (!open.has(id)) this.over(id);
    for (const p of now.permissions) this.permission(p);
    for (const f of now.forms) this.form(f);
  }

  /** Something happened in this session, or in one of the subagents below it: of those only what the owner is asked. */
  hear(e: Happening): void {
    const { type, data: d } = e;
    const mine = d.sessionID === this.id;
    if (mine) this.heardAt = e.created ?? Date.now();
    const tool = `${d.assistantMessageID}/${d.id}`;
    switch (type) {
      case "permission.asked": return this.permission(d);
      case "permission.replied": return this.over(d.requestID, d.reply !== "reject");
      case "form.created": return this.form(d.form);
      case "form.replied": return this.over(d.id, true);
      case "form.cancelled": return this.over(d.id);

      case "session.inbox.enqueued":
        if (mine && !this.session.title && d.item.type === "user") this.is({ ...this.session, title: titleOf(d.item.payload.text) });
        return;
      case "session.inbox.cancelled": {
        this.gone(d.inboxID);
        const id = this.says.get(d.inboxID);
        if (id === undefined) return;
        this.says.delete(d.inboxID);
        return this.bridge.unsaid(id, "it was taken back at the desk");
      }
      case "session.inbox.delivered": return mine ? this.delivered(d.inboxID) : undefined;

      case "session.execution.started": return mine ? this.open(e.id ?? `run-${Date.now().toString(36)}`, e.created ?? Date.now()) : undefined;
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted": {
        for (const [id, a] of [...this.asks]) if (a.sessionID === d.sessionID) this.over(id);
        if (!mine) return;
        this.begin();
        this.hushed = false;
        const how = HOW[type.slice("session.execution.".length) as keyof typeof HOW];
        return this.end(how, how === "failed" ? d.error?.message : undefined);
      }
      case "session.step.started": return mine ? void this.running(e) : undefined;

      case "session.text.started":
        if (mine && this.running(e) !== null) this.texts.add(`${d.assistantMessageID}-${d.ordinal}`);
        return;
      case "session.text.delta": {
        const text = `${d.assistantMessageID}-${d.ordinal}`;
        // from the middle of a sentence it would be nonsense: the rest comes with its end
        if (mine && this.turn !== null && this.texts.has(text)) this.bridge.text(this.turn, text, d.delta);
        return;
      }
      case "session.text.ended":
        if (mine && this.running(e) !== null) this.bridge.whole(this.turn!, `${d.assistantMessageID}-${d.ordinal}`, d.text, true);
        return;

      case "session.tool.input.started":
        this.tools.set(tool, { name: d.name, input: {} });
        return;
      case "session.tool.called": {
        const t = { name: this.tools.get(tool)?.name ?? "tool", input: d.input };
        this.tools.set(tool, t);
        if (mine && this.running(e) !== null && t.name !== "question") this.bridge.tool(this.turn!, tool, "start", t.name, t.input);
        return;
      }
      case "session.tool.success":
      case "session.tool.failed": {
        const t = this.tools.get(tool);
        this.tools.delete(tool);
        if (mine && t && this.turn !== null && t.name !== "question") this.bridge.tool(this.turn, tool, "end", t.name, t.input);
      }
    }
  }

  // ---- runs: from the first prompt until OpenCode rests, whatever was said to it meanwhile ----

  private open(turn: string, at: number): void {
    if (this.turn !== null) this.end("ok"); // its end was lost
    if (this.opening) clearTimeout(this.opening.timer);
    this.hushed = false;
    this.since = at;
    this.opening = { turn, by: [], timer: setTimeout(() => this.begin(), OPEN_MS) };
  }

  private begin(): void {
    const o = this.opening;
    if (!o) return;
    clearTimeout(o.timer);
    this.opening = null;
    this.turn = o.turn;
    this.asked = o.by.length > 0;
    this.texts.clear();
    this.bridge.began(o.turn, o.by);
  }

  /** The turn that this event of a run belongs to, also when we came after its start. Null when nobody is to hear of it. */
  private running(e: Happening): string | null {
    if (this.turn === null && !this.opening && !this.hushed) this.open(e.id ?? `run-${Date.now().toString(36)}`, e.created ?? Date.now());
    this.begin();
    return this.turn;
  }

  private end(how: "ok" | "stopped" | "failed", error?: string): void {
    if (this.turn === null) return;
    this.bridge.done(this.turn, how, error);
    this.turn = null;
  }

  /** Words have reached the agent. */
  private delivered(message: string): void {
    const known = this.dropped.get(message);
    if (known) {
      this.dropped.delete(message);
      // they slipped through while the owner took them back
      if (this.opening) {
        clearTimeout(this.opening.timer);
        this.opening = null;
        this.hushed = true;
      }
      return void this.interrupt().then(known);
    }
    const id = this.says.get(message);
    if (id === undefined) return;
    this.says.delete(message);
    if (this.opening) this.opening.by.push(id);
    else if (this.turn !== null) this.bridge.took(id, this.turn);
  }

  // ---- what the owner wants ----

  private act(c: Command): void {
    switch (c.t) {
      case "say": return this.say(c.id, c.text);
      case "stop": return this.stop(c.turn, c.keep);
      case "decide": {
        const a = this.asks.get(c.id);
        // this one call, never a rule. With a reason the agent goes on without it, as in the other harnesses
        const reply = c.allow ? { decision: "once" as const } : { decision: "reject" as const, message: "The owner denied this." };
        // it fails when it was answered here meanwhile, which OpenCode tells us by itself
        if (a) void this.client().permission.reply({ sessionID: a.sessionID, requestID: c.id, ...reply }).catch(() => {});
        return;
      }
      case "answer": return this.answer(c.id, c.answers);
    }
  }

  /** As if typed here: the words begin a run, or enter the running one before its next step. */
  private say(id: string, text: string): void {
    // the same id each time, so that OpenCode takes a repeat for what it is
    const message = `msg_${id.replace(/[^A-Za-z0-9]/g, "")}`;
    this.says.set(message, id);
    this.line = this.line.then(async () => {
      if (this.gone(message)) return;
      try {
        await this.client().session.prompt({ sessionID: this.id, id: message, text });
      } catch (e) {
        this.gone(message);
        if (this.says.delete(message)) this.bridge.unsaid(id, cut(e instanceof Error && e.message ? e.message : "OpenCode didn't take it", 200));
      }
    });
  }

  /** `keep`: it was sent again by itself, and what waits by now was said after it. */
  private stop(turn: string, keep = false): void {
    // the phone's words have just begun a run, and its news and this command have crossed
    if (!turn && this.opening?.by.length) this.begin();
    if (!turn && this.asked) turn = this.turn ?? "";
    if (keep && turn && turn === this.stopped) return;
    const waiting = keep ? [] : [...this.says];
    for (const [message] of waiting) this.says.delete(message);
    const known = waiting.map(([message, id]) => {
      this.bridge.unsaid(id);
      return new Promise<void>((resolve) => this.dropped.set(message, resolve));
    });
    // an interrupt leaves them in OpenCode's line, for the next run to begin with
    if (waiting.length) {
      this.first(this.line.then(async () => {
        for (const [inboxID] of waiting) if (this.dropped.has(inboxID)) this.client().session.inbox.cancel({ sessionID: this.id, inboxID }).catch(() => {});
        // it answers the same when they are in a run already, and only its events tell
        await Promise.race([Promise.all(known), new Promise((resolve) => setTimeout(resolve, KNOWN_MS))]);
        // some had begun a run: it has to be over, or it would go on with what is said next
        await this.halt;
      }));
    }
    if (turn !== this.turn) return;
    this.stopped = turn;
    // an interrupt ends what waits for the answer, but leaves the dialog open at the desk
    const dialogs = [...this.asks].map(([id, a]) => (a.form
      ? this.client().session.form.cancel({ sessionID: a.sessionID, formID: id })
      : this.client().permission.reply({ sessionID: a.sessionID, requestID: id, decision: "reject" })));
    this.first(Promise.allSettled(dialogs).then(() => this.interrupt()));
  }

  private interrupt(): Promise<unknown> {
    return (this.halt = this.client().session.interrupt({ sessionID: this.id }).catch(() => {}));
  }

  /** Words that were taken back are out of OpenCode's way. False when nobody took them back. */
  private gone(message: string): boolean {
    this.dropped.get(message)?.();
    return this.dropped.delete(message);
  }

  /** What the owner says after a stop is for a new run: OpenCode gets it once the stop is through, which would end that too. */
  private first(stop: Promise<unknown>): void {
    this.line = Promise.allSettled([this.line, stop]);
  }

  // ---- what OpenCode asks ----

  private permission(p: Permission): void {
    if (this.asks.has(p.id)) return;
    const timer = setTimeout(() => {
      const call = p.source && this.tools.get(`${p.source.messageID}/${p.source.id}`);
      const about = p.resources.join(", ");
      // the whole command, not only the part of it that a rule is about
      const [name, input] = call?.name === p.action ? [call.name, call.input] : [p.action, p.action === "shell" ? { command: about } : { path: about }];
      const from = call && call.name !== p.action ? card("", call.name, call.input).what : "";
      // a new file is asked for as an edit of it
      const same = p.action === "edit" && from === `${call?.name}: ${about}`;
      this.bridge.approval(p.id, name, input, [p.message, same ? "" : from, call ? detail("OpenCode", call.name, call.input) : UNTOLD].filter(Boolean).join("\n\n"),
        // an MCP server's tool has the server's name and a _ before its own, and OpenCode asks for none of its own under such a name
        !name.includes("_"));
    }, ASK_MS);
    this.asks.set(p.id, { sessionID: p.sessionID, timer });
  }

  private form(f: Form): void {
    if (this.asks.has(f.id)) return;
    this.asks.set(f.id, { sessionID: f.sessionID, form: f });
    // a page to open, or fields that depend on each other
    if (f.fields.some((x) => x.type === "external" || x.when)) return this.bridge.desk(f.id);
    this.bridge.question(f.id, f.fields.map((x) => ({
      id: x.key, text: x.description || x.title || f.title, options: x.type === "boolean" ? ["Yes", "No"] : (x.options ?? []).map((o) => o.label),
    })));
  }

  private answer(id: string, answers: Record<string, string>): void {
    const a = this.asks.get(id);
    if (!a?.form) return;
    const answer: Answer = {};
    for (const f of a.form.fields) if (answers[f.key] !== undefined) answer[f.key] = valueOf(f, answers[f.key]!);
    const toDesk = () => {
      if (!this.asks.has(id)) return;
      this.bridge.over(id);
      this.bridge.desk(`${id}-desk`);
    };
    if (a.form.fields.some((f) => isUnclear(f.type, answer[f.key]))) return toDesk();
    // OpenCode wants something else, and only its own dialog says what
    this.client().session.form.reply({ sessionID: a.sessionID, formID: id, answer }).catch(toDesk);
  }

  private over(id: string, allow?: boolean): void {
    const a = this.asks.get(id);
    if (!a) return;
    clearTimeout(a.timer);
    this.asks.delete(id);
    this.bridge.over(id, allow);
    this.bridge.over(`${id}-desk`);
  }
}
