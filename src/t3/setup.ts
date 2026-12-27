import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Sources } from "../agent/sources";
import { LiveClient } from "../live/client";
import { Codex } from "../live/codex";
import { LiveServer } from "../live/server";
import type { AgentToVoice } from "../shared/link";
import { flag, UsageError } from "../cli";
import { ensureHome, loadConfig, setT3, T3_MODES, t3TokenPath, writeSecretFile, type LiveSettings, type T3Mode, type T3Settings } from "../config";
import { checkUrl, connectT3, T3Client } from "./client";
import { Connector, HOLDS_TEXT, MODE, type Client, type ClientEvents, type Saved } from "./connector";
import { Directory } from "./directory";
import { toConfig, toShellItem } from "./wire";

const ISSUE = "t3 auth session issue --scope orchestration:read --scope orchestration:operate --label talkative --token-only";

function readToken(path: string): string {
  let token = "";
  try { token = readFileSync(path, "utf8").trim(); } catch {}
  if (!token) throw new Error(`no T3 Code token in ${path}: run \`${ISSUE} | bun src/main.ts t3 --url <url>\``);
  if (statSync(path).mode & 0o077) throw new Error(`${path} can be read by others: chmod 600 it`);
  return token;
}

/** A state file that does not parse is a fresh start, never a reason not to run. */
export function readSaved(path: string): Saved {
  try {
    const s = JSON.parse(readFileSync(path, "utf8"));
    // nothing on disk may let an agent act unasked
    const asks = Object.entries(s.asks ?? {}).filter((x): x is [string, string] => MODE.get(String(x[1])) === "ask");
    return {
      focus: typeof s.focus === "string" ? s.focus : null,
      followed: Array.isArray(s.followed) ? s.followed.filter((x: unknown) => typeof x === "string") : [],
      ...(asks.length ? { asks: Object.fromEntries(asks) } : {}),
    };
  } catch {
    return { focus: null, followed: [] };
  }
}

/** The live sessions while they are on: which harnesses take part, and which do. */
export interface LiveSide {
  leaveOut(harnesses: readonly string[]): void;
  /** The harness of every open session. */
  open(): { id: string; name: string }[];
  /** This harness is there, but in a version that cannot be linked. */
  unknown(harness: string): boolean;
}

export interface LivePorts {
  /** Called once, before anything starts. */
  onLive?(side: LiveSide): void;
  /** A session came or went. */
  onOpen?(): void;
}

const CODEX = "codex";

/** The live sessions, the server their bridges report to and the way to Codex's, started and stopped as one. */
function openLive(live: LiveSettings, path: string, events: ClientEvents, ports: LivePorts): Client {
  const client = new LiveClient({ ...events, onOpen: ports.onOpen });
  const server = new LiveServer({ port: live.port, path, client });
  const codex = new Codex({ client, home: process.env.CODEX_HOME || join(homedir(), ".codex") });
  const { start, stop } = client;
  let withCodex = !live.off?.includes(CODEX);
  client.leaveOut(live.off ?? []);
  client.start = () => {
    server.start();
    start.call(client);
    if (withCodex) codex.start();
  };
  client.stop = () => {
    codex.stop();
    server.stop();
    stop.call(client);
  };
  ports.onLive?.({
    leaveOut(harnesses) {
      withCodex = !harnesses.includes(CODEX);
      if (!withCodex) codex.stop();
      client.leaveOut(harnesses);
      // Codex has no bridge that goes on reporting: we are what joins it
      if (!withCodex) client.forget(CODEX);
      else codex.start();
    },
    open: () => client.open(),
    unknown: (harness) => harness === CODEX && codex.unknown,
  });
  return client;
}

/** The agent side on T3 Code, on the sessions in terminals, or on both. */
export function openConnector(
  from: { t3?: T3Settings; live?: LiveSettings },
  o: { tokenPath: string; statePath: string; livePath: string; emit: (m: AgentToVoice) => void } & LivePorts,
): Connector {
  const url = from.t3 && checkUrl(from.t3.url);
  const t3 = url && ((events: ClientEvents): Client => new T3Client({ url, token: () => readToken(o.tokenPath), ...events }));
  const live = from.live && ((events: ClientEvents): Client => openLive(from.live!, o.livePath, events, o));
  return new Connector({
    client: (events) => (t3 && live ? new Sources(events, { t3, live }) : (t3 || live!)(events)),
    emit: o.emit,
    mode: from.t3?.mode ?? "auto-accept-edits",
    turnPrefix: `agent-${crypto.randomUUID().slice(0, 8)}`,
    saved: readSaved(o.statePath),
    save: (s) => {
      // it only matters after a restart: a full disk must not stop the work now
      try {
        writeSecretFile(o.statePath, `${JSON.stringify(s)}\n`);
      } catch (e) {
        console.error(`agent: could not save which session has the focus: ${(e as Error).message}`);
      }
    },
  });
}

/** `t3 --url <url>`: take a token from standard input, check it against the server, and switch the agent side over. */
export async function setupT3(args: string[], stdin: () => Promise<string> = () => Bun.stdin.text()): Promise<number> {
  if (args.includes("--off")) {
    setT3(null);
    if (existsSync(t3TokenPath())) rmSync(t3TokenPath());
    const now = loadConfig().agent.live ? "the phone talks to the sessions in terminals only" : "the agent side runs its own Claude again";
    console.log(`${now}. Restart \`agent\`. The token still works in T3 Code: revoke it with \`t3 auth session list\` and \`revoke\`.`);
    return 0;
  }
  const given = flag(args, "url");
  if (!given) throw new UsageError("usage: bun src/main.ts t3 --url <url> [--mode <mode>] < token");
  const mode = (flag(args, "mode") ?? "auto-accept-edits") as T3Mode;
  if (!T3_MODES.includes(mode)) throw new UsageError(`--mode must be one of ${T3_MODES.join(", ")}`);
  const url = checkUrl(given);
  const token = (await stdin()).trim();
  if (!token || /\s/.test(token)) throw new UsageError(`expected one token on standard input: ${ISSUE} | bun src/main.ts t3 --url ${url}`);

  const { rpc, version } = await connectT3(url, token);
  const dir = new Directory();
  try {
    dir.config = toConfig(await rpc.request("server.getConfig", {}));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("T3 Code sent no list of sessions")), 10_000);
      rpc.stream("orchestration.subscribeShell", {}, {
        value: (v) => {
          const item = toShellItem(v);
          if (item?.kind !== "snapshot") return;
          clearTimeout(timer);
          dir.apply(item);
          resolve();
        },
        end: (e) => {
          clearTimeout(timer);
          reject(e ?? new Error("T3 Code ended the list of sessions"));
        },
      });
    });
  } finally {
    rpc.close();
  }
  ensureHome();
  writeSecretFile(t3TokenPath(), `${token}\n`);
  setT3({ url, mode });
  console.log(`connected to T3 Code ${version}. sessions: ${dir.visible(null, Date.now()).length}, projects: ${dir.projectNames().length}, agents ready: ${dir.harnessNames().join(", ") || "none"}`);
  if (dir.config.holdsText) console.error(HOLDS_TEXT);
  console.log("restart `agent` to use it");
  return 0;
}
