import { events, QUESTION, serveModel, sleep, type Model, type Said } from "./model";

const partsOf = (c: any): any[] => c.parts ?? [];

/**
 * What the last content says, without what Antigravity puts around it. A request that was stopped stays in the
 * conversation, with the reply left out and before a note of ours: only what came last counts.
 */
const words = (text: string): string => [...text.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/g)].map((m) => m[1]!.trim()).join("\n");
/** What one agent tells another: a subagent gets its task that way, and has no user. */
const task = (text: string): string => /sender=(?!system)\S+ priority=\S+ content=([\s\S]*?)\n<\/SYSTEM_MESSAGE>/.exec(text)?.[1] ?? "";

/** The Gemini API, as Antigravity uses it with a key of one's own. */
export const geminiModel = (): Model => serveModel(async (req, path, heard) => {
  if (!path.includes("enerateContent")) return Response.json({ models: [], totalTokens: 1 });
  const b = (await req.json()) as any;
  const chunk = (parts: object[], finishReason?: string) => ({
    candidates: [{ index: 0, content: { role: "model", parts }, ...(finishReason ? { finishReason } : {}) }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, modelVersion: "scripted",
  });
  if (JSON.stringify((b.contents ?? []).at(-1) ?? "").includes("[[fail]]")) return Response.json({ error: { code: 400, message: "scripted failure", status: "INVALID_ARGUMENT" } }, { status: 400 });
  const names: string[] = (b.tools ?? []).flatMap((t: any) => t.functionDeclarations ?? []).map((f: any) => f.name);
  if (!names.includes("run_command")) return events(async (send) => send(chunk([{ text: "A title" }], "STOP")));
  const all: any[] = b.contents ?? [];
  // the words that were handed over between two steps come after the result of the last one
  const from = all.findLastIndex((c) => c.role === "model" || partsOf(c).some((p) => p.functionResponse)) + 1;
  const textOf = (c: any) => partsOf(c).map((p) => p.text ?? "").join("\n");
  const told = all.some((c) => words(textOf(c))) ? words : task;
  const last = all.slice(from).map((c) => told(textOf(c))).filter(Boolean).at(-1);
  const said: Said[] = last !== undefined ? [{ role: "user", text: last }] : [{ role: partsOf(all.at(-1)).some((p) => p.functionResponse) ? "tool" : "user", text: "" }];
  const { words: pieces, everyMs, tool } = heard(said);
  // several in one answer: only this API's check asks for that
  const runs = [...said[0]!.text.matchAll(/\[\[run ([^\]]+)\]\]/g)].map((m) => m[1]!);
  // one that begins with `sleep 9` goes to the background
  const run = (CommandLine: string) => ({ name: "run_command", args: { CommandLine, WaitMsBeforeAsync: CommandLine.startsWith("sleep 9") ? 500 : 10_000, toolSummary: "Do as asked" } });
  // files by their whole path: `[[write /x/a.txt]]`, `[[edit /x/a.txt one two]]`, `[[read /x/a.txt]]`
  const files = [...said[0]!.text.matchAll(/\[\[(write|edit|read) (\S+?)(?: (\w+) (\w+))?\]\]/g)].map(([, what, Path, Target, Replacement]) =>
    what === "write" ? { name: "write_file", args: { Path, Content: "one\ntwo\nthree\n" } } : what === "read" ? { name: "read_file", args: { Path } } : { name: "edit_file", args: { Path, Target, Replacement } });
  // a subagent may come with a command of the agent's own
  const helpers = [...said[0]!.text.matchAll(/\[\[agent ([^\]]+)\]\]/g)].map((m) => ({ name: "invoke_subagent", args: { TypeName: "self", Role: "Helper", Prompt: `[[run ${m[1]}]]` } }));
  const calls = files.length ? files : tool?.kind === "run" || tool?.kind === "agent" ? [...helpers, ...runs.map(run)]
    : tool?.kind === "ask" ? [{ name: "ask_question", args: { questions: [{ question: QUESTION.text, options: QUESTION.options, is_multi_select: false }] } }] : [];
  return events(async (send) => {
    for (const text of pieces) {
      send(chunk([{ text }]));
      await sleep(everyMs);
    }
    for (const c of calls) send(chunk([{ functionCall: { id: `call_${crypto.randomUUID().slice(0, 8)}`, ...c } }]));
    send(chunk([{ text: "" }], "STOP"));
  });
});
