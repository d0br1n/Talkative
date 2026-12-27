import { homedir } from "node:os";
import { join } from "node:path";
import { flag, UsageError } from "../cli";
import { homeDir, initConfig, leaveResearchVoice, loadConfig, setBind, setPython, setTerminals } from "../config";
import { loadOrCreateKeys, writeLivekitConfig } from "../voice/livekit";
import { loadRelay } from "../relay";
import { doctor, voicePage, voiceSays } from "./doctor";
import { fetchLivekit, fetchModels, hasAddress, installSpeech, isVoiceSide, modelDir, paths, program, RESEARCH_MODEL, speechWorks } from "./parts";
import { byHand, foreign, manager, SERVICES, unitFile, write, type Service } from "./services";
import type { Sys } from "./system";
import { tailscale } from "./tailscale";

type Say = (s: string) => void;

/**
 * Everything that stays inside `~/.talkative` and needs no decision: the speech engine and models, LiveKit, the
 * configuration. Safe to repeat. Starting it is `start`, because that is what others can reach.
 */
export async function setup(sys: Sys, args: string[], say: Say = console.log): Promise<number> {
  const exists = sys.exists(join(homeDir(), "config.json"));
  // chosen here, or by typing its keys before
  const relay = args.includes("--relay") || (!exists && loadRelay() !== null);
  if (exists && relay && !loadConfig().voice.relay) {
    console.error(`This computer is set up already. \`${program(sys)} relay\` changes it to a relay.`);
    return 1;
  }
  const net = await tailscale(sys);
  // by a relay nobody has to reach this computer
  const bind = flag(args, "bind") ?? (exists ? undefined : relay ? "127.0.0.1" : net.state === "up" ? net.ip : undefined);
  if (!exists && !bind) {
    console.error(`Tailscale is not up, so there is no address the phone could reach. Sign in to Tailscale first (\`${program(sys)} doctor\`), or give one with --bind. Or do without it: \`${program(sys)} setup --relay\`.`);
    return 1;
  }
  if (bind && !hasAddress(sys, bind)) {
    console.error(`This computer does not have the address ${bind}. If it is its Tailscale address, turn Tailscale on first.`);
    return 1;
  }
  if (!exists) initConfig({ bind: bind!, project: homedir(), live: true, relay });
  else if (bind) setBind(bind);
  const { voice } = loadConfig();
  if (isVoiceSide(sys, voice.bind)) {
    if (voice.relay) loadOrCreateKeys(); // they also say that the voice side is on this computer
    else writeLivekitConfig(voice.bind);
    // ours is brought up to date too, for a new version of the program; another one only has to work
    const speech = async () => (voice.python !== join(paths().venv, "bin", "python") && (await speechWorks(sys, voice.python)) ? null : installSpeech(sys, say));
    const models = async () => {
      await fetchModels(sys, say);
      if (leaveResearchVoice(modelDir(sys, RESEARCH_MODEL) !== null)) say(`The voice is Kristin from the next start on, because the old one, Lessac, is for research only. Run \`${program(sys)} start\` to hear it.`);
    };
    // one that fails does not cut the others short: what they get stays
    const [python, got, livekit] = await Promise.allSettled([speech(), models(), voice.relay ? true : fetchLivekit(sys, say)]);
    if (python.status === "fulfilled" && python.value) setPython(python.value);
    for (const r of [python, got, livekit]) if (r.status === "rejected") throw r.reason;
    if (livekit.status === "fulfilled" && !livekit.value) say("LiveKit has no build for this computer that could be downloaded here: `brew install livekit`.");
  } else say(`The voice side is on another computer, ${voice.bind}, and so are the speech engine and LiveKit.`);
  say("");
  await doctor(sys, false, say);
  return 0;
}

/** Start everything now and at every login. */
export async function start(sys: Sys, args: string[], say: Say = console.log): Promise<number> {
  const config = loadConfig();
  const m = await manager(sys);
  if (!m) {
    console.error(`There is no service manager for your user here. Run these, ${byHand(sys, config.voice.relay)}.`);
    return 1;
  }
  const here = isVoiceSide(sys, config.voice.bind);
  if (here && !hasAddress(sys, config.voice.bind)) {
    console.error(`This computer does not have the address ${config.voice.bind} now: Tailscale is off, or gave it another one. \`talkative doctor\` says which.`);
    return 1;
  }
  const byRelay = config.voice.relay === true;
  if (here && byRelay && !loadRelay()) {
    console.error(`The relay has no address and keys yet. Run \`${program(sys)} relay\` in a terminal of your own first.`);
    return 1;
  }
  const own = args.includes("--force") ? [] : foreign(m, SERVICES);
  // one that runs otherwise, in Docker for example, has the port
  const sound = !byRelay && (await sys.get(`http://${config.voice.bind}:7880/`))?.status === 200 && !(await m.running("livekit"));
  const which: Service[] = SERVICES.filter((s) => (here || s === "agent") && !own.includes(s) && !(s === "livekit" && (sound || byRelay)));
  // from before the relay: nothing uses it now
  if (byRelay && !own.includes("livekit") && sys.exists(m.file("livekit"))) await m.remove(["livekit"]);
  for (const s of which) write(m, s);
  if (which.length) await m.start(which);
  if (own.length) say(`Left alone, because you wrote them yourself: ${own.map((s) => m.file(s)).join(", ")}. Restart them to use this version, or replace them with --force.`);
  if (sound) say("LiveKit runs already, and was left as it is.");
  if (which.length) say(`Started: ${which.join(", ")}. They start again when you log in.`);
  if (!here) return 0;
  for (const until = Date.now() + 30_000; Date.now() < until; await Bun.sleep(500)) {
    if ((await sys.get(voicePage(config.voice)))?.status === voiceSays(config.voice)) return 0;
  }
  console.error(`The voice side has not come up yet. What it says: ${m.logs("voice")}`);
  return 1;
}

/** Stop everything and take the services away. What they made stays. */
export async function uninstall(sys: Sys, say: Say = console.log): Promise<number> {
  const m = await manager(sys);
  const files = sys.platform === "linux" ? SERVICES.map((s) => unitFile(sys, s)).filter(sys.exists) : [];
  if (!m && files.length) {
    console.error(`Nothing was stopped or removed: \`systemctl --user\` does not answer here. Run this again in a terminal of your own. The services are ${files.join(", ")}.`);
    return 1;
  }
  if (m) {
    const own = foreign(m, SERVICES);
    const which = SERVICES.filter((s) => !own.includes(s) && sys.exists(m.file(s)));
    await m.remove(which);
    say(which.length ? `Stopped and removed: ${which.join(", ")}.` : "There were no services of ours.");
    if (own.length) say(`Left alone, because you wrote them yourself: ${own.map((s) => m.file(s)).join(", ")}.`);
  }
  say(`The program, the models, the configuration and the pairing are in ${homeDir()}. Delete that folder to remove them.`);
  return 0;
}

export function live(args: string[], say: Say = console.log): number {
  const on = args[0] === "on";
  if (!on && args[0] !== "off") throw new UsageError("usage: talkative live <on | off>");
  setTerminals(on);
  say(`Sessions in terminals are ${on ? "on" : "off"}. Restart the agent side to use it (\`talkative start\`).`);
  return 0;
}
