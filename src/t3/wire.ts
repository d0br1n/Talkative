// T3 Code's JSON (orchestration protocol 2) to our own types. T3 Code adds fields often and
// leaves some out, so every reader tolerates what is missing and ignores what it does not know.

/** `root`: its folder. */
export interface T3Project { id: string; title: string; root: string; model: ModelSelection | null; archived: boolean }

export interface ModelSelection { instanceId: string; model: string; options?: { id: string; value: unknown }[] }

export interface T3Thread {
  id: string;
  projectId: string;
  title: string;
  model: ModelSelection;
  /** T3 Code's runtime mode: `approval-required`, `auto-accept-edits`, `auto`, `full-access`, or one we do not know. */
  mode: string;
  /** The owner's own: not a subagent, a task handed over from a linked machine, or a workflow's step. */
  topLevel: boolean;
  archived: boolean;
  settled: boolean;
  snoozedAt: number;
  snoozedUntil: number;
  /** A run is preparing, starting, running or waiting. */
  live: boolean;
  /** The latest run's status, or `idle`. */
  status: string;
  latestRun: string;
  /** The owner stopped the latest run. */
  stopped: boolean;
  background: { id: string; label: string }[];
  subagents: number;
  /** The one request the shell names. Secrets and sign-ins are `onlyInT3`, and appear nowhere else. */
  pending: { id: string; kind: string; onlyInT3: boolean; at: number } | null;
  lastError: string;
  endedAt: number;
  /** It proposed a plan that nobody took up yet. */
  plan: boolean;
  updatedAt: number;
}

export interface T3Provider {
  instanceId: string;
  driver: string;
  name: string;
  ready: boolean;
  /** `isDefault`: T3 Code's own choice among them. Not every provider has one. */
  models: { slug: string; aliases: string[]; isDefault: boolean }[];
  /** The runtime modes it has; null when T3 Code does not limit them. */
  modes: string[] | null;
}

export interface T3Config {
  providers: T3Provider[];
  defaultModel: ModelSelection | null;
  /** Its `responseStreamingMode` is `turn`: no text leaves T3 Code before a turn is over. */
  holdsText: boolean;
}

export type ShellItem =
  | { kind: "snapshot"; projects: T3Project[]; threads: T3Thread[] }
  | { kind: "project"; project: T3Project }
  | { kind: "projectGone"; id: string }
  | { kind: "thread"; thread: T3Thread }
  | { kind: "threadGone"; id: string };

export interface T3Run { id: string; status: string; userMessageId: string }
export interface T3Message { id: string; role: string; runId: string; text: string; streaming: boolean }
export interface T3Item { id: string; runId: string; type: string; status: string; providerTurnId: string | null; raw: any }
export interface T3Request { id: string; kind: string; status: string; decision: string | null }
export interface T3Projection { runs: T3Run[]; messages: T3Message[]; items: T3Item[]; requests: T3Request[] }

export type ThreadItem =
  | { kind: "snapshot"; projection: T3Projection }
  | { kind: "run"; run: T3Run }
  | { kind: "message"; message: T3Message }
  | { kind: "item"; item: T3Item }
  | { kind: "request"; request: T3Request };

export const LIVE_RUN = new Set(["preparing", "starting", "running", "waiting"]);
export const ENDED_RUN = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);

const str = (v: unknown, or = ""): string => (typeof v === "string" ? v : or);
const time = (v: unknown): number => (typeof v === "string" ? Date.parse(v) || 0 : 0);
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

function toModel(w: any): ModelSelection | null {
  const instanceId = w?.instanceId ?? w?.provider;
  if (typeof instanceId !== "string" || typeof w?.model !== "string") return null;
  const options = list(w.options).filter((o) => typeof o?.id === "string");
  return { instanceId, model: w.model, ...(options.length ? { options } : {}) };
}

function toProject(w: any): T3Project {
  return { id: str(w?.id), title: str(w?.title), root: str(w?.workspaceRoot), model: toModel(w?.defaultModelSelection), archived: w?.archivedAt != null };
}

function toThread(w: any, archived: boolean): T3Thread {
  const p = w?.pendingRuntimeRequest;
  return {
    id: str(w?.id),
    projectId: str(w?.projectId),
    title: str(w?.title),
    model: toModel(w?.modelSelection) ?? { instanceId: str(w?.providerInstanceId), model: "" },
    mode: str(w?.runtimeMode),
    topLevel: w?.lineage?.relationshipToParent !== "subagent" && w?.delegatedFrom == null && w?.workflowRun == null,
    archived: archived || w?.archivedAt != null || w?.deletedAt != null,
    settled: w?.settledOverride === "settled",
    snoozedAt: time(w?.snoozedAt),
    snoozedUntil: time(w?.snoozedUntil),
    live: LIVE_RUN.has(w?.activityRunStatus) || LIVE_RUN.has(w?.status),
    status: str(w?.status, "idle"),
    latestRun: str(w?.latestRunId),
    stopped: w?.latestRunStopRequested === true,
    background: list(w?.pendingBackgroundTasks).map((t) => ({ id: str(t?.taskId), label: str(t?.description, "a background task") })),
    subagents: typeof w?.runningSubagentCount === "number" ? w.runningSubagentCount : 0,
    pending: p ? { id: str(p.id), kind: str(p.kind), onlyInT3: p.userOnly === true || p.kind === "auth_refresh", at: time(p.createdAt) } : null,
    lastError: str(w?.lastError),
    endedAt: time(w?.latestRunCompletedAt),
    plan: w?.hasActionableProposedPlan === true,
    updatedAt: time(w?.updatedAt),
  };
}

export function toConfig(w: any): T3Config {
  return {
    providers: list(w?.providers).map((p) => ({
      instanceId: str(p?.instanceId),
      driver: str(p?.driver),
      name: str(p?.displayName) || str(p?.instanceId),
      ready: p?.enabled !== false && p?.status === "ready",
      models: list(p?.models).map((m) => ({ slug: str(m?.slug), aliases: list(m?.aliases).filter((a) => typeof a === "string"), isDefault: m?.isDefault === true })),
      modes: Array.isArray(p?.supportedRuntimeModes) ? p.supportedRuntimeModes : null,
    })),
    defaultModel: toModel(w?.settings?.defaultModelSelection),
    holdsText: w?.settings?.responseStreamingMode === "turn",
  };
}

/** What a message of `subscribeServerConfig` changes in the answer to `server.getConfig`; null for what we do not use. */
export function configChange(w: any): { providers?: unknown[]; settings?: unknown } | null {
  // the first message, and later ones: it can be newer than the answer that came just before
  if (w?.type === "snapshot" && Array.isArray(w.config?.providers)) return { providers: w.config.providers, settings: w.config.settings };
  if (w?.type === "providerStatuses" && Array.isArray(w.payload?.providers)) return { providers: w.payload.providers };
  if (w?.type === "settingsUpdated" && w.payload?.settings) return { settings: w.payload.settings };
  return null;
}

/** Null for what we do not use. */
export function toShellItem(w: any): ShellItem | null {
  switch (w?.kind) {
    case "snapshot": {
      // one that names these roots only refreshes repository details and lists no threads
      if (w.resolvedRepositoryIdentityRoots !== undefined) return null;
      const s = w.snapshot ?? {};
      return {
        kind: "snapshot",
        projects: list(s.projects).map(toProject),
        threads: [...list(s.threads).map((t) => toThread(t, false)), ...list(s.archivedThreads).map((t) => toThread(t, true))],
      };
    }
    case "project.updated": return { kind: "project", project: toProject(w.project) };
    case "project.removed": return { kind: "projectGone", id: str(w.projectId) };
    case "thread.updated": return { kind: "thread", thread: toThread(w.thread, w.location === "archive") };
    // it moved between the lists: its own update says where it is now
    case "thread.removed": return w.location === "archive" ? null : { kind: "threadGone", id: str(w.threadId) };
    default: return null;
  }
}

const toRun = (w: any): T3Run => ({ id: str(w?.id), status: str(w?.status), userMessageId: str(w?.userMessageId) });
const toMessage = (w: any): T3Message => ({
  id: str(w?.id), role: str(w?.role), runId: str(w?.runId), text: str(w?.text), streaming: w?.streaming === true,
});
const toItem = (w: any): T3Item => ({
  id: str(w?.id), runId: str(w?.runId), type: str(w?.type), status: str(w?.status),
  providerTurnId: typeof w?.providerTurnId === "string" ? w.providerTurnId : null, raw: w ?? {},
});
const toRequest = (w: any): T3Request => ({
  id: str(w?.id), kind: str(w?.kind), status: str(w?.status), decision: typeof w?.decision === "string" ? w.decision : null,
});

export function toProjection(w: any): T3Projection {
  return {
    runs: list(w?.runs).map(toRun),
    messages: list(w?.messages).map(toMessage),
    items: list(w?.turnItems).map(toItem),
    requests: list(w?.runtimeRequests).map(toRequest),
  };
}

export function toThreadItem(w: any): ThreadItem | null {
  if (w?.kind === "snapshot") return { kind: "snapshot", projection: toProjection(w.projection ?? w.snapshot?.projection) };
  if (w?.kind !== "event") return null;
  const p = w.event?.payload;
  switch (w.event?.type) {
    case "run.created":
    case "run.updated": return { kind: "run", run: toRun(p) };
    case "message.updated": return { kind: "message", message: toMessage(p) };
    case "turn-item.updated": return { kind: "item", item: toItem(p) };
    case "runtime-request.updated": return { kind: "request", request: toRequest(p) };
    default: return null;
  }
}
