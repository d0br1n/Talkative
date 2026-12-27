// Copilot: links the session in this terminal to Talkative.
// It adds no /talkative-qr: what an extension shows loses its colours, and with them the QR code. Copilot's `$` keeps them.
// Copilot's own Node drops the types as it loads this: only syntax that can be dropped, and imports with their ending.
import { Bridge, cut, isUnclear, plainValue, type Command, type Session } from "../bridge/core.ts";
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
    queue: { withdrawMessage(o: { messageId: string; expectedPrompt: string }): Promise<{ removed?: boolean }> };
    extensions: { list(): Promise<{ extensions: { name: string; status: string; pid?: number; modulePath?: string }[] }> };
    tasks: { list(): Promise<{ tasks: { id: string; description?: string; command?: string; status: string; executionMode?: string }[] }> };
  };
}
export type Join = (o: object) => Promise<Copilot>;

interface Say { id: string; text: string }
interface Given { text: string; message: Promise<string> }
/** `as`: what the phone knows it by. */
interface Writing { id: string; as: string; text: string }

/** Copilot shows why it does not take words, but does not always tell. */
const TAKE_MS = 5_000;
/** How long after its signal to end Copilot may take to say that the session ended too. */
const ENDED_MS = 150;
/** How long the goodbye may keep Copilot from ending. It takes a moment, but an agent side that hangs would take a second. */
const BYE_MS = 400;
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
  `The user stopped ${words.map((w) => `"${cut(w.split("\n\n[")[0]!, 500)}"`).join(" and ")}. Do not act on that and do not go on with that work, although it is still in the conversation. It counts again only if they ask for it again, in this message or a later one.`;

/** What a tool we do not know would get: its name alone does not say what is approved. */
const told = (args: unknown, about?: string): string => [about, args === undefined ? "" : JSON.stringify(args, null, 2)].filter(Boolean).join("\n\n");

/** What an approval is about: the tool as the bridge knows it, its input, more to read, and whether it is Copilot's own. Null: the desk has to answer. */
function wanted(r: any): [tool: string, input: unknown, detail?: string, own?: boolean] | null {
  // more than this one call: it would leave the sandbox, and a card on the phone does not make that plain
  if (r.requestSandboxBypass) return null;
  switch (r.kind) {
    case "shell": return ["bash", { command: r.fullCommandText }, [r.warning, r.intention].filter(Boolean).join("\n\n")];
    case "write": return ["edit", { path: r.fileName }, r.diff || r.newFileContents];
    case "read": return ["view", { path: r.path }, r.intention];
    case "url": return ["web_fetch", { url: r.url }, r.intention];
    // by its name: a title may say anything
    case "mcp": return [`${r.serverName} ${r.toolName}`, r.args, told(r.args), false];
    case "custom-tool": return [r.toolName, r.args, told(r.args, r.toolDescription), false];
    case "hook": return [r.toolName, r.toolArgs, told(r.toolArgs, r.hookMessage), false];
    case "memory": return ["remember", { description: r.fact }];
    // starting or changing an extension, or a run of many agents
    default: return null;
  }
}

/** Installed twice, as a plugin and by hand: two bridges would tell every turn twice, so the first one has the session. */
async function hasTwin(copilot: Copilot): Promise<boolean> {
  const { EXTENSION_PATH: self } = process.env;
  if (!self) return false;
  try {
    const { extensions } = await copilot.rpc.extensions.list();
    return extensions.some((e) => e.name === "talkative" && /^(running|starting)$/.test(e.status) && e.modulePath !== self && e.pid !== undefined && e.pid < process.pid);
  } catch {
    return false;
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
    case "boolean": return plainValue("boolean", answer);
    case "number": case "integer": return plainValue("number", answer);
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
   * Words that wait for the running turn's next step. They wait here: while they are in Copilot's own line, it moves
   * a command that runs, or the next one, to the background, where a stop does not reach it once the agent has answered.
   */
  let held: Say[] = [];
  /** the words handed to Copilot that have entered no turn yet, and its id for them */
  const given = new Map<string, Given>();
  /** of those, the ones that were taken back in that moment */
  const dropped = new Set<string>();
  /** the running turn began with words that were taken back: nobody hears of it */
  let unwanted = false;
  /** what the running turn was asked, and what was stopped from the phone since the last words */
  let asked: string[] = [];
  let stopped: string[] = [];
  /** how many of those the note named that went with the last words: they may be taken back too, and the note with them */
  let noted = 0;
  /** the message that is being written, and one that broke off before it was complete */
  let writing: Writing | null = null;
  let broken: Writing | null = null;
  /** the conversation is being summed up because somebody asked for it: words have to wait */
  let compacting = false;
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
    hooks: { handlers: { onUserPromptSubmitted: note } },
  });

  function note(e?: { prompt?: string }): { additionalContext: string } | undefined {
    noted = stopped.length;
    // asked for once more, it counts
    const words = stopped.filter((w) => w !== e?.prompt);
    return words.length ? { additionalContext: takenBack(words) } : undefined;
  }

  function begin(by: string[] = []): void {
    turn = `${session.id}-${Date.now().toString(36)}-${++count}`;
    error = undefined;
    unwanted = false;
    writing = broken = null;
    bridge!.start();
    bridge!.began(turn, by);
  }

  /** The owner's words, as if typed here: they begin a turn, or enter the running one at its next step. */
  function give(s: Say): void {
    const g = { text: s.text, message: copilot.send({ prompt: s.text, mode: "immediate", clientTurnId: s.id }) };
    given.set(s.id, g);
    g.message.catch((e) => given.get(s.id) === g && refuse(s.id, e instanceof Error ? e.message : String(e)));
    // not from its answer on: a Copilot that is suspended gives none, and would act on them whenever it goes on
    setTimeout(() => look(s.id, g), TAKE_MS);
  }

  function look(id: string, g: Given): void {
    if (given.get(id) !== g) return;
    if (turn !== null || compacting) return void setTimeout(() => look(id, g), TAKE_MS);
    void takeBack(id);
    refuse(id, "Copilot didn't take it. Its terminal says why");
  }

  function refuse(id: string, why?: string): void {
    if (!given.delete(id)) return;
    bridge?.unsaid(id, why && cut(why, 200));
    release();
  }

  /** Whether they were still in Copilot's line, or on their way there, and never reach the agent. */
  async function withdraw(g: Given): Promise<boolean> {
    const messageId = await g.message.catch(() => null);
    if (messageId === null) return true;
    try {
      return !!(await copilot.rpc.queue.withdrawMessage({ messageId, expectedPrompt: g.text }))?.removed;
    } catch {
      return false;
    }
  }

  /** They must not be acted on. */
  async function takeBack(id: string): Promise<void> {
    const g = given.get(id);
    if (!g) return;
    dropped.add(id);
    if (await withdraw(g)) dropped.delete(id);
  }

  /** The model is asked for the next step, and these words came too late for it. */
  async function holdAgain(): Promise<void> {
    const late = [...given];
    const back = await Promise.all(late.map(([, g]) => withdraw(g)));
    held.unshift(...late.filter(([id, g], i) => back[i] && given.get(id) === g && given.delete(id)).map(([id, g]) => ({ id, text: g.text })));
    release();
  }

  /** `step`: the last tool is done, and the model is about to be asked again. */
  function release(step = false): void {
    if (tools.size || compacting || unwanted) return;
    if (step) for (const s of held.splice(0)) give(s);
    // one by one: the next ones would come too late for the first step
    else if (turn === null && !given.size && held.length) give(held.shift()!);
  }

  function abort(): void {
    copilot.abort().catch(() => {}); // it ended by itself
  }

  /** When the phone's answer does not count, the dialog at the desk is still open, and the owner has to know. */
  function settle(id: string, answer: Promise<{ success?: boolean }>): void {
    answer.catch(() => null).then((r) => {
      if (!r || r.success === false) toDesk(id);
    });
  }

  function toDesk(id: string): void {
    // it was answered at the desk
    if (!approvals.delete(id) && !forms.delete(id)) return;
    bridge?.over(id);
    bridge?.desk(`${id}-desk`);
  }

  function act(c: Command): void {
    switch (c.t) {
      case "say":
        if (typeof c.text !== "string") return;
        held.push({ id: c.id, text: c.text });
        return release();
      case "stop":
        // `keep`: sent again by itself, and what waits by now was said after it
        if (!c.keep) for (const s of held.splice(0)) bridge?.unsaid(s.id);
        if (!c.keep) for (const id of [...given.keys()]) {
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
        if (Object.entries(content).some(([k, v]) => isUnclear(form[k]!.type, v))) return toDesk(c.id);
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
      noted = 0;
      // too late to take them back: what they began, or entered, ends
      if (turn === null) unwanted = true;
      else stopping = true;
      return abort();
    }
    stopped.splice(0, noted);
    noted = 0;
    const ours = id !== undefined && given.delete(id);
    if (turn === null) begin(ours ? [id] : []);
    else if (ours) bridge!.took(id, turn);
  }

  /**
   * The next piece of a message. When a request breaks off, Copilot sends it again, and the answer begins anew: what the
   * owner has heard is not said twice.
   */
  function say(id: string, add: string): void {
    if (writing?.id !== id) writing = { id, as: id, text: "" };
    writing.text += add;
    if (broken) {
      if (broken.text.startsWith(writing.text)) return;
      if (writing.text.startsWith(broken.text)) {
        writing.as = broken.as;
        add = writing.text.slice(broken.text.length);
      } else {
        bridge!.text(turn!, broken.as, "", true);
        add = writing.text;
      }
      broken = null;
    }
    bridge!.text(turn!, writing.as, add);
  }

  function said(id: string, content: string): void {
    say(id, content.slice(writing?.id === id ? writing.text.length : 0));
    bridge!.text(turn!, (broken ?? writing)!.as, "", true);
    writing = broken = null;
  }

  function paused(): void {
    if (pause) rests(false);
  }

  function rests(aborted: boolean): void {
    clearTimeout(pause);
    pause = undefined;
    compacting = false;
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
          // it was stopped in the moment it rested
          if (stopping) abort();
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
      case "session.compaction_start":
        // one that Copilot starts by itself keeps nobody waiting
        compacting = turn === null && d.trigger === "manual";
        return;
      case "session.compaction_complete":
        compacting = false;
        return release();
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
      case "model.call_start": return given.size ? void holdAgain() : undefined;
      case "assistant.turn_retry":
        // a second time: what was heard is still what the first one said
        if (writing?.text) broken ??= writing;
        writing = null;
        return;
      // of several drafts only the one that is kept is read out
      case "assistant.message_delta": return d.fusion ? undefined : say(d.messageId, d.deltaContent);
      case "assistant.message":
        // a request that failed was sent again
        error = undefined;
        return d.content ? said(d.messageId, d.content) : undefined;
      case "tool.execution_start":
        tools.set(d.toolCallId, [d.toolName, d.arguments]);
        return d.toolName === "ask_user" ? undefined : bridge.tool(turn, d.toolCallId, "start", d.toolName, d.arguments);
      case "tool.execution_complete": {
        const tool = tools.get(d.toolCallId);
        tools.delete(d.toolCallId);
        if (tool && tool[0] !== "ask_user") bridge.tool(turn, d.toolCallId, "end", ...tool);
        return release(true);
      }
      case "session.error": error = d.message;
    }
  }

  const link = new Bridge({ hub, http, sleep, session: () => ({ ...session }), act });
  const leave = async (gone = false) => {
    // Copilot loads its extensions anew: the session goes on, and the phone keeps it. When Copilot ends, it says so only
    // to the session in front, but it answers none any more
    const goesOn = !gone && (await Promise.race([copilot.rpc.metadata.snapshot().then(() => true, () => false), sleep(ENDED_MS).then(() => true)]));
    if (goesOn) await sleep(ENDED_MS);
    const bye = Promise.resolve(ended).then(() => link.stop(goesOn));
    await Promise.race([bye, sleep(BYE_MS)]);
  };
  // only a session somebody sits at: not `copilot -p`, nor what another program runs. Only the terminal draws canvases.
  if (process.env.TALKATIVE_LIVE === "off" || !copilot.capabilities.ui?.canvases) return leave;
  session.id = `live-copilot-${copilot.sessionId}`;
  bridge = link;
  copilot.on(on);
  const [now, twin] = await Promise.all([copilot.rpc.metadata.snapshot(), hasTwin(copilot)]);
  if (twin || now.clientName !== "github/cli") {
    bridge = null;
    // a turn may have begun in this moment, and started it
    await link.stop(twin);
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
