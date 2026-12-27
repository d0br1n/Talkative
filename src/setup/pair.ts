import { existsSync, readFileSync, rmSync } from "node:fs";
import { codePath, loadConfig, pairedPath, pairRequestPath, writeSecretFile } from "../config";
import { loadRelay } from "../relay";
import { DEFAULT_PAIR_PORT, pairLink } from "../shared/pair-link";
import { isVoiceSide } from "./parts";
import { beside, terminalQr } from "./qr";
import { direct, system, type Sys } from "./system";

const read = (path: string): string => {
  try { return readFileSync(path, "utf8").trim(); } catch { return ""; }
};

/** The screen the owner scans. The QR code comes last: in a small window the end is what stays in view. */
export function pairScreen(o: { host: string; port: number; code: string }): string {
  return [
    "Scan this with your iPhone's camera or with Talkative. The phone must be on your Tailscale network.",
    `Or type it in the app.  Address: ${o.host}${o.port === DEFAULT_PAIR_PORT ? "" : `:${o.port}`}  Code: ${o.code}  (it works once)`,
    terminalQr(pairLink(o)),
  ].join("\n");
}

/** The screen for a relay. The words are beside the code: with it alone, a terminal of 24 lines is full. */
export function relayScreen(link: string): string {
  const code = terminalQr(link);
  const high = code.split("\n").length;
  // the name of the project is in it, and a long one makes it larger
  const cut = high > 23 ? ["", "If it is cut off, make this", `window ${high + 1} lines high.`] : [];
  return beside(code, ["Scan this with your", "iPhone's camera or with", "Talkative.", "", "It works once, for five", "minutes. Keep it to", "yourself until then.", ...cut]);
}

interface PairOptions { sys?: Sys; wait?: boolean; print?: (s: string) => void; everyMs?: number }

/** Show the QR code. In a terminal of the owner's, stay until the phone has used it. */
export async function pair(o: PairOptions = {}): Promise<number> {
  const print = o.print ?? console.log;
  const { bind, pairPort, relay } = loadConfig().voice;
  if (!isVoiceSide(o.sys ?? system, bind)) {
    console.error(`The voice side is on another computer, ${bind}, and the iPhone pairs with that one: run this there.`);
    return 1;
  }
  if (relay) return pairByRelay(o);
  const page = `http://${bind}:${pairPort}/`;
  direct(page);
  const answers = await fetch(page, { signal: AbortSignal.timeout(3_000) }).then(() => true, () => false);
  const code = read(codePath());
  if (!answers || !code) {
    console.error("The voice side is not running, so there is no code to pair with. `talkative doctor` says what is missing.");
    return 1;
  }
  const before = read(pairedPath());
  if (bind.startsWith("127.")) print("This voice side only listens on this computer: no phone can reach it. Set it up with its Tailscale address.\n");
  print(pairScreen({ host: bind, port: pairPort, code }));
  if (!(o.wait ?? process.stdout.isTTY)) return 0;
  print("Waiting for the phone. Press ctrl-c to leave.");
  for (;;) {
    await Bun.sleep(o.everyMs ?? 500);
    // read first, written last: the new code after a pairing is not taken for a restart
    const changed = read(codePath()) !== code;
    if (read(pairedPath()) !== before) {
      print("Paired. Say something to your phone.");
      return 0;
    }
    if (changed) {
      print("The code has changed, because the voice side restarted. Run this again.");
      return 1;
    }
  }
}

/** There is no code until somebody asks for one: the voice side then waits for the phone in a room at the relay. */
async function pairByRelay(o: PairOptions & { limitMs?: number }): Promise<number> {
  const print = o.print ?? console.log;
  const every = o.everyMs ?? 200;
  if (!loadRelay()) {
    console.error("This computer has no relay yet. Run `talkative relay` in a terminal of your own.");
    return 1;
  }
  const [old, before] = [read(codePath()), read(pairedPath())];
  writeSecretFile(pairRequestPath(), "");
  let code = "";
  const until = Date.now() + 12_000;
  while (Date.now() < until && !code) {
    await Bun.sleep(every);
    const now = read(codePath());
    if (now !== old) code = now;
  }
  if (!code) {
    const taken = !existsSync(pairRequestPath());
    rmSync(pairRequestPath(), { force: true });
    console.error(taken ? "The relay did not answer, so there is no code to pair with. `talkative doctor` says more." : "The voice side is not running, or was started before the relay was chosen. `talkative start` starts it.");
    return 1;
  }
  print(relayScreen(code));
  if (!(o.wait ?? process.stdout.isTTY)) return 0;
  for (;;) {
    await Bun.sleep(every);
    // read first, written last: a code that was used is not taken for one that lapsed
    const gone = read(codePath()) !== code;
    if (read(pairedPath()) !== before) {
      print("Paired. Say something to your phone.");
      return 0;
    }
    if (gone) {
      print("This code is no longer good: it was used, or five minutes are over. Run this again.");
      return 1;
    }
  }
}
