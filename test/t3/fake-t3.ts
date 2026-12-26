/** A T3 Code server small enough to script: the HTTP routes, the socket's RPC, and what a test makes it say. */
export class FakeT3 {
  protocol = 2;
  version = "0.1.17";
  tokens = new Set(["good"]);
  /** answers by method; a thrown error becomes a failure */
  answers: Record<string, (payload: any) => unknown> = { "server.getConfig": () => ({ providers: [], settings: {} }) };
  /** the first item of each stream, by method */
  first: Record<string, (payload: any) => unknown> = {
    subscribeServerConfig: () => ({ version: 1, type: "snapshot", config: this.answers["server.getConfig"]!({}) }),
    "orchestration.subscribeShell": () => ({ kind: "snapshot", snapshot: { projects: [], threads: [] } }),
    "orchestration.subscribeThread": () => ({ kind: "snapshot", projection: {} }),
  };
  requests: { tag: string; payload: any }[] = [];
  /** of the last request */
  lastId = "";
  acks = 0;
  interrupts = 0;
  sockets = 0;
  /** requests whose answer never comes */
  mute = new Set<string>();
  private readonly streams = new Map<string, { tag: string; payload: any; ws: any }>();
  private readonly open = new Set<any>();
  private readonly server;

  constructor() {
    const self = this;
    this.server = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(req, server) {
        const url = new URL(req.url);
        if (url.pathname === "/.well-known/t3/environment") return Response.json({ serverVersion: self.version, orchestrationProtocolVersion: self.protocol });
        if (url.pathname === "/api/auth/websocket-ticket/rpc") {
          const token = req.headers.get("authorization")?.replace("Bearer ", "") ?? "";
          return self.tokens.has(token) ? Response.json({ ticket: "t" }) : new Response("{}", { status: 401 });
        }
        if (url.pathname === "/ws" && url.searchParams.get("wsTicket") === "t" && server.upgrade(req)) return undefined;
        return new Response("no", { status: 404 });
      },
      websocket: {
        open: (ws) => { self.sockets++; self.open.add(ws); },
        close: (ws) => {
          self.open.delete(ws);
          for (const [id, s] of self.streams) if (s.ws === ws) self.streams.delete(id);
        },
        message: (ws, raw) => self.receive(ws, JSON.parse(String(raw))),
      },
    });
  }

  get url(): string { return `http://127.0.0.1:${this.server.port}`; }

  private receive(ws: any, m: any): void {
    if (m._tag === "Ack") this.acks++;
    if (m._tag === "Interrupt") { this.interrupts++; this.streams.delete(m.requestId); }
    if (m._tag !== "Request") return;
    this.requests.push({ tag: m.tag, payload: m.payload });
    this.lastId = m.id;
    if (this.mute.has(m.tag)) return;
    const first = this.first[m.tag];
    try {
      if (first) {
        this.streams.set(m.id, { tag: m.tag, payload: m.payload, ws });
        ws.send(JSON.stringify({ _tag: "Chunk", requestId: m.id, values: [first(m.payload)] }));
      } else {
        const value = (this.answers[m.tag] ?? (() => ({ sequence: 1 })))(m.payload);
        ws.send(JSON.stringify({ _tag: "Exit", requestId: m.id, exit: { _tag: "Success", value } }));
      }
    } catch (e) {
      ws.send(JSON.stringify({ _tag: "Exit", requestId: m.id, exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: { message: (e as Error).message } }] } }));
    }
  }

  /** Say something on every open stream of a method. */
  push(tag: string, value: unknown): void {
    for (const [id, s] of this.streams) if (s.tag === tag) s.ws.send(JSON.stringify({ _tag: "Chunk", requestId: id, values: [value] }));
  }

  raw(m: unknown): void { for (const ws of this.open) ws.send(JSON.stringify(m)); }
  sent(tag: string): any[] { return this.requests.filter((r) => r.tag === tag).map((r) => r.payload); }
  drop(): void { for (const ws of this.open) ws.close(); }
  stop(): void { this.server.stop(true); }
}
