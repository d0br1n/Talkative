import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP } from "./parts";

/** The installer and every manifest name the same one (`test/plugin.test.ts`). */
function onDisk(): string {
  try {
    return String(JSON.parse(readFileSync(join(APP, "plugins", "talkative", ".claude-plugin", "plugin.json"), "utf8")).version);
  } catch {
    return "";
  }
}

/** The version that runs. */
export const VERSION = onDisk();

/** The one that an update has put in its place meanwhile, and that runs after the next restart. */
export function waitingVersion(running = VERSION, now = onDisk()): string | undefined {
  return now && now !== running ? now : undefined;
}
