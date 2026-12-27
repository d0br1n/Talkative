// The voice side as it is started, without a speech engine or a room. It never reaches the services of this computer.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codePath, initConfig, loadConfig, type Config } from "../../src/config";
import { modelsFolder } from "../../src/setup/parts";
import type { FromPhone } from "../../src/shared/phone";
import { Room } from "../../src/voice/room";
import { EXIT_ROOM_LOST, runVoice } from "../../src/voice/service";

let dir = "";
const mocks: { mockRestore(): void }[] = [];
beforeEach(() => {
  process.env.TALKATIVE_HOME = dir = mkdtempSync(join(tmpdir(), "talkative-service-"));
  // or the speech worker would be started by the real systemd-run
  mocks.push(spyOn(Bun, "which").mockReturnValue(null), spyOn(console, "warn").mockImplementation(() => {}));
});
afterEach(() => {
  for (const m of mocks.splice(0)) m.mockRestore();
  delete process.env.TALKATIVE_HOME;
  rmSync(dir, { recursive: true, force: true });
});

/** A new computer's, with this script as its Python, free ports, and no LiveKit server at its address. */
function config(script: string): Config {
  initConfig({ bind: "127.0.0.1", project: "/tmp" });
  const python = join(dir, "python");
  writeFileSync(python, `#!/bin/sh\n${script}\n`);
  chmodSync(python, 0o700);
  const c = loadConfig();
  Object.assign(c.voice, { python, pairPort: 0, linkPort: 0, livekitUrl: "ws://127.0.0.1:1" });
  return c;
}

test("the speech worker is told where the models are, and which engines to load", async () => {
  const told = join(dir, "told");
  const c = config(`echo "worker: starting" >&2\nprintf '%s\\n' "$TALKATIVE_MODELS" "$@" > "${told}"\nexit 1`);
  await expect(runVoice(c)).rejects.toThrow("speech worker exited");
  expect(readFileSync(told, "utf8").trim().split("\n")).toEqual([
    modelsFolder(existsSync), "-m", "bench.worker", "--stt", c.voice.stt, "--tts", c.voice.tts,
  ]);
});

/** A voice side that is ready, in a room that is none. `end` ends it. */
async function ready() {
  const c = config(`exec "${process.execPath}" "${join(import.meta.dir, "../fixtures/fake-worker.ts")}"`);
  const lines: string[] = [];
  let up = () => {};
  const isUp = new Promise<void>((yes) => (up = yes));
  const log = (...words: unknown[]) => {
    lines.push(words.join(" "));
    if (lines.some((l) => l.startsWith("voice: ready"))) up();
  };
  let lost = () => {};
  let phone: (m: FromPhone) => void = () => {};
  mocks.push(
    spyOn(console, "log").mockImplementation(log), spyOn(console, "error").mockImplementation(log),
    spyOn(Room.prototype, "join").mockResolvedValue(undefined),
    spyOn(Room.prototype, "onLost").mockImplementation((cb) => void (lost = cb)),
    spyOn(Room.prototype, "onPhone").mockImplementation((cb) => void (phone = cb)),
  );
  const run = runVoice(c, () => null);
  await Promise.race([isUp, run]);
  return {
    lines, phone: (m: FromPhone) => phone(m),
    end: async () => {
      lost();
      expect(await run).toBe(EXIT_ROOM_LOST);
    },
  };
}

test("the pairing code is not in the log: whoever has it can listen and speak here", async () => {
  const v = await ready();
  const code = readFileSync(codePath(), "utf8").trim();
  expect(code.split(" ")).toHaveLength(3);
  await v.end();
  expect(v.lines.join("\n")).not.toContain(code);
  expect(v.lines).toContain("voice: ready. `talkative pair` shows the code for the iPhone");
});

test("the reply length chosen on the phone is still there after a restart", async () => {
  const v = await ready();
  v.phone({ t: "settings", verbosity: "brief" });
  await v.end();
  expect(loadConfig().voice.verbosity).toBe("brief");
});
