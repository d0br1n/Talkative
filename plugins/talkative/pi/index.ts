// Pi: links the session in this terminal to Talkative, and adds /talkative-qr.
// Pi loads this file as it is, from the `pi` key of the repository's package.json.
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Bridge, titleOf, type Command, type Session } from "../bridge/core";
import { home, http, hub, sleep } from "../bridge/node";

// The part of Pi's extension API that is used here: its package is there only inside Pi.
interface Block { type: string; text?: string }
interface Message { role: string; content?: string | Block[]; stopReason?: string; errorMessage?: string }
export interface Context {
  mode: string;
  cwd: string;
  model?: { id: string };
  sessionManager: { getSessionId(): string; getSessionName(): string | undefined; getBranch(): { type: string; message?: Message }[] };
  ui: { notify(text: string, kind?: "info" | "error"): void; getEditorText(): string; setEditorText(text: string): void };
  signal?: AbortSignal;
  isIdle(): boolean;
  hasPendingMessages(): boolean;
  abort(): void;
}
export interface Pi {
  on(event: string, handler: (e: any, ctx: Context) => unknown): unknown;
  registerCommand(name: string, o: { description: string; handler: (args: string, ctx: Context) => Promise<void> }): void;
  sendUserMessage(text: string, o: { deliverAs: "steer" }): void;
  exec(command: string, args: string[], o: { timeout: number }): Promise<{ stdout: string; stderr: string; code: number }>;
}

interface Say { id: string; text: string }
/** Words handed to Pi. `text`: as Pi has them, once another extension has rewritten them. */
interface Given extends Say { said: string; at: number; passed?: boolean; back?: boolean }

/** How often to look whether Pi can take words that wait. */
const LOOK_MS = 100;
/** Pi shows why it refuses words, but does not tell: a missing model or key, or another extension. */
const TAKE_MS = 5_000;
/** Long enough for words to be in Pi's own line before its next step. */
const LINE_UP_MS = 20;
/** Words taken back that may still turn up. Most never do, and Pi does not tell. */
const KEEP_BACK = 20;
const AT_DESK = "the agent was stopped at its terminal";
const TAKEN_BACK = "(The user took this message back. Do nothing about it.)";

const LINKED = Symbol.for("talkative.pi");
const linked = globalThis as { [LINKED]?: boolean };
/** Which words Pi is taking in: another extension may hold them for long, and change them. */
const entering = new AsyncLocalStorage<Given>();

/** The longest first: "yes" is also the end of "oh yes". */
const byLength = (says: Given[]): Given[] => [...says].sort((a, b) => b.text.length - a.text.length);

const textOf = (m: Message): string => (typeof m.content === "string" ? m.content : (m.content ?? []).map((c) => (c.type === "text" ? (c.text ?? "") : "")).join(""));
/** A skill the owner called is in the message with all its text: its name says enough. */
const named = (prompt: string): string => titleOf(prompt.replace(/^<skill name="([^"]*)"[\s\S]*?<\/skill>/, "/skill:$1"));

async function pair(pi: Pi, ctx: Context): Promise<void> {
  const program = join(home(), "bin", "talkative");
  if (!existsSync(program)) return ctx.ui.notify("Talkative is not installed on this computer yet. Run /skill:talkative-setup.", "error");
  const r = await pi.exec(program, ["pair"], { timeout: 15_000 });
  ctx.ui.notify(r.code === 0 ? r.stdout.trimEnd() : r.stderr.trim() || "Pairing did not work. Run /skill:talkative-setup.", r.code === 0 ? "info" : "error");
}

/** Pi runs this again for every session it goes to: nothing is kept outside. */
export default function talkative(pi: Pi): void {
  const session: Session = { id: "", harness: "Pi", title: "", cwd: "", mode: "full" };
  let bridge: Bridge | null = null;
  let ctx: Context;
  let count = 0;
  /** Pi's run, from the prompt until it rests: what Pi calls a turn is one step of it */
  let turn: string | null = null;
  /** the last words of the model, whole */
  let last: Message | undefined;
  let message = "";
  let closed = new Set<number>();
  let prompt = "";
  /**
   * Words that wait for the running turn's next step. They wait here: Pi moves those in its own line to the
   * input box at a stop, where the next Enter would send them.
   */
  let held: Say[] = [];
  /** the words handed to Pi that have entered no turn yet */
  let given: Given | null = null;
  /** words the owner took back in that moment */
  let dropped: Given[] = [];
  /** the message that is entering now is one of them */
  let late = false;
  /** the running turn's first words, until their message comes */
  let first: string | null = null;
  /** the running turn is being stopped from here, not at the desk */
  let stopping = false;
  let looking: ReturnType<typeof setTimeout> | undefined;

  function look(): void {
    clearTimeout(looking);
    if (!bridge) return;
    if (given && ctx.isIdle() && !ctx.hasPendingMessages() && Date.now() - given.at > TAKE_MS) drop("Pi didn't take it. Its terminal says why");
    if (!given && held.length && ctx.isIdle()) give();
    if (given || held.length) looking = setTimeout(() => {
      // an error here would end Pi
      try { look(); } catch {}
    }, LOOK_MS);
  }

  /** The owner's words, as if typed here: they begin a turn, or enter the running one at its next step. */
  function give(): void {
    const { id, text } = held.shift()!;
    const say: Given = { id, text, said: text, at: Date.now() };
    given = say;
    // said once more, they count
    dropped = dropped.filter((d) => d.said !== text);
    entering.run(say, () => pi.sendUserMessage(text, { deliverAs: "steer" }));
  }

  /** The words on their way in are not to reach the agent any more. */
  function drop(why?: string): void {
    if (!given) return;
    given.back = true;
    dropped = [...dropped, given].slice(-KEEP_BACK);
    bridge?.unsaid(given.id, why);
    given = null;
  }

  /** The words of the phone that are in this message, as they are or with what another extension added. */
  const whose = (text: string): Given | undefined => byLength(given ? [given, ...dropped] : dropped).find((s) => text.includes(s.text));

  /** They have reached the agent. */
  function taken(text: string): string | undefined {
    if (!given || whose(text) !== given) return undefined;
    const { id } = given;
    given = null;
    return id;
  }

  function act(c: Command): void {
    if (c.t === "say") {
      if (typeof c.text !== "string") return;
      held.push({ id: c.id, text: c.text });
      return look();
    }
    // Pi asks for no approval and has no questions of its own
    if (c.t !== "stop") return;
    // `keep`: sent again by itself, and what waits by now was said after it
    if (!c.keep) {
      for (const s of held.splice(0)) bridge?.unsaid(s.id);
      drop();
    }
    if (turn === null || turn !== c.turn) return;
    stopping = true;
    abort();
  }

  function abort(): void {
    ctx.abort();
    tidy();
  }

  /** Pi moves words from its own line to the input box when it stops: those that were taken back do not stay there. */
  function tidy(): void {
    const box = ctx.ui.getEditorText();
    // they stay in `dropped`: Pi may have taken them out of its line already, and still put them into the conversation
    const rest = byLength(dropped).reduce((all, { text }) => all.replace(text, () => ""), box);
    if (rest !== box) ctx.ui.setEditorText(rest.trim());
  }

  pi.registerCommand("talkative-qr", { description: "Pair your iPhone: show the QR code, to you only", handler: (_, c) => pair(pi, c) });

  pi.on("session_start", (_, c) => {
    // only a session somebody sits at: not print mode, not what another program or a subagent runs
    if (c.mode !== "tui" || process.env.TALKATIVE_LIVE === "off") return;
    // installed twice, from GitHub and from a folder: two bridges would fight over the session
    if (linked[LINKED]) return;
    linked[LINKED] = true;
    ctx = c;
    session.id = `live-pi-${c.sessionManager.getSessionId()}`;
    session.cwd = c.cwd;
    session.model = c.model?.id;
    const first = c.sessionManager.getBranch().find((e) => e.message?.role === "user" && named(textOf(e.message)));
    session.title = c.sessionManager.getSessionName() || (first ? named(textOf(first.message!)) : "");
    bridge = new Bridge({ hub, http, sleep, session: () => ({ ...session }), act });
    bridge.start();
  });
  pi.on("session_shutdown", async (e) => {
    clearTimeout(looking);
    const was = bridge;
    if (!was) return;
    // another extension may still hold them: they are not for whatever comes next
    drop("the session was closed at its terminal");
    bridge = null;
    delete linked[LINKED];
    // after a reload the session goes on, with this file loaded anew: the phone keeps it
    await was.stop(e.reason === "reload");
  });

  pi.on("session_info_changed", (e) => {
    if (!e.name) return;
    session.title = e.name;
    bridge?.changed();
  });
  pi.on("model_select", (e) => {
    session.model = e.model.id;
    bridge?.changed();
  });

  pi.on("input", (e) => {
    const say = entering.getStore();
    // typed here, or by another extension, perhaps in the run that these words began
    if (!say || say.passed) return;
    say.passed = true;
    say.text = e.text;
    if (!say.back) return;
    dropped = dropped.filter((d) => d !== say);
    return { action: "handled" };
  });
  pi.on("before_agent_start", (e) => {
    prompt = e.prompt ?? "";
    const say = entering.getStore();
    if (say && (say === given || dropped.includes(say))) say.text = prompt;
  });
  pi.on("agent_start", () => {
    // a retry, or more work of the same run
    if (!bridge || turn !== null) return;
    turn = `${session.id}-${Date.now().toString(36)}-${++count}`;
    last = undefined;
    session.title ||= named(prompt);
    const by = taken(prompt);
    first = by ? prompt : null;
    bridge.began(turn, by ? [by] : []);
  });

  pi.on("message_start", (e: { message: Message }, c) => {
    if (!bridge || turn === null) return;
    if (e.message.role === "assistant") {
      message = `${turn}-${++count}`;
      closed = new Set();
    } else if (e.message.role === "user") {
      const text = textOf(e.message);
      const begun = text === first;
      first = null;
      late = false;
      if (begun) return;
      const stopped = c.signal?.aborted;
      if (stopped && given && whose(text) === given) drop(AT_DESK);
      const id = taken(text);
      if (id) return bridge.took(id, turn);
      const back = whose(text);
      late = !!back;
      if (!back) return;
      if (stopped) tidy();
      else {
        stopping = true;
        abort();
      }
      dropped = dropped.filter((d) => d !== back);
    }
  });
  pi.on("message_update", (e) => {
    const piece = e.assistantMessageEvent;
    if (!bridge || turn === null) return;
    if (piece.type === "text_delta") bridge.text(turn, `${message}-${piece.contentIndex}`, piece.delta);
    else if (piece.type === "text_end") {
      closed.add(piece.contentIndex);
      bridge.whole(turn, `${message}-${piece.contentIndex}`, piece.content ?? "", true);
    }
  });
  pi.on("message_end", (e: { message: Message }) => {
    if (!bridge || turn === null) return;
    if (e.message.role === "assistant") {
      last = e.message;
      const blocks = Array.isArray(e.message.content) ? e.message.content : [];
      // not every provider sends its text in pieces
      for (const [i, b] of blocks.entries()) if (b.type === "text" && !closed.has(i)) bridge.whole(turn, `${message}-${i}`, b.text ?? "", true);
    } else if (e.message.role === "user") {
      if (!late) return;
      late = false;
      // it would stay in the conversation, and be acted on with the next words
      return { message: { ...e.message, content: [{ type: "text", text: TAKEN_BACK }] } };
    }
  });

  pi.on("tool_execution_start", (e) => {
    if (turn !== null) bridge?.tool(turn, e.toolCallId, "start", e.toolName, e.args);
  });
  pi.on("tool_execution_end", (e) => {
    if (turn !== null) bridge?.tool(turn, e.toolCallId, "end", e.toolName, e.args);
  });

  /** Between two steps, also after the last one: Pi looks for more words now. */
  pi.on("turn_end", async (e, c) => {
    // a step whose command was stopped counts as completed
    if (!bridge || turn === null || c.signal?.aborted || given || !held.length || (e.outcome ?? "completed") !== "completed") return;
    give();
    await sleep(LINE_UP_MS);
  });

  pi.on("agent_settled", (e) => {
    if (!bridge || turn === null) return;
    const stopped = e.aborted || last?.stopReason === "aborted";
    const failed = !stopped && last?.stopReason === "error";
    bridge.done(turn, stopped ? "stopped" : failed ? "failed" : "ok", failed ? last?.errorMessage || "the request to the model failed" : undefined);
    turn = null;
    // a stop at the desk is one for these words too
    if (stopped && !stopping) {
      drop(AT_DESK);
      for (const s of held.splice(0)) bridge.unsaid(s.id, AT_DESK);
      tidy();
    }
    stopping = false;
    // they came too late for the run that was stopped, and would enter the next one
    if (dropped.length && ctx.hasPendingMessages()) abort();
  });
}
