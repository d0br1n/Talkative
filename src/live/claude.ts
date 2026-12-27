// What Claude Code tells its ordinary hooks (`plugins/talkative/claude/hook.sh`), for the session its bridge reports.
import { card, cut, detail } from "../../plugins/talkative/bridge/core";
import type { Mode } from "../shared/link";
import type { LiveClient } from "./client";
import type { LiveEvent } from "./protocol";

const MODES: Record<string, Mode> = { default: "ask", acceptEdits: "ask", plan: "ask", dontAsk: "ask", auto: "auto", bypassPermissions: "full" };

const idOf = (e: any): string => `live-claude-${String(e?.session_id ?? "")}`;

/** Only sessions somebody sits at have a bridge: not `claude -p`, and not what T3 Code runs. */
export const knowsClaude = (live: LiveClient, e: any): boolean => live.knows(idOf(e));

/** Takes an event, and gives what the hook prints: the owner's answer on the phone, or null for none. */
export async function claudeHook(live: LiveClient, e: any, signal: AbortSignal, again = false): Promise<object | null> {
  const session = idOf(e);
  const mode = MODES[String(e.permission_mode)];
  if (mode) live.tellMode(session, mode);
  if (e.hook_event_name === "Stop" && Array.isArray(e.background_tasks)) {
    live.tellJobs(session, e.background_tasks.map((t: any) => ({ id: String(t?.id), label: cut(String(t?.description || t?.command || t?.type || "a background task"), 80) })));
  }
  if (e.hook_event_name !== "PermissionRequest") return null;

  const id = `claude-${crypto.randomUUID()}`;
  const tool = String(e.tool_name ?? "");
  const input = e.tool_input ?? {};
  const questions = tool === "AskUserQuestion" && Array.isArray(input.questions) ? input.questions : null;
  const ask: Extract<LiveEvent, { t: "approval" | "question" | "desk" }> = questions
    ? { t: "question", id, questions: questions.map((q: any) => ({ id: String(q?.question), text: String(q?.question), options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => String(o?.label ?? "")) })) }
    // the choice there is about how to go on, not only whether. And a card does not make plain that a command leaves the sandbox
    : tool === "ExitPlanMode" || input.dangerouslyDisableSandbox === true ? { t: "desk", id }
    : { t: "approval", id, ...card("Claude", tool, input), detail: cut(detail("Claude", tool, input), 4_000) };
  // the desk sees what a subagent asks only once this hook has answered: the phone does not keep it for ever
  const agent = typeof e.agent_id === "string";
  if (agent && ask.t === "desk") {
    void live.ask(session, ask, new AbortController().signal);
    return null;
  }
  const until = agent ? AbortSignal.any([signal, AbortSignal.timeout(live.agentAskMs)]) : signal;
  const a = await live.ask(session, ask, until, { atDesk: !agent, again });
  if (!a && until.aborted && !signal.aborted) void live.ask(session, { t: "desk", id: `${id}-desk` }, new AbortController().signal);
  if (!a) return null;
  // this one call, never a rule or a mode
  const decision = "answers" in a ? { behavior: "allow", updatedInput: { ...input, answers: a.answers } }
    : a.allow ? { behavior: "allow" } : { behavior: "deny", message: "The owner denied this." };
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}
