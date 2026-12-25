import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homeDir, livePath, loadConfig, pairedPath, type Config } from "../config";
import { hasAddress, isVoiceSide, livekitCommand, MODELS, modelDir, paths, program, speechWorks } from "./parts";
import { byHand, foreign, manager, SERVICES } from "./services";
import type { Sys } from "./system";
import { tailscale, type Tailscale } from "./tailscale";

/** `todo`: `fix` does it. `owner`: only the owner can, and `fix` says what. */
export interface Step { id: string; title: string; state: "ok" | "todo" | "owner" | "info"; detail: string; fix?: string }

const read = (path: string): string => {
  try { return readFileSync(path, "utf8").trim(); } catch { return ""; }
};

function network(sys: Sys, t: Tailscale): Step {
  const step = { id: "tailscale", title: "Tailscale" };
  if (t.state === "up") return { ...step, state: "ok", detail: `${t.name || "this computer"} is ${t.ip}` };
  if (t.state === "stopped") return { ...step, state: "owner", detail: `installed, but ${t.why}`, fix: sys.platform === "darwin" ? "Open the Tailscale app and sign in" : "sudo tailscale up" };
  return {
    ...step, state: "owner", detail: "not installed. It is the private network between the phone and this computer",
    fix: sys.platform === "darwin" ? "Install it from https://tailscale.com/download and sign in" : "curl -fsSL https://tailscale.com/install.sh | sh, then sudo tailscale up",
  };
}

/** Look, and change nothing. In the order in which things have to happen. */
export async function examine(sys: Sys): Promise<Step[]> {
  // an agent's sandbox: from in there nothing seems to run
  if (process.env.CODEX_SANDBOX_NETWORK_DISABLED || !sys.addresses().some((a) => !/^(127\.|::1$)/.test(a))) {
    return [{ id: "network", title: "Network", state: "owner", detail: "there is none here, so nothing could be checked", fix: "In an agent's sandbox: run this outside it. Otherwise connect this computer" }];
  }
  let config: Config | null = null;
  let broken = "";
  try { config = loadConfig(); } catch (e) { if (!/ENOENT/.test(String(e))) broken = (e as Error).message; }
  const talkative = program(sys);
  const SETUP = `${talkative} setup`;

  // the voice side may be another computer: then only the agent side is of interest here
  const bind = config?.voice.bind;
  const here = !bind || isVoiceSide(sys, bind);
  const python = config?.voice.python ?? join(paths().venv, "bin", "python");
  const status = async (url: string | null) => (url ? (await sys.get(url))?.status : undefined);
  const live = config?.agent.live ? liveUrl() : null;
  // side by side: when things hang, this takes as long as the slowest
  const [net, m, engine, sound, voice, up, t3] = await Promise.all([
    tailscale(sys), manager(sys), here && speechWorks(sys, python), status(bind ? `http://${bind}:7880/` : null).then((s) => s === 200),
    status(bind ? `http://${bind}:${config!.voice.pairPort}/` : null).then((s) => s === 404), status(live && `${live}/`).then((s) => s === 401),
    status(config?.agent.t3 ? `${config.agent.t3.url}/.well-known/t3/environment` : null).then((s) => s === 200),
  ]);
  const start: Pick<Step, "state" | "fix"> = m ? { state: "todo", fix: `${talkative} start` } : { state: "owner", fix: `Run these, ${byHand(sys)}` };
  const steps: Step[] = [network(sys, net)];

  const configured = { id: "config", title: "Configuration" };
  if (broken) steps.push({ ...configured, state: "owner", detail: broken, fix: `Mend ${join(homeDir(), "config.json")}, or move it away and set up again` });
  else if (!bind) steps.push({ ...configured, state: "todo", detail: "none yet", fix: SETUP });
  else if (!here) steps.push({ ...configured, state: "ok", detail: `the voice side is on another computer, ${bind}` });
  else if (net.state === "up" && bind !== net.ip && (bind.startsWith("127.") || !hasAddress(sys, bind))) {
    steps.push({ ...configured, state: "todo", detail: `it listens on ${bind}, but this computer is ${net.ip} on Tailscale now. The iPhone has to pair again after this`, fix: `${SETUP} --bind ${net.ip}` });
  } else steps.push({ ...configured, state: "ok", detail: `the phone reaches it on ${bind}${hasAddress(sys, bind) ? "" : ", when Tailscale is on"}` });

  if (here) {
    const missing = Object.entries(MODELS).filter(([name]) => !modelDir(sys, name));
    steps.push(missing.length
      ? { id: "models", title: "Speech models", state: "todo", detail: `${missing.reduce((n, [, d]) => n + d.mb, 0)} MB to download`, fix: SETUP }
      : { id: "models", title: "Speech models", state: "ok", detail: "there" });
    steps.push(engine
      ? { id: "speech", title: "Speech engine", state: "ok", detail: "loads" }
      : { id: "speech", title: "Speech engine", state: "todo", detail: sys.exists(python) ? "does not load" : "not installed", fix: SETUP });
    steps.push(sound || livekitCommand(sys)
      ? { id: "livekit", title: "LiveKit", state: "ok", detail: sound ? "running" : "installed" }
      : sys.platform === "darwin"
        ? { id: "livekit", title: "LiveKit", state: "owner", detail: "not installed. It carries the sound", fix: "brew install livekit" }
        : { id: "livekit", title: "LiveKit", state: "todo", detail: "not installed. It carries the sound", fix: SETUP });
    steps.push(sound && voice
      ? { id: "voice", title: "Voice side", state: "ok", detail: "running" }
      : { id: "voice", title: "Voice side", detail: voice ? "running, but LiveKit is not" : "not running", ...start });
    if (m) {
      const own = foreign(m, SERVICES);
      if (own.length) steps.push({ id: "units", title: "Services", state: "info", detail: `you wrote these yourself, and \`start\` leaves them alone: ${own.join(", ")}. Restart them for a new version, or let \`start --force\` replace them` });
      if (sys.platform === "linux") {
        const linger = (await sys.run(["loginctl", "show-user", String(process.getuid?.() ?? ""), "-p", "Linger"])).out;
        if (/Linger=no/.test(linger)) steps.push({ id: "linger", title: "After you log out", state: "info", detail: "it stops when you log out of this computer, and starts when you log in", fix: "loginctl enable-linger" });
      }
    }
  }

  if (config) {
    const terminals = { id: "live", title: "Sessions in terminals" };
    steps.push(!config.agent.live
      ? { ...terminals, state: "info", detail: config.agent.t3 ? "off: the phone has those of T3 Code only" : `off: the phone talks to a Claude of its own in ${config.agent.project}, which this replaces`, fix: `${talkative} live on` }
      : up
        ? { ...terminals, state: "ok", detail: "the agent side listens for them" }
        : { ...terminals, detail: "the agent side is not running", ...start });
    if (config.agent.t3) {
      steps.push(t3
        ? { id: "t3", title: "T3 Code", state: "ok", detail: "answers" }
        : { id: "t3", title: "T3 Code", state: "owner", detail: `does not answer at ${config.agent.t3.url}`, fix: "Start T3 Code" });
    }
  }

  if (here) {
    const paired = read(pairedPath());
    steps.push(paired
      ? { id: "phone", title: "iPhone", state: "ok", detail: `paired on ${paired.slice(0, 10)}` }
      // versions before 0.5 kept no record of it, but a phone that was in left its log
      : !sys.exists(pairedPath()) && sys.exists(join(homeDir(), "phone.log"))
        ? { id: "phone", title: "iPhone", state: "ok", detail: "paired with an earlier version" }
        : { id: "phone", title: "iPhone", state: "owner", detail: net.state === "up" && !net.phone ? "not paired, and no iPhone is on your Tailscale network yet" : "not paired", fix: `${talkative} pair` });
  }
  return steps;
}

const MARK: Record<Step["state"], string> = { ok: "ok", todo: "to do", owner: "yours", info: "note" };

export function table(steps: Step[]): string {
  const wide = Math.max(...steps.map((s) => s.title.length));
  return steps.map((s) => `${MARK[s.state].padEnd(5)}  ${s.title.padEnd(wide)}  ${s.detail}${s.fix ? `\n${" ".repeat(9 + wide)}→ ${s.fix}` : ""}`).join("\n");
}

/** Where the bridges find the agent side, if it ever ran. */
function liveUrl(): string | null {
  try { return String(JSON.parse(readFileSync(livePath(), "utf8")).url); } catch { return null; }
}

/** `--json` is for the setup skill. The exit code is 0 when nothing is left to do. */
export async function doctor(sys: Sys, json: boolean, print: (s: string) => void = console.log): Promise<number> {
  const steps = await examine(sys);
  const next = steps.find((s) => s.state === "todo" || s.state === "owner");
  print(json ? JSON.stringify({ ready: !next, next: next?.id ?? null, steps }, null, 2) : table(steps));
  return next ? 1 : 0;
}
