// A scripted model for the harness checks. It reads what to do off the last words the user sent:
//   [[run touch a.txt]]  calls the shell tool, then says "Finished."
//   [[slow]]             speaks for about four seconds; with a [[run …]], for two before the call
//   [[ask]]              asks the user a question, if the harness has a tool for that
//   [[agent touch a.txt]] starts a subagent that calls the shell tool (Claude Code)
//   [[plan]]             shows a plan and asks to go on with it (Claude Code)
//   anything else        "Hello from the model. You said: <first words>."
// Each API a harness may speak has a front of its own (`model-*.ts`).

export interface Said { role: "user" | "assistant" | "tool"; text: string }
export interface Reply { words: string[]; everyMs: number; tool?: { kind: "run"; command: string } | { kind: "ask" } | { kind: "plan" } | { kind: "agent"; prompt: string } }

export const QUESTION = { text: "Which colour?", options: ["Red", "Blue"] };

export function reply(said: Said[]): Reply {
  const last = said.at(-1);
  if (last?.role === "tool") return { words: ["Finished."], everyMs: 5 };
  // some harnesses add messages of their own after the user's words
  const at = said.findLastIndex((m) => m.role !== "user");
  const now = said.slice(at + 1).map((m) => m.text).join("\n");
  const run = /\[\[run ([^\]]+)\]\]/g;
  const command = [...now.matchAll(run)].at(-1)?.[1];
  if (command) return { words: ["Let ", "me ", "run ", "that."], everyMs: now.includes("[[slow]]") ? 500 : 5, tool: { kind: "run", command } };
  const agent = /\[\[agent ([^\]]+)\]\]/.exec(now)?.[1];
  if (agent) return { words: ["One ", "helper."], everyMs: 5, tool: { kind: "agent", prompt: `[[run ${agent}]]` } };
  if (now.includes("[[ask]]")) return { words: ["One ", "question."], everyMs: 5, tool: { kind: "ask" } };
  if (now.includes("[[plan]]")) return { words: ["My ", "plan: ", "write ", "the ", "test."], everyMs: 5, tool: { kind: "plan" } };
  if (now.includes("[[slow]]")) return { words: Array.from({ length: 40 }, (_, i) => `word${i} `), everyMs: 100 };
  const heard = now.replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, "").trim().split(/\s+/).slice(0, 3).join(" ");
  return { words: ["Hello ", "from ", "the ", "model. ", `You said: ${heard}.`], everyMs: 15 };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Server-sent events, written by `write`. */
export function events(write: (send: (data: unknown, event?: string) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    async start(c) {
      try {
        await write((data, event) => c.enqueue(encoder.encode(`${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`)));
        c.close();
      } catch {} // the harness hung up
    },
  }), { headers: { "content-type": "text/event-stream" } });
}

/** `bodies`: every request as it came. */
export interface Model { url: string; bodies: string[]; stop(): void }

/** `handle` answers one API; it calls `heard` with what the request holds and gets the reply to give. */
export function serveModel(handle: (req: Request, path: string, heard: (said: Said[]) => Reply) => Promise<Response>): Model {
  const bodies: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    fetch: (req) => {
      if (req.method === "POST") void req.clone().text().then((body) => bodies.push(body));
      return handle(req, new URL(req.url).pathname, reply);
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, bodies, stop: () => void server.stop(true) };
}
