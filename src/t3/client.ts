import { openRpc, RpcError, RpcLostError, type Rpc, type RpcTimes } from "./rpc";
import { configChange, toConfig, toProjection, toShellItem, toThreadItem, type ModelSelection, type ShellItem, type T3Config, type T3Projection, type ThreadItem } from "./wire";

export const T3_PROTOCOL = 2;
/** The releases the live check passed on. Others are used with one warning. */
export const TESTED_VERSIONS = ["0.1.17"];

/** Why there is no connection. `unreachable` is retried quickly, the others in case the owner fixes them. */
export type T3Down = "unreachable" | "refused" | "unsupported";

export class T3DownError extends Error {
  constructor(readonly why: T3Down, message: string) {
    super(message);
  }
}

const isTailscale = (host: string): boolean => {
  const v4 = /^100\.(\d+)\.\d+\.\d+$/.exec(host);
  if (v4) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127;
  return host.endsWith(".ts.net") || host.startsWith("[fd7a:115c:a1e0:");
};

/** The token runs agents as the owner, so it only goes to this machine, the tailnet, or over TLS. Returns the origin. */
export function checkUrl(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error(`not a URL: ${url}`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("the T3 Code URL must start with http:// or https://");
  if (u.username || u.password) throw new Error("the T3 Code URL must not hold a password");
  const local = u.hostname === "localhost" || u.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(u.hostname);
  if (u.protocol === "http:" && !local && !isTailscale(u.hostname)) {
    throw new Error("refusing to send the T3 Code token over plain http to another network: use loopback, a Tailscale address or https");
  }
  return u.origin;
}

async function http(url: string, path: string, init: RequestInit = {}): Promise<any> {
  let r: Response;
  try {
    // a redirect could carry the token to another host
    r = await fetch(url + path, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new T3DownError("unreachable", `T3 Code does not answer at ${url}`);
  }
  if (r.status === 401 || r.status === 403) throw new T3DownError("refused", "T3 Code refused the token: it expired, was revoked, or lacks a scope");
  if (!r.ok) throw new T3DownError("unreachable", `T3 Code answered ${r.status} on ${path}`);
  try { return await r.json(); } catch { throw new T3DownError("unreachable", `T3 Code sent no JSON on ${path}`); }
}

/** Bun sends even loopback requests, with the token, to a proxy named in the environment. */
function bypassProxy(url: string): void {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  for (const name of ["NO_PROXY", "no_proxy"]) {
    const now = process.env[name] ?? "";
    if (now !== "*" && !now.split(",").includes(host)) process.env[name] = now ? `${now},${host}` : host;
  }
}

/** Check the version, get a ticket, open the socket. */
export async function connectT3(url: string, token: string, times?: Partial<RpcTimes>): Promise<{ rpc: Rpc; version: string }> {
  if (url.startsWith("http:")) bypassProxy(url);
  const env = await http(url, "/.well-known/t3/environment");
  if (env?.orchestrationProtocolVersion !== T3_PROTOCOL) {
    throw new T3DownError("unsupported", `T3 Code ${env?.serverVersion ?? "?"} speaks protocol ${env?.orchestrationProtocolVersion ?? "?"}; this needs ${T3_PROTOCOL}`);
  }
  const t = await http(url, "/api/auth/websocket-ticket/rpc", { method: "POST", headers: { authorization: `Bearer ${token}` } });
  if (typeof t?.ticket !== "string") throw new T3DownError("refused", "T3 Code gave no socket ticket");
  const ws = `${url.replace(/^http/, "ws")}/ws?wsTicket=${encodeURIComponent(t.ticket)}&orchestrationProtocol=${T3_PROTOCOL}`;
  try {
    return { rpc: await openRpc(ws, times), version: String(env.serverVersion ?? "?") };
  } catch (e) {
    throw new T3DownError("unreachable", (e as Error).message);
  }
}

export interface T3ClientOptions {
  url: string;
  /** Read for every connection, so a new token needs no restart. It throws when there is none. */
  token: () => string;
  /** Up: the config and a fresh shell snapshot came first. */
  onUp(): void;
  onDown(why: T3Down, detail: string): void;
  onConfig(c: T3Config): void;
  onShell(item: ShellItem): void;
  backoff?: (n: number) => number;
  times?: Partial<RpcTimes>;
}

/** 0.5 s, doubling, capped at 10 s. */
const defaultBackoff = (n: number): number => Math.min(10_000, 500 * 2 ** Math.min(n, 10));

interface Watch { id: string; on: (item: ThreadItem) => void; cancel: (() => void) | null }

/** One T3 Code server: connects, reconnects forever, and follows its shell and the watched threads. */
export class T3Client {
  private rpc: Rpc | null = null;
  private up = false;
  private running = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly watches = new Set<Watch>();
  private readonly waiting = new Set<() => void>();
  private warned = false;
  private rechecking = false;
  /** the config as T3 Code sent it: what it sends on a change is only a part of it */
  private config: { providers?: unknown; settings?: unknown } = {};
  /** how often it changed */
  private told = 0;

  constructor(private readonly o: T3ClientOptions) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const rpc = this.rpc;
    this.rpc = null;
    this.up = false;
    rpc?.close();
    for (const w of [...this.waiting]) w();
  }

  /** Follow a thread. Every connection starts it over with a fresh snapshot. */
  watch(id: string, on: (item: ThreadItem) => void): () => void {
    const w: Watch = { id, on, cancel: null };
    this.watches.add(w);
    if (this.up) this.follow(w);
    return () => {
      this.watches.delete(w);
      w.cancel?.();
      w.cancel = null;
    };
  }

  async projection(threadId: string): Promise<T3Projection> {
    if (!this.rpc) throw new RpcLostError("not connected to T3 Code");
    return toProjection(await this.rpc.request("orchestration.getThreadProjection", { threadId }));
  }

  /** Read the providers again, for a T3 Code that does not tell of a change. */
  async refreshConfig(): Promise<void> {
    if (!this.rpc) return;
    const { told } = this;
    const config = await this.rpc.request("server.getConfig", {});
    // T3 Code can take seconds for the answer, and what it told meanwhile is newer
    if (told === this.told) this.configured(config);
  }

  /**
   * Have T3 Code look which of its agents are ready. By itself it does so only now and then, so one that was just
   * installed could stay unknown. It starts each of them for that, which takes seconds: what it finds is told as a change.
   */
  async recheck(): Promise<void> {
    if (!this.rpc || this.rechecking) return;
    this.rechecking = true;
    try {
      const change = configChange({ type: "providerStatuses", payload: await this.rpc.request("server.refreshProviders", {}) });
      if (change) this.configured(change);
    } catch {
      // it takes longer than an answer may, or does not know how: the list stays as it is until T3 Code tells
    } finally {
      this.rechecking = false;
    }
  }

  private configured(c: { providers?: unknown; settings?: unknown } | undefined): void {
    this.told++;
    this.config = { providers: c?.providers ?? this.config.providers, settings: c?.settings ?? this.config.settings };
    this.o.onConfig(toConfig(this.config));
  }

  /**
   * Changes something. T3 Code runs a command id once, so one whose answer was lost is sent again after the reconnect.
   * `again`: what the owner may have changed since the first try; it throws when they took the command back.
   */
  async command(command: Record<string, unknown>, tag = "orchestration.dispatchCommand", again?: () => Record<string, unknown>): Promise<void> {
    const payload = { commandId: crypto.randomUUID(), ...command };
    try {
      if (!this.rpc) throw new RpcLostError("not connected to T3 Code");
      await this.rpc.request(tag, payload);
    } catch (e) {
      if (!(e instanceof RpcLostError) || !(await this.untilUp(5000)) || !this.rpc) throw e;
      await this.rpc.request(tag, { ...payload, ...again?.() });
    }
  }

  launch(o: { threadId: string; messageId: string; projectId: string; title: string; model: ModelSelection; mode: string; text: string }, modeNow: () => string): Promise<void> {
    return this.command({
      threadId: o.threadId, creationSource: "web", projectId: o.projectId, title: o.title, generateTitle: true,
      modelSelection: o.model, runtimeMode: o.mode, interactionMode: "default", workspaceStrategy: { type: "root" },
      initialMessage: { messageId: o.messageId, text: o.text, attachments: [] },
    }, "orchestration.launchThread", () => ({ runtimeMode: modeNow() }));
  }

  /** `auto` steers a working agent, starts an idle one, and queues in the gaps where a steer would be refused. */
  send(threadId: string, messageId: string, text: string): Promise<void> {
    return this.command({
      type: "message.dispatch", threadId, messageId, text, attachments: [], createdBy: "user", creationSource: "web",
      dispatchMode: { type: "start_immediately" }, deliveryIntent: "auto",
    });
  }

  private untilUp(ms: number): Promise<boolean> {
    if (this.up || !this.running) return Promise.resolve(this.up);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(done);
        resolve(this.up);
      };
      const timer = setTimeout(done, ms);
      this.waiting.add(done);
    });
  }

  private async connect(): Promise<void> {
    let rpc: Rpc;
    try {
      let token: string;
      try { token = this.o.token(); } catch (e) { throw new T3DownError("refused", (e as Error).message); }
      const c = await connectT3(this.o.url, token, this.o.times);
      rpc = c.rpc;
      if (!this.running) return rpc.close();
      if (!TESTED_VERSIONS.includes(c.version) && !this.warned) {
        this.warned = true;
        console.error(`agent: T3 Code ${c.version} is not a version this was tested with (${TESTED_VERSIONS.join(", ")}); going on`);
      }
    } catch (e) {
      const down = e instanceof T3DownError ? e : new T3DownError("unreachable", (e as Error).message);
      return this.lost(null, down.why, down.message);
    }
    this.rpc = rpc;
    rpc.onClose(() => this.lost(rpc, "unreachable", "the connection to T3 Code closed"));
    try {
      this.configured(await rpc.request("server.getConfig", {}));
    } catch (e) {
      if (e instanceof RpcError) this.lost(rpc, "refused", `T3 Code: ${e.message}`);
      return rpc.close();
    }
    if (this.rpc !== rpc) return;
    // an agent that is installed, signed in or switched on later can be chosen at once
    rpc.stream("subscribeServerConfig", {}, {
      value: (v) => {
        const change = this.rpc === rpc ? configChange(v) : null;
        if (change) this.configured(change);
      },
      end: (e) => {
        if (e instanceof RpcError) console.error(`agent: T3 Code won't tell when its agents change: ${e.message}`);
      },
    });
    rpc.stream("orchestration.subscribeShell", {}, {
      value: (v) => {
        const item = this.rpc === rpc ? toShellItem(v) : null;
        if (!item) return;
        this.o.onShell(item);
        if (item.kind === "snapshot" && !this.up) this.ready();
      },
      end: (e) => {
        if (this.rpc !== rpc) return;
        if (e instanceof RpcError) this.lost(rpc, "refused", `T3 Code: ${e.message}`);
        rpc.close();
      },
    });
  }

  private ready(): void {
    this.up = true;
    this.attempt = 0;
    this.o.onUp();
    for (const w of this.watches) if (!w.cancel) this.follow(w);
    for (const w of [...this.waiting]) w();
  }

  private follow(w: Watch): void {
    const rpc = this.rpc;
    if (!rpc) return;
    // the stream may end before `stream` returns, so the cancel is set first
    w.cancel = () => {};
    const cancel = rpc.stream("orchestration.subscribeThread", { threadId: w.id, eventLogId: "" }, {
      value: (v) => {
        const item = this.watches.has(w) ? toThreadItem(v) : null;
        if (item) w.on(item);
      },
      end: (e) => {
        w.cancel = null;
        if (!this.watches.has(w) || this.rpc !== rpc || !this.up) return;
        if (e instanceof RpcError) console.error(`agent: lost a session's stream: ${e.message}`);
        setTimeout(() => {
          if (this.watches.has(w) && this.rpc === rpc && this.up && !w.cancel) this.follow(w);
        }, 1000);
      },
    });
    if (w.cancel) w.cancel = cancel;
  }

  /** `rpc` is the connection that ended, null when none opened. */
  private lost(rpc: Rpc | null, why: T3Down, detail: string): void {
    if (!this.running || this.rpc !== rpc) return;
    this.rpc = null;
    this.up = false;
    for (const w of this.watches) w.cancel = null;
    this.o.onDown(why, detail);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.running) void this.connect();
    }, (this.o.backoff ?? defaultBackoff)(this.attempt++));
  }
}
