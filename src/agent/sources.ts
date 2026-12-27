import { isLive } from "../live/protocol";
import { NEW_TOKEN_TEXT, type Client, type ClientEvents } from "../t3/connector";
import { Directory } from "../t3/directory";
import type { T3Down } from "../t3/client";
import type { ShellItem, T3Config, ThreadItem } from "../t3/wire";

const LINE: Record<T3Down, string> = {
  unreachable: "I can't reach T3 Code.",
  refused: "T3 Code won't let me in.",
  unsupported: "This version of T3 Code isn't supported.",
};
const NONE: T3Config = { providers: [], defaultModel: null, holdsText: false };

/**
 * T3 Code's sessions and those in terminals, as one. T3 Code going away takes only its own with it: they stay
 * listed, and the connector asks `away` before it sends words to one.
 */
export class Sources implements Client {
  private readonly t3: Client;
  private readonly live: Client;
  /** what each of them has, to put one list together when either starts its own over */
  private readonly mine = { t3: new Directory(), live: new Directory() };
  private readonly configs = { t3: NONE, live: NONE };
  /** why T3 Code is out of reach; null when it is not, `starting` before it said either */
  private down: T3Down | "starting" | null = "starting";
  private liveUp = false;

  constructor(private readonly o: ClientEvents, make: { t3: (e: ClientEvents) => Client; live: (e: ClientEvents) => Client }) {
    const from = (which: "t3" | "live") => ({
      onConfig: (c: T3Config) => {
        this.configs[which] = c;
        this.config();
      },
      onShell: (item: ShellItem) => this.shell(which, item),
    });
    this.t3 = make.t3({
      ...from("t3"),
      onUp: () => {
        const was = this.down;
        this.down = null;
        if (was !== null && was !== "starting") this.o.onNotice?.("T3 Code is back.");
        // the live ones may need a moment longer to report after a restart
        if (this.liveUp) this.o.onUp();
      },
      onDown: (why, detail) => {
        if (this.down === why) return;
        this.down = why;
        console.error(`agent: ${detail}`);
        if (why === "refused") console.error(NEW_TOKEN_TEXT);
        this.o.onNotice?.(LINE[why]);
      },
    });
    this.live = make.live({
      ...from("live"),
      onUp: () => {
        this.liveUp = true;
        this.o.onUp();
      },
      onDown: () => {},
    });
  }

  start(): void {
    this.t3.start();
    this.live.start();
  }

  stop(): void {
    this.t3.stop();
    this.live.stop();
  }

  away(id?: string): string | null {
    if (id !== undefined && isLive(id)) return null;
    return this.down === null ? null : "T3 Code isn't connected";
  }

  watch(id: string, on: (item: ThreadItem) => void): () => void {
    return this.of(id).watch(id, on);
  }

  projection(id: string): ReturnType<Client["projection"]> {
    return this.of(id).projection(id);
  }

  command(...a: Parameters<Client["command"]>): Promise<void> {
    return this.of(String(a[0].threadId)).command(...a);
  }

  launch(...a: Parameters<Client["launch"]>): Promise<void> {
    return this.t3.launch(...a);
  }

  send(threadId: string, messageId: string, text: string): Promise<void> {
    return this.of(threadId).send(threadId, messageId, text);
  }

  refreshConfig(): Promise<void> {
    return this.t3.refreshConfig();
  }

  recheck(): Promise<void> {
    return this.t3.recheck();
  }

  private of(id: string): Client {
    return isLive(id) ? this.live : this.t3;
  }

  private config(): void {
    const { t3, live } = this.configs;
    this.o.onConfig({ ...t3, providers: [...t3.providers, ...live.providers] });
  }

  private shell(which: "t3" | "live", item: ShellItem): void {
    this.mine[which].apply(item);
    if (item.kind !== "snapshot") return this.o.onShell(item);
    const both = [this.mine.t3, this.mine.live];
    this.o.onShell({ kind: "snapshot", projects: both.flatMap((d) => [...d.projects.values()]), threads: both.flatMap((d) => [...d.threads.values()]) });
  }
}
