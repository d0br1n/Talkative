// The bridge for Antigravity CLI: what it reads off the screen, and when it types. test/harness/antigravity.ts runs the
// same against the real program; here a small stand-in does what the real one does only in an unlucky moment.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, asksAbout, keyFor, Link, restOf, settledPart, typable, untold, type Desk, type Hook } from "../../plugins/talkative/antigravity/link";
import { dialogOf, isBusy, promptOf, replyOf, Screen } from "../../plugins/talkative/antigravity/screen";
import { groupsOf, Typed } from "../../plugins/talkative/antigravity/starter";
import { http, sleep } from "../../plugins/talkative/bridge/node";
import { agentSide, cleanUp, cleanups, scratch, until } from "./helpers";

afterEach(cleanUp);

const COLS = 60;
const RULE = "─".repeat(COLS);
const PASTE = "\x1b[?2004h";
const prompt = (text = "", below = "? for shortcuts") => [RULE, `> ${text}`.trimEnd(), RULE, below];
const permission = (command: string, selected = 0) => [
  "Command", RULE, "", "Requesting permission for:", `   ${command}`, "", "Run this command?",
  ...["Yes, run command", "Yes, and always allow in this conversation for commands", "Yes, and always allow (Persist to settings.json)", "No, cancel"].map((l, i) => `${i === selected ? ">" : " "} ${i + 1}. ${l}`),
  "", "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command", "esc to cancel",
];
/** A screen with these lines, and the cursor in that column of that line; hidden without one. */
function screen(lines: string[], cursor?: [number, number]): Screen {
  const s = new Screen(COLS, 30);
  s.write(`${PASTE}\x1b[H\x1b[2J${lines.join("\r\n")}${cursor ? `\x1b[?25h\x1b[${cursor[1] + 1};${cursor[0] + 1}H` : "\x1b[?25l"}`);
  return s;
}
const lines = (s: Screen) => Array.from({ length: s.rows }, (_, y) => s.line(y));

// ---- the screen ----

test("a screen follows what a terminal does with the sequences Antigravity uses", () => {
  const s = new Screen(20, 4);
  s.write("one\r\ntwo\ttab\x1b[2D-\x1b[K");
  expect(lines(s)).toEqual(["one", "two     t-", "", ""]);
  s.write("\r\x1b[1A\x1b[3Cx\x1b[2X\x1b[1;1H\x1b[2P");
  expect(s.line(0)).toBe("ex");
  s.write("\x1b[1;1H\x1b[1@a\x1b[4;1Hlast\r\nnew");
  expect(lines(s)).toEqual(["two     t-", "", "last", "new"]);
  expect([s.gone, s.line(-1)]).toEqual([1, "aex"]);
  s.write("\x1b[1;1H-\x1b[4b");
  expect(s.line(0)).toBe("-----   t-");
});

test("a sequence or a character that comes in two pieces is one, and what shows nothing leaves nothing", () => {
  const s = new Screen(20, 3);
  const bytes = new TextEncoder().encode("\x1b[31mGröße 漢字\x1b[m\x1b]0;title\x07\x1b_Gdata\x1b\\!");
  for (const b of bytes) s.write(new Uint8Array([b]));
  expect(s.line(0)).toBe("Größe 漢字!");
  expect([s.x, s.colouredAt(0, 0), s.colouredAt(0, 10)]).toEqual([11, true, false]);
});

test("the other screen of a terminal comes and goes without a trace", () => {
  const s = new Screen(20, 3);
  s.write("before\x1b[?1049h\x1b[Hmenu\x1b[?25l");
  expect([s.line(0), s.cursor]).toEqual(["menu", false]);
  s.write("\x1b[?1049l\x1b[?25h");
  expect([s.line(0), s.x, s.cursor]).toEqual(["before", 6, true]);
});

// ---- the prompt ----

test("a prompt is free only when it is empty and has the focus", () => {
  expect(promptOf(screen(prompt(), [2, 1]))).toEqual({ text: "", empty: true, cut: false });
  expect(promptOf(screen(prompt("half a thought"), [16, 1]))).toEqual({ text: "half a thought", empty: false, cut: false });
  // the cursor went back to its beginning
  expect(promptOf(screen(prompt("half a thought"), [2, 1]))!.empty).toBe(false);
  expect(promptOf(screen([RULE, "> one", "  two", RULE, ""], [5, 2]))).toEqual({ text: "one\ntwo", empty: false, cut: false });
  // a panel below it has the focus, and hides the cursor
  expect(promptOf(screen([...prompt(), "Settings"]))).toBeNull();
  // another program has the terminal
  const vim = screen(prompt(), [2, 1]);
  vim.write("\x1b[?2004l");
  expect(promptOf(vim)).toBeNull();
  expect(promptOf(screen(["$ agy", "> "], [2, 1]))).toBeNull();
});

test("what the mode does is no text of the owner's, unless somebody has typed it", () => {
  const hint = "Plan mode: research & plan only (shift+tab to cycle)";
  expect(promptOf(screen(prompt(`\x1b[90m${hint}\x1b[m`), [2, 1]))).toEqual({ text: "", empty: true, cut: false });
  expect(promptOf(screen(prompt(hint), [2, 1]))!.empty).toBe(false);
});

test("in a small window only the end of what is typed shows, and that is known", () => {
  expect(promptOf(screen([RULE, "> ↑ 3 more lines", "  the last", "  words", RULE, ""], [7, 3]))).toEqual({ text: "the last\nwords", empty: false, cut: true });
  expect(promptOf(screen(prompt("↑ 3 more lines"), [16, 1]))).toEqual({ text: "↑ 3 more lines", empty: false, cut: false });
});

test("the terminal is lent while Antigravity has taken back how it asks for keys", () => {
  const s = screen(prompt(), [2, 1]);
  s.write("\x1b[<1u");
  expect(s.lent).toBe(false); // it has never asked
  const at = (bytes: string) => {
    s.write(bytes);
    return s.lent;
  };
  // an editor asks for keys in its own way, and brackets its pastes too
  expect([at("\x1b[>5u"), at("\x1b[<1u\x1b[?2004l"), at("\x1b[?2004h\x1b[>1u"), at("\x1b[<1u"), at("\x1b[?2004h\x1b[>5u")]).toEqual([false, true, true, true, false]);
});

// ---- dialogs ----

test("a dialog is about a call only when the whole of what that does stands in it", () => {
  const d = dialogOf(screen(permission("touch a.txt")))!;
  expect(d.choices.map((c) => c.key)).toEqual(["1", "2", "3", "4"]);
  const run = (CommandLine: string) => ({ name: "run_command", args: { CommandLine } });
  expect(asksAbout(d, run("touch a.txt"))).toBe(true);
  for (const other of ["touch a.tx", "touch a.txt b.txt", "touch", ""]) expect(asksAbout(d, run(other))).toBe(false);
  for (const name of ["write_file", "read_file", "call_mcp_tool"]) expect(asksAbout(d, { name, args: { Path: "touch a.txt" } })).toBe(false);
});

test("a file is read only when it is the one the dialog names", () => {
  for (const why of [[], ["Reason: outside workspace"]]) {
    const d = dialogOf(screen(["File access", RULE, "", "Read: /etc/hosts", ...why, "", "Allow access to this file?", "> 1. Yes, allow access", "  2. No, deny access", "", "  ↑/↓ Navigate", "esc to cancel"]))!;
    expect(["/etc/hosts", "/etc/hos", "/etc/hostname"].map((Path) => asksAbout(d, { name: "read_file", args: { Path } }))).toEqual([true, false, false]);
  }
});

test("a change to a file is known by its path and its lines", () => {
  const change = (...rows: string[]) => dialogOf(screen(["Pending edit", RULE, "", ...rows, "", "  shift+tab to auto-approve file edits", "Accept this file edit?", "> 1. Yes, accept this change", "  2. No, reject this change", "", "  ↑/↓ Navigate · f full diff", "esc to cancel"]))!;
  const edit = (Path: string, Target: string, Replacement: string) => ({ name: "edit_file", args: { Path, Target, Replacement } });
  const d = change("/shop/a.txt  +1 -1", "  1  -  two", "  1  +  TWO and more");
  expect(asksAbout(d, edit("/shop/a.txt", "two", "TWO and more"))).toBe(true);
  for (const other of [edit("/shop/a.tx", "two", "TWO and more"), edit("/shop/b.txt", "two", "TWO and more"), edit("/shop/a.txt", "two", "three"), edit("/shop/a.txt", "one", "TWO and more")]) expect(asksAbout(d, other)).toBe(false);
  expect([keyFor(d, true), keyFor(d, false)]).toEqual(["1", "2"]);
  // a path that needs two rows, and a line that is cut
  const long = "/shop/a-folder-with-a-long-name/another-one/and-a-file.txt";
  expect(asksAbout(change(long.slice(0, 40), long.slice(40), "  1  +  a long li", "ne of text", "  … 42 more lines (f for full diff)"), edit(long, "", "a long line of text\nand more"))).toBe(true);
  // nothing of the change shows
  expect(asksAbout(change("/shop/a.txt  +1 -1"), edit("/shop/a.txt", "two", "three"))).toBe(false);
});

test("a yes is for this one call, never a rule, and is none when that is not clear", () => {
  const d = dialogOf(screen(permission("ls", 2)))!;
  expect([d.selected, keyFor(d, true), keyFor(d, false)]).toEqual([2, "1", "4"]);
  const choices = (...labels: string[]) => ({ ...d, choices: labels.map((label, i) => ({ key: String(i + 1), label })) });
  expect(keyFor(choices("Yes, and always allow", "No"), true)).toBeNull();
  expect(keyFor(choices("Yes, this", "Yes, that", "No"), true)).toBeNull();
  expect(keyFor(choices("Allow", "Deny"), false)).toBeNull();
});

test("a dialog that is broken into lines by a narrow window is the same one", () => {
  const long = "touch a-rather-long-name-for-a-file-that-needs-more-room.txt && echo done";
  const d = dialogOf(screen(["", RULE, "", "Requesting permission for:", `   ${long.slice(0, 50)}`, long.slice(50), "", "Run this command?", "> 1. Yes, run command", "  2. Yes, and always allow in this conversation for", "commands that start with 'touch'", "  3. No, cancel", "", "  ↑/↓ Navigate · tab Amend", "esc to cancel"]))!;
  expect(asksAbout(d, { name: "run_command", args: { CommandLine: long } })).toBe(true);
  expect(d.choices[1]!.label).toBe("Yes, and always allow in this conversation for commands that start with 'touch'");
});

test("a status line of the owner's own changes nothing", () => {
  for (const below of [["mine"], ["esc to cancel   Model", "", "mine", "two"], []]) {
    const s = screen([...permission("ls").slice(0, -1), ...below]);
    expect([asksAbout(dialogOf(s)!, { name: "run_command", args: { CommandLine: "ls" } }), isBusy(s)]).toEqual([true, true]);
    expect(isBusy(screen(["  words", "⣻ Generating...", "└ Tip", ...prompt().slice(0, -1), ...below], [2, 4]))).toBe(true);
  }
  expect(isBusy(screen(["  words", "", ...prompt().slice(0, -1), "mine"], [2, 3]))).toBe(false);
  // what has scrolled up is no dialog any more
  expect(dialogOf(screen([...permission("ls"), ...prompt()], [2, 16]))).toBeNull();
});

// ---- the reply ----

const reply = (...above: string[]) => screen([...above, "", "⣻ Generating...", "└ Tip: anything", ...prompt("", "esc to cancel")], [2, above.length + 4]);

test("the reply is what stands below the request, whatever paragraphs that has", () => {
  expect(replyOf(reply("> do it", "", "  First words", "  and more."), "do it")!.text).toBe("First words and more.");
  const request = "do it\n\n[a note of ours]";
  expect(replyOf(reply("> do it", "", "  [a note of ours]", "", "  First words"), request)!.text).toBe("First words");
  // it is still being drawn
  expect(replyOf(reply("> do it", "", "  [a note"), request)).toBeNull();
  expect(replyOf(reply("> do it", "", "  [a note of ours]"), request)).toBeNull();
});

test("what a tool printed is no reply, and a table or code is left for later", () => {
  expect(replyOf(reply("● Bash(ls)", "  ⎿  Command exited with code 0.", "", "     Command output:", "       looks like a reply"), "")).toBeNull();
  expect(replyOf(reply("● Ran (ls)", "", "  Finished."), "")!.text).toBe("Finished.");
  expect(replyOf(reply("● Ran (ls)", "", "  Look:", "", "  • one", "    • two", "", "    func main() {"), "")!.text).toBe("Look:\n\n- one\n- two");
  expect(replyOf(screen([...["● Ran (ls)", "", "  Finished.", ""], ...prompt()], [2, 5]), "")).toBeNull();
});

test("the rest of a message goes on where the screen left off", () => {
  expect(after("First a **bold claim** with", "Firstabold")).toBe(" claim** with");
  expect(after("Something else", "First")).toBeNull();
  expect(restOf("First a **bold** word.\n\n```go\nx\n```", "Firstabold")).toBe("** word.\n\n```go\nx\n```");
  // drawn in other words: not a word twice, and none left out after it
  expect(restOf("The sum $\\alpha + \\beta$ is what you are looking for, and more", "Thesumαβiswhatyouarelookingfor")).toBe(", and more");
  expect(restOf("Text with <b>bold</b> and <br> in it, and a <!-- comment --> too.\n\nMore words come.", "TextwithboldandinitandatooMorew")).toBe("ords come.");
  // the same words again and again: it goes on at the nearest
  expect(restOf("&amp; yes yes yes yes, and no", "yesyes")).toBe(" yes yes, and no");
});

test("marks at the seam of two pieces are said once", () => {
  expect(untold(". You said: ", ". ")).toBe(" You said: ");
  expect(untold("**: then", ": ")).toBe(" then");
  expect(untold("** word", "")).toBe("** word");
  expect(untold("! Then", ". ")).toBe("! Then");
  expect(untold("... and so", "... ")).toBe(" and so");
});

test("only what cannot change any more is said", () => {
  expect(settledPart("Hello the")).toBe("Hello ");
  expect(settledPart("Done.\n\nThen a **bold cl")).toBe("Done.\n\nThen a ");
  expect(settledPart("See [the lin")).toBe("See ");
  expect(settledPart("漢字。テスト")).toBe("漢字。テスト");
});

test("words go into the prompt as words", () => {
  expect(typable("/quit")).toBe('"/quit');
  expect(typable("a\tb\x1b[201~\rc\x03")).toBe("a b[201~\nc");
  expect(typable("look at @made")).toBe("look at @made ");
});

test("only the commands of this Antigravity are ended", () => {
  const table = " 10 1 10 agy\n 20 10 20 bash -c sleep 5 && echo\n 21 20 20 sleep 5\n 30 10 30 bash -c sleep 50\n 40 1 40 bash -c sleep 5 && echo\n 50 10 10 bash -c sleep 5 && echo\n";
  expect(groupsOf(table, 10, ["sleep 5 && echo"])).toEqual([20]);
  expect(groupsOf(table, 10, ["sleep 5"])).toEqual([]);
});

// ---- what is typed here ----

test("a key that was meant for the dialog the phone has answered reaches nobody, however long that took", async () => {
  const got: string[] = [];
  const typed = new Typed((b) => got.push(new TextDecoder().decode(b)));
  const type = (...keys: string[]) => keys.forEach((k) => typed.add(new TextEncoder().encode(k)));
  type("a", "\r");
  typed.hold();
  type("\r", "1", "y", "b", "\x1b[13u", "\x1b[A", "1 is no answer here");
  typed.deafen(20);
  await sleep(40); // Antigravity takes its time
  typed.release();
  expect(got.splice(0)).toEqual(["a", "\r", "b", "\x1b[A", "1 is no answer here"]);
  type("\r", "c");
  await sleep(30);
  type("\r");
  expect(got.splice(0)).toEqual(["c", "\r"]);
  // without an answer from the phone all of it arrives, in its order
  typed.hold();
  type("1", "\r");
  typed.release();
  expect(got).toEqual(["1", "\r"]);
});

test("a terminal's own answer is not somebody typing", () => {
  const typed = new Typed(() => {});
  for (const k of ["\x1b[?5u", "\x1b]11;rgb:0/0/0\x07", "\x1b[12;1R"]) typed.add(new TextEncoder().encode(k));
  expect(typed.at).toBe(0);
  typed.add(new TextEncoder().encode("\x1b[A"));
  expect(typed.at).toBeGreaterThan(0);
});

test("the mouse on its way over the window is not somebody typing, a click or a key is", () => {
  const typed = new Typed(() => {});
  const at = (k: string) => {
    typed.at = 0;
    typed.add(new TextEncoder().encode(k));
    return typed.at > 0;
  };
  for (const k of ["\x1b[<35;10;12M", "\x1b[<35;10;12M\x1b[<39;11;12M", "\x1b[I", "\x1b[O", "\x1b[?62;22c\x1b[?2026;2$y"]) expect([k, at(k)]).toEqual([k, false]);
  for (const k of ["\x1b[<0;10;12M", "\x1b[<35;10;12M\r", "\x1b[I1", "y", "\x1b", "\x1b[<3"]) expect([k, at(k)]).toEqual([k, true]);
});

// ---- the link ----

/** Antigravity's terminal, as far as the link needs it. */
class FakeAgy implements Desk {
  screen = new Screen(COLS, 30);
  got: string[] = [];
  text = "";
  dialogs: { command: string; selected: number }[] = [];
  held = 0;
  ended: string[] = [];
  typed = 0;
  busy = false;
  /** what a key does beyond that */
  on: (key: string) => unknown = () => {};

  constructor() { this.draw(); }
  draw(): void {
    const [d] = this.dialogs;
    const typed = this.text.split("\n").flatMap((l) => l.match(/.{1,50}/g) ?? [""]);
    const [top, first, ...below] = prompt(typed[0], this.busy ? "esc to cancel" : undefined);
    const all = d ? permission(d.command, d.selected) : [top, first, ...typed.slice(1).map((l) => `  ${l}`), ...below];
    this.screen.write(`${PASTE}\x1b[H\x1b[2J${all.join("\r\n")}${d ? "\x1b[?25l" : `\x1b[?25h\x1b[${typed.length + 1};${typed.at(-1)!.length + 3}H`}`);
  }
  keys(k: string): void {
    this.got.push(k);
    const [d] = this.dialogs;
    const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(k);
    if (d) {
      if (k === "\x1b[A") d.selected = (d.selected + 3) % 4;
      else if (k === "\x1b[B") d.selected = (d.selected + 1) % 4;
      else if (/^[14]$/.test(k)) this.dialogs.shift();
    } else if (paste) this.text += paste[1];
    else if (k === "\x1bm") this.text = "";
    else if (k.startsWith("\x15")) this.text = "";
    this.on(k);
    this.draw();
  }
  hold(): void { this.held = 1; }
  release(): void { this.held = 0; }
  deafen(): void {}
  typedAt(): number { return this.typed; }
  end(commands: string[]): void { this.ended.push(...commands); }
}

const ID = "c1";
const fired = (hookEventName: string, more: Partial<Hook> = {}): Hook => ({ hookEventName, conversationId: ID, rootConversationId: ID, ...more });
const run = (id: string, CommandLine: string) => ({ toolCall: { id, name: "run_command", args: { CommandLine } } });
const FAST = { ready: 400, key: 150, mark: 150, take: 300, gone: 30, unread: 60, stop: 40, stale: 5, still: 40, settle: 40, desk: 400, deaf: 0, stuck: 0 };

async function linked() {
  const a = agentSide(scratch());
  const agy = new FakeAgy();
  const hub = async () => readFileSync(a.path, "utf8");
  const link = new Link({ desk: agy, ports: { hub, http, sleep }, cwd: "/nowhere/shop", waits: FAST });
  const ticking = setInterval(() => link.look(), 10);
  cleanups.push(() => {
    clearInterval(ticking);
    void link.end();
  });
  link.tell({ agent_state: "idle", conversation_id: "" });
  // a bridge that another file's tests have left running may be in the list as well
  const mine = () => a.last("sessions")?.sessions.find((s) => s.harness === "Antigravity");
  await until(() => !!mine());
  const { id } = mine()!;
  await a.focused(id);
  let n = 0;
  return {
    a, agy, link, id, mine,
    say: (text: string) => {
      const o = `o-${++n}`;
      a.c.turn(o, text, "normal", id);
      return o;
    },
    /** The words Antigravity was given by the prompt. */
    pasted: () => agy.got.flatMap((k) => /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(k)?.[1] ?? []),
    sent: () => agy.got.includes("\x1bm"),
  };
}
const steps = (say: object) => (say as { injectSteps?: any[] }).injectSteps ?? [];

test("words at rest are pasted and sent with a key that means nothing in a dialog", async () => {
  const { a, agy, link, say, pasted, sent } = await linked();
  const o = say("hello there");
  await until(sent);
  expect(agy.got).not.toContain("\r");
  expect(pasted()[0]).toStartWith("hello there");
  await link.hook(fired("PreInvocation", { lastUserInput: pasted()[0] }));
  await link.hook(fired("Stop", { terminationReason: "NO_TOOL_CALL" }));
  await until(() => !!a.ended(o));
  expect([a.ended(o)!.ok, agy.held]).toEqual([true, 0]);
});

test("in plan mode the words are known again behind Antigravity's own command", async () => {
  const { a, link, say, pasted, sent } = await linked();
  const o = say("hello there");
  await until(sent);
  await link.hook(fired("PreInvocation", { lastUserInput: `/plan ${pasted()[0]}` }));
  await until(() => a.last("turnStart")?.turnId === o);
});

test("nothing is typed behind what somebody has begun, and the owner hears why", async () => {
  const { a, agy, say } = await linked();
  agy.text = "half a thought";
  agy.draw();
  const o = say("hello there");
  await until(() => !!a.ended(o));
  expect(a.ended(o)!.error).toContain("begun to type");
  expect(agy.got).toEqual([]);
});

test("words while it works go to the next step, and at the end of an answer the turn goes on with them", async () => {
  const { a, agy, link, say, mine } = await linked();
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  agy.busy = true;
  agy.draw();
  await until(() => mine()!.state === "working");
  const o = say("and this too");
  // until the words have come from the phone, there is nothing to hand over
  let end = await link.hook(fired("PostInvocation", { lastUserInput: "typed here" }));
  for (; !steps(end.say).length; await sleep(10)) end = await link.hook(fired("PostInvocation", { lastUserInput: "typed here" }));
  const { say: answer, taken } = end;
  expect(answer).toMatchObject({ terminationBehavior: "force_continue" });
  expect(steps(answer)[0].userMessage).toStartWith("and this too");
  // Antigravity's hook had given up by then: they are still to be said
  taken!(false);
  const again = await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  expect(steps(again.say)[0].userMessage).toStartWith("and this too");
  again.taken!(true);
  await link.hook(fired("Stop", { terminationReason: "NO_TOOL_CALL" }));
  await until(() => !!a.ended(o));
  expect([a.ended(o)!.ok, agy.got]).toEqual([true, []]);
});

test("words that are taken back before their turn begins never reach the model, and leave a note", async () => {
  const { a, link, say, sent, pasted } = await linked();
  const o = say("paint the shed");
  await until(sent);
  a.c.interrupt();
  await until(() => !!a.ended(o));
  await sleep(30);
  const { say: no } = await link.hook(fired("PreInvocation", { lastUserInput: pasted()[0] }));
  expect(no).toMatchObject({ terminationBehavior: "terminate" });
  await link.hook(fired("Stop", { terminationReason: "TERMINAL_CUSTOM_HOOK" }));
  const { say: next } = await link.hook(fired("PreInvocation", { lastUserInput: "something else" }));
  expect(steps(next)[0].systemMessage.systemMessage).toContain('The user stopped this request: "paint the shed"');
});

test("words that were taken back are kept from the model however long the owner's own hooks take", async () => {
  const { a, agy, link, say, sent, pasted } = await linked();
  const o = say("paint the shed");
  await until(sent);
  agy.busy = true;
  agy.draw();
  a.c.interrupt();
  await until(() => !!a.ended(o));
  await sleep(FAST.desk + 200);
  expect((await link.hook(fired("PreInvocation", { lastUserInput: pasted()[0] }))).say).toMatchObject({ terminationBehavior: "terminate" });
});

test("words wait for their turn as long as Antigravity is busy, and are refused only at rest", async () => {
  const { a, agy, link, say, sent, pasted } = await linked();
  const o = say("hello there");
  await until(sent);
  agy.busy = true;
  agy.draw();
  await sleep(FAST.take + 900);
  expect(a.ended(o)).toBeUndefined();
  await link.hook(fired("PreInvocation", { lastUserInput: pasted()[0] }));
  await until(() => a.last("turnStart")?.turnId === o);
});

test("words that their turn's first hook does not know yet are its own, and a stop holds for them", async () => {
  const { a, link, say, sent, pasted } = await linked();
  // a subagent of the turn before has something to say, and wakes the agent in the same moment
  const old = { lastUserInput: "typed before" };
  await link.hook(fired("PreInvocation", old));
  await link.hook(fired("Stop", { ...old, terminationReason: "NO_TOOL_CALL" }));
  let o = say("hello there");
  await until(sent);
  await link.hook(fired("PreInvocation", old));
  await until(() => a.last("turnStart")?.turnId === o);
  await link.hook(fired("PostInvocation", { lastUserInput: pasted()[0] }));
  await link.hook(fired("Stop", { lastUserInput: pasted()[0], terminationReason: "NO_TOOL_CALL" }));
  await until(() => !!a.ended(o));
  // once more, and this time they are taken back before any hook has seen them
  const known = { lastUserInput: pasted()[0]! };
  o = say("paint the shed");
  await until(() => pasted().length === 2);
  await sleep(30);
  a.c.interrupt();
  await until(() => !!a.ended(o));
  await sleep(30);
  expect((await link.hook(fired("PreInvocation", known))).say).toEqual({});
  const now = { lastUserInput: pasted()[1]! };
  expect((await link.hook(fired("PreToolUse", { ...now, ...run("t1", "paint shed") }))).say).toMatchObject({ decision: "deny" });
  expect((await link.hook(fired("PostInvocation", now))).say).toEqual({});
  expect((await link.hook(fired("PreInvocation", now))).say).toEqual({ terminationBehavior: "terminate" });
});

test("a stop that is sent again by itself does not take back what was said after it", async () => {
  const { a, agy, link, id, say } = await linked();
  agy.text = "half a thought";
  agy.draw();
  const o = say("said after the stop");
  await sleep(50);
  await a.live().command({ type: "run.interrupt", threadId: id, runId: "a turn from before" });
  await sleep(50);
  expect(a.ended(o)).toBeUndefined();
  agy.text = "";
  agy.draw();
  await until(() => agy.got.includes("\x1bm"));
  void link;
});

test("a reply that was stopped is not said again with the next one", async () => {
  const { a, link, say, sent, pasted } = await linked();
  const path = join(process.env.TALKATIVE_HOME!, "transcript.jsonl");
  const write = (...all: string[]) => writeFileSync(path, all.map((content) => `${JSON.stringify({ type: "PLANNER_RESPONSE", content })}\n`).join(""));
  write();
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here", transcriptPath: path }));
  // Antigravity writes it down after the Esc, and no hook tells of that
  link.tell({ agent_state: "idle", conversation_id: ID });
  await sleep(50);
  write("What was stopped.");
  const o = say("and now this");
  await until(sent);
  await link.hook(fired("PreInvocation", { lastUserInput: pasted()[0], transcriptPath: path }));
  write("What was stopped.", "The new reply.");
  await link.hook(fired("PostInvocation", { lastUserInput: pasted()[0], transcriptPath: path }));
  await link.hook(fired("Stop", { lastUserInput: pasted()[0], transcriptPath: path, terminationReason: "NO_TOOL_CALL" }));
  await until(() => !!a.ended(o));
  expect(a.text(o)).toBe("The new reply.");
});

test("words go to the running turn without anything a terminal would obey", async () => {
  const { link, say, mine } = await linked();
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  await until(() => mine()!.state === "working");
  say("hey \x1b]0;x\x07\x1bP+q544e\x1b\\ \x9b31m\r\nthere");
  let end = await link.hook(fired("PostInvocation", { lastUserInput: "typed here" }));
  for (; !steps(end.say).length; await sleep(10)) end = await link.hook(fired("PostInvocation", { lastUserInput: "typed here" }));
  expect(steps(end.say)[0].userMessage).toStartWith("hey ]0;xP+q544e\\ 31m\nthere");
});

test("the terminal is at another conversation: nothing is typed or pressed there for this one", async () => {
  const { a, agy, link, mine, say, id } = await linked();
  await link.hook(fired("PreInvocation", { lastUserInput: "one" }));
  await link.hook(fired("Stop", { terminationReason: "NO_TOOL_CALL" }));
  link.tell({ agent_state: "idle", conversation_id: ID });
  await sleep(20);
  link.tell({ agent_state: "idle", conversation_id: "c2" });
  const o = say("for the first one");
  await until(() => !!mine() && mine()!.id !== id);
  await until(() => !!a.ended(o));
  expect(agy.got).toEqual([]);
  expect(mine()!.id).toBe("live-antigravity-c2");
});

test("an empty session stays the same when it gets an id, and is another when it takes up an older conversation", async () => {
  const { link, mine, id } = await linked();
  const path = join(process.env.TALKATIVE_HOME!, "transcript.jsonl");
  const told = (conversation_id: string) => link.tell({ agent_state: "idle", conversation_id, transcript_path: path, conversation_title: "from before" });
  told("");
  told("c1");
  await sleep(600);
  expect(mine()!.id).toBe(id);
  const w = await linked();
  writeFileSync(path, "{}\n");
  w.link.tell({ agent_state: "idle", conversation_id: "c0", transcript_path: path, conversation_title: "from before" });
  await until(() => w.mine()!.id === "live-antigravity-c0");
  expect(w.mine()!.title).toBe("from before");
});

test("words that arrive in another conversation after all are not acted on there", async () => {
  const { a, agy, link, mine, say, pasted } = await linked();
  await link.hook(fired("PreInvocation", { lastUserInput: "one" }));
  await link.hook(fired("Stop", { terminationReason: "NO_TOOL_CALL" }));
  const o = say("paint the shed");
  await until(() => agy.got.includes("\x1bm"));
  const there = { conversationId: "c2", rootConversationId: "c2", lastUserInput: pasted()[0] };
  expect((await link.hook(fired("PreInvocation", there))).say).toMatchObject({ terminationBehavior: "terminate" });
  await until(() => !!a.ended(o) && mine()?.id === "live-antigravity-c2");
  const { say: next } = await link.hook(fired("PreInvocation", { ...there, lastUserInput: "something else" }));
  expect(steps(next)[0].systemMessage.systemMessage).toContain('"paint the shed"');
});

test("a stop holds for the subagents of its turn, and not for those of another", async () => {
  const { a, agy, link, say, sent, pasted } = await linked();
  const sub = (id: string, hookEventName: string, more: Partial<Hook> = {}): Hook => ({ hookEventName, conversationId: id, rootConversationId: ID, ...more });
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  await link.hook(sub("s1", "PreInvocation"));
  await link.hook(sub("s1", "PreToolUse", run("a1", "npm test")));
  await link.hook(fired("Stop", { terminationReason: "NO_TOOL_CALL" }));
  const o = say("build it");
  await until(sent);
  await link.hook(fired("PreInvocation", { lastUserInput: pasted()[0] }));
  await link.hook(sub("s2", "PreInvocation"));
  await link.hook(sub("s2", "PreToolUse", run("b1", "make")));
  await until(() => a.last("turnStart")?.turnId === o);
  a.c.interrupt();
  await until(() => agy.ended.length > 0);
  // at once, and again when the turn is over
  expect(new Set(agy.ended)).toEqual(new Set(["make"]));
  expect((await link.hook(sub("s2", "PreToolUse", run("b2", "make install")))).say).toMatchObject({ decision: "deny" });
  expect((await link.hook(sub("s2", "PreInvocation"))).say).toEqual({ terminationBehavior: "terminate" });
  // one that the stopped turn was about to start
  link.tell({ agent_state: "idle", conversation_id: ID });
  await until(() => !!a.ended(o));
  expect((await link.hook(sub("s3", "PreInvocation"))).say).toEqual({ terminationBehavior: "terminate" });
  expect((await link.hook(sub("s1", "PreInvocation"))).say).toEqual({});
});

test("words that show only in part are sent, and words that were not sent do not stay behind", async () => {
  const { a, agy, say, pasted } = await linked();
  const draw = agy.draw.bind(agy);
  // a window with room for two rows
  agy.draw = () => {
    const all = agy.text.split("\n").flatMap((l) => l.match(/.{1,50}/g) ?? [""]);
    if (all.length < 3) return draw();
    agy.screen.write(`${PASTE}\x1b[H\x1b[2J${[RULE, `> ↑ ${all.length - 1} more lines`, `  ${all.at(-1)}`, RULE].join("\r\n")}\x1b[?25h\x1b[3;${all.at(-1)!.length + 3}H`);
  };
  say("one\ntwo\nthree\nfour");
  await until(() => agy.got.includes("\x1bm"));
  expect(pasted()[0]).toStartWith("one\ntwo");
  // and one where Antigravity shows something else than was typed
  agy.draw = () => {
    if (agy.text) agy.text = "drawn in other words";
    draw();
  };
  await sleep(FAST.take + 100);
  const o = say("again");
  await until(() => !!a.ended(o));
  expect([agy.text, a.ended(o)!.ok, agy.held]).toEqual(["", false, 0]);
});

test("a stop ends what went to the background, and lets no other step happen", async () => {
  const { a, agy, link, say, sent, pasted } = await linked();
  const o = say("build it");
  await until(sent);
  await link.hook(fired("PreInvocation", { lastUserInput: pasted()[0] }));
  await link.hook(fired("PreToolUse", run("t1", "make")));
  agy.busy = true;
  agy.draw();
  await until(() => a.last("turnStart")?.turnId === o);
  a.c.interrupt();
  await until(() => agy.got.includes("\x1b[27u"));
  expect((await link.hook(fired("PreToolUse", run("t2", "make install")))).say).toMatchObject({ decision: "deny" });
  expect((await link.hook(fired("PreInvocation"))).say).toEqual({ terminationBehavior: "terminate" });
  agy.busy = false;
  agy.draw();
  link.tell({ agent_state: "idle", conversation_id: ID });
  await until(() => agy.ended.length > 0);
  expect(agy.ended).toEqual(["make"]);
  // one that was on its way when the turn was over
  expect((await link.hook(fired("PreToolUse", run("t3", "make clean")))).say).toMatchObject({ decision: "deny" });
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  expect((await link.hook(fired("PreToolUse", run("t4", "make clean")))).say).toEqual({});
});

test("only what Antigravity itself brings is told by what it does", async () => {
  const { a, link } = await linked();
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  for (const [id, name, args] of [["1", "find_and_delete", { Path: "/prod" }], ["2", "search_web", { query: "bun" }], ["3", "run_command", { CommandLine: "make" }]] as const) {
    await link.hook(fired("PreToolUse", { toolCall: { id, name, args } }));
  }
  await until(() => a.all("tool").length > 1);
  expect(a.all("tool").map((t) => t.summary)).toEqual(["Search: bun", "Run: make"]);
});

test("a stop without a turn's id is one for the turn that runs, and does nothing at rest", async () => {
  const { a, agy, link, id } = await linked();
  const stop = () => a.live().command({ type: "run.interrupt", threadId: id, runId: "" });
  await stop();
  await sleep(50);
  expect(agy.got).toEqual([]);
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  await stop();
  await until(() => agy.got.includes("\x1b[27u"));
});

test("an edit that stays open at an Esc gets a no, and never both at once", async () => {
  const { agy, link, a, id } = await linked();
  agy.busy = true;
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  agy.dialogs = [{ command: "touch a.txt", selected: 0 }];
  agy.draw();
  await a.live().command({ type: "run.interrupt", threadId: id, runId: "" });
  await until(() => !agy.dialogs.length);
  expect(agy.got).toEqual(["\x1b[27u", "4"]);
});

/** A turn that asks to run `touch a.txt`, with its card on the phone. */
async function asked() {
  const w = await linked();
  await w.link.hook(fired("PreInvocation", { lastUserInput: "do it" }));
  await w.link.hook(fired("PreToolUse", run("t1", "touch a.txt")));
  w.agy.dialogs = [{ command: "touch a.txt", selected: 0 }];
  w.agy.draw();
  await until(() => !!w.a.last("approval"));
  return w;
}

test("a yes is given once the dialog has proved that it is open, and nothing else can open meanwhile", async () => {
  const { a, agy, link } = await asked();
  a.c.decide("t1", true);
  await until(() => agy.got.length > 0);
  let passed = false;
  let then: unknown;
  agy.on = (k) => k === "1" && (then = [passed, agy.held]);
  void link.hook({ ...fired("PreToolUse", run("s1", "rm b.txt")), conversationId: "sub" }).then(() => (passed = true));
  await until(() => passed);
  expect(then).toEqual([false, 1]);
  expect(agy.got).toEqual(["\x1b[A", "\x1b[B", "1"]);
  await until(() => !!a.last("approvalDone"));
  expect(a.last("approvalDone")).toMatchObject({ id: "t1", allow: true });
});

test("a dialog that has just been answered here still shows, and moves its mark: the next one gets no key", async () => {
  const { a, agy } = await asked();
  // an Enter from the desk is on its way through Antigravity
  agy.on = (k) => {
    if (k !== "\x1b[A") return;
    agy.on = () => {};
    setTimeout(() => {
      agy.dialogs = [{ command: "rm b.txt", selected: 0 }];
      agy.draw();
    }, 15);
  };
  a.c.decide("t1", true);
  await until(() => agy.got.length > 0);
  await sleep(400);
  expect(agy.got).toEqual(["\x1b[A"]);
  expect([agy.dialogs[0]!.selected, agy.held]).toEqual([0, 0]);
});

test("a key that came too late is undone where it landed, and never leaves the mark on a lasting yes", async () => {
  const { a, agy } = await asked();
  agy.on = (k) => {
    if (k !== "\x1b[A") return;
    agy.on = () => {};
    agy.dialogs = [{ command: "rm b.txt", selected: 3 }];
  };
  a.c.decide("t1", true);
  await until(() => agy.got.length > 1);
  await sleep(200);
  expect(agy.got).toEqual(["\x1b[A", "\x1b[B"]);
  expect(agy.dialogs[0]!.selected).toBe(0);
});

test("a dialog nobody can read, such as a subagent's, is announced and not asked", async () => {
  const { a, agy, link, mine } = await linked();
  link.tell({ agent_state: "idle", conversation_id: "", tool_confirmation_pending: true });
  await until(() => mine()!.state === "needsApproval");
  expect([a.last("approval"), agy.got]).toEqual([undefined as any, []]);
  link.tell({ agent_state: "idle", conversation_id: "" });
  await until(() => mine()!.state === "idle");
});

test("an Esc at the desk ends the turn although no hook tells of it, but not the one that has just begun", async () => {
  const { a, agy, link, mine } = await linked();
  const state = () => mine()!.state;
  agy.busy = true;
  agy.draw();
  await link.hook(fired("PreInvocation", { lastUserInput: "one" }));
  // the state from before the turn, late
  link.tell({ agent_state: "idle", conversation_id: "" });
  await until(() => state() === "working");
  await sleep(30);
  expect(state()).toBe("working");
  agy.busy = false;
  agy.draw();
  link.tell({ agent_state: "idle", conversation_id: ID });
  await until(() => state() === "idle");
  // the owner has turned the title off: the screen tells it as well
  agy.busy = true;
  agy.draw();
  await link.hook(fired("PreInvocation", { lastUserInput: "two" }));
  await until(() => state() === "working");
  await sleep(50);
  expect(state()).toBe("working");
  agy.busy = false;
  agy.draw();
  await until(() => state() === "idle");
});

test("a session whose hooks are off is not listed, and one whose first hook only comes late stays", async () => {
  const { a, link, mine, id } = await linked();
  const path = join(process.env.TALKATIVE_HOME!, "transcript.jsonl");
  const told = (agent_state: string) => link.tell({ agent_state, conversation_id: ID, transcript_path: path });
  told("working");
  await sleep(600);
  expect(mine()?.id).toBe(id);
  // a whole answer, and no hook has said a word
  writeFileSync(path, `${JSON.stringify({ type: "PLANNER_RESPONSE", content: "Hello." })}\n`);
  told("idle");
  await until(() => !mine());
  told("idle");
  await sleep(50);
  expect(mine()).toBeUndefined();
  await link.hook(fired("PreInvocation", { lastUserInput: "typed here" }));
  await until(() => mine()?.state === "working");
});

test("the state that the screen shows at the bottom", () => {
  expect([isBusy(screen(prompt("", "esc to cancel"), [2, 1])), isBusy(screen(prompt(), [2, 1]))]).toEqual([true, false]);
});

// ---- the scripts ----

const SCRIPTS = join(import.meta.dir, "..", "..", "plugins", "talkative", "antigravity");
const sh = (script: string, args: string[], env: Record<string, string>, input = "{}") => {
  const p = Bun.spawnSync(["sh", join(SCRIPTS, script), ...args], { env: { PATH: process.env.PATH!, ...env }, stdin: Buffer.from(input) });
  return { out: p.stdout.toString(), code: p.exitCode };
};

test("the hooks file names this script for each moment the link needs, and no event of another harness", () => {
  const all = JSON.parse(readFileSync(join(SCRIPTS, "..", "hooks.json"), "utf8"));
  // others look for `hooks` at the top of a file with this name
  expect(Object.keys(all)).toEqual(["talkative"]);
  expect(Object.keys(all.talkative)).toEqual(["PreInvocation", "PreToolUse", "PostToolUse", "PostInvocation", "Stop"]);
  for (const [, path] of JSON.stringify(all).matchAll(/exec sh (\S+?)"/g)) expect(existsSync(join(SCRIPTS, "..", path!))).toBe(true);
});

test("a hook answers at once and changes nothing, unless this very Antigravity was started with a link", () => {
  const dir = mkdtempSync(join(tmpdir(), "talkative-agy-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  expect(sh("hook.sh", [], {}).out).toBe("{}\n");
  expect(sh("hook.sh", [], { TALKATIVE_ANTIGRAVITY: dir }).out).toBe("{}\n");
  // one that the agent runs in a linked session inherits the variable
  writeFileSync(join(dir, "pid"), "1");
  const from = Date.now();
  expect(sh("hook.sh", [], { TALKATIVE_ANTIGRAVITY: dir }).out).toBe("{}\n");
  expect(Date.now() - from).toBeLessThan(1_000);
});

test("the owner's own script for the title still gets its say", () => {
  const dir = mkdtempSync(join(tmpdir(), "talkative-agy-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  expect(sh("title.sh", [dir], {}, '{"a":1}').out).toBe("");
  expect(readFileSync(join(dir, "title"), "utf8")).toBe('{"a":1}');
  expect(sh("title.sh", [dir], { TALKATIVE_TITLE: "printf 'mine: '; cat" }, '{"a":2}').out).toBe('mine: {"a":2}');
});

test("the owner's script for the title may be slow, or be ended: the state is there before it, and nothing is left", async () => {
  const dir = mkdtempSync(join(tmpdir(), "talkative-agy-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const p = Bun.spawn(["sh", join(SCRIPTS, "title.sh"), dir], { env: { PATH: process.env.PATH!, TALKATIVE_TITLE: "exec sleep 5" }, stdin: Buffer.from('{"a":3}') });
  await until(() => existsSync(join(dir, "title")));
  p.kill("SIGKILL");
  await p.exited;
  expect(readdirSync(dir)).toEqual(["title"]);
});

test("without a terminal, and with arguments it does not know, the starter is the plain program", () => {
  const dir = scratch();
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "agy"), '#!/bin/sh\necho "plain $*"\nexit 7\n');
  chmodSync(join(dir, "bin", "agy"), 0o755);
  const env = { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir, TALKATIVE_HOME: dir };
  expect(sh("agy", ["-p", "a  b"], env)).toEqual({ out: "plain -p a  b\n", code: 7 });
  expect(sh("agy", [], env)).toEqual({ out: "plain \n", code: 7 });
  expect(existsSync(join(dir, "run"))).toBe(false);
  expect(sh("agy", [], { PATH: "/usr/bin:/bin", HOME: dir }).code).toBe(127);
});

test("everything passes through byte for byte, with the size of the window and the exit code", async () => {
  const dir = scratch();
  for (const d of ["bin", "work dir"]) mkdirSync(join(dir, d));
  symlinkSync(process.execPath, join(dir, "bin", "bun"));
  const output = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7 + (i >> 8)) % 256));
  const input = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  writeFileSync(join(dir, "output"), output);
  // the program in place of Antigravity: it asks for bytes as they are, too
  writeFileSync(join(dir, "bin", "agy"), `#!/bin/sh
stty raw -echo
cat "$HOME/output"
stty size >"$HOME/size"
pwd >"$HOME/cwd"
head -c ${input.length} >"$HOME/input"
exit 5
`, { mode: 0o755 });
  const got: Uint8Array[] = [];
  const p = Bun.spawn(["sh", join(SCRIPTS, "agy"), "--model", "any"], {
    cwd: join(dir, "work dir"), env: { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir, TALKATIVE_HOME: dir, TERM: "xterm" },
    terminal: { cols: 91, rows: 33, data: (_, bytes) => void got.push(bytes.slice()) },
  });
  await until(() => existsSync(join(dir, "cwd")));
  p.terminal!.write(input);
  expect(await p.exited).toBe(5);
  expect(Buffer.concat(got).equals(output)).toBe(true);
  expect(readFileSync(join(dir, "input")).equals(input)).toBe(true);
  expect(readFileSync(join(dir, "size"), "utf8")).toBe("33 91\n");
  expect(readFileSync(join(dir, "cwd"), "utf8")).toBe(`${join(dir, "work dir")}\n`);
  expect(readdirSync(join(dir, "run"))).toEqual([]);
});

test("a program that cannot be linked is started as it is", async () => {
  const dir = scratch();
  mkdirSync(join(dir, "bin"));
  // a Bun for another computer
  writeFileSync(join(dir, "bin", "bun"), "not a program", { mode: 0o755 });
  writeFileSync(join(dir, "bin", "agy"), "#!/bin/sh\necho plain \"$@\"\nexit 3\n", { mode: 0o755 });
  let got = "";
  const p = Bun.spawn(["sh", join(SCRIPTS, "agy"), "-c"], {
    env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, HOME: dir, TALKATIVE_HOME: dir, TERM: "xterm" },
    terminal: { data: (_, bytes) => void (got += new TextDecoder().decode(bytes)) },
  });
  expect(await p.exited).toBe(3);
  expect(got).toContain("plain -c");
});

/** The starter in a terminal, with this in place of Antigravity. */
async function started(agy: string, o: { args?: string[]; path?: string[]; run?: string; during?: (dir: string) => Promise<void> } = {}) {
  const dir = scratch();
  for (const d of ["bin", "own"]) mkdirSync(join(dir, d));
  symlinkSync(process.execPath, join(dir, "bin", "bun"));
  // not `bin`: that is Talkative's
  mkdirSync(join(dir, "path"));
  writeFileSync(join(dir, "path", "agy"), agy, { mode: 0o755 });
  let got = "";
  const p = Bun.spawn(["sh", "-c", o.run ?? `sh '${join(SCRIPTS, "agy")}'`], {
    env: { PATH: [...(o.path ?? []).map((d) => join(dir, d)), join(dir, "path"), "/usr/bin", "/bin"].join(":"), HOME: dir, TALKATIVE_HOME: dir, TERM: "xterm" },
    terminal: { cols: 80, rows: 24, data: (_, bytes) => void (got += new TextDecoder().decode(bytes)) },
  });
  await o.during?.(dir);
  const code = await p.exited;
  await sleep(50);
  return { dir, code, got };
}

test("what Bun cannot start, a shell may: the session begins without a link", async () => {
  expect(await started("echo plain\nexit 3\n")).toMatchObject({ code: 3, got: "plain\r\n" });
});

test("errors that go to a file still do", async () => {
  const { dir, got } = await started("#!/bin/sh\necho out\necho wrong >&2\n", { run: `sh '${join(SCRIPTS, "agy")}' 2>"$HOME/errors"` });
  expect([got, readFileSync(join(dir, "errors"), "utf8")]).toEqual(["out\r\n", "wrong\n"]);
});

test("an `agy` of the owner's that only leads here does not start it over and over", async () => {
  // the real one is behind it
  const w = await started("#!/bin/sh\necho the real one\n", {
    path: ["own"], run: `printf '#!/bin/sh\\nexec sh "%s" "$@"\\n' '${join(SCRIPTS, "agy")}' >"$HOME/own/agy"; chmod +x "$HOME/own/agy"; agy; agy --version`,
  });
  expect(w.got).toBe("the real one\r\nthe real one\r\n");
  // one that hides it
  const { code, got } = await started(`#!/bin/sh\nd='${SCRIPTS}'\nsh "$d/agy" "$@"\n`);
  expect([code, got.includes("leads back to")]).toEqual([127, true]);
});

test("after a crash of the starter the terminal reports neither its focus nor the mouse, and has its arrow keys back", async () => {
  const { got, code } = await started("#!/bin/sh\nstty raw\nprintf '\\033[?1049h\\033[?1003h\\033[?1004h\\033[?1h\\033='\ntouch \"$HOME/ready\"\nsleep 5\n", {
    during: async (dir) => {
      await until(() => existsSync(join(dir, "ready")));
      await sleep(50);
      Bun.spawnSync(["pkill", "-KILL", "-f", `starter.ts ${dir}/`]);
    },
  });
  for (const off of ["\x1b[?1047l", "\x1b[?1003l", "\x1b[?1004l", "\x1b[?1l", "\x1b>"]) expect(got).toContain(off);
  expect([code, got.includes("agy -c")]).toEqual([137, true]);
});
