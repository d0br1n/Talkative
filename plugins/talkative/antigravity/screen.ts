// What Antigravity shows in the terminal, read off what it writes there. Nothing else tells whether its prompt is
// empty and has the focus, or which dialog is open, and a key for the wrong place could approve something.
// Whatever these readers do not recognise is null, and then nothing is typed.

/** One row: the characters by column, and which of them have a colour. The right half of a wide one is empty. */
interface Row { text: string[]; coloured: boolean[] }
interface Page { rows: Row[]; x: number; y: number; saved: [number, number]; top: number; bottom: number }

const KEEP_ROWS = 2_000;
const KEEP_BYTES = 1_000_000;

const CSI = /\x1b\[([0-9:;<=>?]*)([ -/]*)([@-~])/y;
/** OSC, DCS, SOS, PM and APC: they tell the terminal something and show nothing. */
const STRING = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\)/y;
const SHORT = /\x1b[ -/]*[0-OQ-WYZ\\`-~]/y;

const newRow = (cols: number): Row => ({ text: Array(cols).fill(" "), coloured: Array(cols).fill(false) });

/** As much of a terminal as a program needs that draws text. */
export class Screen {
  cols: number;
  rows: number;
  /** the cursor shows */
  cursor = true;
  /** a paste is marked as one: off while Antigravity has given the terminal to another program */
  paste = false;
  /** rows that have left the screen at its top, ever */
  gone = 0;
  /** counts how often it was wiped: a row from before is in another place now */
  wipes = 0;
  /** counts how often something was drawn */
  drawn = 0;
  /** another program has the terminal, such as the owner's editor: what is typed goes there */
  lent = false;
  /** how Antigravity asks for keys. It takes that back before it lends the terminal, and asks again after */
  private asksKeys = "";
  private above: Row[] = [];
  private main: Page;
  private alt: Page | null = null;
  private colour = false;
  private wrap = false;
  private rest = "";
  private readonly decoder = new TextDecoder();

  constructor(cols: number, rows: number) {
    this.cols = Math.max(2, cols);
    this.rows = Math.max(2, rows);
    this.main = this.page();
  }

  get x(): number { return this.at.x; }
  get y(): number { return this.at.y; }
  private get at(): Page { return this.alt ?? this.main; }

  private page(): Page {
    return { rows: Array.from({ length: this.rows }, () => newRow(this.cols)), x: 0, y: 0, saved: [0, 0], top: 0, bottom: this.rows - 1 };
  }

  /** A row of the screen from 0, or one above it as a negative number, without the blanks at its end. */
  line(y: number): string {
    return (this.row(y)?.text.join("") ?? "").trimEnd();
  }

  colouredAt(y: number, x: number): boolean {
    return this.row(y)?.coloured[x] ?? false;
  }

  /** How many rows there are above the screen. */
  get history(): number {
    return this.alt ? 0 : this.above.length;
  }

  private row(y: number): Row | undefined {
    return y >= 0 ? this.at.rows[y] : this.alt ? undefined : this.above.at(y);
  }

  resize(cols: number, rows: number): void {
    this.cols = Math.max(2, cols);
    this.rows = Math.max(2, rows);
    // the program draws anew: where a terminal puts the old rows is its own affair
    for (const p of this.alt ? [this.main, this.alt] : [this.main]) {
      if (p.rows.length > this.rows) {
        const out = p.rows.splice(0, Math.min(p.rows.length - this.rows, Math.max(0, p.y - this.rows + 1)));
        if (p === this.main) this.leave(out);
        p.y -= out.length;
      }
      p.rows.length = Math.min(p.rows.length, this.rows);
      while (p.rows.length < this.rows) p.rows.push(newRow(this.cols));
      for (const r of p.rows) {
        r.text.length = Math.min(r.text.length, this.cols);
        while (r.text.length < this.cols) r.text.push(" ");
        r.coloured.length = this.cols;
      }
      [p.x, p.y, p.top, p.bottom] = [Math.min(p.x, this.cols - 1), Math.min(p.y, this.rows - 1), 0, this.rows - 1];
    }
    this.wipes++;
  }

  write(bytes: Uint8Array | string): void {
    this.drawn++;
    const s = this.rest + (typeof bytes === "string" ? bytes : this.decoder.decode(bytes, { stream: true }));
    this.rest = "";
    for (let i = 0; i < s.length;) {
      const c = s.charCodeAt(i);
      if (c === 0x1b) {
        const n = this.escape(s, i);
        if (n === 0) {
          // the rest of it is still to come
          if (s.length - i < KEEP_BYTES) this.rest = s.slice(i);
          return;
        }
        i += n;
      } else if (c < 0x20 || c === 0x7f) {
        this.control(c);
        i++;
      } else {
        const ch = String.fromCodePoint(s.codePointAt(i)!);
        this.put(ch);
        i += ch.length;
      }
    }
  }

  private control(c: number): void {
    const p = this.at;
    if (c === 0x08) p.x = Math.max(0, p.x - 1);
    else if (c === 0x09) p.x = Math.min(this.cols - 1, (Math.floor(p.x / 8) + 1) * 8);
    else if (c >= 0x0a && c <= 0x0c) this.down();
    else if (c === 0x0d) p.x = 0;
    else return;
    this.wrap = false;
  }

  private put(ch: string): void {
    const p = this.at;
    const width = Bun.stringWidth(ch);
    if (width === 0) {
      const r = p.rows[p.y]!;
      let x = this.wrap ? p.x : p.x - 1;
      if (r.text[x] === "") x--;
      if (x >= 0) r.text[x] += ch;
      return;
    }
    if (this.wrap || p.x + width > this.cols) {
      p.x = 0;
      this.down();
      this.wrap = false;
    }
    const r = p.rows[p.y]!;
    r.text[p.x] = ch;
    r.coloured[p.x] = this.colour;
    if (width === 2) [r.text[p.x + 1], r.coloured[p.x + 1]] = ["", this.colour];
    p.x += width;
    if (p.x >= this.cols) [p.x, this.wrap] = [this.cols - 1, true];
  }

  private leave(rows: Row[]): void {
    this.gone += rows.length;
    this.above.push(...rows);
    if (this.above.length > KEEP_ROWS) this.above.splice(0, this.above.length - KEEP_ROWS);
  }

  private down(): void {
    const p = this.at;
    if (p.y === p.bottom) this.scroll(1);
    else if (p.y < this.rows - 1) p.y++;
  }

  /** Move what is in the scrolling part up, or down when negative. */
  private scroll(n: number, from = this.at.top): void {
    const p = this.at;
    for (let i = 0; i < Math.min(Math.abs(n), this.rows); i++) {
      if (n > 0) {
        const [out] = p.rows.splice(from, 1);
        p.rows.splice(p.bottom, 0, newRow(this.cols));
        if (from === 0 && p === this.main) this.leave([out!]);
      } else {
        p.rows.splice(p.bottom, 1);
        p.rows.splice(from, 0, newRow(this.cols));
      }
    }
  }

  private blank(y: number, from: number, to: number): void {
    const r = this.at.rows[y];
    if (!r) return;
    r.text.fill(" ", from, to);
    r.coloured.fill(false, from, to);
  }

  /** How long the sequence at `i` is, or 0 when it is not complete. */
  private escape(s: string, i: number): number {
    const next = s[i + 1];
    if (next === undefined) return 0;
    const match = (re: RegExp): RegExpExecArray | null => {
      re.lastIndex = i;
      return re.exec(s);
    };
    if (next === "[") {
      const m = match(CSI);
      if (m) this.csi(m[1]!, m[2]!, m[3]!);
      // one that breaks off is given up at the first character that cannot be in it
      return m ? m[0].length : /^\x1b\[[0-9:;<=>?]*[ -/]*$/.test(s.slice(i, i + 200)) ? 0 : 2;
    }
    if (/[\]PX^_]/.test(next)) return match(STRING)?.[0].length ?? 0;
    const m = match(SHORT);
    if (!m) return /[ -/]/.test(next) && s.length - i < 4 ? 0 : 1;
    const p = this.at;
    if (next === "M") {
      if (p.y === p.top) this.scroll(-1);
      else if (p.y > 0) p.y--;
    } else if (next === "D" || next === "E") {
      if (next === "E") p.x = 0;
      this.down();
    } else if (next === "7") p.saved = [p.x, p.y];
    else if (next === "8") [p.x, p.y] = p.saved;
    else if (next === "c") {
      this.main = this.page();
      [this.alt, this.cursor, this.paste, this.colour] = [null, true, false, false];
      this.wipes++;
    } else return m[0].length;
    this.wrap = false;
    return m[0].length;
  }

  private csi(args: string, between: string, final: string): void {
    if (between) return;
    const p = this.at;
    if (/^[<=>?]/.test(args)) {
      if (args[0] === "?" && (final === "h" || final === "l")) for (const m of args.slice(1).split(";")) this.mode(+m, final === "h");
      if (final === "u" && args[0] === ">" && args === (this.asksKeys ||= args)) this.lent = false;
      if (final === "u" && args[0] === "<" && this.asksKeys) this.lent = true;
      return;
    }
    const all = args.split(";").map((a) => parseInt(a, 10));
    const n = Math.max(1, all[0] || 1);
    if (final === "m") return this.style(args);
    if (final === "b") {
      const x = this.wrap ? p.x : p.x - 1;
      const last = p.rows[p.y]!.text[x];
      if (last) for (let i = 0; i < Math.min(n, this.cols); i++) this.put(last);
      return;
    }
    this.wrap = false;
    const to = (x: number, y: number): void => {
      p.x = Math.min(this.cols - 1, Math.max(0, x));
      p.y = Math.min(this.rows - 1, Math.max(0, y));
    };
    switch (final) {
      case "A": return to(p.x, p.y - n);
      case "B": case "e": return to(p.x, p.y + n);
      case "C": case "a": return to(p.x + n, p.y);
      case "D": return to(p.x - n, p.y);
      case "E": return to(0, p.y + n);
      case "F": return to(0, p.y - n);
      case "G": case "`": return to(n - 1, p.y);
      case "d": return to(p.x, n - 1);
      case "H": case "f": return to(Math.max(1, all[1] || 1) - 1, n - 1);
      case "I": return to((Math.floor(p.x / 8) + n) * 8, p.y);
      case "Z": return to((Math.ceil(p.x / 8) - n) * 8, p.y);
      case "J": {
        const how = all[0] || 0;
        if (how === 3) {
          this.above = [];
          return;
        }
        if (how !== 1) this.blank(p.y, how === 2 ? 0 : p.x, this.cols);
        if (how === 1) this.blank(p.y, 0, p.x + 1);
        for (let y = 0; y < this.rows; y++) if (how === 2 || (how === 0 ? y > p.y : y < p.y)) this.blank(y, 0, this.cols);
        if (how === 2) this.wipes++;
        return;
      }
      case "K": return this.blank(p.y, all[0] === 1 || all[0] === 2 ? 0 : p.x, all[0] === 1 ? p.x + 1 : this.cols);
      case "X": return this.blank(p.y, p.x, Math.min(this.cols, p.x + n));
      case "P": case "@": {
        const r = p.rows[p.y]!;
        const some = Math.min(n, this.cols - p.x);
        const [out, into] = final === "P" ? [p.x, this.cols] : [this.cols, p.x];
        // taken out at one end and filled up at the other
        const [from, at] = final === "P" ? [out, into - some] : [out - some, into];
        r.text.splice(from, some);
        r.coloured.splice(from, some);
        r.text.splice(at, 0, ...Array(some).fill(" "));
        r.coloured.splice(at, 0, ...Array(some).fill(false));
        return;
      }
      case "L": case "M": if (p.y >= p.top && p.y <= p.bottom) this.scroll(final === "M" ? n : -n, p.y); return;
      case "S": return this.scroll(n);
      case "T": return this.scroll(-n);
      case "r": {
        const [top, bottom] = [Math.max(1, all[0] || 1) - 1, Math.min(this.rows, all[1] || this.rows) - 1];
        if (top < bottom) [p.top, p.bottom] = [top, bottom];
        return to(0, 0);
      }
      case "s": p.saved = [p.x, p.y]; return;
      case "u": [p.x, p.y] = p.saved; return;
    }
  }

  private mode(n: number, on: boolean): void {
    if (n === 25) this.cursor = on;
    else if (n === 2004) this.paste = on;
    else if ((n === 1049 || n === 1047 || n === 47) && on !== !!this.alt) {
      if (n === 1049 && on) this.main.saved = [this.main.x, this.main.y];
      this.alt = on ? this.page() : null;
      if (n === 1049 && !on) [this.main.x, this.main.y] = this.main.saved;
      this.wrap = false;
    }
  }

  /** Only whether the text has a colour of its own matters here. */
  private style(args: string): void {
    const all = args.split(";");
    for (let i = 0; i < all.length; i++) {
      const n = +(all[i]!.split(":")[0] || 0);
      if (n === 0 || n === 39) this.colour = false;
      else if ((n >= 30 && n <= 38) || (n >= 90 && n <= 97)) this.colour = true;
      if ((n === 38 || n === 48) && !all[i]!.includes(":")) i += all[i + 1] === "5" ? 2 : 4;
    }
  }
}

/** Without white space: where a terminal breaks a line says nothing. */
export const squeeze = (s: string): string => s.replace(/\s+/g, "");
/** Without the marks either, which Antigravity turns into styles. */
export const lettersOf = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, "");

/** A line from one side to the other. At its end it may say how full the context is. */
const isRule = (s: string, cols: number): boolean => /^─{8}/.test(s) && Bun.stringWidth(s) >= cols - 1;

export interface Prompt {
  text: string;
  /** nothing is typed, and the next key would be the first */
  empty: boolean;
  /** there is more above it, which does not fit in the window */
  cut: boolean;
}

/** Antigravity's prompt, when it has the focus. The cursor shows in it only then: a menu or a panel hides it. */
export function promptOf(s: Screen): Prompt | null {
  if (!s.cursor || !s.paste) return null;
  let top = s.y;
  while (top > 0 && s.line(top).slice(0, 2).trim() === "") top--;
  let bottom = s.y + 1;
  while (bottom < s.rows && s.line(bottom).slice(0, 2).trim() === "") bottom++;
  if (!/^>( |$)/.test(s.line(top)) || !isRule(s.line(top - 1), s.cols) || !isRule(s.line(bottom), s.cols)) return null;
  const rows = Array.from({ length: bottom - top }, (_, i) => s.line(top + i).slice(2));
  const cut = /^↑ \d+ more lines?$/.test(rows[0]!) && rows.length > 1;
  const text = rows.slice(cut ? 1 : 0).join("\n");
  // what the mode does stands in an empty prompt, in grey
  const hint = /^\S+ mode: .*\(shift\+tab to cycle\)$/.test(text) && s.colouredAt(top, 2);
  return { text: hint ? "" : text, empty: rows.length === 1 && s.x === 2 && (text === "" || hint), cut };
}

export interface Dialog {
  /** what stands above the choices */
  head: string;
  choices: { key: string; label: string; checked?: boolean }[];
  /** the marked choice, from 0 */
  selected: number;
  /** what the keys do */
  keys: string;
  /** what is written in the field for an answer of one's own, when it has the focus */
  field: string | null;
}

/** The dialog in the place of the prompt. Below its line of keys the owner's own status line may stand. */
export function dialogOf(s: Screen): Dialog | null {
  if (!s.paste) return null;
  let end = s.rows - 1;
  while (end > 0 && !/^ {2}(↑\/↓ Navigate|enter Submit)( |$)/.test(s.line(end)) && !isRule(s.line(end), s.cols)) end--;
  let top = end;
  while (top >= 0 && !isRule(s.line(top), s.cols)) top--;
  if (top < 0 || top === end) return null;
  const rows = Array.from({ length: end - top }, (_, i) => s.line(top + 1 + i));
  const choice = rows.map((r) => /^([> ]) (\d)\. (?:\[(.)\] )?(.*)$/.exec(r));
  const first = choice.findIndex((c) => c?.[2] === "1");
  const keysAt = rows.length - 1;
  if (first < 0) return null;
  const choices: Dialog["choices"] = [];
  let selected = -1;
  let y = first;
  for (; y < keysAt && rows[y]; y++) {
    const c = choice[y];
    if (c && c[2] === String(choices.length + 1)) {
      if (c[1] === ">") selected = choices.length;
      choices.push({ key: c[2]!, label: c[4]!, ...(c[3] === undefined ? {} : { checked: c[3] !== " " }) });
    } else if (/^ {2}Your answer:/.test(rows[y]!)) break;
    else choices.at(-1)!.label += ` ${rows[y]!.trim()}`;
  }
  while (y < keysAt && !rows[y]) y++;
  const field = /^ {2}Your answer:/.test(rows[y] ?? "") && s.cursor ? rows.slice(y + 1, keysAt).join("\n").trim() : null;
  if (selected < 0 || s.cursor !== (field !== null)) return null;
  return { head: rows.slice(0, first).join("\n").trim(), choices, selected, keys: rows[keysAt]!.trim(), field };
}

/** The line with the turning sign, which shows right above this rule while Antigravity works. Tips and words that wait come between. */
function turning(s: Screen, rule: number): number | null {
  for (let y = rule - 1; y >= 0; y--) {
    if (/^[\u2801-\u28ff] /.test(s.line(y))) return y;
    if (!/^(└ |▸ .*\(alt\+m| {2}|$)/.test(s.line(y))) return null;
  }
  return null;
}

/** Whether Antigravity works, or asks. A status line of the owner's may stand in the place of the one that says so. */
export function isBusy(s: Screen): boolean {
  let y = s.rows - 1;
  for (; y >= 0 && !isRule(s.line(y), s.cols); y--) if (/^esc to cancel/.test(s.line(y))) return true;
  for (; y >= 0; y--) if (isRule(s.line(y), s.cols) && turning(s, y) !== null) return true;
  return dialogOf(s) !== null;
}

export interface Reply {
  text: string;
  /** which place on the screen it began at: another one is another message */
  place: string;
}

/**
 * The message that is being written, as far as it is plain prose. It stands above the line that says so, on rows that
 * begin with two blanks. From a table or a block of code on, it is left to the transcript. `request`: what the user
 * said last, which stands above it and may have paragraphs too.
 */
export function replyOf(s: Screen, request: string): Reply | null {
  let rule = s.y;
  while (rule >= 0 && !isRule(s.line(rule), s.cols)) rule--;
  const end = turning(s, rule);
  if (!end) return null;
  let start = end;
  while (start > -s.history && /^( {2}|$)/.test(s.line(start - 1))) start--;
  const top = start;
  if (start > -s.history && /^> /.test(s.line(start - 1))) {
    const asked = lettersOf(request);
    let shown = lettersOf(s.line(start - 1));
    while (start < end && shown.length < asked.length) shown += lettersOf(s.line(start++));
    if (shown !== asked) return null;
  }
  // what goes on right below a request or a step belongs to it
  while (start < end && s.line(start)) start++;
  while (start < end && !s.line(start)) start++;
  if (start >= end || !/^ {2}\S/.test(s.line(start)) || /^ {2}⎿/.test(s.line(start))) return null;
  let text = "";
  for (let y = start; y < end; y++) {
    const r = s.line(y);
    if (/[│┼]|─{3}/.test(r) || (/^ {4}/.test(r) && !/^ +([•◦▪*+-]|\d+[.)]) /.test(r))) break;
    text += !r ? "\n\n" : `${text && !text.endsWith("\n") ? (/^ +([•◦▪]|\d+[.)]) /.test(r) ? "\n" : " ") : ""}${r.trim().replace(/^[•◦▪] /, "- ")}`;
  }
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), place: `${s.wipes}:${s.gone + top}` };
}
