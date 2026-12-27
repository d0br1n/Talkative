// The computer's own settings on the phone, from protocol 3 on: which ones are in force, and changing them. The
// voice's are set here. Those of the agent side go over the link, because that may be another computer, which keeps
// them in a config of its own. One change at a time, from the check to the answer: two programs write that config.
import type { AgentToVoice, VoiceToAgent } from "../shared/link";
import { HARNESS_SWITCH } from "../shared/link";
import { SETUP_CHANGE, type Connection, type Engine, type FromPhone, type SetupNote, type ToPhone, type Way, type WayInfo } from "../shared/phone";
import { badField, type FieldSpec } from "../shared/validate";
import type { Relay } from "../relay";
import type { AgentPort } from "./conversation";
import type { PhonePort } from "./mouth";
import type { Engines, SpeechSwap } from "./speech-swap";

/** The first protocol that has them. */
const SINCE = 3;
/** The agent side answers at once, or once it is back from the restart it needed. */
export const AGENT_SETUP_MS = 20_000;
/** An agent side that is linked says what it has at once. After this long, it is an older one that will not. */
const AGENT_QUIET_MS = 2_000;

type Values = Omit<Extract<ToPhone, { t: "setup" }>, "t" | "id" | "error">;
type Change = Extract<FromPhone, { t: "setup" }>;

/** As the owner reads them. One that is not here is shown by its id. */
const NAMES: Record<string, string> = {
  "piper-kristin": "Kristin", "piper-medium": "Lessac (research only)", kokoro: "Kokoro",
  "moonshine-base": "Moonshine", "parakeet-tdt-0.6b": "Parakeet",
  "whisper-tiny.en": "Whisper tiny", "whisper-base.en": "Whisper base", "whisper-small.en": "Whisper small", "whisper-medium.en": "Whisper medium",
};
const nameOf = (id: string): string => NAMES[id] ?? id;

export const SAYS = {
  notFromPhone: "That can't be set from the phone. Nothing was changed.",
  notUnderstood: "This computer didn't understand that. Nothing was changed.",
  alone: "Unpairing can't be combined with other changes. Nothing was changed.",
  wayAlone: "Changing the connection can't be combined with other changes. Nothing was changed.",
  threeKeys: "A relay needs its address, its API key and its secret. Nothing was changed.",
  noVoice: "That voice isn't installed on this computer.",
  noSpeech: "That speech recognition isn't installed on this computer.",
  noAgent: "The agent side isn't connected.",
  oldAgent: "The agent side is an older version. Update it, and start it again.",
  agentSilent: "The agent side didn't answer. Look again in a moment.",
  connection: "The connection is changed on the computer.",
  openNetwork: "This network isn't encrypted, so the connection is changed on the computer.",
  unpair: "This version can't unpair from the phone.",
  failed: "That didn't work. The computer's log says why.",
} as const;

/** How the phone reaches this computer, and what it may change about that. */
export interface ConnectionPort {
  readonly kind: Connection;
  /** The ways it is not using. */
  ways?(): WayInfo[];
  /**
   * To another way; `relay` as the phone sent it. Until there is one, the phone is told that it cannot. It sends the
   * `move` itself, and resolves once the new way is in use, or with why the old one still is.
   */
  change?(id: string, to: Way, relay?: Relay): Promise<string | undefined>;
  /**
   * Forget the phone. Until there is one, the phone is told that it cannot. The answer goes out once this resolves:
   * it still has to reach the phone, so cut that off a moment later.
   */
  unpair?(): Promise<void>;
}

/** Tailscale gives out 100.64.0.0/10, and names under ts.net. */
export function connectionOf(bind: string): Connection {
  if (/^127\.|^localhost$|^\[?::1\]?$/.test(bind)) return "local";
  const [a, b] = bind.split(".").map(Number);
  return (a === 100 && b! >= 64 && b! < 128) || /\.ts\.net$|^\[?fd7a:115c:a1e0:/i.test(bind) ? "tailscale" : "network";
}

export interface SetupOptions {
  phone: PhonePort;
  agent: AgentPort;
  speech: Pick<SpeechSwap, "engines" | "installed" | "change">;
  /** Keep the choice of engines for the next start. */
  saveSpeech: (to: Partial<Engines>) => void;
  connection: ConnectionPort;
  version: () => { version: string; newer?: string };
  agentMs?: number;
  agentQuietMs?: number;
}

/** Something in it is not among these fields. */
const more = (o: unknown, spec: FieldSpec, also: string[] = []): boolean =>
  typeof o === "object" && Object.keys(o ?? {}).some((k) => !also.includes(k) && !Object.hasOwn(spec, k) && !Object.hasOwn(spec, `${k}?`));

export class SetupSettings {
  /** what the phone in the room has said it speaks; 0 until it has */
  private protocol = 0;
  private installed: { stt: string[]; tts: string[] } = { stt: [], tts: [] };
  /** what the agent side last said; null when that is not known */
  private agent: Extract<AgentToVoice, { t: "setup" }> | null = null;
  private linked = false;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  /** the change that the agent side has not answered. `restarts`: it goes away for it, and comes back */
  private asked: { id: string; restarts: boolean; done(error?: string): void } | null = null;
  private queue: Promise<void> = Promise.resolve();
  private told = "";

  constructor(private readonly o: SetupOptions) {}

  // ---- the phone ----

  /** A phone came into the room. It may be another one than the last, and what it understands is not known yet. */
  joined(): void {
    this.protocol = 0;
  }

  hello(protocol: number): void {
    this.protocol = protocol;
    if (protocol < SINCE) return;
    this.told = "";
    this.tell();
    // one may have been installed since
    void this.look().then(() => this.tell());
  }

  fromPhone(m: Change): void {
    if (this.protocol < SINCE) return;
    this.queue = this.queue
      .then(() => this.apply(m))
      .catch((e) => {
        console.error(`voice: a change from the phone failed: ${(e as Error).message}`);
        return SAYS.failed;
      })
      .then((error) => this.tell({ id: m.id, ...(error !== undefined && { error }) }));
  }

  // ---- the agent side ----

  /** The agent side is away because of a change made here. */
  get restarting(): boolean {
    return this.asked?.restarts ?? false;
  }

  agentLink(up: boolean): void {
    this.linked = up;
    this.agent = null;
    clearTimeout(this.quiet);
    if (up) this.quiet = setTimeout(() => this.tell(), this.o.agentQuietMs ?? AGENT_QUIET_MS);
    else if (!this.restarting) this.tell();
  }

  fromAgent(m: Extract<AgentToVoice, { t: "setup" }>): void {
    clearTimeout(this.quiet);
    this.agent = m;
    if (this.asked && m.id === this.asked.id) this.asked.done(m.error);
    else this.tell();
  }

  // ---- what is in force ----

  private values(): Values {
    const { tts, stt } = this.o.speech.engines;
    const offer = (ids: string[], now: string): Engine[] => (ids.includes(now) ? ids : [now, ...ids]).map((id) => ({ id, name: nameOf(id) }));
    const ways = this.mayMove ? this.o.connection.ways?.() : undefined;
    return {
      voice: tts, voices: offer(this.installed.tts, tts), speech: stt, speeches: offer(this.installed.stt, stt),
      ...(this.agent && { terminals: this.agent.terminals }), harnesses: this.agent?.harnesses ?? [],
      connection: this.o.connection.kind, ...(ways && { ways }), ...this.o.version(), notes: this.notes(),
    };
  }

  private notes(): SetupNote[] {
    const { agent } = this;
    const notes: SetupNote[] = [];
    if (!agent) notes.push({ what: "terminals", text: this.noAgent, locked: true });
    else if (agent.note) notes.push({ what: "terminals", text: agent.note, locked: agent.fixed ?? false });
    if (!this.mayMove) notes.push({ what: "connection", text: this.o.connection.change ? SAYS.openNetwork : SAYS.connection, locked: true });
    if (!this.o.connection.unpair) notes.push({ what: "unpair", text: SAYS.unpair, locked: true });
    return notes;
  }

  /** The keys of a relay, and the phone's own, only go where nobody on the way can read them. */
  private get mayMove(): boolean {
    return this.o.connection.change !== undefined && this.o.connection.kind !== "network";
  }

  private get noAgent(): string {
    return this.linked ? SAYS.oldAgent : SAYS.noAgent;
  }

  /** Tell the phone, when it does not know already. `answer`: to a change it asked for, which it always gets. */
  private tell(answer?: { id: string; error?: string }): void {
    if (this.protocol < SINCE) return;
    const values = this.values();
    const same = JSON.stringify(values);
    if (!answer && same === this.told) return;
    this.told = same;
    this.o.phone.send({ t: "setup", ...answer, ...values });
  }

  /** Which engines there are now. A speech worker that cannot say leaves it at the last answer. */
  async look(): Promise<void> {
    this.installed = await this.o.speech.installed().catch(() => this.installed);
  }

  // ---- a change ----

  /** Null when all of it may be done. Never repeats what the phone sent: a secret would end up in a log. */
  private async refuse(m: Change): Promise<string | null> {
    if (more(m, SETUP_CHANGE, ["t", "id"]) || (Array.isArray(m.harnesses) && m.harnesses.some((h) => more(h, HARNESS_SWITCH)))) {
      console.error("voice: refused a change from the phone that asks for more than it may set");
      return SAYS.notFromPhone;
    }
    if (badField(m, SETUP_CHANGE)) return SAYS.notUnderstood;
    if (m.unpair) {
      if (Object.keys(m).length > 3) return SAYS.alone;
      return this.o.connection.unpair ? null : SAYS.unpair;
    }
    const keys = [m.relayAddress, m.relayKey, m.relaySecret].filter((k) => k !== undefined).length;
    if (m.connection !== undefined || keys) {
      if (!this.mayMove) return this.o.connection.change ? SAYS.openNetwork : SAYS.connection;
      if (Object.keys(m).length > 3 + keys) return SAYS.wayAlone;
      if (keys && (keys < 3 || m.connection !== "relay")) return SAYS.threeKeys;
      return null;
    }
    const { tts, stt } = this.o.speech.engines;
    if (m.voice !== undefined || m.speech !== undefined) await this.look();
    if (m.voice !== undefined && m.voice !== tts && !this.installed.tts.includes(m.voice)) return SAYS.noVoice;
    if (m.speech !== undefined && m.speech !== stt && !this.installed.stt.includes(m.speech)) return SAYS.noSpeech;
    if ((m.terminals !== undefined || m.harnesses?.length) && !this.agent) return this.noAgent;
    return null;
  }

  /** Make the change. Gives why not, or why only in part. */
  private async apply(m: Change): Promise<string | undefined> {
    const why = await this.refuse(m);
    if (why) return why;
    if (m.unpair) {
      await this.o.connection.unpair!();
      return;
    }
    if (m.connection) {
      const { relayAddress: address, relayKey: apiKey, relaySecret: apiSecret } = m;
      return this.o.connection.change!(m.id, m.connection, address !== undefined ? { address, apiKey: apiKey!, apiSecret: apiSecret! } : undefined);
    }
    // first the one that can still say no. A message that changes nothing asks how things are: there too
    const { t: _, id: __, ...change } = m;
    if (m.terminals !== undefined || m.harnesses?.length || (this.agent && !Object.keys(change).length)) {
      const error = await this.askAgent({
        ...(m.terminals !== undefined && { terminals: m.terminals }), ...(m.harnesses?.length && { harnesses: m.harnesses.map(({ id, on }) => ({ id, on })) }),
      });
      if (error !== undefined) return error;
    }
    const now = this.o.speech.engines;
    const to: Partial<Engines> = {
      ...(m.voice !== undefined && m.voice !== now.tts && { tts: m.voice }), ...(m.speech !== undefined && m.speech !== now.stt && { stt: m.speech }),
    };
    return Object.keys(to).length ? await this.speak(to) : undefined;
  }

  private async speak(to: Partial<Engines>): Promise<string | undefined> {
    const names = Object.values(to).map(nameOf).join(" and ");
    const { tts, stt } = this.o.speech.engines;
    const old = [...(to.tts ? [tts] : []), ...(to.stt ? [stt] : [])].map(nameOf).join(" and ");
    let saving = false;
    try {
      await this.o.speech.change(to, () => {
        saving = true;
        this.o.saveSpeech(to);
      });
    } catch (e) {
      console.error(`voice: could not change to ${names}: ${(e as Error).message}`);
      return `${names} ${saving ? "couldn't be saved" : "didn't start"} on this computer, so it stays with ${old}. The computer's log says why.`;
    }
    console.log(`voice: changed to ${names}, from the phone`);
    return undefined;
  }

  private askAgent(change: Omit<Extract<VoiceToAgent, { t: "setup" }>, "t" | "id">): Promise<string | undefined> {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const done = (error?: string) => {
        clearTimeout(timer);
        this.asked = null;
        resolve(error);
      };
      const timer = setTimeout(() => done(this.linked ? SAYS.agentSilent : SAYS.noAgent), this.o.agentMs ?? AGENT_SETUP_MS);
      this.asked = { id, restarts: change.terminals !== undefined && change.terminals !== this.agent?.terminals, done };
      if (!this.o.agent.send({ t: "setup", id, ...change })) done(SAYS.noAgent);
    });
  }
}
