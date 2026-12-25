import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "./check";
import { chatModel } from "./model-chat";

const PI = process.env.TALKATIVE_CHECK_PI ?? "pi";
const NO_APPROVAL = "Pi runs every tool without asking, and has no permission system to answer for";

await check({
  name: "pi",
  model: () => chatModel({ run: (command) => ["bash", { command }], bare: true }),
  prepare({ home, project, model, plugin }) {
    const config = join(home, ".pi", "agent");
    mkdirSync(config, { recursive: true });
    const models = [{ id: "scripted", name: "Scripted", contextWindow: 100_000, maxTokens: 1_000 }];
    writeFileSync(join(config, "models.json"), JSON.stringify({ providers: { check: { baseUrl: `${model.url}/v1`, api: "openai-completions", apiKey: "none", models } } }));
    writeFileSync(join(config, "settings.json"), JSON.stringify({ defaultProvider: "check", defaultModel: "scripted" }));
    // the token must not go through the owner's proxy: nothing listens on this one
    const proxy = { HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: new URL(model.url).host };
    const env = { HOME: home, PATH: process.env.PATH!, PI_OFFLINE: "1", PI_TELEMETRY: "0", ...proxy };
    // from the repository's folder Pi reads the same `pi` key as from GitHub, without cloning it and running npm
    const p = Bun.spawnSync([PI, "install", join(plugin, "..", "..")], { env, cwd: project });
    if (p.exitCode !== 0) throw new Error(`pi install: ${p.stderr}${p.stdout}`);
    return { argv: [PI], env };
  },
  async ready(t) {
    await t.until(/scripted/);
  },
  approveAtDesk: [],
  quit: ["C-c", "C-c"],
  cannot: {
    approve: NO_APPROVAL,
    deny: NO_APPROVAL,
    deskAnswers: NO_APPROVAL,
    question: "Pi has no tool that asks the user",
  },
});
