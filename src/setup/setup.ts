import { homedir } from "node:os";
import { join } from "node:path";
import { flag, UsageError } from "../cli";
import { homeDir, initConfig, LIVE_PORT, loadConfig, setBind, setLive, setPython } from "../config";
import { writeLivekitConfig } from "../voice/livekit";
import { doctor } from "./doctor";
import { fetchLivekit, fetchModels, hasAddress, installSpeech, isVoiceSide, paths, speechWorks } from "./parts";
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
  const net = await tailscale(sys);
  const bind = flag(args, "bind") ?? (exists ? undefined : net.state === "up" ? net.ip : undefined);
  if (!exists && !bind) {
    console.error("Tailscale is not up, so there is no address the phone could reach. Sign in to Tailscale first (`talkative doctor`), or give one with --bind.");
    return 1;
  }
  if (bind && !hasAddress(sys, bind)) {
    console.error(`This computer does not have the address ${bind}. If it is its Tailscale address, turn Tailscale on first.`);
    return 1;
  }
  if (!exists) initConfig({ bind: bind!, project: homedir(), live: true });
  else if (bind) setBind(bind);
  const { voice } = loadConfig();
  if (isVoiceSide(sys, voice.bind)) {
    writeLivekitConfig(voice.bind);
    // ours is brought up to date too, for a new version of the program; another one only has to work
    const speech = async () => (voice.python !== join(paths().venv, "bin", "python") && (await speechWorks(sys, voice.python)) ? null : installSpeech(sys, say));
    // one that fails does not cut the others short: what they get stays
    const [python, models, livekit] = await Promise.allSettled([speech(), fetchModels(sys, say), fetchLivekit(sys, say)]);
    if (python.status === "fulfilled" && python.value) setPython(python.value);
    for (const r of [python, models, livekit]) if (r.status === "rejected") throw r.reason;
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
    console.error(`There is no service manager for your user here. Run these, ${byHand(sys)}.`);
    return 1;
  }
  const here = isVoiceSide(sys, config.voice.bind);
  if (here && !hasAddress(sys, config.voice.bind)) {
    console.error(`This computer does not have the address ${config.voice.bind} now: Tailscale is off, or gave it another one. \`talkative doctor\` says which.`);
    return 1;
  }
  const own = args.includes("--force") ? [] : foreign(m, SERVICES);
  // one that runs otherwise, in Docker for example, has the port
  const sound = (await sys.get(`http://${config.voice.bind}:7880/`))?.status === 200 && !(await m.running("livekit"));
  const which: Service[] = SERVICES.filter((s) => (here || s === "agent") && !own.includes(s) && !(s === "livekit" && sound));
  for (const s of which) write(m, s);
  if (which.length) await m.start(which);
  if (own.length) say(`Left alone, because you wrote them yourself: ${own.map((s) => m.file(s)).join(", ")}. Restart them to use this version, or replace them with --force.`);
  if (sound) say("LiveKit runs already, and was left as it is.");
  if (which.length) say(`Started: ${which.join(", ")}. They start again when you log in.`);
  if (!here) return 0;
  for (const until = Date.now() + 30_000; Date.now() < until; await Bun.sleep(500)) {
    if ((await sys.get(`http://${config.voice.bind}:${config.voice.pairPort}/`))?.status === 404) return 0;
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
  setLive(on ? (loadConfig().agent.live ?? { port: LIVE_PORT }) : null);
  say(`Sessions in terminals are ${on ? "on" : "off"}. Restart the agent side to use it (\`talkative start\`).`);
  return 0;
}
