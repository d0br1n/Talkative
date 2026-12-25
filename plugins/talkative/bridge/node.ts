// What a bridge asks of its computer, for the harnesses that run it on Node or Bun.
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

export const home = (): string => process.env.TALKATIVE_HOME || join(homedir(), ".talkative");
export const hub = (): Promise<string | null> => readFile(join(home(), "live.json"), "utf8").catch(() => null);
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Not `fetch`: Bun's sends this through the owner's proxy, even to this machine, and the token must not leave it. */
export function http(url: string, o: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number }): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: o.method, headers: o.headers, agent: false, signal: AbortSignal.timeout(o.timeoutMs) }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (piece: string) => (text += piece));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(o.body);
  });
}
