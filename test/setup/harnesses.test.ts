import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HARNESSES, harnessesHere, stepOf } from "../../src/setup/harnesses";

let home: string;
const KEYS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "PI_CODING_AGENT_DIR"];
const were = KEYS.map((k) => process.env[k]);
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "talkative-harnesses-"));
  for (const k of KEYS) delete process.env[k];
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  KEYS.forEach((k, i) => { if (were[i] !== undefined) process.env[k] = were[i]; });
});

const look = (programs: string[] = [], there: string[] = []) => harnessesHere({ home, which: (n) => (programs.includes(n) ? `/bin/${n}` : null), exists: (p) => there.includes(p) });
const settings = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
};

test("only what is on this computer: a program, wherever it is, or its settings", () => {
  expect(look()).toEqual([]);
  // a folder that something else made is not the harness
  mkdirSync(join(home, ".codex", "tmp"), { recursive: true });
  expect(look()).toEqual([]);
  expect(look(["codex"])).toEqual([{ id: "codex", name: "Codex" }]);
  expect(look([], [join(home, ".opencode", "bin", "opencode")]).map((h) => h.id)).toEqual(["opencode"]);
  settings(".pi/agent/settings.json", '{"packages": []}');
  expect(look().map((h) => h.id)).toEqual(["pi"]);
});

test("the step that is missing is named, and none once it is done", () => {
  const all = HARNESSES.map((h) => h.command);
  expect(Object.fromEntries(look(all).map((h) => [h.id, stepOf(h)?.split(": ")[0]]))).toEqual({
    claude: "Install the plugin on the computer", codex: undefined, opencode: "Install the plugin on the computer",
    pi: "Install the plugin on the computer", copilot: "Install the plugin on the computer", qwen: "Install the plugin on the computer",
    antigravity: "Install the plugin on the computer",
  });
  // as the harnesses themselves write it (Claude Code 2.1.358, OpenCode 2.6.7, Pi 1.11.0, Copilot CLI 1.0.129)
  settings(".claude/settings.json", '{\n  "enabledPlugins": {\n    "talkative@talkative": false\n  }\n}');
  settings(".copilot/settings.json", '{\n  "enabledPlugins": {\n    "talkative@talkative": true\n  }\n}');
  settings(".pi/agent/settings.json", '{\n  "packages": [\n    "git:github.com/d0br1n/Talkative"\n  ]\n}');
  settings(".config/opencode/opencode.json", '{\n  "plugins": [\n    "git+https://github.com/d0br1n/Talkative.git#path:plugins/talkative"\n  ]\n}');
  expect(look().map((h) => [h.id, stepOf(h)?.split(":")[0]])).toEqual([
    ["claude", "Install the plugin on the computer"], ["opencode", undefined], ["pi", undefined], ["copilot", "Turn on its experimental mode on the computer"],
  ]);
  settings(".claude/settings.json", '{"enabledPlugins":{"other@x":true,"talkative@talkative":true}}');
  settings(".copilot/settings.json", '{"enabledPlugins":{"talkative@talkative":true},"experimental":true}');
  expect(look().filter((h) => h.missing)).toEqual([]);
});

test("one that has to be started by a script of ours needs that line in the owner's shell", () => {
  const QWEN = ".qwen/extensions/talkative-qwen/qwen/qwen", AGY = ".gemini/config/plugins/talkative/antigravity/agy";
  const there = [QWEN, AGY].map((p) => join(home, p));
  const both = () => look(["qwen", "agy"], there);
  expect(both().map((h) => [h.id, h.missing?.what, h.missing?.fix])).toEqual([
    ["qwen", "Start it through Talkative", `[ -f ~/${QWEN} ] && alias qwen='sh ~/${QWEN}'`],
    ["antigravity", "Start it through Talkative", `[ -f ~/${AGY} ] && alias agy='sh ~/${AGY}'`],
  ]);
  // no line of code on the phone
  expect(stepOf(both()[0]!)).toBe("Start it through Talkative: run its talkative-setup skill on the computer");
  // the docs name the same lines
  const docs = readFileSync(join(import.meta.dir, "..", "..", "docs", "harnesses.md"), "utf8");
  for (const { missing } of both()) expect(docs).toContain(missing!.fix);
  settings(".zshrc", `PS1=x\n${both()[0]!.missing!.fix}\n`);
  settings(".bashrc", both()[1]!.missing!.fix);
  expect(both().filter((h) => h.missing)).toEqual([]);
});
