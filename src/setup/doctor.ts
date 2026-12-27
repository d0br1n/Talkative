import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homeDir, livePath, loadConfig, RESEARCH_VOICE, pairedPath, type Config } from "../config";
import { loadRelay, relayPath, WHY, type Answer, type SavedRelay } from "../relay";
import { harnessesHere } from "./harnesses";
import { hasAddress, isVoiceSide, livekitCommand, MODELS, modelDir, paths, program, RESEARCH_MODEL, speechWorks } from "./parts";
import { byHand, foreign, manager, SERVICES } from "./services";
import type { Sys } from "./system";
import { tailscale, type Tailscale } from "./tailscale";

/** `todo`: `fix` does it. `owner`: only the owner can, and `fix` says what. */
export interface Step { id: string; title: string; state: "ok" | "todo" | "owner" | "info"; detail: string; fix?: string }

const read = (path: string): string => {
  try { return readFileSync(path, "utf8").trim(); } catch { return ""; }
};

function network(sys: Sys, t: Tailscale, talkative: string): Step {
  const step = { id: "tailscale", title: "Tailscale" };
  if (t.state === "up") return { ...step, state: "ok", detail: `${t.name || "this computer"} is ${t.ip}` };
  if (t.state === "stopped") return { ...step, state: "owner", detail: `installed, but ${t.why}`, fix: sys.platform === "darwin" ? "Open the Tailscale app and sign in" : "sudo tailscale up" };
  return {
    ...step, state: "owner", detail: `not installed. It is the private network between the phone and this computer. A relay can take its place: \`${talkative} relay\``,
    fix: sys.platform === "darwin" ? "Install it from https://tailscale.com/download and sign in" : "curl -fsSL https://tailscale.com/install.sh | sh, then sudo tailscale up",
  };
}

/** In place of Tailscale, when the owner has chosen it. */
function relayStep(saved: SavedRelay | null, answer: Answer | null, talkative: string): Step {
  const step = { id: "relay", title: "Relay" };
  // only the owner has the keys, and an agent should not see them
  const fix = `Run \`${talkative} relay\` in a terminal of your own`;
  if (!saved || !answer) return { ...step, state: "owner", detail: existsSync(relayPath()) ? `${relayPath()} is broken` : "chosen, but it has no address and keys yet", fix };
  if (answer === "ok") return { ...step, state: "ok", detail: "answers. The iPhone needs no Tailscale" };
  return {
    ...step, state: "owner", detail: WHY[answer],
    fix: { refused: fix, silent: "Check this computer's internet connection and the project on LiveKit's site", clock: "Set the right time on this computer" }[answer],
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
  const byRelay = config?.voice.relay === true;
  const saved = byRelay && here ? loadRelay() : null;
  // side by side: when things hang, this takes as long as the slowest
  const [net, m, engine, sound, voice, before, up, t3, answer] = await Promise.all([
    tailscale(sys), manager(sys), here && speechWorks(sys, python), status(bind && !byRelay ? `http://${bind}:7880/` : null).then((s) => s === 200),
    status(bind ? voicePage(config!.voice) : null).then((s) => s === voiceSays(config?.voice)),
    // by a relay the voice side has no pairing port: one that has was started before that was chosen
    status(bind && byRelay ? voicePage({ ...config!.voice, relay: false }) : null).then((s) => s !== undefined),
    status(live && `${live}/`).then((s) => s === 401),
    status(config?.agent.t3 ? `${config.agent.t3.url}/.well-known/t3/environment` : null).then((s) => s === 200),
    saved && sys.relay(saved),
  ]);
  const start: Pick<Step, "state" | "fix"> = m ? { state: "todo", fix: `${talkative} start` } : { state: "owner", fix: `Run these, ${byHand(sys, byRelay)}` };
  // where the voice side is another computer, this one needs a way to it all the same
  const steps: Step[] = byRelay && here ? [relayStep(saved, answer, talkative)] : [network(sys, net, talkative)];

  const configured = { id: "config", title: "Configuration" };
  if (broken) steps.push({ ...configured, state: "owner", detail: broken, fix: `Mend ${join(homeDir(), "config.json")}, or move it away and set up again` });
  else if (!bind) steps.push({ ...configured, state: "todo", detail: "none yet", fix: SETUP });
  else if (!here) steps.push({ ...configured, state: "ok", detail: `the voice side is on another computer, ${bind}` });
  else if (byRelay) {
    steps.push(hasAddress(sys, bind)
      ? { ...configured, state: "ok", detail: "the phone reaches it by the relay" }
      : { ...configured, state: "todo", detail: `the agent side reaches it on ${bind}, which this computer does not have now. Turn Tailscale on, or let it listen to this computer only`, fix: `${SETUP} --bind 127.0.0.1` });
  }
  else if (net.state === "up" && bind !== net.ip && (bind.startsWith("127.") || !hasAddress(sys, bind))) {
    steps.push({ ...configured, state: "todo", detail: `it listens on ${bind}, but this computer is ${net.ip} on Tailscale now. The iPhone has to pair again after this`, fix: `${SETUP} --bind ${net.ip}` });
  } else if (bind.startsWith("127.")) steps.push({ ...configured, state: "ok", detail: "it listens to this computer only, until Tailscale is on" });
  else steps.push({ ...configured, state: "ok", detail: `the phone reaches it on ${bind}${hasAddress(sys, bind) ? "" : ", when Tailscale is on"}` });

  if (here) {
    const missing = Object.entries(MODELS).filter(([name]) => !modelDir(sys, name));
    steps.push(missing.length
      ? { id: "models", title: "Speech models", state: "todo", detail: `${missing.reduce((n, [, d]) => n + d.mb, 0)} MB to download`, fix: SETUP }
      : config?.voice.tts === RESEARCH_VOICE && !modelDir(sys, RESEARCH_MODEL)
        ? { id: "models", title: "Speech models", state: "todo", detail: "the voice that is set is not there, and the setup changes to the one that is", fix: SETUP }
        : { id: "models", title: "Speech models", state: "ok", detail: "there" });
    steps.push(engine
      ? { id: "speech", title: "Speech engine", state: "ok", detail: "loads" }
      : { id: "speech", title: "Speech engine", state: "todo", detail: sys.exists(python) ? "does not load" : "not installed", fix: SETUP });
    if (!byRelay) steps.push(sound || livekitCommand(sys)
      ? { id: "livekit", title: "LiveKit", state: "ok", detail: sound ? "running" : "installed" }
      : sys.platform === "darwin"
        ? { id: "livekit", title: "LiveKit", state: "owner", detail: "not installed. It carries the sound", fix: "brew install livekit" }
        : { id: "livekit", title: "LiveKit", state: "todo", detail: "not installed. It carries the sound", fix: SETUP });
    steps.push((sound || byRelay) && voice && !before
      ? { id: "voice", title: "Voice side", state: "ok", detail: "running" }
      : { id: "voice", title: "Voice side", detail: !voice ? "not running" : before ? "running since before the relay was chosen, and does not use it yet" : "running, but LiveKit is not", ...start });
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

  // what an agent can finish for the harness it runs in. Any of them may be one that the owner does not want to talk to
  if (config?.agent.live) {
    for (const { id, name, missing } of harnessesHere(sys)) {
      if (missing) steps.push({ id: `harness-${id}`, title: name, state: "info", detail: `its sessions are not linked yet. ${missing.what}`, fix: missing.fix });
    }
  }

  if (here) {
    const paired = read(pairedPath());
    steps.push(paired
      ? { id: "phone", title: "iPhone", state: "ok", detail: `paired on ${paired.slice(0, 10)}` }
      // versions before 0.5 kept no record of it, but a phone that was in left its log
      : !byRelay && !sys.exists(pairedPath()) && sys.exists(join(homeDir(), "phone.log"))
        ? { id: "phone", title: "iPhone", state: "ok", detail: "paired with an earlier version" }
        : { id: "phone", title: "iPhone", state: "owner", detail: !byRelay && net.state === "up" && !net.phone ? "not paired, and no iPhone is on your Tailscale network yet" : "not paired", fix: `${talkative} pair` });
  }
  return steps;
}

/** A page of the voice side that tells it runs: its pairing port, or, by a relay, the one for the agent side. */
export const voicePage = (v: Config["voice"]): string => `http://${v.bind}:${v.relay ? v.linkPort : v.pairPort}/`;
export const voiceSays = (v: Config["voice"] | undefined): number => (v?.relay ? 426 : 404);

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
