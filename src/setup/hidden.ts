/** Lines of the owner's, one after another. */
export interface Input {
  /** Null when they left, or when there is nobody to ask. */
  ask(question: string): Promise<string | null>;
  close(): void;
}

/** Nothing of what is typed or pasted is shown, from the first question to `close`. Lines that are piped in are taken too. */
export function hiddenInput(): Input {
  const { stdin, stdout } = process;
  const lines: string[] = [];
  let left = false;
  let more: () => void = () => {};
  if (!stdin.isTTY) {
    const all = new Response(Bun.stdin.stream()).text().then((t) => lines.push(...t.split(/\r?\n/).filter((l) => l.trim())));
    return { ask: async () => (await all, lines.shift() ?? null), close: () => {} };
  }
  let typed = "";
  const read = (chunk: Buffer) => {
    for (const c of chunk.toString("utf8")) {
      if (c === "\u0003" || c === "\u0004") left = true;
      else if (c === "\r" || c === "\n") {
        // several lines pasted at once answer several questions
        if (typed.trim()) lines.push(typed);
        typed = "";
      } else if (c === "\u007f" || c === "\b") typed = typed.slice(0, -1);
      else if (c >= " ") typed += c;
    }
    more();
  };
  stdin.setRawMode(true);
  stdin.on("data", read);
  stdin.resume();
  return {
    async ask(question) {
      stdout.write(question);
      while (!left && !lines.length) await new Promise<void>((r) => (more = r));
      stdout.write("\r\n");
      return left ? null : lines.shift()!;
    },
    close() {
      stdin.off("data", read);
      stdin.setRawMode(false);
      stdin.pause();
    },
  };
}
