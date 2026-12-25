import type { Verbosity } from "../shared/link";

const LENGTH: Record<Verbosity, string> = {
  brief: "Answer in one or two sentences.",
  normal: "Answer in up to five sentences.",
  full: "Answer as fully as needed.",
};

/** How the request begins: a harness may take it for a part of the session's name. */
export const NOTE = "[I'm talking to you by voice";

/**
 * The owner's words, then what a spoken reply needs. T3 Code owns the agent's system prompt, and it
 * releases text a paragraph at a time, so the first sentence gets a paragraph of its own. The request
 * comes last: T3 Code names the session after the start of the message.
 */
export function spoken(text: string, v: Verbosity): string {
  return `${text}\n\n${NOTE} and your reply is read aloud. Put your first sentence, under twelve words, in a paragraph of its own, conclusion first, then a blank line. Keep every paragraph to one or two sentences. ${LENGTH[v]} Code, commands, paths and tables go in code blocks, which I see on my phone. Run long work in the background and say what you started.]`;
}
