import type { SessionInfo, SessionState } from "../shared/link";
import type { ModelSelection, ShellItem, T3Config, T3Project, T3Provider, T3Thread } from "./wire";

export const MAX_SESSIONS = 30;

const RANK: Record<SessionState, number> = { needsApproval: 0, needsAnswer: 0, working: 1, failed: 2, idle: 2 };

/** Its agent has work left: a live run, background work or subagents. */
export const busy = (t: T3Thread): boolean => t.live || t.background.length > 0 || t.subagents > 0;

export function stateOf(t: T3Thread): SessionState {
  if (t.pending) return t.pending.kind === "user_input" ? "needsAnswer" : "needsApproval";
  if (busy(t)) return "working";
  return t.status === "failed" ? "failed" : "idle";
}

/** T3 Code's rule: a request or a failure newer than the snooze wakes the thread, though the snooze stays stored. */
function snoozed(t: T3Thread, now: number): boolean {
  if (t.snoozedUntil <= now) return false;
  return !(t.pending && t.pending.at > t.snoozedAt) && !(t.status === "failed" && t.endedAt > t.snoozedAt);
}

/** T3 Code's projects and threads, kept from its shell stream. */
export class Directory {
  readonly projects = new Map<string, T3Project>();
  readonly threads = new Map<string, T3Thread>();
  config: T3Config = { providers: [], defaultModel: null, holdsText: false };

  apply(item: ShellItem): void {
    switch (item.kind) {
      case "snapshot":
        this.projects.clear();
        this.threads.clear();
        for (const p of item.projects) this.projects.set(p.id, p);
        for (const t of item.threads) this.threads.set(t.id, t);
        return;
      case "project": this.projects.set(item.project.id, item.project); return;
      case "projectGone": this.projects.delete(item.id); return;
      case "thread": this.threads.set(item.thread.id, item.thread); return;
      case "threadGone": this.threads.delete(item.id); return;
    }
  }

  /** The threads the owner can talk to, best first. The focused one stays listed while T3 Code has it. */
  visible(focus: string | null, now: number): T3Thread[] {
    const shown = [...this.threads.values()].filter(
      (t) => t.topLevel && !t.archived && (t.id === focus || (!t.settled && !snoozed(t, now))),
    );
    shown.sort((a, b) => RANK[stateOf(a)] - RANK[stateOf(b)] || b.updatedAt - a.updatedAt);
    const top = shown.slice(0, MAX_SESSIONS);
    const focused = shown.find((t) => t.id === focus);
    if (focused && !top.includes(focused)) top[top.length - 1] = focused;
    return top;
  }

  info(t: T3Thread, followed: boolean): SessionInfo {
    return {
      id: t.id, title: t.title || "Untitled", project: this.project(t.projectId),
      harness: this.harness(t.model.instanceId), state: stateOf(t), followed,
    };
  }

  provider(instanceId: string): T3Provider | undefined {
    return this.config.providers.find((p) => p.instanceId === instanceId);
  }

  /** How the owner names it. Two logins of one harness can share a name in T3 Code: then their ids tell them apart. */
  harness(instanceId: string): string {
    const p = this.provider(instanceId);
    if (!p) return instanceId;
    // one in a terminal is told apart by its project and title
    const shared = p.driver !== "live" && this.config.providers.filter((x) => x.name === p.name && x.driver !== "live").length > 1;
    return shared ? `${p.name} ${p.instanceId.replace(/[-_]+/g, " ")}` : p.name;
  }

  /** How the owner names it. Two folders of one name make two projects of one title: then as much of where they are as tells them apart. */
  project(id: string): string {
    const p = this.projects.get(id);
    if (!p) return "";
    const others = p.archived ? [] : [...this.projects.values()].filter((x) => x !== p && !x.archived && x.title === p.title);
    if (!others.length || !p.root) return p.title;
    const above = (x: T3Project) => x.root.split(/[\\/]+/).filter(Boolean).slice(0, -1);
    for (let n = 1; n <= above(p).length; n++) {
      const place = above(p).slice(-n).join("/");
      if (others.every((x) => above(x).slice(-n).join("/") !== place)) return `${p.title} in ${place}`;
    }
    return `${p.title} in ${p.root}`;
  }

  projectNames(): string[] {
    return [...new Set([...this.projects.values()].filter((p) => !p.archived && p.title).map((p) => this.project(p.id)))];
  }

  /** The model, with its options, of the owner's latest session with this provider that it still has. */
  lastModel(p: T3Provider): ModelSelection | null {
    const own = [...this.threads.values()].filter((t) => t.topLevel && t.model.instanceId === p.instanceId && p.models.some((m) => m.slug === t.model.model));
    return own.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.model ?? null;
  }

  harnessNames(): string[] {
    return this.config.providers.filter((p) => p.ready).map((p) => this.harness(p.instanceId));
  }
}
