import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Codex } from "../../src/live/codex";
import { agentSide } from "../live/helpers";
import { check, type World } from "./check";
import { responsesModel } from "./model-responses";
import { sleep } from "./model";

// Nothing is installed in Codex: the agent side joins the daemon that its terminals run on.
const codex = process.env.TALKATIVE_CHECK_CODEX ?? "codex";
let env: Record<string, string> = {};

const expect = (ok: boolean, why: string): void => {
  if (!ok) throw new Error(why);
};
const run = (...argv: string[]) => Bun.spawn([codex, ...argv], { env, cwd: join(env.HOME!, "..", "shop"), stdout: "ignore", stderr: "ignore" }).exited;

const extra: Record<string, (w: World) => Promise<void>> = {
  async fileChange(w) {
    const outside = join(env.HOME!, "outside.txt");
    const o = w.say(`[[run apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: ${outside}\n+a new line\n*** End Patch\nEOF]]`);
    await w.wait("the approval", () => w.a.all("approval").length > 0);
    const card = w.a.last("approval");
    expect(card.summary.includes("outside.txt") && (card.detail ?? "").includes("a new line"), JSON.stringify(card));
    w.a.c.decide(card.id, true);
    await w.wait("the end", () => !!w.a.ended(o));
    expect(existsSync(outside), "it was not written");
  },
  /** An agent side that comes in the middle of a reply has all of it, and speaks on without a gap. */
  async agentRestarts(w) {
    const again = agentSide(mkdtempSync(join(env.HOME!, "again-")));
    const client = new Codex({ client: again.live(), home: env.CODEX_HOME! });
    try {
      w.say("[[slow]]");
      await sleep(1_500);
      client.start();
      await again.focused(w.id);
      const heard = () => again.all("delta").map((d) => d.text).join("");
      await w.wait("the end of the reply", () => heard().includes("word39"));
      const spoken = heard().trim().split(" ").map((x) => Number(x.slice(4)));
      expect(spoken.every((x, i) => x === spoken[0]! + i), `it heard: ${heard()}`);
      const whole = (await again.live().projection(w.id)).messages.map((m) => m.text).join("");
      expect(whole.startsWith("word0 word1 ") && whole.includes("word39"), `it has: ${whole}`);
      await w.wait("rest", () => again.last("sessions").sessions[0]?.state === "idle");
    } finally {
      client.stop();
      again.stop();
    }
  },
  /** Runs without a person, also those on the same daemon. */
  async keptOut(w) {
    const mark = w.a.out.length;
    await Promise.all([run("exec", "--skip-git-repo-check", "hello"), run("exec", "--skip-git-repo-check", "--remote", "unix://", "hello")]);
    expect(w.model.bodies.filter((b) => b.includes('"hello"')).length >= 2, "they did not run");
    await sleep(2_500);
    const seen = new Set(w.a.out.slice(mark).flatMap((m) => (m.t === "sessions" ? m.sessions.map((s) => s.id) : [])));
    seen.delete(w.id);
    expect(!seen.size, `also listed: ${[...seen].join()}`);
  },
  /** Codex restarts its daemon to update it: the terminal finds its way back, and so do we. */
  async daemonRestarts(w) {
    const mark = w.a.out.length;
    await run("app-server", "daemon", "restart");
    await sleep(4_000);
    const o = w.say("still there");
    await w.wait("the reply", () => !!w.a.ended(o));
    expect(w.a.text(o).startsWith("Hello from the model."), `the reply was: ${w.a.text(o)} ${w.a.ended(o)!.error ?? ""}`);
    expect(!w.a.out.slice(mark).some((m) => m.t === "sessions" && !m.sessions.length), "it left the list meanwhile");
  },
};

await check({
  name: "codex",
  model: responsesModel,
  prepare({ home, project, model }) {
    const config = join(home, ".codex");
    mkdirSync(join(config, "rules"), { recursive: true });
    mkdirSync(join(config, "app-server-daemon"));
    mkdirSync(join(home, "tmp"));
    // the question tool is for plan mode, unless this flag is set
    writeFileSync(join(config, "config.toml"), `
model = "scripted"
model_provider = "check"
approval_policy = "on-request"
sandbox_mode = "workspace-write"
check_for_update_on_startup = false
[features]
default_mode_request_user_input = true
# they are fetched from the network
plugins = false
# by default all of /tmp may be written
[sandbox_workspace_write]
exclude_slash_tmp = true
exclude_tmpdir_env_var = true
[analytics]
enabled = false
[model_providers.check]
name = "Check"
base_url = "${model.url}/v1"
wire_api = "responses"
requires_openai_auth = false
[projects."${project}"]
trust_level = "trusted"
[tui]
screen_reader_detection_done = true
`);
    writeFileSync(join(config, "rules", "default.rules"), 'prefix_rule(pattern = ["touch"], decision = "prompt")\n');
    writeFileSync(join(config, "app-server-daemon", "settings.json"), '{"remoteControlEnabled":false,"updater":{"autoUpdateEnabled":false}}');
    // Codex makes no helpers in a home below the folder for temporary files
    env = { HOME: home, PATH: process.env.PATH!, CODEX_HOME: config, TMPDIR: join(home, "tmp") };
    return { argv: [codex], env };
  },
  join({ live, home }) {
    const client = new Codex({ client: live, home: join(home, ".codex") });
    client.start();
    return () => {
      client.stop();
      Bun.spawnSync([codex, "app-server", "daemon", "stop"], { env });
    };
  },
  async ready(t) {
    await t.until(/for shortcuts/, 30_000);
    await sleep(500);
  },
  extra,
  approveAtDesk: ["Enter"],
  quit: ["C-c", "C-c"],
});
