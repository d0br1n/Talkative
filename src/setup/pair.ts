import { readFileSync } from "node:fs";
import { codePath, loadConfig, pairedPath } from "../config";
import { DEFAULT_PAIR_PORT, pairLink } from "../shared/pair-link";
import { terminalQr } from "./qr";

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

/** Show the QR code. In a terminal of the owner's, stay until the phone has used it. */
export async function pair(o: { wait?: boolean; print?: (s: string) => void; everyMs?: number } = {}): Promise<number> {
  const print = o.print ?? console.log;
  const { bind, pairPort } = loadConfig().voice;
  const answers = await fetch(`http://${bind}:${pairPort}/`, { signal: AbortSignal.timeout(3_000) }).then(() => true, () => false);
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
