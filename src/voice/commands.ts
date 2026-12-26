// Portions adapted from crsmithdev/sidetone, Copyright (c) 2026 Chris Smith, MIT License.

export type Command = "stop" | "new conversation" | "audio off" | "audio on" | "continue";

export const COMMANDS: readonly Command[] = ["stop", "new conversation", "audio off", "audio on", "continue"];

/** What the recogniser makes of a "stop" with a weak first sound. */
export const MISHEARD_STOP = "top";

/** Lowercase, runs of non-[a-z0-9] become one space, trim. */
function normalise(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * A command only when the whole normalised utterance is one. A misheard "stop" is one too, unless `top` may be what
 * the owner means.
 */
export function matchCommand(utterance: string, top = false): Command | null {
  const n = normalise(utterance);
  if (n === MISHEARD_STOP && !top) return "stop";
  return COMMANDS.find((c) => c === n) ?? null;
}
