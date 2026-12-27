// What setup needs of the computer, in one place, so that tests can stand in for it.
import { existsSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { checkRelay, type Answer, type Relay } from "../relay";

export interface Ran { code: number; out: string; err: string }

export interface Sys {
  platform: string;
  arch: string;
  home: string;
  /** This computer's own addresses. */
  addresses(): string[];
  which(name: string): string | null;
  exists(path: string): boolean;
  /** Runs without a shell. A program that is not there is code 127. */
  run(argv: string[], o?: { env?: Record<string, string>; timeoutMs?: number }): Promise<Ran>;
  /** The status of a page, or null when nothing answers. */
  get(url: string): Promise<{ status: number } | null>;
  /** Whether the relay answers, and takes the keys. */
  relay(r: Relay): Promise<Answer>;
}

/** This computer's own pages are not behind the owner's proxy, which would answer in their place. */
export function direct(url: string): void {
  const { protocol, hostname } = new URL(url);
  const now = process.env.no_proxy ?? process.env.NO_PROXY ?? "";
  if (protocol !== "http:" || now.split(",").some((n) => n === "*" || n === hostname)) return;
  process.env.no_proxy = process.env.NO_PROXY = now ? `${now},${hostname}` : hostname;
}

export const system: Sys = {
  platform: process.platform,
  arch: process.arch,
  home: homedir(),
  addresses: () => Object.values(networkInterfaces()).flatMap((i) => (i ?? []).map((a) => a.address)),
  which: (name) => Bun.which(name),
  exists: existsSync,
  async run(argv, o = {}) {
    try {
      const p = Bun.spawn(argv, {
        env: { ...process.env, ...o.env }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: o.timeoutMs ?? 10_000, killSignal: "SIGKILL",
      });
      const said = { out: "", err: "" };
      const read = async (s: ReadableStream<Uint8Array>, to: "out" | "err") => {
        const text = new TextDecoder();
        for await (const chunk of s) said[to] += text.decode(chunk, { stream: true });
      };
      const all = Promise.all([read(p.stdout, "out"), read(p.stderr, "err")]).catch(() => {});
      const code = await p.exited;
      // a child it left behind may hold the pipe open for as long as it likes
      await Promise.race([all, Bun.sleep(500)]);
      return { code, ...said };
    } catch (e) {
      return { code: 127, out: "", err: (e as Error).message };
    }
  },
  async get(url) {
    try {
      direct(url);
      const r = await fetch(url, { signal: AbortSignal.timeout(2_000), redirect: "manual" });
      await r.body?.cancel();
      return { status: r.status };
    } catch {
      return null;
    }
  },
  relay: checkRelay,
};
