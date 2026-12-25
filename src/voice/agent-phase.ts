import type { AgentToVoice } from "../shared/link.js";
import { LINES, type Line } from "./lines.js";

export type Phase = Extract<AgentToVoice, { t: "agent" }>["state"];

/** The agent side runs, but T3 Code does not answer it. */
const T3_DOWN: Partial<Record<Phase, Line>> = {
  unreachable: LINES.t3Unreachable, refused: LINES.t3Refused, unsupported: LINES.t3Unsupported,
};

/**
 * What the voice believes about the agent, and what it says when that changes.
 * The link coming up tells nothing: the agent's state message (sent on every
 * welcome) does. Until it arrives the voice stays in the phase it had before
 * the link, `starting`.
 */
export class AgentPhase {
  phase: Phase = "starting";
  /** the link came back after a drop: the next state says whether the agent is back */
  private relinked = false;
  /** our own newConversation restarts the agent: that restart is not announced again */
  private restartAsked = false;
  private downDetail: string | undefined;
  /** T3 Code was out of reach and has not been ready since */
  private t3Down = false;

  linkUp(after: "first" | "drop"): void {
    this.phase = "starting";
    this.relinked = after === "drop";
  }

  linkDown(): void {
    this.phase = "starting";
    this.relinked = false;
    this.restartAsked = false;
    this.downDetail = undefined;
    this.t3Down = false;
  }

  /** What to say to words the agent cannot take now, or null when it can. */
  get down(): Line | null {
    return this.phase === "crashed" ? LINES.notConnected : (T3_DOWN[this.phase] ?? null);
  }

  askedRestart(): void {
    this.restartAsked = true;
  }

  /** The agent's new state: the line to say, if any, and a reason for being down not yet reported. */
  update(state: Phase, detail?: string): { line: Line | null; report: string | null } {
    const was = this.phase;
    this.phase = state;
    let line: Line | null = null;
    if (state === "restarting") {
      // any restarting consumes an asked restart, even one landing while already restarting
      if (this.restartAsked) this.restartAsked = false;
      else if (was !== "restarting") line = LINES.restarting;
    }
    if (state === "crashed" && was !== "crashed") line = LINES.cantStart;
    if (T3_DOWN[state] && was !== state) line = T3_DOWN[state];
    // an asked-for restart waits for its restarting, even past a ready sent before the agent got
    // the request (a fresh host's buffered ready); only a link drop forgets it
    if (state === "ready" && (was === "crashed" || (this.relinked && was !== "ready"))) line = LINES.back;
    if (state === "ready" && this.t3Down) line = LINES.t3Back;
    if (state === "ready") this.t3Down = false;
    else if (T3_DOWN[state]) this.t3Down = true;
    // a fresh host says starting before its ready: the drop is still unanswered
    if (state !== "starting") this.relinked = false;
    const report = this.down && detail && (was !== state || detail !== this.downDetail) ? detail : null;
    this.downDetail = this.down ? detail : undefined;
    return { line, report };
  }
}
