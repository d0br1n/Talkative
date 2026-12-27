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
    /** The phone comes by the relay in `relay.json`, and `livekitUrl`, `room` and `pairPort` are not used. */
    relay?: boolean;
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

export interface LiveSettings {
  port: number;
  /** The harnesses whose sessions are left out, by the name in their ids: `codex`. */
  off?: string[];
}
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

/** The voice of a new computer, and the one up to 0.7.0, whose recordings are for research only. Both are in bench/tts.py. */
export const VOICE = "piper-kristin";
export const RESEARCH_VOICE = "piper-medium";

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

/** The Python that has the speech engine. */
export const setPython = (python: string): void => change((raw) => void (raw.voice.python = python));

/** This computer's address changed: it is in every address of its own that the config holds. */
export function setBind(bind: string): void {
  refuseWildcard(bind);
  const { bind: was, relay } = loadConfig().voice;
  if (was === bind) return;
  change((raw) => {
    raw.voice.bind = bind;
    raw.voice.livekitUrl = raw.voice.livekitUrl.replace(`//${was}:`, `//${bind}:`);
    raw.agent.voiceUrl = raw.agent.voiceUrl.replace(`//${was}:`, `//${bind}:`);
  });
  // the phone knows the old one, unless it comes by a relay
  if (!relay) clearPaired();
}

/** The phone comes by the relay from the next start on, or no longer. */
export const setRelay = (on: boolean): void => change(({ voice }) => {
  if (on) voice.relay = true;
  else delete voice.relay;
});

/** Without a relay, the room is what the phone's token is good for: in another one, it is a stranger's. */
export const setRoom = (room: string): void => change((raw) => void (raw.voice.room = room));

/** Point the agent side at a T3 Code server, or away from it. */
export const setT3 = (t3: T3Settings | null): void => change(({ agent }) => {
  if (t3) agent.t3 = t3;
  else delete agent.t3;
});

/** Let sessions in terminals report to the agent side, or not. What was set about them waits for when they are on again. */
export const setTerminals = (on: boolean): void => change(({ agent }) => {
  if (on) agent.live ??= agent.liveWas ?? { port: LIVE_PORT };
  else agent.liveWas = agent.live ?? agent.liveWas;
  delete agent[on ? "liveWas" : "live"];
});

/** The harnesses whose sessions are left out. */
export const setHarnessesOff = (off: string[]): void => change(({ agent }) => {
  const { off: _, ...live } = agent.live;
  agent.live = off.length ? { ...live, off } : live;
});

/** The engine that speaks, and the one that listens, as the owner chose them. */
export const setSpeech = (to: { tts?: string; stt?: string }): void =>
  change((raw) => void Object.assign(raw.voice, to, to.tts !== undefined && { ttsChosen: true }));

/** How long the replies are, as the owner chose it. */
export const setVerbosity = (v: Verbosity): void => change((raw) => void (raw.voice.verbosity = v));

/** From the voice for research only to the free one. Not when the owner chose it and it is `there`. True when that changed it. */
export function leaveResearchVoice(there: boolean): boolean {
  if (loadConfig().voice.tts !== RESEARCH_VOICE) return false;
  let left = false;
  change(({ voice }) => {
    if (voice.ttsChosen && there) return;
    voice.tts = VOICE;
    left = true;
  });
  return left;
}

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

/** No phone is paired. */
export const clearPaired = (): void => writeSecretFile(pairedPath(), "");

/** Left by `talkative pair` for the voice side: a new code, please. */
export const pairRequestPath = (): string => join(homeDir(), "pair-request");

/** `live`: talk to the sessions in terminals. Otherwise the agent side runs a Claude of its own in `project`. */
export function initConfig(o: { bind: string; project: string; force?: boolean; live?: boolean; relay?: boolean }): Config {
  refuseWildcard(o.bind);
  if (!o.force && existsSync(join(homeDir(), "config.json"))) {
    throw new Error("config.json already exists; --force overwrites it and rotates linkSecret (a copied laptop config stops working)");
  }
  if (!o.bind) throw new Error("config: bind is required");
  const config: Config = {
    linkSecret: randomBytes(32).toString("hex"),
    voice: {
      bind: o.bind, pairPort: 7890, linkPort: 7891,
      livekitUrl: `ws://${o.bind}:7880`, room: "talkative", ...(o.relay ? { relay: true } : {}),
      python: join(REPO, ".venv", "bin", "python"), stt: "moonshine-base", tts: VOICE, memoryMaxMb: 3072,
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
const names = (o: Record<string, unknown>, k: string, at: string): string[] => {
  const v = o[k] ?? [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`config: ${at}.${k} must be a list of names`);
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
  if (v.relay !== undefined && typeof v.relay !== "boolean") throw new Error("config: voice.relay must be true or false");
  return {
    linkSecret: str(r, "linkSecret", "config"),
    voice: {
      bind, pairPort: int(v, "pairPort", "voice"), linkPort: int(v, "linkPort", "voice"),
      livekitUrl: str(v, "livekitUrl", "voice"), room: str(v, "room", "voice"), ...(v.relay ? { relay: true } : {}),
      python: str(v, "python", "voice"), stt: str(v, "stt", "voice"), tts: str(v, "tts", "voice"),
      memoryMaxMb: int(v, "memoryMaxMb", "voice"), verbosity: oneOf<Verbosity>(v, "verbosity", "voice", VERBOSITY),
    },
    agent: {
      voiceUrl: str(a, "voiceUrl", "agent"), project: str(a, "project", "agent"),
      model: str(a, "model", "agent"), effort: oneOf<Effort>(a, "effort", "agent", EFFORT),
      ...(t ? { t3: { url: str(t, "url", "agent.t3"), mode: oneOf<T3Mode>(t, "mode", "agent.t3", [...T3_MODES]) } } : {}),
      ...(live ? { live: { port: int(live, "port", "agent.live"), ...(live.off === undefined ? {} : { off: names(live, "off", "agent.live") }) } } : {}),
    },
  };
}
