// OpenCode 2, in its terminal: links the sessions that are open in it to Talkative, and adds /talkative-qr.
// The terminal and not OpenCode's server: one server runs behind all terminals, goes on without them, and also
// works for `opencode run` and other programs. A session is linked when somebody sits at it.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { home, http, hub, sleep } from "../bridge/node";
import { OpenSession, type Client, type Form, type Happening, type Now, type Permission } from "./session";

interface Info { title?: string; outcome?: Now["outcome"]; model?: { id: string }; location: { directory: string } }
interface Job { id: string; title?: string; command?: string; description?: string; kind: string }

/** The part of OpenCode's terminal API that is used here. */
export interface Context {
  client: Client;
  /** gone before the plugins are told that OpenCode ends */
  renderer: { isDestroyed: boolean };
  data: {
    listen(on: (e: { details: Happening }) => void): () => void;
    session: {
      get(id: string): Info | undefined;
      root(id: string): string;
      family(id: string): string[];
      status(id: string): "idle" | "running";
      message: { list(id: string): Now["messages"] };
      permission: { list(id: string): Permission[] | undefined };
      form: { list(id: string): Form[] | undefined };
    };
    job: { list(id: string): Job[] };
  };
  keymap: { layer(make: () => object): void };
  ui: {
    dialog: { show(render: () => unknown): void; set(o: { size: "medium" | "large"; centered: boolean }): void; alert(o: { title: string; message: string }): Promise<void> };
    router: { current(): { type: string; sessionID?: string } };
    tabs: { enabled(): boolean; list(): readonly { sessionID: string }[] };
  };
}

const LOOK_MS = 500;
/** OpenCode's terminal reads a session after it has opened it, or has found its server again. */
const SETTLE_MS = 1_500;
/** OpenCode ends and begins its plugins when its server has restarted, or when they have changed. That takes a few seconds. */
const RELOAD_MS = 15_000;
/** A claim is renewed with every request, at least every 25 seconds. */
const CLAIM_MS = 60_000;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Two terminals can show the same session: one of them links it, and another takes over when that one is gone. */
export class Claim {
  private readonly path: string;

  constructor(id: string, private readonly pid = process.pid) {
    this.path = join(home(), "open", id);
  }

  take(): boolean {
    try {
      const pid = Number(readFileSync(this.path, "utf8"));
      if (pid === this.pid) return true;
      if (alive(pid) && Date.now() - statSync(this.path).mtimeMs < CLAIM_MS) {
        if (this.next() !== this.pid) writeFileSync(`${this.path}.next`, String(this.pid), { mode: 0o600 });
        return false;
      }
      unlinkSync(this.path);
    } catch {} // nobody has it
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      writeFileSync(this.path, String(this.pid), { flag: "wx", mode: 0o600 });
      this.leaveLine();
      return true;
    } catch {
      return false;
    }
  }

  /** The terminal that takes over as soon as this one lets go. */
  private next(): number {
    try { return Number(readFileSync(`${this.path}.next`, "utf8")); } catch { return 0; }
  }

  private leaveLine(): void {
    try { if (this.next() === this.pid) unlinkSync(`${this.path}.next`); } catch {}
  }

  renew(): void {
    try { utimesSync(this.path, new Date(), new Date()); } catch {}
  }

  /** True when another terminal goes on with it. */
  drop(): boolean {
    this.leaveLine();
    try {
      if (Number(readFileSync(this.path, "utf8")) !== this.pid) return false;
      unlinkSync(this.path);
    } catch {
      return false;
    }
    const next = this.next();
    return next > 0 && alive(next);
  }
}

/** Links what is open in this terminal, for as long as it is. */
export class Links {
  private readonly open = new Map<string, { session: OpenSession; claim: Claim }>();
  /** The strip of tabs is shared by all terminals in a folder: those that were shown in this one are its own. */
  private shown = new Set<string>();
  private c!: Context;
  private deaf = () => {};
  private timer: ReturnType<typeof setInterval> | undefined;
  private ending: ReturnType<typeof setTimeout> | undefined;

  /** OpenCode begins this plugin, perhaps again: what is linked stays so. */
  begin(c: Context): void {
    this.c = c;
    clearTimeout(this.ending);
    this.deaf = c.data.listen(({ details }) => safely(() => this.hear(details)));
    this.timer = setInterval(() => safely(() => this.look()), LOOK_MS);
    safely(() => this.look());
    for (const id of this.open.keys()) this.settle(id);
  }

  /** OpenCode ends this plugin: with itself, or because its server has restarted or its plugins have changed. */
  async end(): Promise<void> {
    clearInterval(this.timer);
    this.deaf();
    if (this.c.renderer.isDestroyed) await this.close();
    else this.ending = setTimeout(() => void this.close(), RELOAD_MS);
  }

  async close(): Promise<void> {
    clearTimeout(this.ending);
    const all = [...this.open.values()];
    this.open.clear();
    await Promise.all(all.map((o) => o.session.close(o.claim.drop())));
  }

  private look(): void {
    const { data, ui } = this.c;
    const at = ui.router.current();
    const here = at.type === "session" && at.sessionID ? data.session.root(at.sessionID) : undefined;
    const tabs = new Set(ui.tabs.enabled() ? ui.tabs.list().map((t) => t.sessionID) : []);
    // a page of a plugin lies over the session it was opened from
    this.shown = new Set([...this.shown].filter((id) => tabs.has(id) || (at.type === "plugin" && this.open.has(id))));
    if (here) this.shown.add(here);
    for (const [id, o] of [...this.open]) {
      if (this.shown.has(id)) continue;
      this.open.delete(id);
      void o.session.close(o.claim.drop());
    }
    for (const id of this.shown) {
      // until it is known, it may turn out to be a subagent's
      const info = data.session.get(id);
      if (!info) continue;
      const is = { title: info.title, model: info.model?.id, cwd: info.location.directory };
      const known = this.open.get(id);
      if (known) known.session.is(is);
      else this.link(id, { ...is, title: info.title ?? "" });
    }
  }

  private link(id: string, is: { title: string; model?: string; cwd: string }): void {
    const claim = new Claim(`opencode-${id}`);
    const session = new OpenSession(id, { id: `live-opencode-${id}`, harness: "OpenCode", ...is }, () => this.c.client, {
      hub: async () => {
        if ((await hub()) === null) return null;
        // the phone must not miss it while the session goes from one terminal to the other
        while (this.open.get(id)?.claim === claim && !claim.take()) await sleep(LOOK_MS);
        return this.open.get(id)?.claim === claim ? await hub() : null;
      },
      http: (url, o) => (claim.renew(), http(url, o)),
      sleep,
    });
    this.open.set(id, { session, claim });
    this.settle(id);
  }

  private hear(e: Happening): void {
    if (!e.type.endsWith(".delta")) this.look();
    if (e.type === "server.connected") return [...this.open.keys()].forEach((id) => this.settle(id));
    if (e.type === "experimental.job.updated") {
      const id = this.c.data.session.root(e.data.info.sessionID);
      // the list is brought up to date by the same event
      return void setTimeout(() => safely(() => this.jobs(id)), 0);
    }
    const from = e.data?.sessionID ?? e.data?.form?.sessionID;
    if (typeof from === "string") this.open.get(this.c.data.session.root(from))?.session.hear(e);
  }

  private jobs(id: string): void {
    this.open.get(id)?.session.jobs(this.c.data.job.list(id).map((j) => ({ id: j.id, label: j.title || j.description || j.command || j.kind })));
  }

  private settle(id: string): void {
    setTimeout(() => safely(() => {
      const { session } = this.c.data;
      const family = [...new Set([id, ...session.family(id)])];
      this.open.get(id)?.session.catchUp({
        running: session.status(id) === "running", outcome: session.get(id)?.outcome, messages: session.message.list(id) ?? [],
        permissions: family.flatMap((x) => session.permission.list(x) ?? []), forms: family.flatMap((x) => session.form.list(x) ?? []),
      });
      this.jobs(id);
    }), SETTLE_MS);
  }
}

/** Whatever goes wrong here is not OpenCode's trouble. */
function safely(what: () => void): void {
  try { what(); } catch {}
}

/** It outlives a reload: the module stays the same until the terminal is closed, also when the plugin is updated. */
const links = new Links();

const run = (file: string, ...args: string[]): Promise<{ out: string; err: string }> =>
  new Promise((resolve) => execFile(file, args, { timeout: 15_000 }, (e, out, err) => resolve({ out: e ? "" : out, err: err.trim() || (e?.message ?? "") })));

/** Show the pairing code here only: nothing of it enters the conversation. */
async function pair(c: Context): Promise<void> {
  const { out, err } = await run(join(home(), "bin", "talkative"), "pair");
  if (!out) return await c.ui.dialog.alert({ title: "Talkative", message: /ENOENT/.test(err) ? "Talkative is not installed on this computer yet. Run /talkative-setup." : err });
  const lines = out.trimEnd().split("\n");
  // the lines of the QR code bring their colours along, which OpenCode sets itself
  const code = lines.filter((l) => l.startsWith("\x1b[")).map((l) => l.replace(/\x1b\[[\d;]*m/g, ""));
  const words = lines.filter((l) => !l.startsWith("\x1b[")).join("\n").replace(/\s{2,}/g, "\n\n").trim();
  // @ts-ignore: OpenCode puts its own copy here, by looking for exactly this line. Only for this: linking must not depend on it
  const { BoxRenderable, TextRenderable } = await import("@opentui/core");
  c.ui.dialog.show(() => {
    const box = new BoxRenderable(c.renderer, { flexDirection: "row", gap: 2, paddingLeft: 1, paddingRight: 1 });
    box.add(new TextRenderable(c.renderer, { content: code.join("\n"), fg: "#000000", bg: "#ffffff", flexShrink: 0, wrapMode: "none", selectable: false }));
    box.add(new TextRenderable(c.renderer, { content: `${words}\n\nEsc closes this.`, flexShrink: 1, wrapMode: "word" }));
    return box;
  });
  c.ui.dialog.set({ size: "large", centered: true });
}

export default {
  id: "talkative",
  setup(c: Context) {
    c.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "talkative.pair", title: "Pair your iPhone: show the QR code", group: "Talkative", palette: true, slash: { name: "talkative-qr" },
        run: () => void pair(c).catch((e) => c.ui.dialog.alert({ title: "Talkative", message: String(e) })),
      }],
    }));
    if (process.env.TALKATIVE_LIVE === "off") return;
    links.begin(c);
    return () => links.end();
  },
};
