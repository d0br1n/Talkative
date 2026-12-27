// Portions adapted from thomaseude/t3code-voice, Copyright (c) 2026 thomaseude, MIT License.
//
// T3 Code's WebSocket RPC, which is Effect RPC as JSON:
//   to T3:   {_tag:"Request", id, tag, payload, headers:[]}  {_tag:"Ack", requestId}
//            {_tag:"Interrupt", requestId, interruptors:[]}  {_tag:"Ping"}
//   from T3: {_tag:"Chunk", requestId, values}  {_tag:"Exit", requestId, exit}  {_tag:"Pong"}  {_tag:"Defect", defect}
// A stream sends its next chunk only after the last one was acknowledged.

import { oneLine } from "./transcript";

/** T3 Code answered a request with a failure. */
export class RpcError extends Error {}
/** The socket closed, or T3 Code did not answer in time: whether the request ran is unknown. */
export class RpcLostError extends Error {}

export interface StreamHandlers {
  value(v: unknown): void;
  /** Once, when T3 Code ends the stream or the socket closes; never after a cancel. */
  end(error?: Error): void;
}

export interface Rpc {
  request(tag: string, payload: unknown): Promise<any>;
  /** Returns the cancel. */
  stream(tag: string, payload: unknown, on: StreamHandlers): () => void;
  onClose(cb: () => void): void;
  close(): void;
}

export interface RpcTimes {
  openMs: number;
  answerMs: number;
  pingMs: number;
  /** With nothing received for this long, the socket is dead. */
  silenceMs: number;
}
const TIMES: RpcTimes = { openMs: 10_000, answerMs: 15_000, pingMs: 15_000, silenceMs: 45_000 };

type Pending =
  | { kind: "request"; resolve(v: any): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }
  | { kind: "stream"; on: StreamHandlers };

/** Open the socket. The URL carries a ticket, so it is never in an error. */
export function openRpc(url: string, times: Partial<RpcTimes> = {}): Promise<Rpc> {
  const t = { ...TIMES, ...times };
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      reject(new RpcLostError("T3 Code did not open the socket in time"));
      ws.close();
    }, t.openMs);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve(new SocketRpc(ws, t));
    };
    ws.onerror = ws.onclose = () => {
      clearTimeout(timer);
      reject(new RpcLostError("could not open the socket to T3 Code"));
    };
  });
}

class SocketRpc implements Rpc {
  private next = 1;
  private readonly pending = new Map<string, Pending>();
  private readonly closeCbs: (() => void)[] = [];
  private closed = false;
  private heardAt = performance.now();
  private readonly pinger: ReturnType<typeof setInterval>;

  constructor(private readonly ws: WebSocket, private readonly t: RpcTimes) {
    ws.onmessage = (ev) => this.receive(String(ev.data));
    ws.onclose = () => this.gone();
    ws.onerror = () => {};
    this.pinger = setInterval(() => {
      if (performance.now() - this.heardAt > t.silenceMs) this.close();
      else this.write({ _tag: "Ping" });
    }, t.pingMs);
    (this.pinger as any).unref?.();
  }

  request(tag: string, payload: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new RpcLostError("not connected to T3 Code"));
      const id = this.send(tag, payload);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcLostError(`T3 Code did not answer ${tag} in time`));
      }, this.t.answerMs);
      this.pending.set(id, { kind: "request", resolve, reject, timer });
    });
  }

  stream(tag: string, payload: unknown, on: StreamHandlers): () => void {
    if (this.closed) {
      on.end(new RpcLostError("not connected to T3 Code"));
      return () => {};
    }
    const id = this.send(tag, payload);
    this.pending.set(id, { kind: "stream", on });
    return () => {
      if (this.pending.delete(id)) this.write({ _tag: "Interrupt", requestId: id, interruptors: [] });
    };
  }

  onClose(cb: () => void): void {
    if (this.closed) cb();
    else this.closeCbs.push(cb);
  }

  close(): void {
    try { this.ws.close(); } catch {}
    this.gone();
  }

  private send(tag: string, payload: unknown): string {
    const id = String(this.next++);
    this.write({ _tag: "Request", id, tag, payload, headers: [] });
    return id;
  }

  private write(m: unknown): void {
    if (!this.closed && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private receive(raw: string): void {
    this.heardAt = performance.now();
    let m: any;
    try { m = JSON.parse(raw); } catch { return; }
    if (m?._tag === "Chunk") {
      const p = this.pending.get(m.requestId);
      if (p?.kind !== "stream") return;
      for (const v of m.values ?? []) {
        // a handler that throws must not cost the stream its acknowledgement
        try { p.on.value(v); } catch (e) { console.error("t3: error handling a stream item:", e); }
      }
      this.write({ _tag: "Ack", requestId: m.requestId });
    } else if (m?._tag === "Exit") {
      const p = this.pending.get(m.requestId);
      if (!p) return;
      this.pending.delete(m.requestId);
      const ok = m.exit?._tag === "Success";
      if (p.kind === "stream") return p.on.end(ok ? undefined : new RpcError(failure(m.exit)));
      clearTimeout(p.timer);
      if (ok) p.resolve(m.exit.value);
      else p.reject(new RpcError(failure(m.exit)));
    } else if (m?._tag === "Defect") {
      this.close(); // it names no request: nothing on this socket can be trusted to finish
    }
  }

  private gone(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pinger);
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const p of entries) {
      const lost = new RpcLostError("the connection to T3 Code closed");
      if (p.kind === "stream") p.on.end(lost);
      else {
        clearTimeout(p.timer);
        p.reject(lost);
      }
    }
    for (const cb of this.closeCbs) cb();
  }
}

/** The reason in an Effect failure, on one line. */
function failure(exit: any): string {
  for (const c of Array.isArray(exit?.cause) ? exit.cause : []) {
    if (c?._tag === "Fail") return line(c.error?.message ?? c.error?.detail ?? c.error?._tag);
    if (c?._tag === "Die") return line(typeof c.defect === "string" ? c.defect : c.defect?.message);
  }
  return "T3 Code refused the request";
}

const line = (v: unknown): string =>
  typeof v === "string" && v.trim() ? oneLine(v, 300) : "T3 Code refused the request";
