// Portions adapted from crsmithdev/sidetone, Copyright (c) 2026 Chris Smith, MIT License.

export type Command = "stop" | "new conversation" | "audio off" | "audio on" | "continue";

const COMMANDS: readonly Command[] = ["stop", "new conversation", "audio off", "audio on", "continue"];

/** Lowercase, runs of non-[a-z0-9] become one space, trim. */
function normalise(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * A command only when the whole normalised utterance is one. The recogniser makes "top" of a "stop" with a weak
 * first sound: that is one too, unless `top` may be what the owner means.
 */
export function matchCommand(utterance: string, top = false): Command | null {
  const n = normalise(utterance);
  if (n === "top" && !top) return "stop";
  return COMMANDS.find((c) => c === n) ?? null;
}
