import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { UsageError } from "../cli";
import { clearPaired, homeDir, initConfig, loadConfig, setBind, setRelay, setRoom } from "../config";
import { asRelay, checkRelay, loadRelay, relayPath, saveRelay, WHY, type Relay } from "../relay";
import { hiddenInput, type Input } from "./hidden";
import { isVoiceSide, program } from "./parts";
import type { Sys } from "./system";
import { tailscale } from "./tailscale";

type Say = (s: string) => void;

const QUESTIONS = [
  ["address", "The project's address, wss://…: "],
  ["apiKey", "API key: "],
  ["apiSecret", "API secret: "],
] as const;

/** As LiveKit's site offers them to copy: `LIVEKIT_API_KEY=…`. */
const bare = (line: string): string => line.trim().replace(/^(export\s+)?LIVEKIT_[A-Z_]+\s*=\s*/, "").replace(/^(["'])(.*)\1$/, "$2");

/**
 * The phone comes by a relay from now on: the owner's own LiveKit project. They type its keys themselves, in a
 * terminal of their own, so that no conversation with an agent ever has them. `off` goes back.
 */
export async function relay(sys: Sys, args: string[], say: Say = console.log, input: () => Input = hiddenInput): Promise<number> {
  if (args.length > 1 || (args[0] !== undefined && args[0] !== "off")) throw new UsageError("usage: talkative relay [off]");
  if (args[0] === "off") return off(sys, say);
  say("Talkative's sound and messages can go through a LiveKit project of yours, encrypted so that it can't read them.");
  say("Copy these from the project's settings on LiveKit's site. Nothing you type or paste is shown.");
  const typed = { address: "", apiKey: "", apiSecret: "" };
  const { ask, close } = input();
  try {
    for (const [name, question] of QUESTIONS) {
      const line = await ask(question);
      if (line === null) {
        console.error("Nothing was changed. This asks for keys: run it in a terminal of your own, not through an agent.");
        return 1;
      }
      typed[name] = bare(line);
    }
  } finally {
    close();
  }
  const given = asRelay(typed);
  if (typeof given === "string") {
    console.error(`${given} Nothing was changed.`);
    return 1;
  }
  const answer = await checkRelay(given);
  if (answer !== "ok") {
    console.error(`${WHY[answer]} Nothing was changed.`);
    return 1;
  }
  const was = loadRelay();
  const here = existsSync(join(homeDir(), "config.json"));
  const same = was && (["address", "apiKey", "apiSecret"] as const).every((k) => was[k] === given[k]);
  // the same one, typed again, keeps the phone
  saveRelay({ ...given, ...(same && { pairing: was.pairing }) });
  say("The relay answers, and accepts the keys.");
  if (!here) {
    initConfig({ bind: "127.0.0.1", project: homedir(), live: true, relay: true });
    say(`Now run \`${program(sys)} setup\`.`);
    return 0;
  }
  if (same && was.pairing && loadConfig().voice.relay) {
    say("They are the ones it uses already. The iPhone stays paired.");
    return 0;
  }
  clearPaired();
  setRelay(true);
  say(`Run \`${program(sys)} start\` to use it, then \`${program(sys)} pair\`: the iPhone has to pair again. \`${program(sys)} relay off\` goes back.`);
  return 0;
}

async function off(sys: Sys, say: Say): Promise<number> {
  const { voice } = loadConfig();
  if (!voice.relay) {
    say("The relay is off already.");
    return 0;
  }
  const net = await tailscale(sys);
  setRelay(false);
  clearPaired();
  // the phone of the relay is no longer the paired one, also when the relay is turned on again
  const saved = loadRelay() as Relay | null;
  if (saved) saveRelay({ address: saved.address, apiKey: saved.apiKey, apiSecret: saved.apiSecret });
  if (voice.bind.startsWith("127.")) {
    if (net.state === "up") setBind(net.ip);
    else say("Without the relay the iPhone needs Tailscale, which is not up on this computer. `talkative doctor` says how to get it.");
  }
  say(`The relay is off. Its keys are still in ${join(homeDir(), "relay.json")}: delete that file to forget them.`);
  say(`Run \`${program(sys)} setup\`, then \`${program(sys)} start\` and \`${program(sys)} pair\`: the iPhone has to pair again.`);
  return 0;
}

/** Forget the phone, a lost one for example. The voice side sees it within a second. */
export function unpair(sys: Sys, say: Say = console.log): number {
  const { voice } = loadConfig();
  // a copy of the config on the computer with the agents: nobody reads the room or the pairing there
  if (!isVoiceSide(sys, voice.bind)) {
    console.error(`The voice side is on another computer, ${voice.bind}, and only that one can unpair the iPhone: run this there. Nothing was changed.`);
    return 1;
  }
  const saved = voice.relay ? loadRelay() : null;
  // the voice side goes on with what it read before
  if (voice.relay && !saved && existsSync(relayPath())) {
    console.error(`${relayPath()} is broken, so nothing was changed, and the iPhone may still be paired. Mend it and run this again, or type the relay's keys again: \`${program(sys)} relay\` forgets the iPhone too.`);
    return 1;
  }
  if (saved) saveRelay({ ...saved, pairing: undefined });
  // with a relay too: until the next start the voice side may still be the one without it
  setRoom(`talkative-${randomBytes(8).toString("hex")}`);
  clearPaired();
  say("The iPhone is no longer paired, and can't talk to this computer any more. `talkative pair` pairs one again.");
  return 0;
}
