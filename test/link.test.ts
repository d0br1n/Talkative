import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Coordinator } from "../src/agent/coordinator";
import { connectAgent, defaultBackoff, LinkClient, type AgentHost } from "../src/agent/link-client";
import { LINK_VERSION, type AgentToVoice, type VoiceToAgent } from "../src/shared/link";
import { LinkServer } from "../src/voice/link-server";
import { fakeSpawn, has, until } from "./agent/helpers";
import { rig, session, settle } from "./voice/harness";

const SECRET = "s3cret-value";
const servers: LinkServer[] = [];
const clients: LinkClient[] = [];
const coords: Coordinator[] = [];
const raw: WebSocket[] = [];

const RealWS = globalThis.WebSocket;
let created = 0;
const wsCount = () => created;
(globalThis as any).WebSocket = class extends RealWS {
  constructor(...a: ConstructorParameters<typeof RealWS>) {
    super(...a);
    created++;
  }
};

function spyConsoleError() {
  const lines: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.join(" "));
  restore.push(() => (console.error = orig));
  return () => lines.join("\n");
}
const restore: (() => void)[] = [];
afterEach(() => {
  for (const r of restore.splice(0)) r();
  for (const c of coords.splice(0)) c.stop();
  for (const c of clients.splice(0)) c.stop();
  for (const r of raw.splice(0)) try { r.close(); } catch {}
  for (const s of servers.splice(0)) s.stop();
});

async function server(port = 0, secret = SECRET) {
  const s = new LinkServer({ host: "127.0.0.1", port, secret });
  servers.push(s);
  const got: AgentToVoice[] = [];
  const conn: boolean[] = [];
  s.onMessage((m) => got.push(m));
  s.onConnection((c) => conn.push(c));
  await s.start();
  return { s, got, conn };
}

function client(port: number, secret = SECRET, times?: { pingMs: number; silenceMs: number }) {
  const got: VoiceToAgent[] = [];
  const states: string[] = [];
  const c = new LinkClient({
    url: `ws://127.0.0.1:${port}`,
    secret,
    onMessage: (m) => got.push(m),
    onState: (s) => states.push(s),
    backoff: () => 20,
    times,
  });
  clients.push(c);
  return { c, got, states };
}

function rawSocket(port: number, first: unknown) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  raw.push(ws);
  const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));
  ws.onopen = () => ws.send(typeof first === "string" ? first : JSON.stringify(first));
  return { ws, closed };
}

describe("handshake", () => {
  test("welcome, connection callbacks, binds loopback", async () => {
    const { s, conn } = await server();
    expect(s.port).toBeGreaterThan(0);
    const { c, states } = client(s.port);
    c.start();
    await until(() => states.includes("up"));
    expect(conn).toEqual([true]);
    expect(s.send({ t: "interrupt" })).toBe(true);
  });

  test("send returns false with no agent", async () => {
    const { s } = await server();
    expect(s.send({ t: "interrupt" })).toBe(false);
  });

  test("wrong secret closes 4001 and the client keeps retrying", async () => {
    const { s, conn } = await server();
    const first = rawSocket(s.port, { t: "hello", version: LINK_VERSION, secret: "nope" });
    expect(await first.closed).toBe(4001);
    // same-length wrong secret too
    const r2 = rawSocket(s.port, { t: "hello", version: LINK_VERSION, secret: "x".repeat(SECRET.length) });
    expect(await r2.closed).toBe(4001);
    const { c, states } = client(s.port, "wrong");
    c.start();
    await new Promise((r) => setTimeout(r, 300));
    expect(states).toEqual([]);
    expect(conn).toEqual([]);
  });

  test("non-hello first message closes 4001", async () => {
    const { s } = await server();
    expect(await rawSocket(s.port, { t: "turnEnd", turnId: "x", ok: true }).closed).toBe(4001);
    expect(await rawSocket(s.port, "not json").closed).toBe(4001);
  });

  test("version mismatch closes 4002", async () => {
    const { s } = await server();
    expect(await rawSocket(s.port, { t: "hello", version: LINK_VERSION + 1, secret: SECRET }).closed).toBe(4002);
  });
});

describe("messages", () => {
  test("flow both ways", async () => {
    const { s, got } = await server();
    const { c, got: down, states } = client(s.port);
    c.start();
    await until(() => states.includes("up"));
    c.send({ t: "turnStart", turnId: "t1", origin: "owner" });
    await until(() => got.length === 1);
    expect(got[0]).toEqual({ t: "turnStart", turnId: "t1", origin: "owner" });
    s.send({ t: "turn", turnId: "t1", text: "hi", verbosity: "brief" });
    await until(() => down.length === 1);
    expect(down[0]).toEqual({ t: "turn", turnId: "t1", text: "hi", verbosity: "brief" });
  });

  test("second authenticated client replaces the first; the first stops for good", async () => {
    const { s, conn } = await server();
    const a = client(s.port);
    a.c.start();
    await until(() => a.states.includes("up"));
    const b = client(s.port);
    const errs = spyConsoleError();
    b.c.start();
    await until(() => b.states.includes("up"));
    await until(() => a.states.includes("down"));
    const made = wsCount();
    await new Promise((r) => setTimeout(r, 300));
    expect(wsCount()).toBe(made);
    expect(a.states).toEqual(["up", "down"]);
    expect(b.states).toEqual(["up"]);
    expect(conn).toEqual([true, false, true]);
    expect(errs()).toContain("replaced by a newer agent; not reconnecting");
    expect(s.send({ t: "interrupt" })).toBe(true);
    await until(() => b.got.length >= 1);
    expect(b.got[0]).toEqual({ t: "interrupt" });
    expect(a.got).toEqual([]);
  });
});

describe("lifecycle", () => {
  test("client stop emits down once; start after stop reconnects; double start is one socket", async () => {
    const { s } = await server();
    const { c, states } = client(s.port);
    const before = wsCount();
    c.start();
    c.start();
    expect(wsCount() - before).toBe(1);
    await until(() => states.includes("up"));
    c.stop();
    c.stop();
    expect(states).toEqual(["up", "down"]);
    c.start();
    await until(() => states.length === 3);
    expect(states).toEqual(["up", "down", "up"]);
  });

  test("server stop fires onConnection(false)", async () => {
    const { s, conn } = await server();
    const { c, states } = client(s.port);
    c.start();
    await until(() => states.includes("up"));
    s.stop();
    expect(conn).toEqual([true, false]);
  });

  test("duplicate welcome on one socket is ignored", async () => {
    const fake = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no")),
      websocket: {
        message: (ws) => {
          ws.send(JSON.stringify({ t: "welcome", version: LINK_VERSION }));
          ws.send(JSON.stringify({ t: "welcome", version: LINK_VERSION }));
        },
      },
    });
    try {
      const { c, states } = client(fake.port!);
      let welcomes = 0;
      c.onWelcome(() => welcomes++);
      c.start();
      await until(() => states.includes("up"));
      await new Promise((r) => setTimeout(r, 100));
      expect(welcomes).toBe(1);
      expect(states).toEqual(["up"]);
    } finally {
      for (const c of clients.splice(0)) c.stop();
      fake.stop(true);
    }
  });

  test("oversize first frame closes the socket", async () => {
    const { s } = await server();
    const r = rawSocket(s.port, "x".repeat(2 * 1_048_576));
    expect(await r.closed).not.toBe(4003);
  });
});

describe("reconnect", () => {
  test("buffered job messages arrive after the server restarts", async () => {
    const first = await server();
    const port = first.s.port;
    const { c, states } = client(port);
    c.start();
    await until(() => states.includes("up"));
    first.s.stop();
    await until(() => states.includes("down"));
    c.send({ t: "job", phase: "start", id: "j1", label: "build" });
    c.send({ t: "delta", turnId: "t", block: 0, text: "dropped" });
    c.send({ t: "approval", id: "a", tool: "Bash", summary: "s", detail: "d" });
    const second = await server(port);
    await until(() => second.got.length >= 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(second.got).toEqual([{ t: "job", phase: "start", id: "j1", label: "build" }]);
  });

  test("buffer holds at most 100, oldest dropped", async () => {
    const { s } = await server();
    const { c, states } = client(s.port);
    c.send({ t: "job", phase: "start", id: "x", label: "l" }); // down, never started
    for (let i = 0; i < 150; i++) c.send({ t: "job", phase: "end", id: String(i), label: "l" });
    c.start();
    const got: AgentToVoice[] = [];
    s.onMessage((m) => got.push(m));
    await until(() => states.includes("up"));
    await until(() => got.length >= 100);
    await new Promise((r) => setTimeout(r, 100));
    expect(got.length).toBe(100);
    expect((got[0] as any).id).toBe("50");
    expect((got[99] as any).id).toBe("149");
  });

  /** A voice whose computer is out of reach: `welcomes` is how far it got. Bun's own server would still answer a ping. */
  function dead(welcomes: boolean) {
    let sockets = 0;
    const l = Bun.listen({
      hostname: "127.0.0.1", port: 0,
      socket: {
        open: () => void sockets++,
        data(s, raw) {
          const key = /Sec-WebSocket-Key: (\S+)/i.exec(raw.toString())?.[1];
          if (!welcomes || !key) return;
          const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
          const hi = JSON.stringify({ t: "welcome", version: LINK_VERSION });
          s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
          s.write(Buffer.concat([Buffer.from([0x81, hi.length]), Buffer.from(hi)]));
        },
      },
    });
    restore.push(() => l.stop(true));
    return { port: l.port, sockets: () => sockets };
  }

  test("a link that goes silent is given up and dialled again, also one that was never answered", async () => {
    const times = { pingMs: 10, silenceMs: 40 };
    const gone = dead(true);
    const { c, states } = client(gone.port, SECRET, times);
    c.start();
    await until(() => states.length >= 3, 2000);
    expect(states.slice(0, 3)).toEqual(["up", "down", "up"]);
    c.stop();

    const mute = dead(false);
    const other = client(mute.port, SECRET, times);
    other.c.start();
    await until(() => mute.sockets() >= 3, 2000);
    expect(other.states).toEqual([]);
  });

  test("a link on which nobody says anything stays up", async () => {
    const { s, conn } = await server();
    const { c, states } = client(s.port, SECRET, { pingMs: 10, silenceMs: 150 });
    c.start();
    await until(() => states.includes("up"));
    await Bun.sleep(350);
    expect(states).toEqual(["up"]);
    expect(conn).toEqual([true]);
  });

  test("default backoff: 0.5 s doubling to 10 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(defaultBackoff)).toEqual([500, 1000, 2000, 4000, 8000, 10000, 10000]);
  });
});

describe("coordinator over the link", () => {
  test("pending approval survives a link drop: re-sent once, decide resolves it", async () => {
    const first = await server();
    const port = first.s.port;
    const { c: lc, states } = client(port);
    const { spawn } = fakeSpawn("approval");
    const coord = new Coordinator({ spawn, cwd: process.cwd(), model: "sonnet", effort: "default", emit: (m) => lc.send(m) });
    coords.push(coord);
    connectAgent(coord, lc);
    lc.start();
    coord.start();
    await until(() => states.includes("up"));
    await until(() => has(first.got, { t: "agent", state: "ready" }));
    first.s.send({ t: "turn", turnId: "t1", text: "go", verbosity: "normal" });
    await until(() => has(first.got, { t: "approval", id: "req-1" }));

    first.s.stop();
    await until(() => states.includes("down"));
    const second = await server(port);
    await until(() => has(second.got, { t: "approval", id: "req-1" }));
    await new Promise((r) => setTimeout(r, 150));
    expect(second.got.filter((m) => m.t === "approval").length).toBe(1);
    // the agent's state comes first, so the voice never has to assume it
    expect(second.got.findIndex((m) => m.t === "agent" && m.state === "ready")).toBeGreaterThan(-1);
    expect(second.got.findIndex((m) => m.t === "agent")).toBeLessThan(second.got.findIndex((m) => m.t === "approval"));

    second.s.send({ t: "decide", id: "req-1", allow: true });
    await until(() => has(second.got, { t: "approvalDone", id: "req-1", allow: true, by: "owner" }));
    await until(() => has(second.got, { t: "turnEnd", turnId: "t1", ok: true }));
  });
});

describe("sessions over the link", () => {
  /** An agent host with two sessions, which does as it is told. */
  function host(send: (m: AgentToVoice) => void) {
    const calls: unknown[][] = [];
    const list = [session("login", "Fix login"), session("notes", "Write release notes")];
    let focus = "login";
    const sessions = (): AgentToVoice => ({ t: "sessions", sessions: list, focus, projects: ["shop"], harnesses: ["Claude"] });
    const h: AgentHost = {
      turn: (id, text) => void calls.push(["turn", focus, id, text]),
      interrupt: () => void calls.push(["interrupt"]),
      newConversation: () => void calls.push(["newConversation"]),
      settings: () => {},
      decide: (id, allow) => void calls.push(["decide", id, allow]),
      focus: (id) => {
        calls.push(["focus", id]);
        focus = id;
        send(sessions());
      },
      newSession: (id, project, harness) => void calls.push(["newSession", id, project, harness]),
      resend: () => [{ t: "agent", state: "ready", backend: "t3" }, sessions()],
    };
    return { h, calls };
  }

  test("the welcome turns session mode on; a switch and the words after it reach the new session", async () => {
    const { s } = await server();
    const r = rig({ connected: false, agent: s });
    s.onMessage((m) => r.conv.onAgent(m));
    s.onConnection((up) => r.conv.onAgentConnection(up));
    r.conv.onPhone({ t: "hello", protocol: 2 });
    const { c } = client(s.port);
    const { h, calls } = host((m) => c.send(m));
    connectAgent(h, c);
    c.start();
    await until(() => r.phone.of("sessions").length > 0);
    r.conv.onPhone({ t: "said", text: "switch to release notes" });
    r.conv.onPhone({ t: "said", text: "add a heading" });
    await until(() => calls.length >= 2);
    r.conv.onPhone({ t: "said", text: "new session in shop with claude" });
    await until(() => calls.length >= 3);
    expect(calls).toEqual([["focus", "notes"], ["turn", "notes", "o-1", "add a heading"], ["newSession", expect.any(String), "shop", "Claude"]]);
    await settle();
    expect(r.spoken()[0]).toBe("You're talking to Fix login, on Claude.");
    expect(r.phone.last("sessions")?.focus).toBe("notes");
  });
});

describe("final review fixes", () => {
  test("a voice that comes back while the coordinator is crashed is told so on the welcome", async () => {
    const first = await server();
    const port = first.s.port;
    const { c: lc, states } = client(port);
    let n = 0;
    const { spawn } = fakeSpawn("crash-on-start");
    const errs = spyConsoleError();
    const coord = new Coordinator({
      spawn, cwd: process.cwd(), model: "sonnet", effort: "default", emit: (m) => lc.send(m),
      // the second crash's backoff never ends: the coordinator stays crashed
      sleep: () => (++n >= 2 ? new Promise<void>(() => {}) : Promise.resolve()),
    });
    coords.push(coord);
    connectAgent(coord, lc);
    lc.start();
    coord.start();
    await until(() => has(first.got, { t: "agent", state: "crashed" }), 8000);
    first.s.stop();
    await until(() => states.includes("down"));
    const second = await server(port);
    await until(() => second.got.length >= 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(second.got).toEqual([{ t: "agent", state: "crashed", detail: "error: login expired", model: "sonnet", effort: "default", backend: "claude" }]);
    expect(errs()).toContain("claude exited with code 1");
  });

  test("the client logs a 4001 refusal once per failure streak, never the secret", async () => {
    const { s } = await server();
    const errs = spyConsoleError();
    const { c } = client(s.port, "wrong-secret-xyz");
    c.start();
    await new Promise((r) => setTimeout(r, 300));
    const lines = errs().split("\n");
    expect(lines.filter((l) => l.startsWith("agent:") && l.includes("4001"))).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("voice:") && l.includes("4001"))).toHaveLength(1);
    expect(errs()).not.toContain("wrong-secret-xyz");
    expect(errs()).not.toContain(SECRET);
  });

  test("a good link ends the streak: the next refusal is logged again; 4002 is logged on both ends", async () => {
    const { s } = await server();
    const errs = spyConsoleError();
    expect(await rawSocket(s.port, { t: "hello", version: LINK_VERSION, secret: "nope" }).closed).toBe(4001);
    expect(await rawSocket(s.port, { t: "hello", version: LINK_VERSION, secret: "nope" }).closed).toBe(4001);
    const good = client(s.port);
    good.c.start();
    await until(() => good.states.includes("up"));
    expect(await rawSocket(s.port, { t: "hello", version: LINK_VERSION, secret: "nope" }).closed).toBe(4001);
    expect(await rawSocket(s.port, { t: "hello", version: LINK_VERSION + 1, secret: SECRET }).closed).toBe(4002);
    const voice = errs().split("\n").filter((l) => l.startsWith("voice:"));
    expect(voice.filter((l) => l.includes("4001"))).toHaveLength(2);
    expect(voice.filter((l) => l.includes("4002"))).toHaveLength(1);

    const fake = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no")),
      websocket: { message: (ws) => ws.close(4002, "version mismatch") },
    });
    try {
      const { c } = client(fake.port!);
      c.start();
      await new Promise((r) => setTimeout(r, 300));
      expect(errs().split("\n").filter((l) => l.startsWith("agent:") && l.includes("4002"))).toHaveLength(1);
    } finally {
      for (const c of clients.splice(0)) c.stop();
      fake.stop(true);
    }
  });
});

test("what is noticed while the voice was away comes after the list of sessions", async () => {
  const c = client(1);
  const first: AgentToVoice[] = [{ t: "agent", state: "ready", backend: "t3" }, { t: "sessions", sessions: [], focus: null, projects: [], harnesses: [] }];
  connectAgent({ turn() {}, interrupt() {}, newConversation() {}, settings() {}, decide() {}, resend: () => first } satisfies AgentHost, c.c);
  c.c.send({ t: "notice", text: "Billing needs something you can only give in T3 Code." });
  c.c.send({ t: "delta", turnId: "agent-1", block: 0, text: "not kept" });
  const s = await server();
  (c.c as any).o.url = `ws://127.0.0.1:${s.s.port}`;
  c.c.start();
  await until(() => s.got.length >= 3);
  expect(s.got.map((m) => m.t)).toEqual(["agent", "sessions", "notice"]);
});
