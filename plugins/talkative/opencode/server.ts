// OpenCode 2, in its server: brings the plugin's skills, as `talkative-setup`, `talkative-pair` and `talkative-status`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Skill { id: string; name: string; description: string; path: string; content: string }
interface Prompt { text: string; skills?: { id: string }[]; [key: string]: unknown }

/** The part of OpenCode's server API that is used here. */
export interface Context {
  skill: { transform(edit: (e: { add(s: Skill): void }) => void): Promise<unknown> };
  command: { transform(edit: (e: { add(c: { name: string; description: string; execute(i: { sessionID: string; prompt: Prompt; delivery: string }): Promise<void> }): void }) => void): Promise<unknown> };
  session: { prompt(o: object): Promise<unknown> };
}

/** All of OpenCode's skills share one list, and "setup" could be anyone's. */
export function skills(folder = join(import.meta.dirname, "..", "skills")): Skill[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name, "SKILL.md");
    const [, front = "", content = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(path, "utf8").replaceAll("\r\n", "\n")) ?? [];
    const id = `talkative-${name}`;
    return [{ id, name: id, path, description: /^description: *(.*)$/m.exec(front)?.[1] ?? "", content: content.trim() }];
  });
}

/** What the owner sees in the list of commands. /talkative-pair is the terminal's: it shows the code to nobody else. */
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
};
