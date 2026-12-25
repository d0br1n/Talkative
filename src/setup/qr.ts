import { correction, generate } from "lean-qr";

/** Modules of white around the code: scanners need it to tell the code from a dark terminal. */
const QUIET = 2;

/**
 * A QR code for a terminal, two modules to a character. It sets both colours itself, so that no theme turns it
 * into its negative, which many scanners do not read.
 */
export function terminalQr(text: string): string {
  const code = generate(text, { minCorrectionLevel: correction.L });
  const dark = (x: number, y: number) => code.get(x, y);
  const lines: string[] = [];
  for (let y = -QUIET; y < code.size + QUIET; y += 2) {
    let line = "";
    for (let x = -QUIET; x < code.size + QUIET; x++) line += [" ", "▄", "▀", "█"][(dark(x, y) ? 2 : 0) + (dark(x, y + 1) ? 1 : 0)];
    // black on white, by number: the named ones are the theme's to change
    lines.push(`\x1b[38;5;16;48;5;231m${line}\x1b[0m`);
  }
  return lines.join("\n");
}
