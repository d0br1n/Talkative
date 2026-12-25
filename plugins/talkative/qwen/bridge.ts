// Qwen Code: links the session that `qwen` beside this file has started to Talkative. It runs beside Qwen Code, on
// Talkative's own Bun, and ends with it. Should it fail, Qwen Code goes on as if nobody were there.
//   out.jsonl    Qwen Code writes what happens in the session ("dual output")
//   in.jsonl     Qwen Code reads words to submit, and answers to its approvals
//   hooks.jsonl  hook.sh adds what only a hook is told: above all, that a turn is over
import { execFile } from "node:child_process";
import { appendFileSync, closeSync, fstatSync, openSync, readdirSync, readSync, renameSync, rmSync, truncateSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Bridge, cut, titleOf, type Command, type Session } from "../bridge/core.ts";
import { http, hub, sleep } from "../bridge/node.ts";

interface Say { id: string; text: string }
/** A command of the running turn. `ended`: its processes got the signal. */
interface Call { name: string; input: any; command: string; at: number; ended?: boolean }

/** Qwen Code looks for new input twice a second: long enough for words to be in its line. */
const LINE_UP_MS = 700;
/** Words that began no turn by now wait for something at the desk, such as an open menu. */
const TAKE_MS = 6_000;
/** The files tell of themselves; this is for the news that got lost. */
const LOOK_MS = 1_000;
/** How long a command may take to end by itself. */
const END_MS = 1_000;
/** Qwen Code writes every word it gets into a file that nobody else reads. */
const KEEP_BYTES = 4_000_000;

const MODES: Record<string, Session["mode"]> = { default: "ask", plan: "ask", auto_edit: "ask", "auto-edit": "ask", auto: "auto", yolo: "full" };
const ASKS = "ask_user_question";
/** Qwen Code opens its files before it asks its hooks, but may write the first line a little later. */
const FIRST_MS = 5_000;
/** Leaving plan mode also picks the mode that follows. */
const PLAN = "exit_plan_mode";
const STOPPED_HERE = "the agent was stopped at its terminal";
const NOT_TAKEN = "Qwen Code didn't take it. Something may be open in its terminal, or it is in shell mode";
const GONE = "that session has ended";

/** The new lines of a file that only grows, or that Qwen Code writes from the beginning again when it starts itself anew. */
class Lines {
  private fd: number | null = null;
  private at = 0;
  private rest = "";
  private readonly decoder = new TextDecoder();
  private readonly buffer = new Uint8Array(65_536);
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  read(): any[] {
    try {
      this.fd ??= openSync(this.path, "r");
    } catch {
      return [];
    }
    for (let n; (n = readSync(this.fd, this.buffer, 0, this.buffer.length, this.at)) > 0; this.at += n) {
      this.rest += this.decoder.decode(this.buffer.subarray(0, n), { stream: true });
    }
    const lines = this.rest.split("\n");
    this.rest = lines.pop()!;
    return lines.flatMap((l) => {
      // where a file was cut off and is written on, it is filled up with zeros
      try { return [JSON.parse(l.replace(/^\0+/, ""))]; } catch { return []; }
    });
  }

  /** The first line, or "" when it is not there (any more). */
  first(): string {
    try {
      const fd = openSync(this.path, "r");
      const start = Buffer.alloc(8_192);
      const n = readSync(fd, start, 0, start.length, 0);
      closeSync(fd);
      const end = start.subarray(0, n).indexOf(10);
      return start[0] === 123 && end > 0 ? start.toString("utf8", 0, end) : "";
    } catch {
      return "";
    }
  }

  /** What comes after the first line is from before: forget it, and read on from there. */
  anew(): void {
    this.at = Buffer.byteLength(this.first()) + 1;
    this.rest = "";
    truncateSync(this.path, this.at);
  }

  /** Give back the space of what was read. `on`: it is written on from where it was, so the place to read stays. */
  drop(on: boolean): void {
    if (this.fd === null || this.at <= KEEP_BYTES || fstatSync(this.fd).size !== this.at) return;
    truncateSync(this.path);
    if (!on) this.at = 0;
  }

  close(): void {
    if (this.fd !== null) closeSync(this.fd);
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Without its quotes: a program is not told of them. */
const bare = (s: string): string => s.replace(/["'\\]/g, "").replace(/\s+/g, " ").trim();
const names = (s: string): string[] => s.split(/[\s"'`;&|()<>=]+/).map((w) => basename(w)).filter((w) => w.length > 1);

/** The hooks of this link, which are no command of the agent's. */
const OURS = /(TALKATIVE_QWEN|\/qwen-\d+)\/hook\.sh/;

/** `ps` says how long a process runs as [[days-]hours:]minutes:seconds. */
const seconds = (etime: string): number => etime.split(/[-:]/).reverse().reduce((sum, part, i) => sum + Number(part) * [1, 60, 3_600, 86_400][i]!, 0);

/**
 * The process groups of a command that began at `at`, somewhere below `root`. `table`: pid, parent, group, age and
 * arguments of every process.
 */
export function groupsOf(table: string, root: number, { command, at }: { command: string; at: number }, now = Date.now()): number[] {
  const all = table.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:-]+)\s+(.*)$/.exec(l);
    return m ? [{ pid: +m[1]!, parent: +m[2]!, group: +m[3]!, age: seconds(m[4]!), args: m[5]! }] : [];
  });
  const below = new Set([root]);
  for (let before = 0; before < below.size;) {
    before = below.size;
    for (const p of all) if (below.has(p.parent)) below.add(p.pid);
  }
  // Qwen Code gives a command a group of its own, and a hook too. An older one was left in the background.
  const groups = all.filter((p) => p.pid !== root && p.pid === p.group && below.has(p.pid) && p.age * 1_000 <= now - at + LOOK_MS && !OURS.test(p.args));
  const wanted = bare(command);
  if (!wanted) return [];
  const same = groups.filter((p) => bare(p.args).includes(wanted) || (p.args.length > 3 && wanted.includes(bare(p.args))));
  if (same.length) return same.map((p) => p.pid);
  // bash gives its place to a single command, which is then seen with its variables and patterns filled in
  const words = new Set(names(command));
  return groups.filter((p) => names(p.args).slice(0, 3).some((n) => words.has(n))).map((p) => p.pid);
}

/** Qwen Code cannot be told to end a running command. Its group gets the signals that Qwen Code itself would send. */
function endCommands(root: number, calls: Call[]): void {
  if (!calls.length) return;
  execFile("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,etime=,args="], { maxBuffer: 16_000_000 }, (_, table) => {
    for (const c of calls) {
      const groups = groupsOf(table ?? "", root, c);
      if (!groups.length || c.ended) continue;
      c.ended = true;
      const signal = (s: NodeJS.Signals) => {
        for (const g of groups) try { process.kill(-g, s); } catch {} // it is over
      };
      signal("SIGTERM");
      setTimeout(() => signal("SIGKILL"), END_MS);
    }
  });
}

/**
 * The owner's words as Qwen Code gets them. The mark is there to know them again, whatever Qwen Code puts with them.
 * It also keeps them from running: in Qwen Code's shell mode, which stays on at the desk, all it gets is a command,
 * and none can begin like this. Nor are they ever one of Qwen Code's own commands.
 */
export const marked = (mark: string, words: string): string => `${mark} ${/^\s*[;&|()<>#}\\]/.test(words) ? '"' : ""}${words.trimStart()}`;
const unmarked = (s: string): string => s.replace(/^\(voice \d+\) /, "");

/** Whether these words are in a prompt. Qwen Code parts them before an `@` and adds the files they name. */
const holds = (prompt: string, words: string): boolean => prompt.replace(/\s+/g, "").includes(words.replace(/\s+/g, ""));

/** What a stop has to end. A command for the background is meant to go on. */
const commandOf = (input: any): string => (input?.is_background === true ? "" : String(input?.command ?? ""));

/** The file with the answer to the question that this call asks. */
const answerTo = (call: string): string => `answer-${call.replace(/[^A-Za-z0-9_-]/g, "_")}`;

const textOf = (content: any): string => (Array.isArray(content) ? content.filter((c) => c?.type === "text").map((c) => String(c.text ?? "")).join("\n") : "");

export interface Link {
  /** Take in what the files have new. */
  look(): void;
  end(): Promise<void>;
}

/** `dir`: where the files are. `pid`: Qwen Code's. */
export function link(dir: string, pid: number, takeMs = TAKE_MS): Link {
  const [out, hooks] = [new Lines(join(dir, "out.jsonl")), new Lines(join(dir, "hooks.jsonl"))];
  let session: Session;
  let bridge: Bridge | null = null;
  /** Qwen Code's id for the session of this terminal */
  let own = "";
  /** the process in this terminal: one that the agent runs has the same hooks, and perhaps the same conversation */
  let mine = 0;
  /** the first event of out.jsonl: as it was read, and as it was when that process was found */
  let first = "";
  let head = "";
  /** a conversation that began, as long as nobody knows whose it is */
  let started: { from: number; h: any; until: number } | null = null;
  let count = 0;
  let submits = 0;
  let turn: string | null = null;
  let how: { how: "ok" | "stopped" | "failed"; error?: string } | null = null;
  /** the running turn was stopped from the phone */
  let stopped = false;
  let halting: ReturnType<typeof setTimeout> | undefined;
  /** Qwen Code works towards a goal: it begins the next turn by itself */
  let goal = false;
  let message: string | null = null;
  const running = new Map<string, Call>();
  /** what the agent's last message calls, and which of that was refused: a no to all of it ends the turn */
  const calls = new Set<string>();
  const denied = new Set<string>();
  /** the commands of subagents, and their dialogs, which only the desk can answer. `agent`: whose they are */
  const helping = new Map<string, Call & { agent: string }>();
  const dialogs = new Map<string, string>();
  const asks = new Map<string, { tool: string; input: any; call: string }>();
  let answers: string[] = [];
  /** Words for the running turn wait here: at a stop, Qwen Code would move those in its own line to the input box. */
  let held: Say[] = [];
  /** words Qwen Code has that have entered no turn yet */
  let given: { says: Say[]; mark: string } | null = null;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let lined: ReturnType<typeof setTimeout> | undefined;
  /** the marks of words Qwen Code may still have that the owner took back: they are kept out when it gets to them */
  let refused: string[] = [];
  /** what the running turn has begun with, as long as that can still be kept from the agent */
  let entering: string | null = null;

  const file = (name: string): string => join(dir, `${name}-${own}`);
  /** A hook may be reading: it finds the whole answer or none. */
  function leave(name: string, text: string | null): void {
    if (text === null) return rmSync(file(name), { force: true });
    writeFileSync(join(dir, "new"), text);
    renameSync(join(dir, "new"), file(name));
  }
  const tell = (o: object): void => appendFileSync(join(dir, "in.jsonl"), `${JSON.stringify(o)}\n`);

  function hand(): void {
    if (given || !held.length) return;
    given = { says: held, mark: `(voice ${++submits})` };
    held = [];
    tell({ type: "submit", text: marked(given.mark, given.says.map((s) => s.text).join("\n\n")) });
    expect();
  }

  function expect(): void {
    clearTimeout(waiting);
    // a running turn takes them, or ends before they can begin one
    waiting = setTimeout(() => {
      if (turn !== null) return;
      takeBack(NOT_TAKEN);
      letGo(NOT_TAKEN);
    }, takeMs);
  }

  /** They are in this message, now that it has reached the agent. */
  function taken(text: string): string[] {
    if (!given || !text.includes(given.mark)) return [];
    const { says } = given;
    given = null;
    clearTimeout(waiting);
    return says.map((s) => s.id);
  }

  function takeBack(why?: string): void {
    if (!given) return;
    refused.push(given.mark);
    for (const { id } of given.says) bridge?.unsaid(id, why);
    given = null;
    clearTimeout(waiting);
  }

  function letGo(why?: string): void {
    for (const s of held.splice(0)) bridge?.unsaid(s.id, why);
    leave("held", null);
  }

  function act(c: Command): void {
    switch (c.t) {
      case "say":
        held.push({ id: c.id, text: c.text });
        return turn === null ? hand() : leave("held", "");
      case "stop":
        // first: a hook goes on as soon as nothing waits
        if (turn !== null && turn === c.turn) {
          stopped = true;
          leave("stop", "");
        }
        // `keep`: sent again by itself, and what waits by now was said after it
        if (!c.keep) {
          letGo();
          takeBack();
        }
        if (goal) {
          // the turn would end, and the next one begin. The end waits until this is in Qwen Code's line.
          goal = false;
          tell({ type: "submit", text: "/goal pause" });
          leave("held", "");
        }
        if (!stopped) return;
        // a call that is denied ends the turn
        for (const id of asks.keys()) tell({ type: "confirmation_response", request_id: id, allowed: false });
        return halt();
      case "decide": {
        const ask = asks.get(c.id);
        if (ask && ask.tool !== ASKS && ask.tool !== PLAN) tell({ type: "confirmation_response", request_id: c.id, allowed: c.allow });
        return;
      }
      case "answer": {
        const ask = asks.get(c.id);
        if (ask?.tool !== ASKS) return;
        const said = (ask.input?.questions ?? []).map((q: any) => `**${q.header ?? q.question}**: ${c.answers[q.question] ?? ""}`).join("\n");
        // Qwen Code can be told yes from here, but not what the answer is: hook.sh gives that to the agent, in Qwen Code's words
        const updatedToolOutput = { llmContent: `User has provided the following answers:\n\n${said}` };
        answers.push(answerTo(ask.call));
        leave(answerTo(ask.call), JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput } }));
        tell({ type: "confirmation_response", request_id: c.id, allowed: true });
      }
    }
  }

  /** End what the stopped turn runs. A command may be about to start, so look again until the turn is over. */
  function halt(wait = 50): void {
    // a subagent that this turn waits for: the others go on in the background, as they do after a stop at the desk
    const waits = [...running.values()].some((t) => t.name === "agent");
    endCommands(pid, [...running.values(), ...(waits ? helping.values() : [])].filter((c) => c.command && !c.ended));
    clearTimeout(halting);
    halting = setTimeout(() => {
      if (stopped) halt(Math.min(wait * 2, LOOK_MS));
    }, wait);
  }

  /** `text`: what somebody said. Nothing when Qwen Code goes on by itself, as it does with a goal. */
  function begin(text = ""): void {
    // these are about to be kept out
    if (!bridge || refused.some((mark) => text.includes(mark))) return;
    // Qwen Code went on to the next words without a rest
    if (turn !== null) done();
    turn = `${session.id}-${Date.now().toString(36)}-${++count}`;
    session.title ||= titleOf(unmarked(text));
    entering = text || null;
    goal ||= !text;
    bridge.began(turn, taken(text));
    if (held.length) leave("held", "");
  }

  function done(): void {
    if (turn === null) return;
    bridge?.done(turn, how?.how ?? "stopped", how?.error);
    turn = null;
    // a stop at the desk is one for these words too
    const no = calls.size > 0 && [...calls].every((id) => denied.has(id));
    if (!how && !stopped && !no) {
      letGo(STOPPED_HERE);
      takeBack(STOPPED_HERE);
    }
    if (given) expect();
    for (const id of [...asks.keys(), ...dialogs.keys()]) bridge?.over(id);
    clean();
    out.drop(true);
    hooks.drop(false);
  }

  /** Nothing of the last turn is left. */
  function clean(): void {
    clearTimeout(halting);
    [turn, how, stopped, entering, message] = [null, null, false, null, null];
    for (const all of [running, calls, denied, helping, dialogs, asks]) all.clear();
    for (const name of ["stop", "held", ...answers.splice(0)]) leave(name, null);
  }

  function open(h: any): void {
    void shut();
    own = h.session_id;
    goal = false;
    // an object of its own: the one before still says goodbye under its id
    const its: Session = { id: `live-qwen-${own}`, harness: "Qwen", title: titleOf(unmarked(String(h.session_title ?? ""))) || firstWords(h.transcript_path), cwd: h.cwd, model: h.model };
    session = its;
    const here = new Bridge({
      hub, http, sleep, session: () => ({ ...its }),
      // words for a conversation that is gone are not for the next one
      act: (c) => void (bridge === here && act(c)),
    });
    bridge = here;
    leave("own", `${mine}\n`);
    here.start();
  }

  /** The terminal goes on to another conversation, or ends. Words for this one never enter the next. */
  async function shut(): Promise<void> {
    if (bridge) {
      letGo(GONE);
      takeBack(GONE);
      clean();
      leave("own", null);
    }
    const was = bridge;
    bridge = null;
    for (const t of [waiting, lined]) clearTimeout(t);
    await was?.stop();
  }

  /** What happens in the session. */
  function seen(e: any): void {
    if (e.type === "system") {
      if (e.subtype === "session_start") first = e.uuid;
      return;
    }
    if (!bridge || e.parent_tool_use_id) return;
    // only this terminal's Qwen Code writes here: it is in another conversation, which a hook has told by now
    const elsewhere = () => e.session_id !== undefined && e.session_id !== own;
    if (elsewhere()) each(hooks.read(), hooked);
    if (elsewhere()) return void shut();
    const content: any[] = e.message?.content ?? [];
    switch (e.type) {
      case "user": {
        for (const c of content) {
          const tool = c?.type === "tool_result" ? running.get(c.tool_use_id) : undefined;
          if (!tool) continue;
          running.delete(c.tool_use_id);
          if (turn !== null) bridge.tool(turn, c.tool_use_id, "end", tool.name, tool.input);
        }
        if (content.some((c) => c?.type === "text")) begin(textOf(content));
        return;
      }
      case "stream_event": {
        const v = e.event ?? {};
        if (v.type === "goal_state") goal = v.goal_state?.goal?.status === "active";
        if (v.type === "message_start") {
          if (turn === null) begin();
          calls.clear();
          if (v.message?.model && v.message.model !== session.model) {
            session.model = v.message.model;
            bridge.changed();
          }
        }
        if (turn === null) return;
        if (v.type === "content_block_start") message = v.content_block?.type === "text" ? `${turn}-${++count}` : null;
        else if (message && v.type === "content_block_delta" && v.delta?.type === "text_delta") bridge.text(turn, message, String(v.delta.text));
        else if (message && v.type === "content_block_stop") {
          bridge.text(turn, message, "", true);
          message = null;
        }
        return;
      }
      case "assistant":
        for (const c of content) {
          if (c?.type !== "tool_use" || turn === null) continue;
          calls.add(c.id);
          if (c.name === ASKS) continue;
          running.set(c.id, { name: c.name, input: c.input, command: commandOf(c.input), at: Date.now() });
          bridge.tool(turn, c.id, "start", c.name, c.input);
        }
        return;
      case "control_request": {
        const { tool_name: tool, input, tool_use_id: call } = e.request ?? {};
        const id = String(e.request_id);
        asks.set(id, { tool, input, call: String(call) });
        if (stopped) return tell({ type: "confirmation_response", request_id: id, allowed: false });
        if (tool === PLAN) return bridge.desk(id);
        if (tool !== ASKS) return bridge.approval(id, tool, input, detail(input));
        const questions = (input?.questions ?? []).map((q: any) => ({ id: q.question, text: q.question, options: (q.options ?? []).map((o: any) => String(o.label)) }));
        return bridge.question(id, questions);
      }
      case "control_response": {
        const { request_id: id, response } = e.response ?? {};
        const ask = asks.get(id);
        if (!ask) return;
        asks.delete(id);
        if (response?.allowed === false) denied.add(ask.call);
        // the desk was first: its answer is the one that counts
        if (!response) leave(answerTo(ask.call), null);
        bridge.over(id, response?.allowed);
      }
    }
  }

  /** A conversation has begun in this terminal, or in a Qwen Code that the agent runs. */
  function starts({ from, h, until }: { from: number; h: any; until: number }): void {
    const line = JSON.parse(out.first() || "{}");
    // Qwen Code names its conversation first of all. A new line there: it has started itself anew, as some settings ask
    if (line.session_id === h.session_id && line.uuid !== head) {
      [head, mine] = [line.uuid, from];
      if (first && first !== head) out.anew();
      first = head;
    } else if (from !== mine) return void (started = { from, h, until });
    else if (bridge && h.session_id === own) return;
    started = null;
    // the hooks are known to work now, so the end of a turn will be heard: without them there is no link
    open(h);
  }

  /** What the hooks were told, and by which process. */
  function hooked({ from, h }: { from: number; h: any }): void {
    if (h.hook_event_name === "SessionStart" && !h.agent_id) starts({ from, h, until: Date.now() + FIRST_MS });
    // Qwen Code has another process tell of a failure
    if (!bridge || h.session_id !== own || (from !== mine && h.hook_event_name !== "StopFailure")) return;
    if (h.agent_id) return helped(h);
    const mode = MODES[h.permission_mode];
    if (mode && mode !== session.mode) {
      session.mode = mode;
      bridge.changed();
    }
    switch (h.hook_event_name) {
      case "SessionEnd": return void shut();
      case "UserPromptSubmit": {
        // the one moment to keep words from the agent: hook.sh waits for this answer
        const text = String(h.prompt ?? "");
        const back = refused.filter((mark) => text.includes(mark));
        refused = refused.filter((mark) => !back.includes(mark));
        const begins = entering !== null && holds(text, entering);
        if (begins) entering = null;
        const no = back.length > 0 || (stopped && begins);
        leave("judged", no ? JSON.stringify({ decision: "block", reason: "Taken back from the phone." }) : "");
        // Qwen Code makes one prompt of all that waits: newer words that were kept out with the old ones get another try
        if (back.length && given && text.includes(given.mark)) {
          held.unshift(...given.says);
          given = null;
          clearTimeout(waiting);
          if (turn !== null) leave("held", "");
        }
        // into the running turn: one of their own has begun in out.jsonl
        if (!no && turn !== null && !how) for (const id of taken(text)) bridge.took(id, turn);
        return;
      }
      case "PostToolBatch":
        if (turn !== null && !stopped) hand();
        clearTimeout(lined);
        lined = setTimeout(() => leave("held", held.length ? "" : null), LINE_UP_MS);
        return;
      case "Stop":
        // one that spoke on to its end after a stop is no news to the owner
        how = { how: stopped ? "stopped" : "ok" };
        return bridge.jobs((h.background_tasks ?? []).filter((t: any) => t.status === "running").map((t: any) => ({ id: String(t.id), label: cut(String(t.description || t.agent_type || "a task"), 80) })));
      case "StopFailure":
        how = { how: "failed", error: String(h.error_details || h.error || "the request to the model failed") };
        return;
      case "Notification":
        // the other kind is a dialog, which out.jsonl tells of
        if (h.notification_type === "permission_prompt") return;
        done();
        return hand();
    }
  }

  /** What a subagent does is not in out.jsonl. */
  function helped(h: any): void {
    const { agent_id: agent } = h;
    switch (h.hook_event_name) {
      case "PreToolUse":
        helping.set(String(h.tool_use_id), { agent, name: h.tool_name, input: h.tool_input, command: commandOf(h.tool_input), at: Date.now() });
        return;
      case "Notification": {
        const id = `${agent}-${++count}`;
        dialogs.set(id, agent);
        return bridge!.desk(id);
      }
      case "PostToolBatch":
        for (const [id, c] of helping) if (c.agent === agent) helping.delete(id);
        for (const [id, whose] of dialogs) {
          if (whose !== agent) continue;
          dialogs.delete(id);
          bridge!.over(id);
        }
    }
  }

  /** One that cannot be understood does not take the others with it. */
  function each(all: any[], take: (one: any) => void): void {
    for (const one of all) try { take(one); } catch {}
  }

  return {
    look() {
      each(out.read(), seen);
      if (started && Date.now() > started.until) started = null;
      each(started ? [started] : [], starts);
      const told = hooks.read();
      // what a hook tells comes after what it is about
      if (told.length) each(out.read(), seen);
      each(told, hooked);
    },
    async end() {
      await shut();
      out.close();
      hooks.close();
    },
  };
}

/** What a conversation that was taken up again began with. */
function firstWords(transcript: unknown): string {
  try {
    const fd = openSync(String(transcript), "r");
    const start = Buffer.alloc(65_536);
    const n = readSync(fd, start, 0, start.length, 0);
    closeSync(fd);
    for (const line of start.toString("utf8", 0, n).split("\n")) {
      const r = JSON.parse(line);
      if (r.type === "user" && r.provenance === "real_user") return titleOf(unmarked((r.message?.parts ?? []).map((p: any) => p.text ?? "").join("\n")));
    }
  } catch {} // it is new, or its first message is longer than that
  return "";
}

/** What an approval is about, beyond its one line. */
function detail(input: any): string {
  if (typeof input?.old_string === "string") return `- ${input.old_string}\n+ ${input.new_string ?? ""}`;
  return String(input?.content ?? input?.description ?? "");
}

/** What a run that was cut off left behind. */
function sweep(runs: string): void {
  for (const name of readdirSync(runs)) {
    const pid = Number(/^qwen-(\d+)$/.exec(name)?.[1]);
    if (pid && !alive(pid)) rmSync(join(runs, name), { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [dir, pid] = [process.argv[2]!, Number(process.argv[3])];
  const it = link(dir, pid);
  let ending = false;
  const end = async () => {
    if (ending) return;
    ending = true;
    await it.end();
    if (/^qwen-\d+$/.test(basename(dir))) rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  };
  const look = () => {
    // an error in here is no reason to leave the session
    try { it.look(); } catch {}
    if (!alive(pid)) void end();
  };
  // the terminal closes; Ctrl-C there is for Qwen Code
  for (const s of ["SIGHUP", "SIGTERM"] as const) process.on(s, () => void end());
  // hook.sh leaves the session alone once this process is gone
  writeFileSync(join(dir, "pid"), String(process.pid));
  try { sweep(dirname(dir)); } catch {}
  // it may not be possible, or end: then there is still the clock
  try { watch(dir, look).on("error", () => {}); } catch {}
  setInterval(look, LOOK_MS);
  look();
}
