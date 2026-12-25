import { events, QUESTION, serveModel, sleep, type Model, type Said } from "./model";

const textOf = (content: any): string => (typeof content === "string" ? content : (content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n"));

/** The Messages API. */
export const anthropicModel = (): Model => serveModel(async (req, path, heard) => {
  if (!path.endsWith("/messages")) return Response.json({ input_tokens: 1 });
  const b = (await req.json()) as any;
  const base = { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: b.model, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  // titles and the like: no tools, no conversation
  if (!b.stream || !b.tools?.length) {
    const content = [{ type: "text", text: "A title" }];
    if (!b.stream) return Response.json({ ...base, content, stop_reason: "end_turn" });
  }
  const said: Said[] = b.messages.filter((m: any) => m.role !== "system").map((m: any) => ({
    role: m.role === "user" && Array.isArray(m.content) && m.content.at(-1)?.type === "tool_result" ? "tool" : m.role, text: textOf(m.content),
  }));
  // a note from a plugin may quote the user: nobody asks for that
  for (const m of said) m.text = m.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "");
  const r = heard(said);
  const tool = b.tools?.length ? r.tool : undefined;
  return events(async (send) => {
    const ev = (type: string, d: object) => send({ type, ...d }, type);
    ev("message_start", { message: { ...base, content: [], stop_reason: null } });
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    for (const text of r.words) {
      ev("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
      await sleep(r.everyMs);
    }
    ev("content_block_stop", { index: 0 });
    if (tool) {
      const [name, input] = tool.kind === "run"
        ? ["Bash", { command: tool.command, description: "Do as asked" }]
        : tool.kind === "agent" ? ["Agent", { description: "Help", prompt: tool.prompt, subagent_type: "general-purpose" }]
        : tool.kind === "plan" ? ["ExitPlanMode", {}] : ["AskUserQuestion", { questions: [{ question: QUESTION.text, header: "Colour", multiSelect: false, options: QUESTION.options.map((label) => ({ label, description: label })) }] }];
      ev("content_block_start", { index: 1, content_block: { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name, input: {} } });
      ev("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
      ev("content_block_stop", { index: 1 });
    }
    ev("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    ev("message_stop", {});
  });
});
