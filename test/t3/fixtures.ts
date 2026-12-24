import { readFileSync } from "node:fs";
import { toShellItem, toThreadItem, type ShellItem, type ThreadItem } from "../../src/t3/wire";

export interface Recorded {
  at: number;
  /** what the recording client sent */
  request?: string;
  payload?: any;
  thread?: ThreadItem;
  shell?: ShellItem;
}

/** One recording of a real T3 Code 0.1.17 server, as the types the connector reads. */
export function recording(name: string): Recorded[] {
  return readFileSync(new URL(`../fixtures/t3/${name}.ndjson`, import.meta.url), "utf8")
    .split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .map((o) => ({
      at: o.at, request: o.request, payload: o.payload,
      thread: o.stream === "thread" ? toThreadItem(o.item) ?? undefined : undefined,
      shell: o.stream === "shell" ? toShellItem(o.item) ?? undefined : undefined,
    }));
}
