// OpenCode, in its server: brings the plugin's skills, as `talkative-setup`, `talkative-pair` and `talkative-status`.
// Version 2 calls `setup`, and version 1 `server`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Skill { id: string; name: string; description: string; path: string; content: string }
interface Prompt { text: string; skills?: { id: string }[]; [key: string]: unknown }

/** The part of OpenCode's server API that is used here. */
export interface Context {
  skill: { transform(edit: (e: { add(s: Skill): void }) => void): Promise<unknown> };
  command: { transform(edit: (e: { add(c: { name: string; description: string; execute(i: { sessionID: string; prompt: Prompt; delivery: string }): Promise<void> }): void }) => void): Promise<unknown> };
  session: { prompt(o: object): Promise<unknown> };
}

/** The part of OpenCode 1's configuration that is used here. */
export interface Config { skills?: { paths?: string[] }; command?: Record<string, { description?: string; template: string }> }

const FOLDER = join(import.meta.dirname, "..", "skills");

export function skills(folder = FOLDER): Skill[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name, "SKILL.md");
    if (!existsSync(path)) return [];
    const [, front = "", content = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(path, "utf8").replaceAll("\r\n", "\n")) ?? [];
    const id = name;
    return [{ id, name: id, path, description: /^description: *(.*)$/m.exec(front)?.[1] ?? "", content: content.trim() }];
  });
}

/** What the owner sees in the list of commands. /talkative-qr is the terminal's: it shows the code to nobody else. */
const COMMANDS: Record<string, [description: string, words: string]> = {
  "talkative-setup": ["Set up Talkative, to talk to your agents from your iPhone", "Set up Talkative on this computer."],
  "talkative-status": ["Is Talkative running, and is a phone paired?", "Is Talkative running?"],
};

export default {
  id: "talkative",
  async setup(c: Context): Promise<void> {
    // without its server part OpenCode does not load the plugin's other half, which links the sessions
    try {
      const all = skills();
      await c.skill.transform((e) => all.forEach((s) => e.add(s)));
      await c.command.transform((e) => {
        for (const [name, [description, words]] of Object.entries(COMMANDS)) {
          e.add({
            name, description,
            async execute({ sessionID, prompt, delivery }) {
              await c.session.prompt({ ...prompt, sessionID, delivery, text: [words, prompt.text].filter(Boolean).join("\n\n"), skills: [...(prompt.skills ?? []), { id: name }] });
            },
          });
        }
      });
    } catch (e) {
      console.error(`Talkative's skills could not be added: ${e instanceof Error ? e.message : e}`);
    }
  },
  /** OpenCode 1 lists no skills among the commands, and puts no skill next to a prompt: the command holds its text. */
  async server() {
    return {
      async config(config: Config): Promise<void> {
        config.skills = { ...config.skills, paths: [...(config.skills?.paths ?? []), FOLDER] };
        const all = skills();
        for (const [name, [description, words]] of Object.entries(COMMANDS)) {
          const skill = all.find((s) => s.id === name);
          if (skill) config.command = { [name]: { description, template: `${words}\n\n${skill.content}\n\nBase directory for this skill: ${dirname(skill.path)}` }, ...config.command };
        }
      },
    };
  },
};
