// Portions adapted from crsmithdev/sidetone, Copyright (c) 2026 Chris Smith, MIT License.
import type { AgentToVoice, Effort, Verbosity } from "../shared/link";
import { fit } from "../../plugins/talkative/bridge/core";
import { oneLine } from "../t3/transcript";
import { claudeArgs, type ClaudeProcess, type Spawn } from "./claude";
import type { AgentHost } from "./link-client";
import { JobTracker } from "./jobs";
import { DENIED_BY_OWNER, DENIED_BY_TIMEOUT, withVerbosity } from "./prompt";
import { Supervisor } from "./supervisor";


type Pending = { msg: Extract<AgentToVoice, { t: "approval" }>; input: Record<string, unknown>; deadline: number };
type AgentState = Extract<AgentToVoice, { t: "agent" }>;

/** The last few non-empty lines of a crashed process's stderr, on one line. */
function stderrLines(stderr: string, lines = 5): string {
  return oneLine(stderr.split("\n").map((l) => l.trim()).filter(Boolean).slice(-lines).join(" | "), 500);
}

/** The text parts of an assistant message, joined. */
function assistantText(message: any): string {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content.filter((p: any) => p?.type === "text" && typeof p.text === "string").map((p: any) => p.text).join("").trim();
}

function summarize(tool: string, input: Record<string, unknown>): string {
  const pick = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : undefined);
  const arg =
    pick("command") ?? pick("file_path") ?? pick("path") ?? pick("pattern") ?? pick("url") ?? pick("description") ??
    Object.values(input).find((v): v is string => typeof v === "string");
  return arg ? oneLine(`${tool}: ${arg}`) : tool;
}

export class Coordinator implements AgentHost {
  private readonly spawn: Spawn;
  private readonly cwd: string;
  private model: string;
  private effort: Effort;
  private readonly emit: (m: AgentToVoice) => void;
  private readonly approvalTimeoutMs: number;
  private readonly now: () => number;
  private readonly supervisor: Supervisor;

  private session: string | null = null;
  private cur: ClaudeProcess | null = null;
  private readonly loggedErrors = new Set<string>();
  private readonly tickMs: number;
  private readonly readyAfterMs: number;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastState: AgentState | null = null;

  // turn state
  private openTurn: string | null = null;
  /** said while a turn was open; `uuid` is what Claude calls the message */
  private queued: { turnId: string; uuid: string }[] = [];
  private agentTurns = 0;
  private readonly turnPrefix: string;
  private block = 0;
  private open = new Map<number, { block: number; type: string; name: string; id: string; json: string }>();
  private tools = new Map<string, { name: string; summary: string }>();
  /** the open turn streamed text of its own */
  private streamed = false;
  /** text of the open turn's assistant messages that never streamed (claude's own error lines arrive this way) */
  private unstreamed = "";
  /** an assistant message of the open turn was claude's synthetic error */
  private failed = false;
  /** the owner stopped the open turn */
  private stopped = false;

  private pending = new Map<string, Pending>();
  private readonly jobs = new JobTracker();

  constructor(o: {
    spawn: Spawn;
    cwd: string;
    model: string;
    effort: Effort;
    emit: (m: AgentToVoice) => void;
    approvalTimeoutMs?: number;
    now?: () => number;
    tickMs?: number;
    sleep?: (ms: number) => Promise<void>;
    /** After a failure, a respawned process that stays up this long, silent or not, is ready. */
    readyAfterMs?: number;
    /** What the ids of Claude's own turns begin with: another one for each start, for the phone still has the old ones. */
    turnPrefix?: string;
  }) {
    this.spawn = o.spawn;
    this.cwd = o.cwd;
    this.model = o.model;
    this.effort = o.effort;
    this.emit = o.emit;
    this.approvalTimeoutMs = o.approvalTimeoutMs ?? 1_800_000;
    this.now = o.now ?? Date.now;
    this.tickMs = o.tickMs ?? 1000;
    this.readyAfterMs = o.readyAfterMs ?? 3000;
    this.turnPrefix = o.turnPrefix ?? "agent";
    this.supervisor = new Supervisor({
      start: () => this.launch(),
      onCrash: (code, stderr) => this.crashed(code, stderr),
      sleep: o.sleep,
      now: o.now,
    });
  }

  get sessionId(): string | null {
    return this.session;
  }

  /** The last `agent` message emitted (null before `start`): re-sent on every link welcome. It carries the model and effort in force. */
  get agentState(): AgentState | null {
    return this.lastState;
  }

  private setState(state: AgentState["state"], detail?: string): void {
    this.lastState = { t: "agent", state, ...(detail ? { detail } : {}), model: this.model, effort: this.effort, backend: "claude" };
    this.emit(this.lastState);
  }

  start(): void {
    this.setState("starting");
    this.ticker = setInterval(() => this.tick(), this.tickMs);
    (this.ticker as any).unref?.();
    this.supervisor.run();
  }

  stop(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    this.supervisor.stop();
    this.cur = null;
  }

  turn(turnId: string, text: string, v: Verbosity): void {
    if (!this.cur) {
      this.emit({ t: "turnStart", turnId, origin: "owner" });
      this.emit({ t: "turnEnd", turnId, ok: false, error: "the agent is not running" });
      return;
    }
    const uuid = crypto.randomUUID();
    this.cur.write({ type: "user", uuid, message: { role: "user", content: withVerbosity(text, v) } });
    if (this.openTurn === null) this.beginTurn(turnId, "owner");
    else this.queued.push({ turnId, uuid });
  }

  interrupt(): void {
    this.stopped = this.openTurn !== null;
    // Shape from sidetone session.ts: no request_id.
    this.cur?.write({ type: "control_request", request: { subtype: "interrupt" } });
  }

  newConversation(): void {
    this.session = null;
    this.resetState("restarted");
    this.setState("restarting");
    this.supervisor.restart();
  }

  settings(model?: string, effort?: Effort): void {
    if (model) this.model = model;
    if (effort) this.effort = effort;
    this.resetState("restarted");
    this.setState("restarting");
    this.supervisor.restart();
  }

  decide(id: string, allow: boolean): void {
    this.tick();
    const p = this.pending.get(id);
    if (!p) return;
    this.resolve(id, allow, "owner");
  }

  pendingApprovals(): AgentToVoice[] {
    this.tick();
    return [...this.pending.values()].map((p) => p.msg);
  }

  /** The agent's state, never known from the link alone, then its jobs, which a voice forgets with the link, and its pending approvals. */
  resend(): AgentToVoice[] {
    return [...(this.lastState ? [this.lastState] : []), ...this.jobs.starts(), ...this.pendingApprovals()];
  }

  /** Expire approvals whose deadline passed. Runs on a 1 s interval and lazily on every read. */
  tick(): void {
    const t = this.now();
    for (const [id, p] of [...this.pending]) if (t >= p.deadline) this.resolve(id, false, "timeout");
  }

  // ---- process wiring ----

  private launch(): ClaudeProcess {
    const args = claudeArgs({ model: this.model, effort: this.effort, resume: this.session ?? undefined });
    const p = this.spawn(args, this.cwd);
    this.cur = p;
    // claude on stream-json prints nothing, not even init, until its first user message, so running is
    // ready. After a failure, though, ready waits for the process to print a line or to stay up for
    // readyAfterMs: a crash loop (an expired login, a bad flag) must not flash ready between its crashes.
    const ready = { announced: false };
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (this.supervisor.failureCount === 0) this.announce(p, ready);
    else {
      timer = setTimeout(() => this.announce(p, ready), this.readyAfterMs);
      (timer as any).unref?.();
      const clear = () => { if (timer) clearTimeout(timer); };
      p.exited.then(clear, clear);
    }
    const drained = this.read(p, ready);
    return {
      write: (o) => p.write(o),
      lines: p.lines,
      stderrTail: () => p.stderrTail(),
      kill: () => p.kill(),
      exited: Promise.all([p.exited, drained]).then(([c]) => c),
    };
  }

  /** Say ready once per process, and only while it is the current one. */
  private announce(p: ClaudeProcess, ready: { announced: boolean }): void {
    if (ready.announced || this.cur !== p) return;
    ready.announced = true;
    this.setState("ready");
  }

  private async read(p: ClaudeProcess, ready: { announced: boolean }): Promise<void> {
    try {
      for await (const ev of p.lines) {
        if (this.cur !== p) continue;
        this.announce(p, ready);
        try {
          this.handle(ev);
        } catch (err) {
          const type = String(ev?.type ?? "unknown");
          if (!this.loggedErrors.has(type)) {
            this.loggedErrors.add(type);
            console.error(`coordinator: error handling "${type}" event:`, err);
          }
        }
      }
    } catch {}
  }

  private crashed(code: number, stderr: string): void {
    this.cur = null;
    // the only place claude says why it died; its stderr carries no secrets of ours (never the args or the env)
    const tail = stderrLines(stderr);
    console.error(`agent: claude exited with code ${code}${tail ? `: ${tail}` : " and no stderr"}`);
    this.resetState("the agent process exited");
    if (this.supervisor.failureCount <= 1) this.setState("restarting");
    else this.setState("crashed", stderrLines(stderr, 1) || undefined);
  }

  /** Drop everything tied to the old process: approvals it asked, and the open turn. */
  private resetState(why: string): void {
    for (const id of [...this.pending.keys()]) this.resolve(id, false, "timeout", false);
    if (this.openTurn !== null) this.emit({ t: "turnEnd", turnId: this.openTurn, ok: false, error: why });
    for (const { turnId } of this.queued) this.emit({ t: "turnEnd", turnId, ok: false, error: why });
    this.openTurn = null;
    this.queued = [];
    this.open.clear();
    this.tools.clear();
    this.jobs.reset();
  }

  // ---- stream-json -> AgentToVoice ----

  private beginTurn(turnId: string, origin: "owner" | "agent"): void {
    this.openTurn = turnId;
    this.block = 0;
    this.open.clear();
    this.streamed = false;
    this.unstreamed = "";
    this.failed = false;
    this.stopped = false;
    this.emit({ t: "turnStart", turnId, origin });
  }

  private ensureTurn(): string {
    if (this.openTurn === null) {
      const next = this.queued.shift();
      if (next) this.beginTurn(next.turnId, "owner");
      else this.beginTurn(`${this.turnPrefix}-${++this.agentTurns}`, "agent");
    }
    return this.openTurn!;
  }

  private handle(ev: any): void {
    if (!ev || typeof ev !== "object") return;
    switch (ev.type) {
      case "system":
        if (ev.subtype === "init") {
          // ready was said at spawn: init only comes with the first user message
          if (typeof ev.session_id === "string" && ev.session_id) this.session = ev.session_id;
          return;
        }
        for (const m of this.jobs.observe(ev)) this.emit(m);
        return;
      case "stream_event":
        if (ev.parent_tool_use_id) return;
        return this.streamEvent(ev.event ?? {});
      case "assistant": {
        if (ev.parent_tool_use_id) return;
        this.ensureTurn();
        // an API or login error comes as a whole message with no stream events
        const text = assistantText(ev.message);
        if (text && !this.streamed) this.unstreamed = text;
        if (ev.error || ev.message?.model === "<synthetic>") this.failed = true;
        return;
      }
      case "user":
        if (ev.isReplay === true || ev.parent_tool_use_id) return;
        return this.toolResults(ev.message);
      case "result": {
        const turnId = this.openTurn ?? this.queued.shift()?.turnId;
        if (turnId === undefined) return;
        const ok = ev.is_error !== true && !(this.failed && turnId === this.openTurn);
        const why = (typeof ev.result === "string" && ev.result) || (turnId === this.openTurn && this.unstreamed) || String(ev.subtype ?? "error");
        // the owner's stop is no failure to tell them of
        const byOwner = this.stopped && why === "error_during_execution";
        this.emit({ t: "turnEnd", turnId, ok, ...(!ok && !byOwner ? { error: oneLine(why, 300) } : {}) });
        this.openTurn = null;
        this.open.clear();
        // Claude may take several waiting messages into one turn: they get no result of their own
        const answered = new Set(Array.isArray(ev.user_message_uuids) ? ev.user_message_uuids : []);
        for (const q of this.queued) if (answered.has(q.uuid)) this.emit({ t: "turnEnd", turnId: q.turnId, ok });
        this.queued = this.queued.filter((q) => !answered.has(q.uuid));
        const next = this.queued.shift();
        if (next) this.beginTurn(next.turnId, "owner");
        return;
      }
      case "control_request":
        if (ev.request?.subtype === "can_use_tool") this.approvalRequest(ev);
        return;
      case "control_cancel_request":
        if (this.pending.has(ev.request_id)) this.resolve(ev.request_id, false, "timeout", false);
        return;
    }
  }

  private streamEvent(e: any): void {
    if (e.type === "message_start") {
      this.ensureTurn();
      this.open.clear();
    } else if (e.type === "content_block_start") {
      const turnId = this.ensureTurn();
      const cb = e.content_block ?? {};
      const entry = { block: -1, type: String(cb.type ?? ""), name: String(cb.name ?? ""), id: String(cb.id ?? ""), json: "" };
      if (entry.type === "text") {
        entry.block = this.block++;
        this.emit({ t: "blockStart", turnId, block: entry.block });
      }
      this.open.set(e.index, entry);
    } else if (e.type === "content_block_delta") {
      const entry = this.open.get(e.index);
      if (!entry || this.openTurn === null) return;
      const d = e.delta ?? {};
      if (d.type === "text_delta" && entry.type === "text" && typeof d.text === "string") {
        this.streamed = true;
        this.emit({ t: "delta", turnId: this.openTurn, block: entry.block, text: d.text });
      } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
        entry.json += d.partial_json;
      }
    } else if (e.type === "content_block_stop") {
      const entry = this.open.get(e.index);
      this.open.delete(e.index);
      if (!entry || this.openTurn === null) return;
      if (entry.type === "text") this.emit({ t: "blockEnd", turnId: this.openTurn, block: entry.block });
      else if (entry.type === "tool_use") {
        let input: Record<string, unknown> = {};
        try { input = JSON.parse(entry.json || "{}"); } catch {}
        const summary = summarize(entry.name, input);
        this.tools.set(entry.id, { name: entry.name, summary });
        this.emit({ t: "tool", turnId: this.openTurn, phase: "start", name: entry.name, summary });
      }
    }
  }

  private toolResults(message: any): void {
    const content = Array.isArray(message?.content) ? message.content : [];
    for (const part of content) {
      if (part?.type !== "tool_result") continue;
      const info = this.tools.get(String(part.tool_use_id));
      this.tools.delete(String(part.tool_use_id));
      if (!info || this.openTurn === null) continue;
      this.emit({ t: "tool", turnId: this.openTurn, phase: "end", name: info.name, summary: info.summary });
    }
  }

  // ---- approvals ----
  // Request:  {type:"control_request", request_id, request:{subtype:"can_use_tool", tool_name, input}}
  // Response: {type:"control_response", response:{subtype:"success", request_id,
  //            response:{behavior:"allow", updatedInput} | {behavior:"deny", message}}}   (sidetone session.ts answer())

  private approvalRequest(ev: any): void {
    const id = String(ev.request_id ?? "");
    if (!id || this.pending.has(id)) return;
    const tool = String(ev.request.tool_name ?? "");
    const input = (ev.request.input ?? {}) as Record<string, unknown>;
    const msg = {
      t: "approval" as const,
      id,
      tool,
      summary: summarize(tool, input),
      detail: fit("", JSON.stringify(input, null, 2)).detail!,
    };
    this.pending.set(id, { msg, input, deadline: this.now() + this.approvalTimeoutMs });
    this.emit(msg);
  }

  private resolve(id: string, allow: boolean, by: "owner" | "timeout", answer = true): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (answer) {
      const response = allow
        ? { behavior: "allow", updatedInput: p.input }
        : { behavior: "deny", message: by === "owner" ? DENIED_BY_OWNER : DENIED_BY_TIMEOUT };
      this.cur?.write({ type: "control_response", response: { subtype: "success", request_id: id, response } });
    }
    this.emit({ t: "approvalDone", id, allow, by });
  }
}
