import { events, serveModel, sleep, type Model, type Said } from "./model";

const textOf = (content: any): string => (typeof content === "string" ? content : (content ?? []).map((c: any) => c.text ?? "").join("\n"));

/**
 * The OpenAI chat completions API. `tools`: what this harness calls its shell and its question tool, and their arguments.
 * `bare`: it adds no messages of its own to the user's, and leaves out a reply that was stopped, so only the last one counts.
 */
export const chatModel = (tools: { run: (command: string) => [string, object]; ask?: () => [string, object]; plan?: () => [string, object]; agent?: (prompt: string) => [string, object]; bare?: boolean }): Model => serveModel(async (req, path, heard) => {
  if (path.endsWith("/models")) return Response.json({ object: "list", data: [{ id: "scripted", object: "model" }] });
  if (!path.endsWith("/chat/completions")) return Response.json({});
  const b = (await req.json()) as any;
  const base = { id: `c-${crypto.randomUUID()}`, created: 1, model: b.model };
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  if (!b.tools?.length) {
    const text = "A title";
    if (!b.stream) return Response.json({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage });
    return events(async (send) => {
      send({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] });
      send({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
      send("[DONE]");
    });
  }
  const said: Said[] = b.messages.filter((m: any) => m.role !== "system" && m.role !== "developer").map((m: any) => ({ role: m.role, text: textOf(m.content) }));
  // a note from a plugin may quote the user: nobody asks for that
  for (const m of said) m.text = m.text.replace(/<system_reminder>[\s\S]*?<\/system_reminder>/g, "");
  const r = heard(tools.bare ? said.slice(-1) : said);
  const call = r.tool?.kind === "run" ? tools.run(r.tool.command) : r.tool?.kind === "ask" ? tools.ask?.() : r.tool?.kind === "plan" ? tools.plan?.() : r.tool?.kind === "agent" ? tools.agent?.(r.tool.prompt) : undefined;
  return events(async (send) => {
    const chunk = (delta: object, finish_reason: string | null = null) => send({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] });
    chunk({ role: "assistant", content: "" });
    for (const content of r.words) {
      chunk({ content });
      await sleep(r.everyMs);
    }
    if (call) chunk({ tool_calls: [{ index: 0, id: `call_${crypto.randomUUID().slice(0, 8)}`, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }] });
    send({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }], usage });
    send("[DONE]");
  });
});
