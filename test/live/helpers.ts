// A harness that does what a test says, with the real bridge over real HTTP to the real connector.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bridge, type Command, type Session } from "../../plugins/talkative/bridge/core";
import { openConnector } from "../../src/t3/setup";
import type { AgentToVoice } from "../../src/shared/link";
import { LiveClient } from "../../src/live/client";
import { LiveServer } from "../../src/live/server";
import { Connector, type Client, type ClientEvents, type Saved } from "../../src/t3/connector";
import { until } from "../agent/helpers";

export const cleanups: (() => void)[] = [];
export const cleanUp = (): void => { for (const c of cleanups.splice(0).reverse()) c(); };

export function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "talkative-live-"));
  const was = process.env.TALKATIVE_HOME;
  process.env.TALKATIVE_HOME = dir;
  cleanups.push(() => {
    if (was === undefined) delete process.env.TALKATIVE_HOME;
    else process.env.TALKATIVE_HOME = was;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

export function harness(path: string, session: Partial<Session> = {}) {
  const got: Command[] = [];
  const s: Session = { id: "live-claude-1", harness: "Claude", title: "fix the login", cwd: "/nowhere/shop", ...session };
  const bridge = new Bridge({
    hub: async () => { try { return readFileSync(path, "utf8"); } catch { return null; } },
    http: async (url, i) => {
      const r = await fetch(url, { method: i.method, headers: i.headers, ...(i.body === undefined ? {} : { body: i.body }), signal: AbortSignal.timeout(i.timeoutMs) });
      return { status: r.status, text: await r.text() };
    },
    sleep: (ms) => Bun.sleep(Math.min(ms, 15)),
    session: () => s,
    act: (c) => got.push(c),
  });
  cleanups.push(() => void bridge.stop());
  return { bridge, got, s, said: (text: string) => got.find((c) => c.t === "say" && c.text.startsWith(text)) as Extract<Command, { t: "say" }> | undefined };
}

export function agentSide(dir: string, o: { saved?: Saved; settleMs?: number; agentAskMs?: number; wrap?: (e: ClientEvents, live: (e: ClientEvents) => Client) => Client } = {}) {
  const out: AgentToVoice[] = [];
  const saves: Saved[] = [];
  let live!: LiveClient;
  let server!: LiveServer;
  const path = join(dir, "live.json");
  const make = (e: ClientEvents): Client => {
    live = new LiveClient({ ...e, settleMs: o.settleMs ?? 30, pickupMs: 400, agentAskMs: o.agentAskMs });
    server = new LiveServer({ port: 0, path, client: live });
    server.start();
    return live;
  };
  const c = new Connector({
    client: (e) => (o.wrap ? o.wrap(e, make) : make(e)), emit: (m) => out.push(m), mode: "auto-accept-edits",
    saved: o.saved ?? { focus: null, followed: [] }, save: (s) => saves.push(s), settleMs: 5, stopWaitMs: 5,
  });
  c.start();
  c.resend();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    server.stop();
    c.stop();
  };
  cleanups.push(stop);
  const last = <T extends AgentToVoice["t"]>(t: T) => out.filter((m) => m.t === t).at(-1) as Extract<AgentToVoice, { t: T }>;
  return {
    c, out, saves, path, stop, last, live: () => live, server: () => server,
    all: <T extends AgentToVoice["t"]>(t: T) => out.filter((m) => m.t === t) as Extract<AgentToVoice, { t: T }>[],
    text: (turnId: string) => out.flatMap((m) => (m.t === "delta" && m.turnId === turnId ? [m.text] : [])).join(""),
    ended: (turnId: string) => out.find((m) => m.t === "turnEnd" && m.turnId === turnId) as Extract<AgentToVoice, { t: "turnEnd" }> | undefined,
    /** The stop that the connector sends again by itself, after the owner has said more. */
    stopsAgain: async (id: string) => {
      const run = (await live.projection(id)).runs.find((r) => r.status === "running")!;
      await live.command({ type: "run.interrupt", threadId: id, runId: run.id });
    },
    listed: (id: string) => until(() => !!last("sessions")?.sessions.some((s) => s.id === id)),
    focused: async (id: string) => {
      await until(() => !!last("sessions")?.sessions.some((s) => s.id === id));
      c.focus(id);
      await until(() => last("sessions").focus === id);
      await Bun.sleep(5); // the snapshot
    },
  };
}
export { until };
