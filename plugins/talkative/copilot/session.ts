// Copilot: links the session in this terminal to Talkative.
// It adds no /talkative-qr: what an extension shows loses its colours, and with them the QR code. Copilot's `$` keeps them.
// Copilot's own Node drops the types as it loads this: only syntax that can be dropped, and imports with their ending.
import { Bridge, cut, type Command, type Session } from "../bridge/core.ts";
import { http, hub, sleep } from "../bridge/node.ts";

// The part of Copilot's SDK that is used here: its package is there only inside Copilot.
interface Field { type?: string; title?: string; description?: string; enum?: string[]; enumNames?: string[]; oneOf?: Choice[]; items?: { enum?: string[]; anyOf?: Choice[] } }
interface Choice { const: string; title?: string }
export interface CopilotEvent { type: string; agentId?: string; data: any }
export interface Copilot {
  sessionId: string;
  capabilities: { ui?: { canvases?: boolean } };
  on(handler: (e: CopilotEvent) => void): unknown;
  send(o: { prompt: string; mode: "immediate"; clientTurnId: string }): Promise<string>;
  abort(): Promise<void>;
  rpc: {
    metadata: { snapshot(): Promise<{ clientName?: string; alreadyInUse?: boolean; workingDirectory: string; selectedModel?: string; workspace?: { name?: string } | null }> };
    permissions: {
      getMode(): Promise<{ mode: string }>;
      handlePendingPermissionRequest(o: { requestId: string; result: { kind: "approve-once" } | { kind: "reject"; feedback: string } }): Promise<{ success?: boolean }>;
    };
    ui: { handlePendingElicitation(o: { requestId: string; result: { action: "accept"; content: Record<string, unknown> } }): Promise<{ success?: boolean }> };
    queue: { withdrawMessage(o: { messageId: string; expectedPrompt: string }): Promise<unknown> };
    tasks: { list(): Promise<{ tasks: { id: string; description?: string; command?: string; status: string; executionMode?: string }[] }> };
  };
}
export type Join = (o: object) => Promise<Copilot>;

interface Say { id: string; text: string }

/** Copilot shows why it does not take words, but does not always tell. */
const TAKE_MS = 5_000;
/** How long after its signal to end Copilot may take to say that the session ended too. */
const ENDED_MS = 150;
/** How long Copilot may take to accept what its own judge has approved, before the phone is asked. */
const JUDGE_MS = 1_000;
/** An autopilot that is not done goes on in the same moment as it rests. */
const GOES_ON_MS = 200;
const DENIED = "The owner denied this.";
const STOPPED_HERE = "the agent was stopped at its terminal";
const MODES: Record<string, Session["mode"]> = { manual: "ask", assisted: "auto", "allow-all": "full" };
/** What only the desk can answer, as events `<this>.requested` and `<this>.completed`. */
const AT_DESK = /^(exit_plan_mode|auto_mode_switch|session_limits_exhausted|user_input)\.(requested|completed)$/;

/** Copilot names a session by all of its first words, also the note that comes with those from the phone. */
const named = (title: string): string => cut(title.replace(/\s*\[I'm talking to you by voice[^]*$/, ""), 60);

/** Copilot leaves what was stopped in the conversation without a mark, and the agent would act on it with the next words. */
const takenBack = (words: string[]): string =>
  `The user stopped ${words.map((w) => `"${cut(w.split("\n\n[")[0]!, 500)}"`).join(" and ")}. Do not act on that and do not go on with that work, although it is still in the conversation. It counts again only if they ask for it once more after this.`;

/** What an approval is about: the tool as the bridge knows it, its input, and more to read. Null: the desk has to answer. */
function wanted(r: any): [tool: string, input: unknown, detail?: string] | null {
  switch (r.kind) {
    case "shell": return ["bash", { command: r.fullCommandText }, r.intention];
    case "write": return ["edit", { path: r.fileName }, r.diff || r.newFileContents];
    case "read": return ["view", { path: r.path }, r.intention];
    case "url": return ["fetch", { url: r.url }, r.intention];
    case "mcp": return [`${r.serverName} ${r.toolTitle || r.toolName}`, r.args];
    case "custom-tool": return [r.toolName, r.args, r.toolDescription];
    case "hook": return [r.toolName, r.toolArgs, r.hookMessage];
    case "memory": return ["remember", { description: r.fact }];
    // starting or changing an extension, or a run of many agents
    default: return null;
  }
}

/** The choices of a field in a question's form: what the owner hears, and what Copilot gets. */
const choices = (f: Field): Choice[] =>
  f.type === "boolean" ? [{ const: "true", title: "Yes" }, { const: "false", title: "No" }]
    : f.oneOf ?? f.items?.anyOf ?? (f.enum ?? f.items?.enum ?? []).map((c, i) => ({ const: c, title: f.enumNames?.[i] }));

/** What the owner said, as the form wants it. */
function filled(f: Field, answer: string): unknown {
  const said = (s: string) => choices(f).find((c) => [c.title, c.const].some((x) => x?.toLowerCase() === s.trim().toLowerCase()))?.const ?? s.trim();
  switch (f.type) {
    case "boolean": return said(answer) === "true";
    case "number": case "integer": return Number(answer);
    case "array": return choices(f).some((c) => c.const === said(answer)) ? [said(answer)] : answer.split(/,| and /).map(said).filter(Boolean);
    default: return said(answer);
  }
}

/** Links the session. Returns what to do before this process ends; `gone`: Copilot itself is no longer there. */
export default async function talkative(joinSession: Join): Promise<(gone?: boolean) => Promise<void>> {
  const session: Session = { id: "", harness: "Copilot", title: "", cwd: "" };
  let bridge: Bridge | null = null;
  let count = 0;
  /** Copilot's work from a prompt until it rests: what Copilot calls a turn is one step of it */
  let turn: string | null = null;
  /** the tools that run now, by the id of their call */
  const tools = new Map<string, [name: string, input: unknown]>();
  /**
   * Words that wait for the running tool. They wait here: Copilot would move its command to the background
   * for them, where a stop does not reach it once the agent has answered.
   */
  let held: Say[] = [];
  /** the words handed to Copilot that have entered no turn yet, and its id for them */
  const given = new Map<string, { text: string; message: Promise<string> }>();
  /** of those, the ones that were taken back in that moment */
  const dropped = new Set<string>();
  /** the running turn began with words that were taken back: nobody hears of it */
  let unwanted = false;
  /** what the running turn was asked, and what was stopped from the phone since the last words */
  let asked: string[] = [];
  let stopped: string[] = [];
  let autopilot = false;
  /** the autopilot rests, and may go on */
  let pause: ReturnType<typeof setTimeout> | undefined;
  /** the running turn is being stopped from here, not at the desk */
  let stopping = false;
  let error: string | undefined;
  let ended: Promise<void> | undefined;
  /** the forms and approvals that are open at the desk and on the phone */
  const forms = new Map<string, Record<string, Field>>();
  const approvals = new Set<string>();

  const copilot = await joinSession({
    events: { streaming: true, includeSubAgentStreamingEvents: false },
    // the dialog at the desk opens at once, and stays: the first answer counts
    permissions: { onRequest: () => ({ kind: "no-result" }) },
    // the agent reads this with the next words, wherever they come from
    hooks: { handlers: { onUserPromptSubmitted: () => (stopped.length ? { additionalContext: takenBack(stopped.splice(0)) } : undefined) } },
  });

  function begin(by: string[] = []): void {
    turn = `${session.id}-${Date.now().toString(36)}-${++count}`;
    error = undefined;
    unwanted = false;
    bridge!.start();
    bridge!.began(turn, by);
  }

  /** The owner's words, as if typed here: they begin a turn, or enter the running one at its next step. */
  function give(s: Say): void {
    const message = copilot.send({ prompt: s.text, mode: "immediate", clientTurnId: s.id });
    given.set(s.id, { text: s.text, message });
    message.then(() => setTimeout(() => look(s.id), TAKE_MS), (e) => refuse(s.id, e instanceof Error ? e.message : String(e)));
  }

  function look(id: string): void {
    if (!given.has(id)) return;
    if (turn !== null) return void setTimeout(() => look(id), TAKE_MS);
    void takeBack(id);
    refuse(id, "Copilot didn't take it. Its terminal says why");
  }

  function refuse(id: string, why?: string): void {
    if (given.delete(id)) bridge?.unsaid(id, why && cut(why, 200));
  }

  /** Whether they are still in Copilot's line or on their way there: they must not be acted on. */
  async function takeBack(id: string): Promise<void> {
    const g = given.get(id);
    if (!g) return;
    dropped.add(id);
    try {
      await copilot.rpc.queue.withdrawMessage({ messageId: await g.message, expectedPrompt: g.text });
    } catch {} // Copilot never had them
  }

  function release(): void {
    if (!tools.size) for (const s of held.splice(0)) give(s);
  }

  function abort(): void {
    copilot.abort().catch(() => {}); // it ended by itself
  }

  /** When the phone's answer does not count, the dialog at the desk is still open, and the owner has to know. */
  function settle(id: string, answer: Promise<{ success?: boolean }>): void {
    answer.catch(() => null).then((r) => {
      if (r && r.success !== false) return;
      // it was answered at the desk
      if (!approvals.delete(id) && !forms.delete(id)) return;
      bridge?.over(id);
      bridge?.desk(`${id}-desk`);
    });
  }

  function act(c: Command): void {
    switch (c.t) {
      case "say":
        held.push({ id: c.id, text: c.text });
        return release();
      case "stop":
        for (const s of held.splice(0)) bridge?.unsaid(s.id);
        for (const id of [...given.keys()]) {
          void takeBack(id);
          refuse(id);
        }
        if (turn === null || turn !== c.turn) return;
        stopping = true;
        stopped.push(...asked.splice(0));
        return abort();
      case "decide":
        if (!approvals.has(c.id)) return;
        // this one call, never a rule or a mode
        return settle(c.id, copilot.rpc.permissions.handlePendingPermissionRequest({ requestId: c.id, result: c.allow ? { kind: "approve-once" } : { kind: "reject", feedback: DENIED } }));
      case "answer": {
        const form = forms.get(c.id);
        if (!form) return;
        const content = Object.fromEntries(Object.entries(c.answers).flatMap(([k, v]) => (form[k] ? [[k, filled(form[k], v)]] : [])));
        settle(c.id, copilot.rpc.ui.handlePendingElicitation({ requestId: c.id, result: { action: "accept", content } }));
      }
    }
  }

  function over(id: string, allow?: boolean): void {
    approvals.delete(id);
    forms.delete(id);
    bridge?.over(id, allow);
    bridge?.over(`${id}-desk`);
  }

  function asksApproval(d: any): void {
    if (d.resolvedByHook) return;
    const w = wanted(d.permissionRequest);
    if (!w) return bridge!.desk(d.requestId);
    approvals.add(d.requestId);
    const ask = () => approvals.has(d.requestId) && bridge?.approval(d.requestId, ...w);
    if (d.approvalPolicy?.canAcceptAssistedApproval) setTimeout(ask, JUDGE_MS);
    else ask();
  }

  function asksQuestion(d: any): void {
    const fields = Object.entries((d.requestedSchema?.properties ?? {}) as Record<string, Field>);
    // a form of another program's may want anything, a password too
    if (d.elicitationSource || d.url || !fields.length) return bridge!.desk(d.requestId);
    forms.set(d.requestId, Object.fromEntries(fields));
    bridge!.question(d.requestId, fields.map(([id, f]) => ({
      id, text: fields.length === 1 ? d.message : f.description || f.title || id, options: choices(f).map((c) => c.title || c.const),
    })));
  }

  function entered(id: string | undefined, words: string): void {
    if (turn === null) asked = [];
    if (words) asked.push(words);
    if (id && dropped.delete(id)) {
      stopped.push(...asked.splice(0));
      // too late to take them back: what they began, or entered, ends
      if (turn === null) unwanted = true;
      else stopping = true;
      return abort();
    }
    const ours = id !== undefined && given.delete(id);
    if (turn === null) begin(ours ? [id] : []);
    else if (ours) bridge!.took(id, turn);
  }

  function paused(): void {
    if (pause) rests(false);
  }

  function rests(aborted: boolean): void {
    clearTimeout(pause);
    pause = undefined;
    tools.clear();
    if (unwanted) unwanted = false;
    else if (turn !== null) {
      bridge!.done(turn, aborted ? "stopped" : error ? "failed" : "ok", aborted ? undefined : error);
      turn = null;
      // a stop at the desk is one for these words too: Copilot has emptied its own line
      if (aborted && !stopping) {
        for (const s of held.splice(0)) bridge!.unsaid(s.id, STOPPED_HERE);
        for (const id of [...given.keys()]) {
          void takeBack(id);
          refuse(id, STOPPED_HERE);
        }
      }
      stopping = false;
    }
    release();
  }

  async function jobs(): Promise<void> {
    const { tasks } = await copilot.rpc.tasks.list();
    bridge?.jobs(tasks.filter((t) => t.status === "running" && t.executionMode !== "sync").map((t) => ({ id: t.id, label: cut(t.description || t.command || "a task", 80) })));
  }

  function on(e: CopilotEvent): void {
    if (!bridge) return;
    const d = e.data;
    // a subagent works inside a turn, but what it asks is asked of the owner
    switch (e.type) {
      case "permission.requested": return asksApproval(d);
      case "permission.completed": return over(d.requestId, /^approved/.test(d.result.kind) ? true : /^denied/.test(d.result.kind) ? false : undefined);
      case "elicitation.requested": return asksQuestion(d);
      case "elicitation.completed": return over(d.requestId, d.action === "accept" ? true : undefined);
      case "session.background_tasks_changed": return void jobs().catch(() => {});
    }
    const desk = AT_DESK.exec(e.type);
    if (desk) return desk[2] === "requested" ? bridge.desk(d.requestId) : over(d.requestId);
    if (e.agentId) return;
    switch (e.type) {
      case "user.message":
        if (pause && d.isAutopilotContinuation) {
          clearTimeout(pause);
          pause = undefined;
          return;
        }
        paused();
        return entered(d.clientTurnId, d.content);
      case "session.warning": {
        // a hook of the owner's refused the words, or the organisation did
        for (const [id, g] of given) void g.message.then((m) => m === d.originatingMessageId && refuse(id, d.message), () => {});
        return;
      }
      case "session.title_changed":
        session.title = named(d.title);
        return bridge.changed();
      case "session.model_change":
        session.model = d.newModel;
        return bridge.changed();
      case "session.permissions_changed":
        if (d.mode) session.mode = MODES[d.mode];
        return bridge.changed();
      case "session.context_changed":
        session.cwd = d.cwd;
        return bridge.changed();
      case "assistant.idle":
        if (d.aborted || !autopilot) return rests(!!d.aborted);
        pause = setTimeout(paused, GOES_ON_MS);
        return;
      case "session.idle": return paused();
      case "session.shutdown":
        ended = bridge.stop();
        bridge = null;
        return;
    }
    if (e.type === "assistant.turn_start") autopilot = d.agentMode === "autopilot";
    if (unwanted) return;
    // it goes on by itself, when something in the background is done
    if (e.type === "assistant.turn_start" && turn === null) return begin();
    if (turn === null) return;
    switch (e.type) {
      // of several drafts only the one that is kept is read out
      case "assistant.message_delta": return d.fusion ? undefined : bridge.text(turn, d.messageId, d.deltaContent);
      case "assistant.message":
        // a request that failed was sent again
        error = undefined;
        return d.content ? bridge.whole(turn, d.messageId, d.content, true) : undefined;
      case "tool.execution_start":
        tools.set(d.toolCallId, [d.toolName, d.arguments]);
        return d.toolName === "ask_user" ? undefined : bridge.tool(turn, d.toolCallId, "start", d.toolName, d.arguments);
      case "tool.execution_complete": {
        const tool = tools.get(d.toolCallId);
        tools.delete(d.toolCallId);
        if (tool && tool[0] !== "ask_user") bridge.tool(turn, d.toolCallId, "end", ...tool);
        return release();
      }
      case "session.error": error = d.message;
    }
  }

  const link = new Bridge({ hub, http, sleep, session: () => ({ ...session }), act });
  const leave = async (gone = false) => {
    if (!gone) await sleep(ENDED_MS);
    await ended;
    // Copilot loads its extensions anew: the session goes on, and the phone keeps it
    await link.stop(!gone);
  };
  // only a session somebody sits at: not `copilot -p`, nor what another program runs. Only the terminal draws canvases.
  if (process.env.TALKATIVE_LIVE === "off" || !copilot.capabilities.ui?.canvases) return leave;
  session.id = `live-copilot-${copilot.sessionId}`;
  bridge = link;
  copilot.on(on);
  const now = await copilot.rpc.metadata.snapshot();
  if (now.clientName !== "github/cli") {
    bridge = null;
    return leave;
  }
  session.cwd ||= now.workingDirectory;
  session.model ??= now.selectedModel;
  session.title ||= named(now.workspace?.name ?? "");
  session.mode ??= MODES[(await copilot.rpc.permissions.getMode()).mode];
  // open in another terminal too: that one has it until something happens here
  if (!now.alreadyInUse) link.start();
  return leave;
}
