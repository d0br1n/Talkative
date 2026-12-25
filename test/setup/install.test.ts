// Runs the plugin's install script, offline: `curl` serves a small program, and Bun and uv are there already.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../../plugins/talkative/skills/talkative-setup/scripts/install.sh");
const pinned = (name: string) => new RegExp(`^${name}=(.+)$`, "m").exec(readFileSync(SCRIPT, "utf8"))![1]!;
const VERSION = pinned("VERSION");

let home: string, bin: string, talkative: string;
const program = (path: string, text: string) => {
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
};

beforeEach(() => {
  home = join(mkdtempSync(join(tmpdir(), "talkative-install-")), "a home");
  bin = join(home, "stand-ins");
  talkative = join(home, ".talkative");
  mkdirSync(join(talkative, "bin"), { recursive: true });
  mkdirSync(bin);
  const src = join(home, "Talkative", "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "main.ts"), 'console.log(JSON.stringify({ args: process.argv.slice(2), home: process.env.TALKATIVE_HOME ?? null, cwd: process.cwd() }));\n');
  Bun.spawnSync(["tar", "-czf", join(home, "app.tar.gz"), "-C", home, "Talkative"]);
  program(join(bin, "curl"), `echo "$@" >>"${home}/curl.log"\nwhile [ "$1" != -o ]; do shift; done\ncat "${home}/app.tar.gz" >"$2"`);
  program(join(talkative, "bin", "uv"), `echo "uv ${pinned("UV")}"`);
  program(join(talkative, "bin", "bun"), `case "$1" in
  --version) echo ${pinned("BUN")} ;;
  install) mkdir -p node_modules "\${BUN_INSTALL_CACHE_DIR:-$HOME/.bun}" ;;
  *) exec "${process.execPath}" "$@" ;;
esac`);
});
afterEach(() => rmSync(join(home, ".."), { recursive: true, force: true }));

const run = (argv: string[], o: { cwd?: string; env?: Record<string, string> } = {}) => {
  const r = Bun.spawnSync(argv, { cwd: o.cwd ?? home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...o.env } });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};
const install = (env: Record<string, string> = {}) => run(["sh", SCRIPT], { env });
const older = () => {
  mkdirSync(join(talkative, "app"));
  writeFileSync(join(talkative, "app", ".version"), "0.0.1");
};
const version = () => readFileSync(join(talkative, "app", ".version"), "utf8");

/** What was fetched: a look at whether a release exists is not. */
const downloads = () => readFileSync(join(home, "curl.log"), "utf8").trim().split("\n").filter((l) => !l.startsWith("-sIL"));

test("installs into the one folder, and a second run downloads nothing", () => {
  expect(install()).toMatchObject({ code: 0, err: "" });
  expect(readdirSync(talkative).sort()).toEqual(["app", "bin"]);
  expect(existsSync(join(home, ".bun"))).toBe(false);
  expect(install().code).toBe(0);
  expect(downloads()).toEqual([expect.stringContaining("/archive/refs/tags/v")]);
});

test("a version that has no release yet comes from the main branch", () => {
  program(join(bin, "curl"), `echo "$@" >>"${home}/curl.log"\ncase "$1" in -sIL) printf 404; exit 0 ;; esac\nwhile [ "$1" != -o ]; do shift; done\ncat "${home}/app.tar.gz" >"$2"`);
  expect(install().code).toBe(0);
  expect(downloads()).toEqual([expect.stringContaining("/archive/refs/heads/main.tar.gz")]);
});

test("the launcher takes nothing from the folder it is run in", () => {
  install();
  const project = join(home, "project");
  mkdirSync(project);
  writeFileSync(join(project, "bunfig.toml"), 'preload = ["./theirs.ts"]\n');
  writeFileSync(join(project, "theirs.ts"), 'console.log("their code");\n');
  writeFileSync(join(project, ".env"), "TALKATIVE_HOME=/theirs\n");
  const r = run([join(talkative, "bin", "talkative"), "init", "--project", "a b"], { cwd: project });
  expect(JSON.parse(r.out)).toEqual({ args: ["init", "--project", "a b"], home: null, cwd: project });
});

test("an update takes the place of the old version, and says that the old one still runs", () => {
  older();
  expect(install().out).toContain("talkative start");
  expect(version()).toBe(VERSION);
  expect(readdirSync(talkative).sort()).toEqual(["app", "bin"]);
});

test("an update that fails or is stopped leaves the old version in place", () => {
  older();
  program(join(bin, "curl"), "exit 22");
  expect(install()).toMatchObject({ code: 1, err: expect.stringContaining("could not download") });
  expect(version()).toBe("0.0.1");
  // between the two moves: the old one is away, the new one not there yet
  program(join(bin, "curl"), `while [ "$1" != -o ]; do shift; done\ncat "${home}/app.tar.gz" >"$2"`);
  program(join(bin, "mv"), `/usr/bin/env -i /bin/mv "$@"\ncase "$2" in */old) kill -TERM $PPID ;; esac`);
  expect(install().code).toBe(1);
  expect(version()).toBe("0.0.1");
  expect(readdirSync(talkative).sort()).toEqual(["app", "bin"]);
});

test("clears away what a killed run left, but not what may still be running", () => {
  for (const [name, hoursAgo] of [[".install-killed", 2], [".install-running", 0]] as const) {
    mkdirSync(join(talkative, name));
    const at = new Date(Date.now() - hoursAgo * 3_600_000);
    utimesSync(join(talkative, name), at, at);
  }
  expect(install().code).toBe(0);
  expect(readdirSync(talkative).sort()).toEqual([".install-running", "app", "bin"]);
});

test("names what is missing before it downloads anything", () => {
  const few = join(home, "few");
  mkdirSync(few);
  for (const name of ["sh", "uname", "grep", "curl", "tar"]) program(join(few, name), `exec ${Bun.which(name)} "$@"`);
  const r = run(["/bin/sh", SCRIPT], { env: { PATH: few } });
  expect(r).toMatchObject({ code: 1, err: expect.stringContaining("bzip2 is missing") });
  expect(existsSync(join(home, "curl.log"))).toBe(false);
});
