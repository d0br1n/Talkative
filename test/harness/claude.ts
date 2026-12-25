import { mkdirSync, writeFileSync } from "node:fs";
import { pairScreen } from "../../src/setup/pair";
import { pairLink } from "../../src/shared/pair-link";
import { scan } from "../setup/scan";
import { join } from "node:path";
import { check } from "./check";
import { anthropicModel } from "./model-anthropic";
import { sleep } from "./model";

const PAIR = { host: "100.101.102.103", port: 7890, code: "amber wire lantern" };
const KEY = "sk-ant-not-a-real-key-for-the-check";

await check({
  name: "claude",
  model: anthropicModel,
  async prepare({ home, project, model, plugin }) {
    const config = join(home, ".claude");
    mkdirSync(config);
    writeFileSync(join(config, ".claude.json"), JSON.stringify({
      hasCompletedOnboarding: true, theme: "dark", projects: { [project]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    }));
    // stands in for the installed program: the voice side is not part of this check
    mkdirSync(join(home, ".talkative", "bin"));
    writeFileSync(join(home, ".talkative", "bin", "talkative"), `#!/bin/sh\ncat <<'E'\n${pairScreen(PAIR)}\nE\n`, { mode: 0o755 });
    const env = { HOME: home, PATH: process.env.PATH!, CLAUDE_CONFIG_DIR: config, ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
    const run = (...argv: string[]) => {
      const p = Bun.spawnSync(["claude", ...argv], { env, cwd: project });
      if (p.exitCode !== 0) throw new Error(`claude ${argv.join(" ")}: ${p.stderr}${p.stdout}`);
    };
    run("plugin", "marketplace", "add", join(plugin, "..", ".."));
    run("plugin", "install", "talkative@talkative");
    return { argv: ["claude", "--permission-mode", "default", "--allowedTools", "Bash(sleep:*)", "--debug-file", join(home, "debug.log")], env };
  },
  async ready(t) {
    await t.until(/custom API key|shortcuts|manual mode/);
    if (/custom API key/.test(await t.screen())) {
      await t.keys("Up", "Enter");
      await t.until(/shortcuts|manual mode/);
    }
    await sleep(500);
  },
  extra: {
    /** The code can be scanned off the screen of a small window, and no request to the model holds it. */
    async pairCode(w) {
      await w.t.resize(80, 24);
      await sleep(300);
      await w.t.type("/talkative-pair");
      await sleep(400);
      await w.t.keys("Enter");
      await w.t.until((s) => s.split("\n").filter((l) => /[▀▄█]{3}/.test(l)).length > 12);
      await sleep(300);
      const read = scan(await w.t.colours());
      if (read !== pairLink(PAIR)) throw new Error(`a phone would read ${read}`);
      await w.t.resize(150, 50);
      const o = w.say("hello after pairing");
      await w.wait("the reply", () => !!w.a.ended(o));
      if (w.model.bodies.some((b) => /amber.wire.lantern/.test(b))) throw new Error("the model was sent the pairing code");
    },
    /** A plan can only be approved at the desk, so the phone is told and not asked. */
    async plan(w) {
      const mode = async (name: RegExp) => {
        for (let i = 0; i < 6 && !name.test(await w.t.screen()); i++) {
          await w.t.keys("BTab");
          await sleep(400);
        }
      };
      await mode(/plan mode on/);
      const o = w.say("[[plan]]");
      await w.wait("the notice", () => w.a.all("notice").some((n) => n.text.endsWith("needs something you can only give in its terminal.")));
      if (w.a.last("sessions").sessions[0]?.state !== "needsApproval") throw new Error("it does not show that it waits");
      if (w.a.last("approval")) throw new Error("the phone was asked");
      await w.t.until(/Exit plan mode\?/);
      await sleep(700); // a dialog takes no key in its first moment
      await w.t.keys("Enter");
      await w.wait("the end", () => !!w.a.ended(o));
      await w.wait("rest", () => w.a.last("sessions").sessions[0]?.state === "idle");
      await mode(/manual mode on/);
    },
  },
  approveAtDesk: ["Enter"],
  quit: ["C-c", "C-c"],
});
