import jsQR from "jsqr";

/** The two colours of a cell, from the escape codes before it: white is 231, the terminal's own is dark. */
function cells(line: string): { char: string; ink: boolean; paper: boolean }[] {
  let [ink, paper] = [true, false];
  const out: { char: string; ink: boolean; paper: boolean }[] = [];
  for (const m of line.matchAll(/\x1b\[([\d;]*)m|([\s\S])/gu)) {
    if (m[2] !== undefined) {
      out.push({ char: m[2], ink, paper });
      continue;
    }
    const codes = (m[1] || "0").split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      if (codes[i] === 0) [ink, paper] = [true, false];
      else if (codes[i] === 38 && codes[i + 1] === 5) [ink, i] = [codes[i + 2] === 231, i + 2];
      else if (codes[i] === 48 && codes[i + 1] === 5) [paper, i] = [codes[i + 2] === 231, i + 2];
      else if (codes[i] === 39) ink = true;
      else if (codes[i] === 49) paper = false;
    }
  }
  return out;
}

/** What a phone's camera reads off a dark terminal that shows this, half a character to a module. Null when nothing. */
export function scan(screen: string, px = 4): string | null {
  const lines = screen.split("\n").map(cells);
  const margin = 6;
  const width = (Math.max(...lines.map((l) => l.length)) + margin * 2) * px;
  const height = (lines.length * 2 + margin * 2) * px;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [cx, cy] = [Math.floor(x / px) - margin, Math.floor(y / px) - margin];
      const c = lines[Math.floor(cy / 2)]?.[cx];
      const inked = c && (c.char === "█" || (c.char === "▀" && cy % 2 === 0) || (c.char === "▄" && cy % 2 === 1));
      const white = c ? (inked ? c.ink : c.paper) : false;
      data.fill(white ? 255 : 0, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  return jsQR(data, width, height, { inversionAttempts: "dontInvert" })?.data ?? null;
}
