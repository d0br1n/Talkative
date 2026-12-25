import type { Config } from "../config";
import { runService } from "../lifecycle";
import { AgentSide } from "./side";

/** The agent side cannot go on in this process; systemd's Restart=on-failure starts another. */
const EXIT_BROKEN = 75;

/** Run the agent side until a signal. Resolves to the exit code. */
export function runAgent(config: Config): Promise<number> {
  return runService(async (cleanup, lost) => {
    const side = new AgentSide(config, { onBroken: () => lost(EXIT_BROKEN) });
    cleanup.add("agent side", () => side.stop());
    side.start();
  });
}
