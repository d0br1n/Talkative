import { events, QUESTION, serveModel, sleep, type Model, type Said } from "./model";

const textOf = (content: any): string => (typeof content === "string" ? content : (content ?? []).map((c: any) => c.text ?? "").join("\n"));
const id = (kind: string) => `${kind}_${crypto.randomUUID().slice(0, 8)}`;

/** `[[spawn <command>]]`: a subagent runs the command, and the agent waits for it. */
function subagent(said: Said[]): [string, object] | null {
  const { role, text } = said.at(-1) ?? { role: "", text: "" };
  const command = role === "user" && /\[\[spawn ([^\]]+)\]\]/.exec(text)?.[1];
  if (command) return ["spawn_agent", { message: `[[run ${command}]]` }];
  const agent = role === "tool" && /"agent_id":\s*"([^"]+)"/.exec(text)?.[1];
  return agent ? ["wait_agent", { targets: [agent], timeout_ms: 60_000 }] : null;
}

/** The OpenAI Responses API, as Codex speaks it. */
export const responsesModel = (): Model => serveModel(async (req, path, heard) => {
  if (!path.endsWith("/responses")) return Response.json({ data: [], models: [] });
  const b = (await req.json()) as any;
  const said: Said[] = (b.input ?? []).flatMap((i: any) => {
    if (i.type === "function_call_output" || i.type === "custom_tool_call_output") return [{ role: "tool", text: textOf(i.output) }];
    if (i.type !== "message" || i.role === "developer" || i.role === "system") return [];
    // Codex keeps no reply of a turn that was stopped, only this: what the user said before it is over
    const text = textOf(i.content);
    return [{ role: text.startsWith("<turn_aborted>") ? "assistant" : i.role, text }];
  });
  // titles and the like come without tools
  const r = b.tools?.length ? heard(said) : { words: ["A title"], everyMs: 0 };
  return events(async (send) => {
    const ev = (type: string, d: object) => send({ type, ...d }, type);
    const response = { id: id("resp") };
    ev("response.created", { response });
    const message = { type: "message", role: "assistant", id: id("msg") };
    ev("response.output_item.added", { output_index: 0, item: { ...message, content: [] } });
    for (const delta of r.words) {
      ev("response.output_text.delta", { item_id: message.id, output_index: 0, content_index: 0, delta });
      await sleep(r.everyMs);
    }
    ev("response.output_item.done", { output_index: 0, item: { ...message, content: [{ type: "output_text", text: r.words.join("") }] } });
    const helper = subagent(said);
    if (helper) {
      const [name, args] = helper;
      ev("response.output_item.done", { output_index: 1, item: { type: "function_call", id: id("fc"), call_id: id("call"), namespace: "multi_agent_v1", name, arguments: JSON.stringify(args) } });
    } else if (r.tool) {
      const [name, args] = r.tool.kind === "run"
        ? ["exec_command", { cmd: r.tool.command, yield_time_ms: 30_000 }]
        : ["request_user_input", { questions: [{ id: "colour", header: "Colour", question: QUESTION.text, options: QUESTION.options.map((label) => ({ label, description: label })) }] }];
      ev("response.output_item.done", { output_index: 1, item: { type: "function_call", id: id("fc"), call_id: id("call"), name, arguments: JSON.stringify(args) } });
    }
    ev("response.completed", { response: { ...response, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
  });
});
