import { livePath, loadConfig, setHarnessesOff, setTerminals, t3StatePath, t3TokenPath, type Config } from "../config";
import { HARNESSES, harnessesHere, stepOf } from "../setup/harnesses";
import { system, type Sys } from "../setup/system";
import type { AgentToVoice, HarnessInfo, VoiceToAgent } from "../shared/link";
import { openConnector, type LiveSide } from "../t3/setup";
import { spawnClaude } from "./claude";
import { Coordinator } from "./coordinator";
import { connectAgent, LinkClient, type AgentHost } from "./link-client";

type Host = AgentHost & { start(): void; stop(): void };
type Setup = Extract<AgentToVoice, { t: "setup" }>;

const NOTHING_ELSE = "There is nothing else here for the phone to talk to: neither T3 Code nor Claude Code.";
const SAYS = {
  notSaved: "That couldn't be saved on the agent side's computer, so nothing was changed.",
  failed: "The agent side couldn't start that way, so nothing was changed. Its log says why.",
  off: "Sessions in terminals are off.",
  unknown: "That harness isn't on the agent side's computer.",
} as const;

export interface SideOptions {
  /** Neither the new way nor the old one starts any more: only a new process can help. */
  onBroken?: () => void;
  sys?: Pick<Sys, "home" | "which" | "exists">;
  backoff?: (n: number) => number;
}

/**
 * The agent side: what answers the voice, and the link to it. What the owner sets on the phone is saved in this
 * computer's config. Another kind of host takes the old one's place with a new link, which the voice takes for a
 * restart: it knows how to begin again with one.
 */
export class AgentSide {
  private host: Host | null = null;
  private link: LinkClient | null = null;
  private live: LiveSide | null = null;
  /** the last change that was asked for: a new link says how it went */
  private last: Pick<Setup, "id" | "error"> = {};
  private told = "";

  constructor(private config: Config, private readonly o: SideOptions = {}) {}

  start(): void {
    this.open(this.config);
  }

  stop(): void {
    try {
      this.link?.stop();
    } finally {
      this.host?.stop();
      this.host = this.link = this.live = null;
    }
  }

  private open(config: Config): void {
    const a = config.agent;
    const link: LinkClient = new LinkClient({
      url: a.voiceUrl, secret: config.linkSecret, onMessage: () => {}, backoff: this.o.backoff,
      onState: (s) => console.log(`agent: link ${s}`),
    });
    // a host that was stopped may still have a word to say: not to the link of the next one
    const emit = (m: AgentToVoice) => link.send(m);
    this.live = null;
    const host = a.t3 || a.live
      ? openConnector({ t3: a.t3, live: a.live }, {
          tokenPath: t3TokenPath(), statePath: t3StatePath(), livePath: livePath(), emit,
          onLive: (side) => (this.live = side), onOpen: () => this.tell(),
        })
      : coordinator(config, emit);
    this.host = host;
    this.link = link;
    this.config = config;
    connectAgent(host, link, (m) => this.ask(m));
    link.onWelcome(() => this.tell(true));
    host.start();
    link.start();
    const on = [...(a.t3 ? [`T3 Code at ${a.t3.url}`] : []), ...(a.live ? ["the sessions in terminals"] : [])];
    console.log(`agent: started ${on.length ? `on ${on.join(" and ")}` : `in ${a.project}`}, dialling ${a.voiceUrl}`);
  }

  // ---- what the owner can set on the phone ----

  private ask(m: Extract<VoiceToAgent, { t: "setup" }>): void {
    const error = this.change(m);
    this.last = { id: m.id, ...(error !== undefined && { error }) };
    this.tell(true); // lost when the link is a new one, which begins with it
  }

  /** Check, save, apply. Gives why not: then all is as it was. */
  private change({ terminals, harnesses = [] }: Extract<VoiceToAgent, { t: "setup" }>): string | undefined {
    const was = this.config.agent.live;
    const on = terminals ?? !!was;
    if (harnesses.length && !on) return SAYS.off;
    const here = this.here(was?.off);
    if (harnesses.some((h) => !here.some(({ id }) => id === h.id))) return SAYS.unknown;
    if (!on && !this.elsewhere) return NOTHING_ELSE;

    const undo = () => {
      try {
        setTerminals(!!was);
        if (was) setHarnessesOff(was.off ?? []);
      } catch (e) {
        console.error(`agent: could not put the old settings back: ${(e as Error).message}`);
      }
    };
    let next: Config;
    try {
      if (on !== !!was) setTerminals(on);
      if (harnesses.length) {
        const off = new Set(loadConfig().agent.live!.off);
        for (const h of harnesses) off[h.on ? "delete" : "add"](h.id);
        setHarnessesOff([...off]);
      }
      next = loadConfig();
    } catch (e) {
      console.error(`agent: could not save a change from the phone: ${(e as Error).message}`);
      undo();
      return SAYS.notSaved;
    }
    if (on === !!was) {
      this.config.agent.live = next.agent.live;
      if (harnesses.length) this.live?.leaveOut(next.agent.live?.off ?? []);
      return undefined;
    }
    const before = this.config;
    this.stop();
    try {
      this.open(next);
      return undefined;
    } catch (e) {
      console.error(`agent: could not start with sessions in terminals ${on ? "on" : "off"}: ${(e as Error).message}`);
      undo();
    }
    try {
      this.stop();
      this.open(before);
    } catch (e) {
      console.error(`agent: could not go back either: ${(e as Error).message}`);
      this.o.onBroken?.();
    }
    return SAYS.failed;
  }

  /** There is something to talk to without the sessions in terminals. */
  private get elsewhere(): boolean {
    return !!this.config.agent.t3 || this.sys.which(process.env.TALKATIVE_CLAUDE ?? "claude") !== null;
  }

  private get sys(): Pick<Sys, "home" | "which" | "exists"> {
    return this.o.sys ?? system;
  }

  /** The harnesses on this computer, in an order that stays when their sessions come and go. */
  private here(off: readonly string[] = []): { id: string; name: string; step?: string }[] {
    const here: { id: string; name: string; step?: string }[] = harnessesHere(this.sys).map((h) => ({ id: h.id, name: h.name, step: stepOf(h) }));
    // one that reports is here, whatever this program finds of it. So is one that was turned off, or it would stay so
    const more = [...(this.live?.open() ?? []), ...off.map((id) => ({ id, name: HARNESSES.find((h) => h.id === id)?.name ?? id }))];
    for (const h of more.sort((a, b) => a.id.localeCompare(b.id))) if (!here.some(({ id }) => id === h.id)) here.push(h);
    return here;
  }

  private harnesses(): HarnessInfo[] {
    if (!this.live) return [];
    const off = new Set(this.config.agent.live?.off);
    const open = this.live.open();
    return this.here([...off]).map(({ id, name, step }) => {
      const on = !off.has(id);
      const sessions = on ? open.filter((s) => s.id === id).length : 0;
      const missing = this.live!.unknown(id) ? "This version of it can't be linked." : step;
      return { id, name, on, sessions, ...(on && !sessions && missing !== undefined && { step: missing }) };
    });
  }

  private state(): Setup {
    const { t3, live, project } = this.config.agent;
    const own = `a Claude of its own, in ${project}`;
    return {
      t: "setup", terminals: !!live, harnesses: this.harnesses(),
      ...(!this.elsewhere && live ? { note: NOTHING_ELSE, fixed: true } : t3 ? {} : { note: live ? `When these are off, the phone talks to ${own}.` : `The phone talks to ${own}. That ends when these are on.` }),
      ...this.last,
    };
  }

  private tell(force = false): void {
    const m = this.state();
    const same = JSON.stringify(m);
    if (!force && same === this.told) return;
    this.told = same;
    this.link?.send(m);
  }
}

function coordinator({ agent: a }: Config, emit: (m: AgentToVoice) => void): Host {
  const timeout = process.env.TALKATIVE_APPROVAL_TIMEOUT_MS;
  const approvalTimeoutMs = timeout !== undefined && /^\d+$/.test(timeout) ? Number(timeout) : undefined;
  return new Coordinator({ spawn: spawnClaude, cwd: a.project, model: a.model, effort: a.effort, emit, approvalTimeoutMs, turnPrefix: `agent-${crypto.randomUUID().slice(0, 8)}` });
}
