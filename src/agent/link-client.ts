import { decodeVoiceToAgent, encodeLink, LINK_VERSION, type AgentToVoice, type Effort, type ModeChoice, type Verbosity, type VoiceToAgent } from "../shared/link";

/** What answers the voice: the Claude coordinator, or the T3 Code connector. */
export interface AgentHost {
  /** `session` and `question`: who the words were meant for, and what they answer; hosts without sessions ignore them. */
  turn(turnId: string, text: string, v: Verbosity, session?: string, question?: string): void;
  interrupt(): void;
  newConversation(): void;
  /** `mode`: only with sessions. */
  settings(model?: string, effort?: Effort, mode?: ModeChoice): void;
  decide(id: string, allow: boolean): void;
  /** Only with sessions. */
  focus?(id: string): void;
  newSession?(id: string, project?: string, harness?: string): void;
  /** Look which harnesses are ready. */
  harnesses?(): void;
  /** The voice has this whole (see `got` on the link). */
  got?(what: string): void;
  /** The voice is gone: what is said now reaches nobody. `resend` ends it. */
  linkDown?(): void;
  /** What a voice that just connected needs: it may have restarted and know nothing. */
  resend(): AgentToVoice[];
}

const REPLACED = 4003;
/** Why the voice refused the link, by close code: logged once per failure streak. */
const REFUSED: Record<number, string> = {
  4001: "wrong link secret (4001): copy linkSecret from the voice host's config.json",
  4002: `link version mismatch (4002): this agent speaks version ${LINK_VERSION}`,
};
/** With nothing heard for `silenceMs`, not even the answer to a ping, the connection is dead: it can go without a close. */
const TIMES = { pingMs: 15_000, silenceMs: 45_000 };
const BUFFER_CAP = 100;
const BUFFERED: ReadonlySet<AgentToVoice["t"]> = new Set(["turnEnd", "job", "agent", "approvalDone", "notice"]);
/** Of those, the ones that can be about a session: a voice that restarted needs the list first. */
const AFTER_WELCOME: ReadonlySet<AgentToVoice["t"]> = new Set(["notice"]);

/** 0.5 s, doubling, capped at 10 s. `n` counts failed attempts since the last welcome, from 0. */
export const defaultBackoff = (n: number): number => Math.min(10_000, 500 * 2 ** n);

/** Agent-side end of the link: dials out, authenticates, reconnects forever. */
export class LinkClient {
  private ws: WebSocket | null = null;
  private up = false;
  private running = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pinger: ReturnType<typeof setInterval> | undefined;
  private buf: AgentToVoice[] = [];
  private welcomeCbs: (() => void)[] = [];
  private downCbs: (() => void)[] = [];
  private msgCb: (m: VoiceToAgent) => void;
  private readonly backoff: (n: number) => number;
  /** refusals already logged since the last welcome */
  private readonly refused = new Set<number>();

  constructor(
    private readonly o: {
      url: string;
      secret: string;
      onMessage: (m: VoiceToAgent) => void;
      onState: (s: "up" | "down") => void;
      backoff?: (n: number) => number;
      times?: typeof TIMES;
    },
  ) {
    this.msgCb = o.onMessage;
    this.backoff = o.backoff ?? defaultBackoff;
  }

  onMessage(cb: (m: VoiceToAgent) => void): void {
    this.msgCb = cb;
  }

  onWelcome(cb: () => void): void {
    this.welcomeCbs.push(cb);
  }

  onDown(cb: () => void): void {
    this.downCbs.push(cb);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    clearInterval(this.pinger);
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch {}
    this.goDown();
  }

  private goDown(): void {
    if (!this.up) return;
    this.up = false;
    this.o.onState("down");
    for (const cb of this.downCbs) cb();
  }

  send(m: AgentToVoice): void {
    if (this.up && this.ws) {
      this.ws.send(encodeLink(m));
      return;
    }
    if (!BUFFERED.has(m.t)) return;
    this.buf.push(m);
    if (this.buf.length > BUFFER_CAP) this.buf.shift();
  }

  private connect(): void {
    if (!this.running) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.o.url);
    } catch {
      return this.lost(null, 0);
    }
    this.ws = ws;
    this.watch(ws);
    ws.onopen = () => ws.send(encodeLink({ t: "hello", version: LINK_VERSION, secret: this.o.secret }));
    ws.onmessage = (ev) => {
      if (this.ws !== ws || typeof ev.data !== "string") return;
      let m: VoiceToAgent;
      try { m = decodeVoiceToAgent(ev.data); } catch { return; }
      if (m.t === "welcome") return this.up ? undefined : this.welcomed();
      if (this.up) this.msgCb(m);
    };
    ws.onerror = () => {};
    ws.onclose = (ev) => this.lost(ws, ev.code);
  }

  /** Give this connection up when it goes silent, also before it is open. */
  private watch(ws: WebSocket): void {
    const { pingMs, silenceMs } = this.o.times ?? TIMES;
    const bun = ws as WebSocket & { ping(): void; terminate(): void };
    let heardAt = performance.now();
    const heard = () => void (heardAt = performance.now());
    ws.addEventListener("message", heard);
    ws.addEventListener("pong", heard);
    this.pinger = setInterval(() => {
      if (performance.now() - heardAt > silenceMs) {
        bun.terminate();
        this.lost(ws, 0);
      } else if (ws.readyState === WebSocket.OPEN) bun.ping();
    }, pingMs);
    (this.pinger as any).unref?.();
  }

  private welcomed(): void {
    this.attempt = 0;
    this.refused.clear();
    this.up = true;
    this.o.onState("up");
    const queued = this.buf;
    this.buf = [];
    for (const m of queued) if (!AFTER_WELCOME.has(m.t)) this.send(m);
    for (const cb of this.welcomeCbs) cb();
    for (const m of queued) if (AFTER_WELCOME.has(m.t)) this.send(m);
  }

  private lost(ws: WebSocket | null, code: number): void {
    if (ws && this.ws !== ws) return;
    clearInterval(this.pinger);
    this.ws = null;
    this.goDown();
    if (!this.running) return;
    if (REFUSED[code] && !this.refused.has(code)) {
      this.refused.add(code);
      console.error(`agent: the voice refused the link: ${REFUSED[code]}; still retrying`);
    }
    if (code === REPLACED) {
      this.running = false;
      console.error("replaced by a newer agent; not reconnecting");
      return;
    }
    const delay = this.backoff(this.attempt++);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }
}

/** Route voice messages to the agent host; on every welcome, bring the voice up to date. `onSetup`: what is no host's business. */
export function connectAgent(host: AgentHost, client: LinkClient, onSetup: (m: Extract<VoiceToAgent, { t: "setup" }>) => void = () => {}): void {
  client.onMessage((m) => {
    switch (m.t) {
      case "turn": return host.turn(m.turnId, m.text, m.verbosity, m.session, m.question);
      case "interrupt": return host.interrupt();
      case "newConversation": return host.newConversation();
      case "settings":
        host.settings(m.model, m.effort, m.mode);
        if (m.id !== undefined) client.send({ t: "got", turnId: m.id });
        return;
      case "decide": return host.decide(m.id, m.allow);
      case "focus": return host.focus?.(m.id);
      case "got": return host.got?.(m.what);
      case "newSession": return host.newSession?.(m.id, m.project, m.harness);
      case "harnesses": return host.harnesses?.();
      case "setup": return onSetup(m);
    }
  });
  client.onDown(() => host.linkDown?.());
  client.onWelcome(() => {
    for (const m of host.resend()) client.send(m);
  });
}
