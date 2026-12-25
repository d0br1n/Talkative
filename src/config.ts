import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Effort, Verbosity } from "./shared/link";

export interface Config {
  linkSecret: string;
  voice: {
    bind: string; pairPort: number; linkPort: number;
    livekitUrl: string; room: string;
    python: string; stt: string; tts: string; memoryMaxMb: number;
    verbosity: Verbosity;
  };
  agent: {
    voiceUrl: string; project: string; model: string; effort: Effort;
    /** Set: the agent side drives the sessions of this T3 Code server instead of its own Claude. */
    t3?: T3Settings;
    /** Set: sessions open in terminals report here through the plugins, next to T3 Code's if there are any. */
    live?: LiveSettings;
  };
}

export interface LiveSettings { port: number }
export const LIVE_PORT = 7892;

export interface T3Settings {
  url: string;
  /** The permission mode of sessions started by voice. */
  mode: T3Mode;
}

export const T3_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
export type T3Mode = (typeof T3_MODES)[number];

/** `~/.talkative`, or `$TALKATIVE_HOME` (tests and the end-to-end run). Nothing is written outside it. */
export function homeDir(): string {
  return process.env.TALKATIVE_HOME || join(homedir(), ".talkative");
}

/** Make the directory (mode 700) if it is not there. */
export function ensureHome(): string {
  const dir = homeDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

/** Write a file readable by the owner only. A full disk, or the end of this program, leaves the old one as it was. */
export function writeSecretFile(path: string, text: string): void {
  const at = existsSync(path) ? realpathSync(path) : path;
  const next = `${at}.${process.pid}.new`;
  try {
    writeFileSync(next, text, { mode: 0o600 });
    chmodSync(next, 0o600);
    renameSync(next, at);
  } catch (e) {
    rmSync(next, { force: true });
    throw e;
  }
}

const REPO = join(import.meta.dir, "..");

const VERBOSITY = ["brief", "normal", "full"];
const EFFORT = ["default", "low", "medium", "high"];

function refuseWildcard(bind: string): void {
  if (bind === "0.0.0.0" || bind === "::" || bind === "[::]") {
    throw new Error("config: bind must be one address (a Tailscale IP or 127.0.0.1), never 0.0.0.0");
  }
}

export const t3TokenPath = (): string => join(homeDir(), "t3-token");
export const t3StatePath = (): string => join(homeDir(), "t3-state.json");

/** The address and token for bridges inside a harness. */
export const livePath = (): string => join(homeDir(), "live.json");

/** Change part of the config. The rest stays as it is. */
function change(edit: (raw: any) => void): void {
  loadConfig(); // refuse to rewrite a config that does not load
  const path = join(homeDir(), "config.json");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  edit(raw);
  writeSecretFile(path, `${JSON.stringify(raw, null, 2)}\n`);
}

/** One of the agent side's backends. */
const setAgent = (key: "t3" | "live", value: object | null): void => change((raw) => {
  if (value) raw.agent[key] = value;
  else delete raw.agent[key];
});

/** The Python that has the speech engine. */
export const setPython = (python: string): void => change((raw) => void (raw.voice.python = python));

/** This computer's address changed: it is in every address of its own that the config holds. */
export function setBind(bind: string): void {
  refuseWildcard(bind);
  const was = loadConfig().voice.bind;
  if (was === bind) return;
  change((raw) => {
    raw.voice.bind = bind;
    raw.voice.livekitUrl = raw.voice.livekitUrl.replace(`//${was}:`, `//${bind}:`);
    raw.agent.voiceUrl = raw.agent.voiceUrl.replace(`//${was}:`, `//${bind}:`);
  });
  // the phone knows the old one
  writeSecretFile(pairedPath(), "");
}

/** Point the agent side at a T3 Code server, or away from it. */
export const setT3 = (t3: T3Settings | null): void => setAgent("t3", t3);

/** Let sessions in terminals report to the agent side, or not. */
export const setLive = (live: LiveSettings | null): void => setAgent("live", live);

export const codePath = (): string => join(homeDir(), "code");

/** When a phone last paired. */
export const pairedPath = (): string => join(homeDir(), "paired");

export function writePaired(at: Date): void {
  ensureHome();
  writeSecretFile(pairedPath(), `${at.toISOString()}\n`);
}

/** Empty the pairing-code file, so a stale code is never printed. */
export function clearCode(): void {
  ensureHome();
  writeSecretFile(codePath(), "");
}

export function writeCode(code: string): void {
  ensureHome();
  writeSecretFile(codePath(), `${code}\n`);
}

/** `live`: talk to the sessions in terminals. Otherwise the agent side runs a Claude of its own in `project`. */
export function initConfig(o: { bind: string; project: string; force?: boolean; live?: boolean }): Config {
  refuseWildcard(o.bind);
  if (!o.force && existsSync(join(homeDir(), "config.json"))) {
    throw new Error("config.json already exists; --force overwrites it and rotates linkSecret (a copied laptop config stops working)");
  }
  if (!o.bind) throw new Error("config: bind is required");
  const config: Config = {
    linkSecret: randomBytes(32).toString("hex"),
    voice: {
      bind: o.bind, pairPort: 7890, linkPort: 7891,
      livekitUrl: `ws://${o.bind}:7880`, room: "talkative",
      python: join(REPO, ".venv", "bin", "python"), stt: "moonshine-base", tts: "piper-medium", memoryMaxMb: 3072,
      verbosity: "normal",
    },
    agent: { voiceUrl: `ws://${o.bind}:7891`, project: o.project, model: "sonnet", effort: "default", ...(o.live ? { live: { port: LIVE_PORT } } : {}) },
  };
  const dir = ensureHome();
  writeSecretFile(join(dir, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
  return config;
}

const obj = (v: unknown, name: string): Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`config: ${name} must be an object`);
  return v as Record<string, unknown>;
};
const str = (o: Record<string, unknown>, k: string, at: string): string => {
  const v = o[k];
  if (typeof v !== "string" || v === "") throw new Error(`config: ${at}.${k} must be a non-empty string`);
  return v;
};
const int = (o: Record<string, unknown>, k: string, at: string): number => {
  const v = o[k];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`config: ${at}.${k} must be a non-negative integer`);
  return v;
};
const oneOf = <T extends string>(o: Record<string, unknown>, k: string, at: string, set: string[]): T => {
  const v = str(o, k, at);
  if (!set.includes(v)) throw new Error(`config: ${at}.${k} must be one of ${set.join(", ")}`);
  return v as T;
};

export function loadConfig(path = join(homeDir(), "config.json")): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`config: cannot read ${path}: ${(e as Error).message}`);
  }
  const r = obj(raw, "config");
  const v = obj(r.voice, "voice");
  const a = obj(r.agent, "agent");
  const t = a.t3 === undefined ? null : obj(a.t3, "agent.t3");
  const live = a.live === undefined ? null : obj(a.live, "agent.live");
  const bind = str(v, "bind", "voice");
  refuseWildcard(bind);
  return {
    linkSecret: str(r, "linkSecret", "config"),
    voice: {
      bind, pairPort: int(v, "pairPort", "voice"), linkPort: int(v, "linkPort", "voice"),
      livekitUrl: str(v, "livekitUrl", "voice"), room: str(v, "room", "voice"),
      python: str(v, "python", "voice"), stt: str(v, "stt", "voice"), tts: str(v, "tts", "voice"),
      memoryMaxMb: int(v, "memoryMaxMb", "voice"), verbosity: oneOf<Verbosity>(v, "verbosity", "voice", VERBOSITY),
    },
    agent: {
      voiceUrl: str(a, "voiceUrl", "agent"), project: str(a, "project", "agent"),
      model: str(a, "model", "agent"), effort: oneOf<Effort>(a, "effort", "agent", EFFORT),
      ...(t ? { t3: { url: str(t, "url", "agent.t3"), mode: oneOf<T3Mode>(t, "mode", "agent.t3", [...T3_MODES]) } } : {}),
      ...(live ? { live: { port: int(live, "port", "agent.live") } } : {}),
    },
  };
}
