import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { ensureHome, writeSecretFile } from "../config";
import { claudeHook, knowsClaude } from "./claude";
import type { LiveClient } from "./client";
import { LIVE_VERSION, LiveError, MAX_BATCH_BYTES, POLL_MS, toBatch } from "./protocol";

const same = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Kept over restarts, so that bridges find their way back by themselves. */
function token(path: string): string {
  try {
    const t = JSON.parse(readFileSync(path, "utf8")).token;
    if (typeof t === "string" && t.length >= 32) return t;
  } catch {}
  return randomBytes(32).toString("base64url");
}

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
    const secret = token(this.o.path);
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
    if (req.method === "POST" && url.pathname === "/v1/up") {
      try {
        return this.o.client.up(toBatch(await req.text())) ? Response.json({ ok: true }) : new Response("start over", { status: 409 });
      } catch (e) {
        if (!(e instanceof LiveError)) throw e;
        return new Response(e.message, { status: 400 });
      }
    }
    if (req.method === "GET" && url.pathname === "/v1/down") {
      const q = url.searchParams;
      const wait = Math.min(POLL_MS, Math.max(0, Number(q.get("wait") ?? POLL_MS) || 0));
      const commands = await this.o.client.down(q.get("id") ?? "", q.get("boot") ?? "", Number(q.get("after")) || 0, wait, req.signal);
      return commands ? Response.json({ commands: commands.map((c) => ({ n: c.n, ...c.command })) }) : new Response("start over", { status: 409 });
    }
    if (req.method === "POST" && url.pathname === "/v1/claude") {
      let event: unknown;
      try { event = JSON.parse(await req.text()); } catch { return new Response("malformed JSON", { status: 400 }); }
      if (!knowsClaude(this.o.client, event)) return new Response("not found", { status: 404 });
      server.timeout(req, 0); // the owner may take hours
      const answer = await claudeHook(this.o.client, event, req.signal);
      return answer ? Response.json(answer) : new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  }
}
