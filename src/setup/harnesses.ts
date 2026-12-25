// The harnesses whose sessions in terminals can be linked, and what one of them still needs for that. It only looks.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sys } from "./system";

/** What is there of a harness on this computer. */
interface Found {
  /** its settings */
  text: string;
  /** whether this is there, in the home folder */
  has: (path: string) => boolean;
  /** what the owner's shells read when they start */
  shell: string;
}

interface Need {
  done: (f: Found) => boolean;
  /** What is missing, for the phone and for `doctor`. */
  what: string;
  /** The command that does it, or the line that is to be added. */
  fix: string;
  /** For the phone, where `fix` is nothing to type off it. */
  how?: string;
}

interface Harness {
  /** As in the ids of its sessions. */
  id: string;
  name: string;
  command: string;
  /** Its settings. One that has any was used here, wherever its program is. */
  settings: (home: string) => string[];
  /** In the order they are done. */
  needs: Need[];
}

export interface HarnessHere { id: string; name: string; missing?: Pick<Need, "what" | "fix" | "how"> }

const PLUGIN = "Install the plugin on the computer";
const plugin = (fix: string, done: Need["done"], how?: string): Need => ({ what: PLUGIN, fix, done, ...(how !== undefined && { how }) });
/** Claude Code and Copilot write it the same way. */
const enabled = (f: Found): boolean => /"talkative@[^"]*"\s*:\s*true/.test(f.text);
const named = (f: Found): boolean => /"[^"]*talkative[^"]*"/i.test(f.text);
/** It can only be linked when it starts: `script` starts it. */
const starter = (command: string, script: string): Need => ({
  what: "Start it through Talkative", fix: `[ -f ~/${script} ] && alias ${command}='sh ~/${script}'`, done: (f) => f.shell.includes(script),
  how: "run its talkative-setup skill on the computer",
});
const QWEN = ".qwen/extensions/talkative-qwen/qwen/qwen";
const ANTIGRAVITY = ".gemini/config/plugins/talkative/antigravity/agy";

export const HARNESSES: Harness[] = [
  {
    id: "claude", name: "Claude Code", command: "claude",
    settings: (home) => [join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json")],
    needs: [plugin("claude plugin install talkative --marketplace d0br1n/Talkative", enabled)],
  },
  // it is reached through its daemon: the plugin only brings it the skills
  { id: "codex", name: "Codex", command: "codex", settings: (home) => [join(process.env.CODEX_HOME || join(home, ".codex"), "config.toml")], needs: [] },
  {
    // both versions of it, which have a command of their own for this
    id: "opencode", name: "OpenCode", command: "opencode",
    settings: (home) => ["opencode.json", "opencode.jsonc", "tui.json"].map((f) => join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", f)),
    needs: [plugin("https://github.com/d0br1n/Talkative/blob/main/docs/harnesses.md has the command for each version", named)],
  },
  {
    id: "pi", name: "Pi", command: "pi",
    settings: (home) => [join(process.env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), "settings.json")],
    needs: [plugin("pi install git:github.com/d0br1n/Talkative", named)],
  },
  {
    id: "copilot", name: "Copilot", command: "copilot",
    settings: (home) => [join(home, ".copilot", "settings.json")],
    needs: [
      plugin("copilot plugin marketplace add d0br1n/Talkative && copilot plugin install talkative@talkative", enabled),
      { what: "Turn on its experimental mode on the computer", fix: "copilot config experimental true", done: (f) => /"experimental"\s*:\s*true/.test(f.text) },
    ],
  },
  {
    id: "qwen", name: "Qwen Code", command: "qwen",
    settings: (home) => [join(home, ".qwen", "settings.json")],
    needs: [plugin("qwen extensions install https://github.com/d0br1n/Talkative:talkative-qwen", (f) => f.has(QWEN)), starter("qwen", QWEN)],
  },
  {
    id: "antigravity", name: "Antigravity", command: "agy",
    settings: (home) => [join(home, ".gemini", "antigravity-cli", "settings.json")],
    needs: [plugin("agy plugin install https://github.com/d0br1n/Talkative/tree/main/plugins/talkative", (f) => f.has(ANTIGRAVITY)), starter("agy", ANTIGRAVITY)],
  },
];

const SHELL_FILES = [".bashrc", ".bash_aliases", ".bash_profile", ".profile", ".zshrc", ".zprofile", ".config/fish/config.fish"];

/** Where a program can be that a service does not find on its PATH. */
const places = (home: string): string[] => [join(home, ".local", "bin"), join(home, ".opencode", "bin"), join(home, ".bun", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];

const read = (path: string): string => {
  try { return readFileSync(path, "utf8"); } catch { return ""; }
};

/** Those that are on this computer, and what each still needs before its sessions can be linked. */
export function harnessesHere(sys: Pick<Sys, "home" | "which" | "exists">): HarnessHere[] {
  const has = (path: string): boolean => sys.exists(join(sys.home, path));
  const shell = SHELL_FILES.map((f) => read(join(sys.home, f))).join("\n");
  return HARNESSES.flatMap(({ id, name, command, settings, needs }) => {
    const text = settings(sys.home).map(read).join("\n");
    if (!text.trim() && !sys.which(command) && !places(sys.home).some((d) => sys.exists(join(d, command)))) return [];
    const need = needs.find((n) => !n.done({ text, has, shell }));
    return [{ id, name, ...(need && { missing: { what: need.what, fix: need.fix, ...(need.how !== undefined && { how: need.how }) } }) }];
  });
}

/** For the phone, in one line. */
export const stepOf = ({ missing: m }: Pick<HarnessHere, "missing">): string | undefined => m && `${m.what}: ${m.how ?? m.fix}`;
