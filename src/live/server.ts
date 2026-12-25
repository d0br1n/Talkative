import { randomBytes, timingSafeEqual } from "node:crypto";
import { ensureHome, writeSecretFile } from "../config";
import { claudeHook, knowsClaude } from "./claude";
import type { LiveClient } from "./client";
import { LIVE_VERSION, LiveError, MAX_BATCH_BYTES, POLL_MS, toBatch } from "./protocol";

const same = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Where bridges report to and get their commands from. Its token puts words into the owner's sessions, so it
 * listens on loopback only, and the file with the token is the owner's alone.
 */
export class LiveServer {
  private server: ReturnType<typeof Bun.serve> | null = null;

  constructor(private readonly o: { port: number; path: string; client: LiveClient }) {}

  get port(): number {
    return this.server?.port ?? this.o.port;
  }

  start(): void {
    // a new one each time: while nobody was here, bridges showed the last one to whatever had the port
    const secret = randomBytes(32).toString("base64url");
    const serve = (port: number) => Bun.serve({
      hostname: "127.0.0.1", port, maxRequestBodySize: MAX_BATCH_BYTES, idleTimeout: 60,
      fetch: (req, server) => this.handle(req, server, `Bearer ${secret}`),
    });
    try {
      this.server = serve(this.o.port);
    } catch (e) {
      // another user of this machine may have it: bridges read the port from the file
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
      this.server = serve(0);
    }
    ensureHome();
    writeSecretFile(this.o.path, `${JSON.stringify({ v: LIVE_VERSION, url: `http://127.0.0.1:${this.port}`, token: secret })}\n`);
  }

  stop(): void {
    this.server?.stop(true);
    this.server = null;
  }

  private async handle(req: Request, server: Bun.Server<undefined>, secret: string): Promise<Response> {
    // no bridge is a web page
    if (req.headers.has("origin")) return new Response("forbidden", { status: 403 });
    if (!same(req.headers.get("authorization") ?? "", secret)) return new Response("unauthorized", { status: 401 });
    const url = new URL(req.url);
    // 410: another terminal has the session open and was used last
    const startOver = (id: string, boot: string) => (this.o.client.taken(id, boot) ? new Response("open in another terminal", { status: 410 }) : new Response("start over", { status: 409 }));
    if (req.method === "POST" && url.pathname === "/v1/up") {
      try {
        const b = toBatch(await req.text());
        return this.o.client.up(b) ? Response.json({ ok: true }) : startOver(b.session.id, b.boot);
      } catch (e) {
        if (!(e instanceof LiveError)) throw e;
        return new Response(e.message, { status: 400 });
      }
    }
    if (req.method === "GET" && url.pathname === "/v1/down") {
      const q = url.searchParams;
      const wait = Math.min(POLL_MS, Math.max(0, Number(q.get("wait") ?? POLL_MS) || 0));
      const [id, boot] = [q.get("id") ?? "", q.get("boot") ?? ""];
      const commands = await this.o.client.down(id, boot, Number(q.get("after")) || 0, wait, req.signal);
      return commands ? Response.json({ commands: commands.map((c) => ({ n: c.n, ...c.command })) }) : startOver(id, boot);
    }
    if (req.method === "POST" && url.pathname === "/v1/claude") {
      let event: unknown;
      try { event = JSON.parse(await req.text()); } catch { return new Response("malformed JSON", { status: 400 }); }
      if (!knowsClaude(this.o.client, event)) return new Response("not found", { status: 404 });
      server.timeout(req, 0); // the owner may take hours
      const answer = await claudeHook(this.o.client, event, req.signal, url.searchParams.has("again"));
      return answer ? Response.json(answer) : new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  }
}
